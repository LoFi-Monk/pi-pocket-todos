/**
 * The Tasks document and the list operations that the tool, the routes, and the prompt section all share, so the
 * compare-and-set that guards a write lives in 1 place.
 */
import { defineDoc } from "@earendil-works/pi-durable";

/** How a task stands. `active` is the one that Pi works on now. */
export type Status = "pending" | "active" | "done";

/** One task of a session's list. */
export type Task = { text: string; status: Status };

/** A list has this many tasks at most. The gate's cap uses it too: a continuation is for at least one task. */
export const MAX_TASKS = 50;

/**
 * A task is one line of this many characters at most. A paragraph fits: the Add field takes newlines, and they
 * become spaces here. It stays bounded, since the list goes into every request's prompt section.
 */
const MAX_TEXT = 2000;

/**
 * Each session's tasks, in order, with the revision of the list and when it last changed. A write lands only when
 * its revision is the stored one, so the panel and Pi cannot silently replace each other's edit. A document kind is
 * stored data: named after the module, never renamed.
 */
export const Tasks = defineDoc<{ items: Task[]; rev: number; touchedAt?: number }>({
    kind: "x.todos.list",
    // `rev` and `touchedAt` are additive and read as absent when they are (`stored?.rev ?? 0`, `touchedAt ?? 0`), so
    // a document stored before them stays valid, and the version does not change for a field with a fallback.
    version: 1,
    scope: "conversation",
    history: "latest",
    // A fork continues the work that the list describes, so it starts with the list as it is.
    fork: "current",
    initial: () => ({ items: [], rev: 0 }),
    checkpointWhen: () => false,
});

/** What a writer reads when its revision is not the stored one: it must set the whole list again from the live one. */
export const CHANGED = "The list changed since you read it; set the whole list again from this one.";

/**
 * The list as it is stored, from what the tool or the panel gives: at most 50 tasks, each one line of at most 2000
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
 * increments the revision and stamps `touchedAt` only when the items change, so the section's text changes exactly
 * when the list does and a write that changes nothing keeps the list's age. `now` is passed in so a test can pin it.
 * It answers the live list and revision after the call, and whether the write was current and changed anything.
 */
export function setList(
    doc: { items: Task[]; rev?: number; touchedAt?: number },
    rev: unknown,
    items: Task[],
    now: number = Date.now(),
) {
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
    doc.touchedAt = now;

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

/**
 * What the model reads back: the list, so that it sees what it set. The tasks show in stored order, the order the
 * person and the agent gave them: a display that matches the stored order makes a whole-list echo of it a no-op
 * (ADR 0005). The done count stays, so the model sees the progress at a glance.
 */
export function describe(items: Task[]): string {
    if (items.length === 0) {
        return "The task list is empty.";
    }

    const done = items.filter((task) => task.status === "done");
    const count = items.length === 1 ? "1 task" : `${items.length} tasks`;

    return `${count}, ${done.length} done:\n${lines(items).join("\n")}`;
}
