/**
 * The Tasks document and the list operations that the tool, the routes, and the prompt section all share, so the
 * compare-and-set that guards a write lives in 1 place.
 */
import { defineDoc } from "@earendil-works/pi-durable";

/** How a task stands. `active` is the one that Pi works on now. */
export type Status = "pending" | "active" | "done";

/** One step under a task. It never nests: a subtask has no subtasks of its own. */
export type Subtask = { text: string; status: Status };

/** One task of a session's list, with one level of steps when it has any. */
export type Task = { text: string; status: Status; subtasks?: Subtask[] };

/**
 * A list holds this many task lines at most, a task's subtasks counted as lines. The gate's cap uses it too: a
 * continuation is for at least one task.
 */
export const MAX_TASKS = 50;

/**
 * A task or a subtask is one line of this many characters at most. A paragraph fits: the Add field takes newlines,
 * and they become spaces here. It stays bounded, since the list goes into every request's prompt section.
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

/** What a line is called in a refusal: a task, or a step under one. */
type LineName = "task" | "subtask";

/** One line's text: a string on one line, at most 2000 characters. It throws words for the model and the person. */
function cleanText(text: unknown, name: LineName): string {
    const line = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";

    if (line === "") {
        throw new Error(`Every ${name} needs text.`);
    }

    if (line.length > MAX_TEXT) {
        throw new Error(`A ${name} has ${MAX_TEXT} characters at most.`);
    }

    return line;
}

/** One line's status: pending, active, or done. */
function cleanStatus(status: unknown, name: LineName): Status {
    if (status !== "pending" && status !== "active" && status !== "done") {
        throw new Error(`A ${name}'s status is pending, active, or done.`);
    }

    return status;
}

/**
 * A task's subtasks, cleaned: one level only, each a line with a status. A subtask that carries a non-empty
 * `subtasks` list would nest, so it is refused; an empty list nests nothing and is dropped like any extra key.
 */
function cleanSubtasks(value: unknown): Subtask[] {
    if (value === undefined) {
        return [];
    }

    if (!Array.isArray(value)) {
        throw new Error("subtasks must be a list");
    }

    return value.map((each: unknown) => {
        const subtask = each as { text?: unknown; status?: unknown; subtasks?: unknown } | null;
        const nested = subtask?.subtasks;

        if (Array.isArray(nested) && nested.length > 0) {
            throw new Error("A subtask cannot have subtasks: the list is one level deep.");
        }

        return { text: cleanText(subtask?.text, "subtask"), status: cleanStatus(subtask?.status, "subtask") };
    });
}

/**
 * The list as it is stored, from what the tool or the panel gives: at most 50 task lines, subtasks counted, each
 * one line of at most 2000 characters. It throws words for the model and for the person. A task marked done is
 * done with its steps, so its subtasks are stored done too, here where every writer's items pass. Nothing rolls
 * up: subtasks all done leave their parent as its author wrote it.
 */
export function cleanTasks(value: unknown): Task[] {
    if (!Array.isArray(value)) {
        throw new Error("tasks must be a list");
    }

    const items = value.map((each: unknown): Task => {
        const task = each as { text?: unknown; status?: unknown; subtasks?: unknown } | null;
        const subtasks = cleanSubtasks(task?.subtasks);
        const cleaned: Task = {
            text: cleanText(task?.text, "task"),
            status: cleanStatus(task?.status, "task"),
        };

        // No field when there are none: a task without subtasks keeps exactly the shape it had before them.
        return subtasks.length === 0 ? cleaned : { ...cleaned, subtasks };
    });

    // The section carries the whole list in every request, so a subtask line costs what a task line costs.
    if (walk(items).length > MAX_TASKS) {
        throw new Error(`A list has ${MAX_TASKS} tasks at most, counting subtasks.`);
    }

    // The cascade: a done parent's steps are done. It runs on the cleaned list, so the tool and the panel agree.
    return items.map((task) => {
        if (task.status !== "done" || task.subtasks === undefined) {
            return task;
        }

        return { ...task, subtasks: task.subtasks.map((subtask) => ({ ...subtask, status: "done" as const })) };
    });
}

/**
 * Every task line of a list, each task followed by its subtasks, in stored order: the unit that the cap, the
 * counts, and the gate all measure, so no caller walks the tree its own way.
 */
export function walk(items: Task[]): Subtask[] {
    return items.flatMap((task) => [task, ...(task.subtasks ?? [])]);
}

/** Whether 2 lines are the same: the same text and status. */
function sameLine(a: Subtask, b: Subtask): boolean {
    return a.text === b.text && a.status === b.status;
}

/** Whether 2 lists hold the same tasks, in the same order, with the same subtasks under each. */
function sameTasks(a: Task[], b: Task[]): boolean {
    return (
        a.length === b.length &&
        a.every((task, at) => {
            const other = b[at];
            const mine = task.subtasks ?? [];
            const theirs = other.subtasks ?? [];

            return (
                task.text === other.text &&
                task.status === other.status &&
                mine.length === theirs.length &&
                mine.every((subtask, index) => sameLine(subtask, theirs[index]))
            );
        })
    );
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

/** One line's text: its marker and its text. */
function line(task: Subtask): string {
    return `${marker(task.status)} ${task.text}`;
}

/**
 * One line for each task, in order, with its subtasks indented under it: the tool's answer and the section show
 * the same lines. A list with no subtasks gives exactly the lines it gave before them.
 */
function lines(items: Task[]): string[] {
    return items.flatMap((task) => [line(task), ...(task.subtasks ?? []).map((subtask) => `  ${line(subtask)}`)]);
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

    // A subtask is a line like any other: the count is the list's whole size, its progress the whole tree's.
    const all = walk(items);
    const done = all.filter((task) => task.status === "done");
    const count = all.length === 1 ? "1 task" : `${all.length} tasks`;

    return `${count}, ${done.length} done:\n${lines(items).join("\n")}`;
}
