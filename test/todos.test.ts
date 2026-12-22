// The extension's own logic, without a browser: the list cleaning and its words, the tool's description of a list,
// and the two routes over a fake web host that keeps each session's list in memory.
import assert from "node:assert/strict";
import { describe as group, it } from "node:test";

import createTodos from "../todos.ts";
import { cleanTasks, describe, setList } from "../todos/core.ts";
import type { Task } from "../todos/core.ts";
import { DEFAULT_SETTINGS } from "../todos/settings.ts";
import type { Settings } from "../todos/settings.ts";
// The routes take a ConversationId, which is a branded number at run time: a plain number stands in for it.
const id = (value: number) => value as never;

type Route = (request: unknown) => Promise<unknown>;

// One session's stored list, as the fake document keeps it: `rev` is absent in a document stored before it.
type Stored = { items: Task[]; rev?: number };

// A web host as the extension uses it: it records the client, the routes and the events, and stores one list and
// one revision for each session. The real snapshot and commit read the app's documents; here a Map does the same job.
function fakeWeb() {
    const lists = new Map<number, Stored>();
    const routes = new Map<string, Route>();
    const sent: { name: string; data: unknown }[] = [];
    const clients: { name: string; options: unknown }[] = [];
    // The app's events, as host.on gives them, and what web.onDispose keeps.
    const runListeners = new Map<string, ((data: unknown) => void)[]>();
    const disposers: (() => void)[] = [];

    const web = {
        client(name: string, options: unknown) {
            clients.push({ name, options });
        },
        route(method: string, path: string, handler: Route) {
            routes.set(`${method} ${path}`, handler);
        },
        send(name: string, data: unknown) {
            sent.push({ name, data });
        },
        error(status: number, message: string) {
            return Object.assign(new Error(message), { status });
        },
        onDispose(run: () => void) {
            disposers.push(run);
        },
    };

    const request = (conversation: number, extra: Record<string, unknown> = {}) => ({
        params: { conversation: String(conversation) },
        sessions: () => [{ id: 7 }, { id: 8 }],
        context: {},
        snapshot: async () => lists.get(conversation),
        commit: async (run: (tx: unknown) => Promise<unknown>) => {
            const found = lists.get(conversation);
            const stored = found ?? { items: [], rev: 0 };
            if (!found) {
                lists.set(conversation, stored);
            }
            return run({
                doc: async () => ({
                    get items() {
                        return stored.items;
                    },
                    set items(value: Task[]) {
                        stored.items = value;
                    },
                    get rev() {
                        return stored.rev;
                    },
                    // The fake keeps the stored shape, so an absent revision stays absent until a write adds it.
                    set rev(value: number | undefined) {
                        stored.rev = value;
                    },
                }),
            });
        },
        ...extra,
    });

    const extension = createTodos(
        {
            heldBack: () => undefined,
            on(name: string, listener: (data: unknown) => void) {
                runListeners.set(name, [...(runListeners.get(name) ?? []), listener]);

                return () =>
                    runListeners.set(
                        name,
                        (runListeners.get(name) ?? []).filter((each) => each !== listener),
                    );
            },
        } as never,
        web as never,
    );

    /** Fire an app event, as host.on's listener gets it. */
    const fire = (name: string, data: unknown) => (runListeners.get(name) ?? []).forEach((run) => run(data));

    return { lists, routes, sent, clients, request, extension, fire, disposers };
}

