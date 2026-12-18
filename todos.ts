/**
 * Tasks (LoFi fork): a task list for each session that Pi keeps with a todo_write tool, and that people see
 * and change in a panel beside the conversation. It uses only this module's documents and public Pi Pocket
 * APIs: no outside files, secrets, processes, or network services.
 */
import { Type } from "@earendil-works/pi-ai";
import { defineDoc, defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Web, WebRequest } from "./_pocket.d.ts";

// It returns `output`, so it needs version 2 of the extension API: Pi Pocket 0.18 says so, and does not load it.
export const pocketApi = 2;

/** How a task stands. `active` is the one that Pi works on now. */
export type Status = "pending" | "active" | "done";

/** One task of a session's list. */
export type Task = { text: string; status: Status };

/** A list has this many tasks at most. */
const MAX_TASKS = 50;

/** A task is one line of this many characters at most. */
const MAX_TEXT = 200;

/**
 * Each session's tasks, in order, with the revision of the list. A write lands only when its revision is the stored
 * one, so the panel and Pi cannot silently replace each other's edit. A document kind is stored data: named after
 * the module, never renamed.
 */
const Tasks = defineDoc<{ items: Task[]; rev: number }>({
    kind: "x.todos.list",
    // `rev` is additive and read as 0 when it is absent (`stored?.rev ?? 0`), so a document stored before it stays
    // valid, and the version does not change for a field with a fallback.
    version: 1,
    scope: "conversation",
    history: "latest",
    // A fork continues the work that the list describes, so it starts with the list as it is.
    fork: "current",
    initial: () => ({ items: [], rev: 0 }),
    checkpointWhen: () => false,
});

/** What a writer reads when its revision is not the stored one: it must set the whole list again from the live one. */
const CHANGED = "The list changed since you read it; set the whole list again from this one.";

/**
 * The list as it is stored, from what the tool or the panel gives: at most 50 tasks, each one line of at most 200
 * characters. It throws words for the model and for the person.
 */
export function cleanTasks(value: unknown): Task[] {
    if (!Array.isArray(value)) {
        throw new Error("tasks must be a list");
    }

    if (value.length > MAX_TASKS) {
        throw new Error(`A list has ${MAX_TASKS} tasks at most.`);
    }

    return value.map((each: unknown) => {
        const task = each as { text?: unknown; status?: unknown } | null;
        const text = typeof task?.text === "string" ? task.text.replace(/\s+/g, " ").trim() : "";
        const status = task?.status;

        if (text === "") {
            throw new Error("Every task needs text.");
        }

        if (text.length > MAX_TEXT) {
            throw new Error(`A task has ${MAX_TEXT} characters at most.`);
        }

        if (status !== "pending" && status !== "active" && status !== "done") {
            throw new Error("A task's status is pending, active, or done.");
        }

        return { text, status };
    });
}

/** Whether 2 lists hold the same tasks, in the same order: the same text and status for each. */
function sameTasks(a: Task[], b: Task[]): boolean {
    return a.length === b.length && a.every((task, at) => task.text === b[at].text && task.status === b[at].status);
}

/**
 * The compare-and-set that both writers use. It writes `items` only when `rev` is the stored revision, and it
 * increments the revision only when the items change, so the section's text changes exactly when the list does.
 * It answers the live list and revision after the call, and whether the write was current and changed anything.
 */
function setList(doc: { items: Task[]; rev?: number }, rev: unknown, items: Task[]) {
    // A document stored before the revision field has none: it is revision 0.
    const current = doc.rev ?? 0;

    if (rev !== current) {
        return { wrote: false, changed: false, items: doc.items, rev: current };
    }

    if (sameTasks(doc.items, items)) {
        // The same list: no write and no new revision, so nothing downstream, such as the section's text, changes.
        return { wrote: true, changed: false, items, rev: current };
    }

    doc.items = items;
    doc.rev = current + 1;

    return { wrote: true, changed: true, items, rev: current + 1 };
}

