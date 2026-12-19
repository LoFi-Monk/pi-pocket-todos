/**
 * The writers of the list: the `todo_write` tool and the 2 task routes. Both go through the same compare-and-set in
 * core.ts, so the revision check has 1 meaning.
 */
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";

import type { Host, Web, WebRequest } from "../_pocket.d.ts";
import { CHANGED, cleanTasks, describe, setList, Tasks } from "./core.ts";
import type { Task } from "./core.ts";
import { publish } from "./prompt.ts";

/** The `todo_write` tool: it sets the whole list, and a write with a stale revision is refused with the live one. */
export function todoWrite(web: Web) {
    // No `readOnlyHint`: this tool writes the session's list, and plan mode runs every tool that claims it only reads.
    return defineTool({
        name: "todo_write",
        description:
            "Create and update this session's task list. The person sees it as your working plan. Set the whole list, in order, each task pending, active, or done; an empty list clears it. Use proactively for work with 3+ distinct steps, multiple tasks, or when asked for a plan or todo list. When in doubt, use it.",
        parameters: Type.Object({
            tasks: Type.Array(
                Type.Object({
                    text: Type.String({ description: "One task, in a few words" }),
                    status: Type.Union([Type.Literal("pending"), Type.Literal("active"), Type.Literal("done")], {
                        description: "pending, active, or done: active is the task you work on now.",
                    }),
                }),
                { description: "Every task, in order. It replaces the list." },
            ),
            rev: Type.Number({
                description:
                    "The list revision you read, from the todos section or a todo_write answer. A write with another revision is refused.",
            }),
        }),
        // A second run after a restart changes nothing when the first one landed: its revision is then stale, so it
        // is refused and returns the live list. A replay never writes the same list twice.
        replay: "safe",
        execute: async (args, api, context) => {
            const items = cleanTasks(args.tasks);

            const outcome = await api.commit(
                async (tx) => setList(await tx.doc(Tasks, api.conversationId), args.rev, items),
                context,
            );

            if (!outcome.wrote) {
                // The refusal carries the live list and its revision, so Pi can set the list again from them.
                return {
                    output: [
                        {
                            type: "text" as const,
                            text: `${CHANGED}\n\n${describe(outcome.items)}\n\nList revision: ${outcome.rev}.`,
                        },
                    ],
                    details: { items: outcome.items, rev: outcome.rev },
                };
            }

            if (outcome.changed) {
                publish(web, api.conversationId, outcome.items, outcome.rev);
            }

            return {
                // The revision is in the text because `details` is not model-facing: Pi reads it to write again.
                output: [{ type: "text" as const, text: `${describe(items)}\n\nList revision: ${outcome.rev}.` }],
                details: { items, rev: outcome.rev },
            };
        },
    });
}

/** The event that says whether a session runs now: the panel's spinner follows it without a reload. */
const BUSY_EVENT = "todos-busy";

/**
 * The conversations that run now, under the session each belongs to: a subagent's run is its session's work, so
 * the panel's spinner follows the session, not only its own run. One map for 1 extension load.
 */
const running = new Map<number, Set<number>>();

/** Whether a session runs now. No recorded run means idle, which is all an older app can say. */
function isRunning(session: number): boolean {
    return (running.get(session)?.size ?? 0) > 0;
}

/**
 * Follow the app's run events and tell the session's open tabs when its busy state changes. `host.on` is newer than
 * some apps: without it no run is recorded, and the panel shows a still ring, since a spinner that never turns lies.
 */
export function trackRunning(host: Host, web: Web) {
    // One load tracks at a time: a new version starts from no run, so no run of an old one marks a session busy.
    running.clear();

    if (typeof host.on !== "function") {
        return;
    }

    const started = host.on("run.started", ({ conversationId, session }) => {
        const runs = running.get(session) ?? new Set<number>();
        // Only the first run of a session is news: a second one, a subagent's, keeps the spinner as it is.
        const wasRunning = runs.size > 0;
        runs.add(conversationId);
        running.set(session, runs);

        if (!wasRunning) {
            web.send(BUSY_EVENT, { conversation: session, busy: true });
        }
    });

    const ended = host.on("run.ended", ({ conversationId, session }) => {
        const runs = running.get(session);

        if (runs === undefined) {
            return;
        }

        runs.delete(conversationId);

        if (runs.size === 0) {
            running.delete(session);
            web.send(BUSY_EVENT, { conversation: session, busy: false });
        }
    });

    // A new version of the module starts empty: no run of the old one is still its own to report.
    web.onDispose(() => {
        started();
        ended();
        running.clear();
    });
}

/** The 2 routes that the panel reads and writes the list with, for 1 extension load. */
export function registerRoutes(web: Web) {
    /** The session that a route names, when this person can see it. */
    const sessionOf = (request: WebRequest): ConversationId => {
        const id = Number(request.params.conversation);
        const seen = request.sessions().some((session) => session.id === id);

        if (!Number.isSafeInteger(id) || id <= 0 || !seen) {
            throw web.error(404, "No such session.");
        }

        // The app checks the id against the sessions this person sees, above.
        return id as unknown as ConversationId;
    };

    web.route("GET", "tasks/:conversation", async (request) => {
        const conversation = sessionOf(request);
        const stored = await request.snapshot(Tasks, conversation, request.context);

        // Busy rides on the read, so a tab opened mid-run shows the spinner at once, before any event arrives.
        return { items: stored?.items ?? [], rev: stored?.rev ?? 0, busy: isRunning(conversation) };
    });

    web.route("POST", "tasks/:conversation", async (request) => {
        const conversation = sessionOf(request);
        const rev: unknown = request.body.rev;
        let items: Task[];

        try {
            items = cleanTasks(request.body.items);
        } catch (failure) {
            throw web.error(400, failure instanceof Error ? failure.message : "Invalid tasks.");
        }

        // A revision that is not a whole number of 0 or more is a bad request, not a stale one.
        if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) {
            throw web.error(400, "rev must be a non-negative whole number.");
        }

        // The revision is checked in the transaction, so 2 writers that read the same list cannot both land.
        const outcome = await request.commit(async (tx) => setList(await tx.doc(Tasks, conversation), rev, items));

        if (!outcome.wrote) {
            // An error carries its words only, so the panel reads the live list and revision with GET.
            throw web.error(409, `${CHANGED} The list is at revision ${outcome.rev}.`);
        }

        if (outcome.changed) {
            publish(web, conversation, outcome.items, outcome.rev);
        }

        return { items: outcome.items, rev: outcome.rev };
    });
}