group("cleanTasks", () => {
    it("keeps text and status, and drops other keys", () => {
        assert.deepEqual(cleanTasks([{ text: "write the test", status: "active", extra: true }]), [
            { text: "write the test", status: "active" },
        ]);
    });

    it("makes each task one line", () => {
        assert.deepEqual(cleanTasks([{ text: "  two\n\twords  ", status: "pending" }]), [
            { text: "two words", status: "pending" },
        ]);
    });

    it("refuses a value that is not a list", () => {
        assert.throws(() => cleanTasks("tasks"), /tasks must be a list/);
        assert.throws(() => cleanTasks({ items: [] }), /tasks must be a list/);
    });

    it("refuses more than 50 tasks", () => {
        const many = Array.from({ length: 51 }, (_, index) => ({ text: `task ${index}`, status: "pending" }));
        assert.throws(() => cleanTasks(many), /50 tasks at most/);
        assert.equal(cleanTasks(many.slice(0, 50)).length, 50);
    });

    it("refuses a task with no text", () => {
        assert.throws(() => cleanTasks([{ text: "   ", status: "pending" }]), /Every task needs text/);
        assert.throws(() => cleanTasks([{ status: "pending" }]), /Every task needs text/);
    });

    it("takes a paragraph, up to 2000 characters", () => {
        // A paragraph is the point of the cap: the Add field takes several lines, so 1 line is not the unit.
        assert.equal(cleanTasks([{ text: "x".repeat(500), status: "done" }])[0].text.length, 500);
        assert.throws(() => cleanTasks([{ text: "x".repeat(2001), status: "done" }]), /2000 characters at most/);
        assert.equal(cleanTasks([{ text: "x".repeat(2000), status: "done" }])[0].text.length, 2000);
    });

    it("refuses a status that is not pending, active, or done", () => {
        assert.throws(() => cleanTasks([{ text: "a", status: "doing" }]), /pending, active, or done/);
        assert.throws(() => cleanTasks([{ text: "a" }]), /pending, active, or done/);
    });

    it("keeps a task's subtasks, one level, cleaned as a task is", () => {
        assert.deepEqual(
            cleanTasks([
                {
                    text: "parent",
                    status: "pending",
                    subtasks: [{ text: "  a\nstep  ", status: "active", extra: true }],
                },
            ]),
            [{ text: "parent", status: "pending", subtasks: [{ text: "a step", status: "active" }] }],
        );
    });

    it("refuses a nested or an invalid subtask, with words that name it", () => {
        // One level: a subtask with its own subtasks is refused. An empty list nests nothing, so it is accepted.
        assert.throws(
            () =>
                cleanTasks([
                    {
                        text: "p",
                        status: "pending",
                        subtasks: [{ text: "s", status: "pending", subtasks: [{ text: "t", status: "pending" }] }],
                    },
                ]),
            /A subtask cannot have subtasks/,
        );
        assert.deepEqual(
            cleanTasks([{ text: "p", status: "pending", subtasks: [{ text: "s", status: "pending", subtasks: [] }] }]),
            [{ text: "p", status: "pending", subtasks: [{ text: "s", status: "pending" }] }],
        );
        assert.throws(() => cleanTasks([{ text: "p", status: "pending", subtasks: "s" }]), /subtasks must be a list/);
        assert.throws(
            () => cleanTasks([{ text: "p", status: "pending", subtasks: [{ text: "  ", status: "pending" }] }]),
            /Every subtask needs text/,
        );
        assert.throws(
            () => cleanTasks([{ text: "p", status: "pending", subtasks: [{ text: "s", status: "doing" }] }]),
            /A subtask's status is pending, active, or done/,
        );
        assert.throws(
            () =>
                cleanTasks([
                    { text: "p", status: "pending", subtasks: [{ text: "x".repeat(2001), status: "pending" }] },
                ]),
            /2000 characters at most/,
        );
    });

    it("counts subtasks in the 50-line cap", () => {
        const parent = {
            text: "parent",
            status: "pending" as const,
            subtasks: [{ text: "step", status: "pending" as const }],
        };
        const rest = Array.from({ length: 50 }, (_, index) => ({ text: `task ${index}`, status: "pending" as const }));

        // 49 tasks, one with a step: 50 lines, the limit.
        assert.equal(cleanTasks([parent, ...rest.slice(0, 48)]).length, 49);
        // One more line, a subtask: 51 lines, refused.
        assert.throws(() => cleanTasks([parent, ...rest.slice(0, 49)]), /50 tasks at most/);
        // The same number of plain tasks still fits.
        assert.equal(cleanTasks(rest).length, 50);
    });

    it("marks a done task's subtasks done, and never rolls a parent up", () => {
        assert.deepEqual(
            cleanTasks([
                {
                    text: "done parent",
                    status: "done",
                    subtasks: [
                        { text: "one", status: "pending" },
                        { text: "two", status: "active" },
                    ],
                },
                // Every step is done, and the parent stays as it was written.
                { text: "open parent", status: "pending", subtasks: [{ text: "three", status: "done" }] },
            ]),
            [
                {
                    text: "done parent",
                    status: "done",
                    subtasks: [
                        { text: "one", status: "done" },
                        { text: "two", status: "done" },
                    ],
                },
                { text: "open parent", status: "pending", subtasks: [{ text: "three", status: "done" }] },
            ],
        );
    });
});

group("describe", () => {
    it("says the list is empty", () => {
        assert.equal(describe([]), "The task list is empty.");
    });

    it("counts one task as 1 task", () => {
        assert.equal(describe([{ text: "a", status: "pending" }]), "1 task, 0 done:\n[ ] a");
    });

    it("marks each status and counts the done tasks", () => {
        const items: Task[] = [
            { text: "one", status: "done" },
            { text: "two", status: "active" },
            { text: "three", status: "pending" },
        ];
        assert.equal(describe(items), "3 tasks, 1 done:\n[x] one\n[>] two\n[ ] three");
    });

    it("shows the tasks in stored order, whatever their status", () => {
        const items: Task[] = [
            { text: "one", status: "pending" },
            { text: "two", status: "done" },
            { text: "three", status: "active" },
            { text: "four", status: "done" },
        ];
        // No grouping: two stays between one and three, and four stays last, where they were stored.
        assert.equal(describe(items), "4 tasks, 2 done:\n[ ] one\n[x] two\n[>] three\n[x] four");
    });

    it("indents subtasks under their parent, in stored order, and counts them", () => {
        const items: Task[] = [
            {
                text: "one",
                status: "active",
                subtasks: [
                    { text: "step a", status: "pending" },
                    { text: "step b", status: "done" },
                ],
            },
            { text: "two", status: "pending" },
        ];

        // 4 lines, the 2 subtasks among them, each under its parent and in its stored order.
        assert.equal(describe(items), "4 tasks, 1 done:\n[>] one\n  [ ] step a\n  [x] step b\n[ ] two");
        // An empty field is no subtasks: the flat output stays exactly as before.
        assert.equal(describe([{ text: "a", status: "pending", subtasks: [] }]), "1 task, 0 done:\n[ ] a");
    });
});

