// The extension's own logic, without a browser: the list cleaning and its words, the tool's description of a list,
// and the two routes over a fake web host that keeps each session's list in memory.
import assert from "node:assert/strict";
import { describe as group, it } from "node:test";

import createTodos from "../todos.ts";
import { cleanTasks, describe } from "../todos/core.ts";
import type { Task } from "../todos/core.ts";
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

    const extension = createTodos({ heldBack: () => undefined } as never, web as never);

    return { lists, routes, sent, clients, request, extension };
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

    it("refuses text longer than 200 characters", () => {
        assert.throws(() => cleanTasks([{ text: "x".repeat(201), status: "done" }]), /200 characters at most/);
        assert.equal(cleanTasks([{ text: "x".repeat(200), status: "done" }])[0].text.length, 200);
    });

    it("refuses a status that is not pending, active, or done", () => {
        assert.throws(() => cleanTasks([{ text: "a", status: "doing" }]), /pending, active, or done/);
        assert.throws(() => cleanTasks([{ text: "a" }]), /pending, active, or done/);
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
});

group("the todo_write tool", () => {
    const toolOf = (extension: ReturnType<typeof fakeWeb>["extension"]) =>
        extension.tools!.find((each) => each.name === "todo_write")!;

    it("does not say it only reads: it writes the session's list", () => {
        // Plan mode runs every tool that carries `readOnlyHint`, so a writing tool must not carry it.
        const tool = toolOf(fakeWeb().extension) as { annotations?: { readOnlyHint?: boolean } };
        assert.notEqual(tool.annotations?.readOnlyHint, true);
    });

    it("says its description sets the whole list", () => {
        assert.match(toolOf(fakeWeb().extension).description, /whole list/);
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
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items: edited, rev: 1 });
        // The tool result holds the live list and its revision, and the words that tell Pi what to do.
        assert.deepEqual(result.details, { items: edited, rev: 1 });
        const text = (result.output ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
        assert.match(text, /The list changed since you read it; set the whole list again from this one\./);
        assert.match(text, /from the panel/);
        assert.match(text, /List revision: 1\./);
    });
});

group("the todos section", () => {
    const sectionOf = (extension: ReturnType<typeof fakeWeb>["extension"]) =>
        extension.sections!.find((each) => each.key === "todos")!;

    // The guide and the revision line as the section gives them, verbatim: the rule for every request, then the
    // list, then the number that Pi passes to the next write.
    const GUIDE =
        "Current session task list. This section refreshes before every request. When earlier messages disagree, this list and its revision supersede every earlier task list, answer, and `todo_write` result. Use the list as the plan for multi-step work; the person's latest message decides what to do now. Use `todo_write` proactively when work has 3 or more distinct steps, when the person gives several tasks, or when they ask for a plan or todo list. When in doubt, use it. Write the whole list before the first step, and revise it when the plan changes. Call todo_write only when the list changes. Work the list in order, mark the task you are on active, and mark it done as soon as it is finished. Test before any fence. Do not use it for a single step, or for a list that the person asked you to write in your answer.";
    const revision = (rev: number) => `Current revision: ${rev}. Pass this number as \`rev\` to \`todo_write\`.`;

    // The section's input as Pi Pocket gives it, and what it asked the document reader for. Each read answers
    // for its own kind: the list, the settings, or the gate when one is given.
    const render = async (
        lists: Map<number, Stored> = new Map(),
        conversation = 7,
        context = {},
        gate?: { on: boolean; cap: number; uncapped: boolean },
        settings?: { gate: boolean; overview: boolean; cap: number; uncapped: boolean },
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

    it("gives the guide line and the revision when the list is empty", async () => {
        const { text } = await render();

        // The full text, pinned: the guide, no marker lines, and the revision that Pi passes.
        assert.equal(text, `${GUIDE}\n\n${revision(0)}`);
    });

    it("holds the precedence rule, the 3+ steps rule, and the short revision line", async () => {
        const { text } = await render();

        // The live list and the latest chat win over earlier lists, answers and tool results.
        assert.ok(text!.startsWith("Current session task list. This section refreshes before every request."));
        assert.match(text!, /supersede every earlier task list, answer, and `todo_write` result/);
        assert.match(text!, /the person's latest message decides what to do now/);
        // The trigger is proactive: 3+ distinct steps, several tasks, or a plan or todo list; on doubt, use it.
        assert.match(text!, /proactively/);
        assert.match(text!, /3 or more distinct steps/);
        assert.match(text!, /When in doubt, use it/);
        assert.match(text!, /Write the whole list/);
        assert.match(text!, /revise it when the plan changes/);
        assert.match(text!, /only when the list changes/);
        // The trigger to execute stays: the list is worked in order, and a test comes before any fence.
        assert.match(text!, /Work the list in order, mark the task you are on active/);
        assert.match(text!, /mark it done as soon as it is finished/);
        assert.match(text!, /Test before any fence\./);
        // The short revision line closes the text.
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

        assert.equal(first.text, `${GUIDE}\n\n3 tasks, 1 done:\n[x] one\n[>] two\n[ ] three\n\n${revision(0)}`);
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

        assert.equal(off.text, `${GUIDE}\n\n1 task, 0 done:\n[>] one\n\n${revision(2)}`);
        assert.equal(
            on.text,
            `${off.text}\n\nWork until done is on: after your answer you are sent on while tasks remain, so mark each finished task done. A person can stop it with Stop loop.`,
        );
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
            },
        );

        assert.equal(off.text, `${GUIDE}\n\n${revision(0)}`);
    });
});

group("the routes", () => {
    it("serves the owner's panel", () => {
        const { clients } = fakeWeb();
        assert.deepEqual(clients, [{ name: "todos", options: { access: "owner" } }]);
    });

    it("reads an empty list for a session with none", async () => {
        const { routes, request } = fakeWeb();
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items: [], rev: 0 });
    });

    it("writes a list, then reads it back with its revision", async () => {
        const { routes, request } = fakeWeb();
        const items = [{ text: "ship it", status: "active" }];
        const written = await routes.get("POST tasks/:conversation")!(request(7, { body: { items, rev: 0 } }));
        assert.deepEqual(written, { items, rev: 1 });
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items, rev: 1 });
        // Each session has its own list.
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(8)), { items: [], rev: 0 });
    });

    it("tells the open tabs what the list is now", async () => {
        const { routes, sent, request } = fakeWeb();
        const items = [{ text: "ship it", status: "done" }];
        await routes.get("POST tasks/:conversation")!(request(7, { body: { items, rev: 0 } }));
        assert.deepEqual(sent, [{ name: "todos", data: { conversation: 7, items, rev: 1 } }]);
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
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items, rev: 1 });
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

        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items, rev: 0 });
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
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items, rev: 1 });
    });
});
