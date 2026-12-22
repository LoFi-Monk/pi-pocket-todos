/**
 * The cross-session overview: one route that walks the sessions this person can see and answers their task lists,
 * so the rail page shows what is left across sessions. It reads the session list and this module's own documents,
 * and it takes every session id from the request's own list, never from what the browser sends.
 */
import type { ConversationId } from "@earendil-works/pi-durable";

import type { Web } from "../_pocket.d.ts";
import { Tasks, walk } from "./core.ts";
import type { Task } from "./core.ts";
import { gateOf, GateDoc } from "./gate.ts";

/**
 * The icon a row shows, named after its Lucide icon: all tasks done, a task in progress, or only waiting ones.
 */
export type RowState = "clipboard-check" | "clipboard-clock" | "clipboard";

/** The page's filter: every row, the runs still holding work, or the finished ones. */
export type OverviewFilter = "all" | "unfinished" | "done";

/** The page's order: the latest session activity first, or the earliest first. */
export type OverviewSort = "newest" | "oldest";

/** A row's progress: how many tasks are done of the total, and the bar's width in whole percent. */
export type OverviewProgress = { done: number; total: number; percent: number };

/** One session's line in the overview: what it holds, and how it sorts. */
export type OverviewRow = {
    session: number;
    title: string;
    tasks: Task[];
    unfinished: number;
    uncapped: boolean;
    updatedAt: number;
    state: RowState;
    /** The list's revision, so a row's write is the compare-and-set the route checks. */
    rev: number;
};

/**
 * A list's row state. A task that is active wins over a done one beside it, since work in progress is the news;
 * an empty list is plain, never a finished one. A subtask is a task line, so a pending step under a done parent
 * keeps the row from reading as finished.
 */
export function rowState(tasks: Task[]): RowState {
    const all = walk(tasks);

    if (all.length > 0 && all.every((task) => task.status === "done")) {
        return "clipboard-check";
    }

    if (all.some((task) => task.status === "active")) {
        return "clipboard-clock";
    }

    return "clipboard";
}

/**
 * The rail badge: ∞ while any listed run is uncapped, since no count means anything then; otherwise one per
 * session that still has unfinished tasks, which is what a person must go back to.
 */
export function overviewBadge(rows: OverviewRow[]): string | number {
    return rows.some((row) => row.uncapped) ? "∞" : rows.filter((row) => row.unfinished > 0).length;
}

/**
 * Uncapped runs first, then the session's latest activity, newest first unless the page asks for oldest. The
 * session id ends a tie in both directions, so equal times always give one order, whatever order the list came in.
 */
export function sortRows(rows: OverviewRow[], order: OverviewSort = "newest"): OverviewRow[] {
    return [...rows].sort(
        (a, b) =>
            Number(b.uncapped) - Number(a.uncapped) ||
            (order === "oldest" ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt) ||
            b.session - a.session,
    );
}

/**
 * The page's filter. An uncapped run is kept under every filter, since a hidden run is one the person can forget
 * to stop; the other rows are kept by whether work remains.
 */
export function filterRows(rows: OverviewRow[], filter: OverviewFilter): OverviewRow[] {
    if (filter === "all") {
        return rows;
    }

    const wantsUnfinished = filter === "unfinished";

    return rows.filter((row) => row.uncapped || (wantsUnfinished ? row.unfinished > 0 : row.unfinished === 0));
}

/**
 * A list's progress: the done count, the total, and the percent rounded to the nearest whole number, since a bar
 * cannot show a fraction of a percent. Subtasks count as task lines. An empty list is 0%, never a division by zero.
 */
export function progressOf(tasks: Task[]): OverviewProgress {
    const all = walk(tasks);
    const total = all.length;
    const done = all.filter((task) => task.status === "done").length;

    return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100) };
}

/** The overview's one route. It has no path part, so it cannot collide with `tasks/:conversation`. */
export function registerOverviewRoute(web: Web) {
    web.route("GET", "overview", async (request) => {
        const rows: OverviewRow[] = [];

        for (const session of request.sessions()) {
            // An archived session is out of the session list, so its tasks are out of the overview too (ADR 0004).
            if (session.archived) {
                continue;
            }

            // The app's own list just named this id, so it is a conversation this person can see.
            const conversation = session.id as unknown as ConversationId;
            const stored = await request.snapshot(Tasks, conversation, request.context);
            const tasks = stored?.items ?? [];

            if (tasks.length === 0) {
                continue;
            }

            // Only a session with a list needs its gate read: one more read for each row.
            const gate = gateOf(await request.snapshot(GateDoc, conversation, request.context));

            rows.push({
                session: session.id,
                title: session.title,
                tasks,
                unfinished: walk(tasks).filter((task) => task.status !== "done").length,
                uncapped: gate.on && gate.uncapped,
                updatedAt: session.updatedAt,
                state: rowState(tasks),
                // A document stored before the revision field has none: it is revision 0, as the list route reads it.
                rev: stored?.rev ?? 0,
            });
        }

        const sorted = sortRows(rows);

        // The badge is the route's answer, not the client's sum, so one place decides what it means.
        return { rows: sorted, badge: overviewBadge(sorted) };
    });
}