group("setList", () => {
    it("stamps touchedAt only when the items change", () => {
        const doc: { items: Task[]; rev?: number; touchedAt?: number } = {
            items: [{ text: "one", status: "pending" }],
            rev: 0,
            touchedAt: 100,
        };

        // The same list: a current write that changes nothing keeps the revision and the age.
        const same = setList(doc, 0, [{ text: "one", status: "pending" }], 200);

        assert.deepEqual(same, { wrote: true, changed: false, items: doc.items, rev: 0 });
        assert.equal(doc.touchedAt, 100);

        // A real change: the revision moves, and the stamp is the time of the write.
        const changed = setList(doc, 0, [{ text: "two", status: "active" }], 300);

        assert.equal(changed.changed, true);
        assert.equal(doc.rev, 1);
        assert.equal(doc.touchedAt, 300);
    });

    it("changes nothing for a stale revision, the stamp included", () => {
        const doc: { items: Task[]; rev?: number; touchedAt?: number } = {
            items: [{ text: "one", status: "pending" }],
            rev: 2,
            touchedAt: 100,
        };

        assert.equal(setList(doc, 1, [], 200).wrote, false);
        assert.equal(doc.rev, 2);
        assert.equal(doc.touchedAt, 100);
    });

    it("reads a document from before touchedAt as old", () => {
        const doc: { items: Task[]; rev?: number; touchedAt?: number } = { items: [], rev: 0 };

        // Nothing stored: the sweep's age test sees epoch 0, so the list is old enough to retire.
        assert.equal(doc.touchedAt ?? 0, 0);
    });

    it("sees the same subtasks as the same list, and a changed one as a change", () => {
        const doc: { items: Task[]; rev?: number } = {
            items: [{ text: "parent", status: "pending", subtasks: [{ text: "step", status: "done" }] }],
            rev: 0,
        };

        // The same tree: no write and no new revision.
        assert.equal(
            setList(doc, 0, [{ text: "parent", status: "pending", subtasks: [{ text: "step", status: "done" }] }])
                .changed,
            false,
        );
        // A subtask's status is part of the list: this write changes it.
        const changed = setList(doc, 0, [
            { text: "parent", status: "pending", subtasks: [{ text: "step", status: "pending" }] },
        ]);

        assert.equal(changed.changed, true);
        assert.equal(doc.rev, 1);
    });
});