/** A task's marker in the list text: pending, the active one, or done. */
function marker(status: Status): string {
    return status === "done" ? "[x]" : status === "active" ? "[>]" : "[ ]";
}

/** One line for each task, in order: its marker and its text. The tool's answer and the section show the same lines. */
function lines(items: Task[]): string[] {
    return items.map((task) => `${marker(task.status)} ${task.text}`);
}

/** What the model reads back: the list, so that it sees what it set. */
export function describe(items: Task[]): string {
    if (items.length === 0) {
        return "The task list is empty.";
    }

    const done = items.filter((task) => task.status === "done").length;
    const count = items.length === 1 ? "1 task" : `${items.length} tasks`;

    return `${count}, ${done} done:\n${lines(items).join("\n")}`;
}

/**
 * The rule the section gives in every request. It is a constant, so the text moves only when the list moves.
 */
const GUIDE =
    "Current session task list. This section refreshes before every request. When earlier messages disagree, this list and its revision supersede every earlier task list, answer, and `todo_write` result. Use the list as the plan for multi-step work; the person's latest message decides what to do now. Use `todo_write` proactively when work has 3 or more distinct steps, when the person gives several tasks, or when they ask for a plan or todo list. When in doubt, use it. Write the whole list before the first step, and revise it when the plan changes. Call todo_write only when the list changes. Work the list in order, mark the task you are on active, and mark it done as soon as it is finished. Test before any fence. Do not use it for a single step, or for a list that the person asked you to write in your answer.";

/**
 * The section's text for a list: the guide always, then the list when it has tasks, and the revision. It is a
 * function of the stored document alone - no clock, counter, or random order - so the provider's cache holds while
 * the document is unchanged.
 */
function sectionText(items: Task[], rev: number): string {
    const list = items.length === 0 ? "" : `\n\n${describe(items)}`;

    // The revision rides with the text, so Pi can pass it to todo_write. A write with another one is refused.
    return `${GUIDE}${list}\n\nCurrent revision: ${rev}. Pass this number as \`rev\` to \`todo_write\`.`;
}

export default function createTodos(_host: unknown, web: Web) {
    // The panel beside the conversation, in the owner's tabs.
    web.client("todos", { access: "owner" });

    /** Tell the open tabs of a session what its list is now, with the revision that their next write must carry. */
    const publish = (conversation: ConversationId, items: Task[], rev: number) => {
        web.send("todos", { conversation, items, rev });
    };

    // No `readOnlyHint`: this tool writes the session's list, and plan mode runs every tool that claims it only reads.
    const todoWrite = defineTool({
        name: "todo_write",
        description:
            "Set this session's task list: the whole list, in order, each task pending, active, or done. An empty list clears it. Use it for work of three steps or more.",
        parameters: Type.Object({
            tasks: Type.Array(
                Type.Object({
                    text: Type.String({ description: "One task, in a few words" }),
                    status: Type.Union([Type.Literal("pending"), Type.Literal("active"), Type.Literal("done")]),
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
                publish(api.conversationId, outcome.items, outcome.rev);
            }

            return {
                // The revision is in the text because `details` is not model-facing: Pi reads it to write again.
                output: [{ type: "text" as const, text: `${describe(items)}\n\nList revision: ${outcome.rev}.` }],
                details: { items, rev: outcome.rev },
            };
        },
    });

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

        return { items: stored?.items ?? [], rev: stored?.rev ?? 0 };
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
            publish(conversation, outcome.items, outcome.rev);
        }

        return { items: outcome.items, rev: outcome.rev };
    });

    // Each request shows this session's own list, so an agent sees what the panel and the tool wrote, also
    // after compaction. The read goes through the section's input: the extension reads no file itself.
    const guide = section("todos", async (input, context) => {
        const stored = await input.read.snapshot(Tasks, input.conversationId, context);

        return sectionText(stored?.items ?? [], stored?.rev ?? 0);
    });

    return defineExtension({ name: "todos", tools: [todoWrite], sections: [guide] });
}