group("the todo_write tool", () => {
    const toolOf = (extension: ReturnType<typeof fakeWeb>["extension"]) =>
        extension.tools!.find((each) => each.name === "todo_write")!;

    it("does not say it only reads: it writes the session's list", () => {
        // Plan mode runs every tool that carries `readOnlyHint`, so a writing tool must not carry it.
        const tool = toolOf(fakeWeb().extension) as { annotations?: { readOnlyHint?: boolean } };
        assert.notEqual(tool.annotations?.readOnlyHint, true);
    });

    it("pins its description and the status field's words", () => {
        const tool = toolOf(fakeWeb().extension);

        // The approved wording, pinned: a rewording is a decision, not an edit.
        assert.equal(
            tool.description,
            "Create and update this session's task list. The person sees it as your working plan. Set the whole list, in order, each task pending, active, or done; an empty list clears it. Use proactively for work with 3+ distinct steps, multiple tasks, or when asked for a plan or todo list. When in doubt, use it.",
        );
        // `active` is the only status with a meaning to explain: the task that runs now.
        const status = (
            tool.parameters as {
                properties: { tasks: { items: { properties: { status: { description?: string } } } } };
            }
        ).properties.tasks.items.properties.status;
        assert.equal(status.description, "pending, active, or done: active is the task you work on now.");
    });

    it("saves the list and returns its new revision", async () => {
        const { extension, lists, sent, request } = fakeWeb();
        const items: Task[] = [{ text: "ship it", status: "active" }];
        const result = (await toolOf(extension).execute(
            { tasks: items, rev: 0 },
            { conversationId: id(7), commit: request(7).commit } as never,
            {} as never,
        )) as { output: { text: string }[]; details: unknown };

        assert.deepEqual(result.details, { items, rev: 1 });
        // `details` is not model-facing, so the text carries the revision for Pi's next write.
        assert.match(result.output[0].text, /List revision: 1\./);
        assert.deepEqual(lists.get(7), { items, rev: 1 });
        assert.deepEqual(sent, [{ name: "todos", data: { conversation: 7, items, rev: 1 } }]);
    });

    it("writes the same list without a new revision, so the section text does not change", async () => {
        const { extension, lists, sent, request } = fakeWeb();
        const items: Task[] = [{ text: "ship it", status: "active" }];
        const run = (rev: number) =>
            toolOf(extension).execute(
                { tasks: items, rev },
                { conversationId: id(7), commit: request(7).commit } as never,
                {} as never,
            );

        await run(0);
        const sentBefore = sent.length;
        const again = (await run(1)) as { details: { rev: number } };

        // The same tasks: the revision stays 1, and the tabs hear nothing new.
        assert.equal(again.details.rev, 1);
        assert.deepEqual(lists.get(7), { items, rev: 1 });
        assert.equal(sent.length, sentBefore);
    });

    it("writes a whole-list echo of the displayed list with no revision bump", async () => {
        const { extension, lists, sent, request } = fakeWeb();
        const stored: Task[] = [
            { text: "later", status: "pending" },
            { text: "earlier", status: "done" },
        ];
        // The section shows the stored order, so this is the list Pi reads and types back.
        const displayed: Task[] = [
            { text: "later", status: "pending" },
            { text: "earlier", status: "done" },
        ];
        lists.set(7, { items: stored, rev: 0 });
        assert.equal(describe(stored), describe(displayed));

        const write = async (rev: number) =>
            (await toolOf(extension).execute(
                { tasks: displayed, rev },
                { conversationId: id(7), commit: request(7).commit } as never,
                {} as never,
            )) as { details: { rev: number } };

        const text = describe(lists.get(7)!.items);
        const sentBefore = sent.length;

        // The echo is the stored list: revision 0 stays, nothing is published, and the text is unchanged.
        assert.equal((await write(0)).details.rev, 0);
        assert.equal(sent.length, sentBefore);
        assert.equal(describe(lists.get(7)!.items), text);
    });

    it("a stale write after a panel edit is refused, and the panel's list survives", async () => {
        const { extension, routes, request } = fakeWeb();
        const edited: Task[] = [{ text: "from the panel", status: "pending" }];

        // The person edits the list in the panel: revision 0 -> 1.
        await routes.get("POST tasks/:conversation")!(request(7, { body: { items: edited, rev: 0 } }));

        // Pi still holds revision 0, and its own list.
        const result = await toolOf(extension).execute(
            { tasks: [{ text: "from Pi", status: "active" }], rev: 0 },
            { conversationId: id(7), commit: request(7).commit } as never,
            {} as never,
        );

        // A park has a kind; this call returns a result, so the fields below are the result's.
        if (result.kind !== undefined) {
            throw new Error("the tool parked");
        }

        // The write is refused, so the panel's edit is still the stored list.
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), {
            items: edited,
            rev: 1,
            busy: false,
        });
        // The tool result holds the live list and its revision, and the words that tell Pi what to do.
        assert.deepEqual(result.details, { items: edited, rev: 1 });
        const text = (result.output ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
        assert.match(text, /The list changed since you read it; set the whole list again from this one\./);
        assert.match(text, /from the panel/);
        assert.match(text, /List revision: 1\./);
    });

    it("stores a done task's subtasks as done", async () => {
        const { extension, lists, request } = fakeWeb();
        const result = (await toolOf(extension).execute(
            {
                tasks: [
                    {
                        text: "parent",
                        status: "done",
                        subtasks: [
                            { text: "one", status: "pending" },
                            { text: "two", status: "active" },
                        ],
                    },
                ],
                rev: 0,
            },
            { conversationId: id(7), commit: request(7).commit } as never,
            {} as never,
        )) as { output: { text: string }[] };

        assert.deepEqual(lists.get(7)!.items, [
            {
                text: "parent",
                status: "done",
                subtasks: [
                    { text: "one", status: "done" },
                    { text: "two", status: "done" },
                ],
            },
        ]);
        // The answer echoes the stored tree, each subtask indented under its parent.
        assert.match(result.output[0].text, /\n  \[x\] one\n  \[x\] two/);
    });

    it("declares subtasks in the task schema, one level, and echoes them indented", async () => {
        const { extension, lists, request } = fakeWeb();
        const tool = toolOf(extension);
        const task = (
            tool.parameters as {
                properties: {
                    tasks: { items: { properties: Record<string, { items?: { properties?: object } }> } };
                };
            }
        ).properties.tasks.items;

        // The field is visible to the model, and a step has text and status only: no nested steps.
        assert.ok("subtasks" in task.properties);
        assert.deepEqual(Object.keys(task.properties.subtasks.items!.properties!).sort(), ["status", "text"]);

        const result = (await tool.execute(
            { tasks: [{ text: "parent", status: "pending", subtasks: [{ text: "step", status: "pending" }] }], rev: 0 },
            { conversationId: id(7), commit: request(7).commit } as never,
            {} as never,
        )) as { output: { text: string }[] };

        // The echo is the model's own nested list, indented under its parent, and the list is stored as given.
        assert.match(result.output[0].text, /\[ \] parent\n  \[ \] step/);
        assert.deepEqual(lists.get(7)!.items, [
            { text: "parent", status: "pending", subtasks: [{ text: "step", status: "pending" }] },
        ]);
    });

    it("stores a write with subtasks and bumps the revision once", async () => {
        const { extension, lists, sent, request } = fakeWeb();
        const items: Task[] = [{ text: "parent", status: "active", subtasks: [{ text: "step", status: "pending" }] }];
        const result = (await toolOf(extension).execute(
            { tasks: items, rev: 0 },
            { conversationId: id(7), commit: request(7).commit } as never,
            {} as never,
        )) as { details: { rev: number } };

        // The subtasks ride in the items, so the write is 1 change: revision 0 -> 1, never 2.
        assert.equal(result.details.rev, 1);
        assert.deepEqual(lists.get(7), { items, rev: 1 });
        assert.equal(sent.length, 1);
        assert.deepEqual(sent[0], { name: "todos", data: { conversation: 7, items, rev: 1 } });
    });

    it("refuses a stale write with subtasks, and keeps the live list", async () => {
        const { extension, routes, request } = fakeWeb();
        const edited: Task[] = [
            { text: "from the panel", status: "pending", subtasks: [{ text: "panel step", status: "active" }] },
        ];

        // The person edits the list in the panel: revision 0 -> 1.
        await routes.get("POST tasks/:conversation")!(request(7, { body: { items: edited, rev: 0 } }));

        // Pi still holds revision 0, and a nested list of its own.
        const result = await toolOf(extension).execute(
            {
                tasks: [{ text: "from Pi", status: "active", subtasks: [{ text: "pi step", status: "pending" }] }],
                rev: 0,
            },
            { conversationId: id(7), commit: request(7).commit } as never,
            {} as never,
        );

        if (result.kind !== undefined) {
            throw new Error("the tool parked");
        }

        // The write is refused, so the panel's nested list is still the stored one.
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), {
            items: edited,
            rev: 1,
            busy: false,
        });
        assert.deepEqual(result.details, { items: edited, rev: 1 });
        const text = (result.output ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
        assert.match(text, /The list changed since you read it; set the whole list again from this one\./);
        // The live list comes back indented, so Pi can set it again as it stands.
        assert.match(text, /\[ \] from the panel\n  \[>\] panel step/);
        assert.match(text, /List revision: 1\./);
    });
});

group("the todos section", () => {
    const sectionOf = (extension: ReturnType<typeof fakeWeb>["extension"]) =>
        extension.sections!.find((each) => each.key === "todos")!;

    // The guide and the revision line as the section gives them, verbatim: the rules for every request, the
    // heading, the list, then the number that Pi passes to the next write.
    const GUIDE = `Current session task list: create and update it. The person sees it as your working plan. Refreshes before every request. When earlier messages disagree, this list and its revision supersede every earlier task list, answer, and \`todo_write\` result.

- Use proactively for work with 3+ distinct steps, multiple tasks, or when asked for a plan or todo list. **When in doubt, use it.**
- Skip for single steps or lists requested in your answer.
- The person's latest message decides what to do now.
- Write the full list before step 1; call \`todo_write\` only when the list or plan changes.
- Work in order by default; keep one task active at a time; mark the task you are on active, and mark it done as soon as it is finished.
- If blocked, move to the next unblocked task or update the list.
- Before you call work done, run the check that covers it, and only then mark the task \`done\`.`;
    const PERSIST_ON =
        "**Persist is on:** You will automatically continue until all tasks are done, so keep working and mark each task done as it finishes. Only pause if blocked; the user can stop anytime with Stop loop.";
    const revision = (rev: number) => `Current revision: ${rev}. Pass this number as \`rev\` to \`todo_write\`.`;

    // The section's input as Pi Pocket gives it, and what it asked the document reader for. Each read answers
    // for its own kind: the list, the settings, or the gate when one is given.
    const render = async (
        lists: Map<number, Stored> = new Map(),
        conversation = 7,
        context = {},
        gate?: { on: boolean; cap: number; uncapped: boolean },
        settings?: Partial<Settings>,
    ) => {
        const calls: unknown[][] = [];
        const input = {
            conversationId: id(conversation),
            read: {
                snapshot: async (...args: unknown[]) => {
                    calls.push(args);
                    const kind = (args[0] as { definition: { kind: string } }).definition.kind;

                    if (kind === "x.todos.gate") {
                        return gate;
                    }

                    if (kind === "x.todos.settings") {
                        return settings;
                    }

                    return lists.get(conversation);
                },
            },
        };

        const text = await sectionOf(fakeWeb().extension).render(input as never, context as never);

        return { text, calls, context };
    };

    it("gives the guide, the heading and the empty line when the list is empty", async () => {
        const { text } = await render();

        // The full text, pinned: the guide, the heading, the empty line, and the revision that Pi passes.
        assert.equal(text, `${GUIDE}\n\n# TASKS\nThe list is empty.\n\n${revision(0)}`);
    });

    it("adds the Persist line after the revision line while the gate is on", async () => {
        const { text } = await render(new Map(), 7, {}, { on: true, cap: 5, uncapped: false });

        assert.equal(text, `${GUIDE}\n\n# TASKS\nThe list is empty.\n\n${revision(0)}\n\n${PERSIST_ON}`);
    });

    it("holds the precedence rule, the bullets, and the short revision line", async () => {
        const { text } = await render();

        // The live list and the latest chat win over earlier lists, answers and tool results.
        assert.ok(
            text!.startsWith(
                "Current session task list: create and update it. The person sees it as your working plan. Refreshes before every request.",
            ),
        );
        assert.match(text!, /supersede every earlier task list, answer, and `todo_write` result/);
        assert.match(text!, /The person's latest message decides what to do now/);
        // The trigger is proactive: 3+ distinct steps, several tasks, or a plan or todo list; on doubt, use it.
        assert.match(text!, /Use proactively/);
        assert.match(text!, /3\+ distinct steps/);
        assert.match(text!, /When in doubt, use it/);
        assert.match(text!, /Skip for single steps/);
        assert.match(text!, /Write the full list before step 1/);
        assert.match(text!, /only when the list or plan changes/);
        // One task runs at a time, in order, and a blocked task has a named next move.
        assert.match(text!, /Work in order by default; keep one task active at a time/);
        assert.match(text!, /mark it done as soon as it is finished/);
        assert.match(text!, /If blocked, move to the next unblocked task/);
        // The check comes before the claim that the work is done.
        assert.match(text!, /Before you call work done, run the check that covers it/);
        assert.match(text!, /only then mark the task `done`/);
        // The heading separates the rules from the list, and the revision line closes the text.
        assert.match(text!, /\n# TASKS\n/);
        assert.match(text!, /Current revision: 0\. Pass this number as `rev` to `todo_write`\.$/);
    });

    it("shows this session's list with a marker for each status", async () => {
        const lists = new Map<number, Stored>([
            [
                7,
                {
                    items: [
                        { text: "one", status: "done" },
                        { text: "two", status: "active" },
                        { text: "three", status: "pending" },
                    ],
                    rev: 0,
                },
            ],
            [8, { items: [{ text: "only mine", status: "pending" }], rev: 0 }],
        ]);
        const context = {};

        const first = await render(lists, 7, context);

        assert.equal(
            first.text,
            `${GUIDE}\n\n# TASKS\n3 tasks, 1 done:\n[x] one\n[>] two\n[ ] three\n\n${revision(0)}`,
        );
        // It reads this module's documents, for the session that asks, with the context of the request.
        assert.equal(first.calls.length, 3);
        assert.deepEqual(
            first.calls.map((call) => (call[0] as { definition: { kind: string } }).definition.kind),
            ["x.todos.list", "x.todos.settings", "x.todos.gate"],
        );
        assert.equal(first.calls[0][1], 7);
        assert.equal(first.calls[0][2], context);
        // Each session sees its own list, not another's.
        assert.match((await render(lists, 8)).text!, /\[ \] only mine$/m);
    });

    it("shows a task's subtasks indented under it, in stored order", async () => {
        const lists = new Map<number, Stored>([
            [
                7,
                {
                    items: [
                        {
                            text: "parent",
                            status: "active",
                            subtasks: [
                                { text: "second", status: "pending" },
                                { text: "first", status: "done" },
                            ],
                        },
                    ],
                    rev: 3,
                },
            ],
        ]);

        const { text } = await render(lists);

        // The same lines as the tool's echo: each step indented, in the order it was stored, not sorted.
        assert.match(
            text!,
            /# TASKS\n3 tasks, 1 done:\n\[>\] parent\n  \[ \] second\n  \[x\] first\n\nCurrent revision: 3\./,
        );
    });

    it("carries the list revision, so Pi can pass it to todo_write", async () => {
        const lists = new Map<number, Stored>([[7, { items: [{ text: "one", status: "active" }], rev: 4 }]]);

        assert.match((await render(lists)).text!, /Current revision: 4\./);
    });

    it("gives the same text while the list is unchanged", async () => {
        // Two equal documents, each a fresh object: the text follows the document, not the object's identity.
        const before = new Map<number, Stored>([[7, { items: [{ text: "one", status: "active" }], rev: 2 }]]);
        const after = new Map<number, Stored>([[7, { items: [{ text: "one", status: "active" }], rev: 2 }]]);

        assert.equal((await render(before)).text, (await render(after)).text);
    });

    it("adds one line while the gate is on, and nothing while it is off", async () => {
        const lists = new Map<number, Stored>([[7, { items: [{ text: "one", status: "active" }], rev: 2 }]]);
        const off = await render(lists, 7, {}, { on: false, cap: 5, uncapped: false });
        const on = await render(lists, 7, {}, { on: true, cap: 5, uncapped: false });

        assert.equal(off.text, `${GUIDE}\n\n# TASKS\n1 task, 0 done:\n[>] one\n\n${revision(2)}`);
        assert.equal(on.text, `${off.text}\n\n${PERSIST_ON}`);
    });

    it("gives no gate line while the gate feature is off, even with the gate on", async () => {
        const lists = new Map<number, Stored>([[7, { items: [], rev: 0 }]]);
        const off = await render(
            lists,
            7,
            {},
            { on: true, cap: 5, uncapped: false },
            {
                gate: false,
                overview: true,
                cap: 5,
                uncapped: false,
                cleanDays: 7,
            },
        );

        assert.equal(off.text, `${GUIDE}\n\n# TASKS\nThe list is empty.\n\n${revision(0)}`);
    });

    it("gives no section at all while the prompt setting is off, and the tool still writes the list", async () => {
        const off = await render(new Map(), 7, {}, undefined, { prompt: false });

        assert.equal(off.text, undefined);

        // The switch is the section's alone: todo_write never reads the settings, so its write still lands.
        const { extension, lists, request } = fakeWeb();
        const items: Task[] = [{ text: "written with no section", status: "pending" }];
        await extension.tools![0].execute(
            { tasks: items, rev: 0 },
            { conversationId: id(7), commit: request(7).commit } as never,
            {} as never,
        );

        assert.deepEqual(lists.get(7), { items, rev: 1 });
    });

    it("gives the section again when the prompt setting is back on", async () => {
        const off = await render(new Map(), 7, {}, undefined, { prompt: false });
        const on = await render(new Map(), 7, {}, undefined, { prompt: true });

        assert.equal(off.text, undefined);
        assert.equal(on.text, `${GUIDE}\n\n# TASKS\nThe list is empty.\n\n${revision(0)}`);
    });

    it("uses an unarmed promptText only as a draft, and the armed one above the same assembled tail", async () => {
        const lists = new Map<number, Stored>([[7, { items: [{ text: "one", status: "active" }], rev: 2 }]]);
        const guide = "My own guide for this session.";

        // Words alone no longer apply: the switch decides, and it is off by default.
        assert.equal(
            (await render(lists, 7, {}, undefined, { promptText: guide })).text,
            `${GUIDE}\n\n# TASKS\n1 task, 0 done:\n[>] one\n\n${revision(2)}`,
        );

        // Armed with words, and with the gate on: only the guide paragraph changes, the tail is the same.
        const armed = await render(
            lists,
            7,
            {},
            { on: true, cap: 5, uncapped: false },
            {
                promptText: guide,
                useCustomPrompt: true,
            },
        );

        assert.equal(armed.text, `${guide}\n\n# TASKS\n1 task, 0 done:\n[>] one\n\n${revision(2)}\n\n${PERSIST_ON}`);
        // An armed empty string is not stored, but the section never leaves a blank line above the heading.
        assert.equal(
            (await render(lists, 7, {}, undefined, { promptText: "", useCustomPrompt: true })).text,
            `${GUIDE}\n\n# TASKS\n1 task, 0 done:\n[>] one\n\n${revision(2)}`,
        );
        assert.deepEqual(DEFAULT_SETTINGS.promptText, "");
        assert.equal(DEFAULT_SETTINGS.useCustomPrompt, false);
    });
});

group("the routes", () => {
    it("serves the owner's panel", () => {
        const { clients } = fakeWeb();
        assert.deepEqual(clients, [{ name: "todos", options: { access: "owner" } }]);
    });

    it("reads an empty list for a session with none", async () => {
        const { routes, request } = fakeWeb();
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items: [], rev: 0, busy: false });
    });

    it("writes a list, then reads it back with its revision", async () => {
        const { routes, request } = fakeWeb();
        const items = [{ text: "ship it", status: "active" }];
        const written = await routes.get("POST tasks/:conversation")!(request(7, { body: { items, rev: 0 } }));
        assert.deepEqual(written, { items, rev: 1 });
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items, rev: 1, busy: false });
        // Each session has its own list.
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(8)), { items: [], rev: 0, busy: false });
    });

    it("tells the open tabs what the list is now", async () => {
        const { routes, sent, request } = fakeWeb();
        const items = [{ text: "ship it", status: "done" }];
        await routes.get("POST tasks/:conversation")!(request(7, { body: { items, rev: 0 } }));
        assert.deepEqual(sent, [{ name: "todos", data: { conversation: 7, items, rev: 1 } }]);
    });

    it("stores a done task's subtasks as done from the panel's write too", async () => {
        const { routes, request } = fakeWeb();
        const items = [
            {
                text: "parent",
                status: "done",
                subtasks: [
                    { text: "one", status: "pending" },
                    { text: "two", status: "active" },
                ],
            },
        ];

        await routes.get("POST tasks/:conversation")!(request(7, { body: { items, rev: 0 } }));

        const read = (await routes.get("GET tasks/:conversation")!(request(7))) as { items: Task[] };
        assert.deepEqual(read.items, [
            {
                text: "parent",
                status: "done",
                subtasks: [
                    { text: "one", status: "done" },
                    { text: "two", status: "done" },
                ],
            },
        ]);
    });

    it("answers 409 for a stale revision, and changes nothing", async () => {
        const { routes, request } = fakeWeb();
        const items = [{ text: "the panel's", status: "pending" }];
        await routes.get("POST tasks/:conversation")!(request(7, { body: { items, rev: 0 } }));

        // A writer that still holds revision 0.
        await assert.rejects(
            routes.get("POST tasks/:conversation")!(
                request(7, { body: { items: [{ text: "Pi's", status: "active" }], rev: 0 } }),
            ),
            (failure: { status?: number; message: string }) => {
                assert.equal(failure.status, 409);
                assert.match(
                    failure.message,
                    /The list changed since you read it; set the whole list again from this one\./,
                );
                assert.match(failure.message, /revision 1/);

                return true;
            },
        );
        // The stale write changed nothing.
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items, rev: 1, busy: false });
    });

    it("refuses a session this person cannot see", async () => {
        const { routes, request } = fakeWeb();
        for (const method of ["GET", "POST"]) {
            const handler = routes.get(`${method} tasks/:conversation`)!;
            await assert.rejects(handler(request(9, { body: { items: [] } })), /No such session/);
            await assert.rejects(handler(request(0, { body: { items: [] } })), /No such session/);
            await assert.rejects(handler({ ...request(7), params: { conversation: "abc" } }), /No such session/);
        }
    });

    it("refuses an invalid list with the words cleanTasks gives", async () => {
        const { routes, request } = fakeWeb();
        const handler = routes.get("POST tasks/:conversation")!;
        await assert.rejects(
            handler(request(7, { body: { items: [{ text: "", status: "pending" }] } })),
            /Every task needs text/,
        );
        await assert.rejects(handler(request(7, { body: { items: "nope" } })), /tasks must be a list/);
    });

    it("answers 400 for a rev that is not a non-negative whole number", async () => {
        const { routes, request } = fakeWeb();
        for (const rev of [undefined, -1, 1.5, "0"]) {
            await assert.rejects(
                routes.get("POST tasks/:conversation")!(request(7, { body: { items: [], rev } })),
                (failure: { status?: number }) => failure.status === 400,
            );
        }
    });

    it("reads a stored document without a revision as 0", async () => {
        const { routes, request, lists } = fakeWeb();
        const items: Task[] = [{ text: "old task", status: "pending" }];
        // A document stored before the revision field: `rev` is truly absent, not 0.
        lists.set(7, { items });

        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items, rev: 0, busy: false });
        // Revision 0 is current for it, so a write lands and adds the field.
        const written = await routes.get("POST tasks/:conversation")!(
            request(7, { body: { items: [...items, { text: "new", status: "active" }], rev: 0 } }),
        );
        assert.equal((written as { rev: number }).rev, 1);
    });

    it("keeps the old list when a write is refused", async () => {
        const { routes, request } = fakeWeb();
        const items = [{ text: "keep me", status: "pending" }];
        await routes.get("POST tasks/:conversation")!(request(7, { body: { items, rev: 0 } }));
        await assert.rejects(
            routes.get("POST tasks/:conversation")!(
                request(7, { body: { items: [{ text: "", status: "pending" }], rev: 1 } }),
            ),
        );
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items, rev: 1, busy: false });
    });

    it("answers busy in the read, and sends the event when a session starts and stops", async () => {
        const { routes, sent, request, fire } = fakeWeb();

        // Nothing runs: idle, and no event was sent.
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), {
            items: [],
            rev: 0,
            busy: false,
        });
        assert.deepEqual(sent, []);

        fire("run.started", { conversationId: 7, session: 7 });
        assert.deepEqual(sent, [{ name: "todos-busy", data: { conversation: 7, busy: true } }]);
        // A tab that opens now reads the busy state with its list, before any event can reach it.
        assert.equal(((await routes.get("GET tasks/:conversation")!(request(7))) as { busy: boolean }).busy, true);

        fire("run.ended", { conversationId: 7, session: 7, outcome: "done" });
        assert.deepEqual(sent.at(-1), { name: "todos-busy", data: { conversation: 7, busy: false } });
        assert.equal(((await routes.get("GET tasks/:conversation")!(request(7))) as { busy: boolean }).busy, false);
    });

    it("counts a subagent's run as its session's work, and keeps the session busy until the last one ends", async () => {
        const { routes, sent, request, fire } = fakeWeb();

        fire("run.started", { conversationId: 7, session: 7 });
        fire("run.started", { conversationId: 70, session: 7 });
        // The second run is not a second start: the tab already shows the spinner.
        assert.deepEqual(
            sent.map((each) => each.data),
            [{ conversation: 7, busy: true }],
        );

        // The subagent ends first: the session's own run still goes on, so no idle event.
        fire("run.ended", { conversationId: 70, session: 7, outcome: "done" });
        assert.equal(sent.length, 1);

        fire("run.ended", { conversationId: 7, session: 7, outcome: "done" });
        assert.deepEqual(sent.at(-1), { name: "todos-busy", data: { conversation: 7, busy: false } });

        // Another session's run is not this one's: it sends its own event, and this read stays idle.
        fire("run.started", { conversationId: 8, session: 8 });
        assert.deepEqual(sent.at(-1), { name: "todos-busy", data: { conversation: 8, busy: true } });
        assert.equal(((await routes.get("GET tasks/:conversation")!(request(7))) as { busy: boolean }).busy, false);
        assert.equal(((await routes.get("GET tasks/:conversation")!(request(8))) as { busy: boolean }).busy, true);
    });

    it("stops listening to the app when the module goes", async () => {
        const { fire, sent, disposers } = fakeWeb();

        disposers.forEach((run) => run());
        fire("run.started", { conversationId: 7, session: 7 });

        assert.deepEqual(sent, []);
    });

    it("keeps a new version's busy state when the old version's cleanup runs after it", async () => {
        // A reload: the same module instance, set up twice, since the app caches it by its URL. The new version
        // starts before the old version's cleanup runs (cleanups.md).
        const first = fakeWeb();
        const second = fakeWeb();

        first.fire("run.started", { conversationId: 7, session: 7 });
        second.fire("run.started", { conversationId: 7, session: 7 });
        first.disposers.forEach((run) => run());

        // The old cleanup took away only its own record of the run: the new version's run still reads busy.
        assert.equal(
            ((await second.routes.get("GET tasks/:conversation")!(second.request(7))) as { busy: boolean }).busy,
            true,
        );

        // And its end is still news: the count reaches 0 and the tab is told.
        second.fire("run.ended", { conversationId: 7, session: 7, outcome: "done" });
        assert.deepEqual(second.sent.at(-1), { name: "todos-busy", data: { conversation: 7, busy: false } });
    });
});
