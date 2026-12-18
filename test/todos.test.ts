// The extension's own logic, without a browser: the list cleaning and its words, the tool's description of a list,
// and the two routes over a fake web host that keeps each session's list in memory.
import assert from "node:assert/strict";
import { describe as group, it } from "node:test";

import createTodos, { cleanTasks, describe } from "../todos.ts";
import type { Task } from "../todos.ts";

// The routes take a ConversationId, which is a branded number at run time: a plain number stands in for it.
const id = (value: number) => value as never;

type Route = (request: unknown) => Promise<unknown>;

// A web host as the extension uses it: it records the client, the routes and the events, and stores one list for
// each session. The real snapshot and commit read the app's documents; here a Map does the same job.
function fakeWeb() {
    const lists = new Map<number, Task[]>();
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
        snapshot: async () => ({ items: lists.get(conversation) ?? [] }),
        commit: async (run: (tx: unknown) => Promise<void>) => {
            await run({
                doc: async () => {
                    // The code sets `.items` on the object the doc resolves to, so the Map holds that object.
                    let entry = lists.get(conversation);
                    if (!entry) {
                        entry = [];
                        lists.set(conversation, entry);
                    }
                    return { get items() { return entry; }, set items(value: Task[]) { entry = value; lists.set(conversation, value); } };
                },
            });
        },
        ...extra,
    });

    const extension = createTodos({}, web as never);

    return { lists, routes, sent, clients, request, extension };
}

group("cleanTasks", () => {
    it("keeps text and status, and drops other keys", () => {
        assert.deepEqual(
            cleanTasks([{ text: "write the test", status: "active", extra: true }]),
            [{ text: "write the test", status: "active" }],
        );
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

    it("saves the list and returns it", async () => {
        const { extension, lists, sent, request } = fakeWeb();
        const items: Task[] = [{ text: "ship it", status: "active" }];
        const result = await toolOf(extension).execute(
            { tasks: items },
            { conversationId: id(7), commit: request(7).commit } as never,
            {} as never,
        );

        assert.deepEqual((result as { details: unknown }).details, { items });
        assert.deepEqual(lists.get(7), items);
        assert.deepEqual(sent, [{ name: "todos", data: { conversation: 7, items } }]);
    });
});

group("the todos section", () => {
    const sectionOf = (extension: ReturnType<typeof fakeWeb>["extension"]) =>
        extension.sections!.find((each) => each.key === "todos")!;

    // The section's input as Pi Pocket gives it, and what it asked the document reader for.
    const render = async (lists: Map<number, Task[]> = new Map(), conversation = 7, context = {}) => {
        const calls: unknown[][] = [];
        const input = {
            conversationId: id(conversation),
            read: {
                snapshot: async (...args: unknown[]) => {
                    calls.push(args);
                    return { items: lists.get(conversation) ?? [] };
                },
            },
        };

        const text = await sectionOf(fakeWeb().extension).render(input as never, context as never);

        return { text, calls, context };
    };

    it("gives the guide line only when the list is empty", async () => {
        const { text } = await render();

        // The full text, pinned: the guide, and no marker lines.
        assert.equal(
            text,
            "When the work has 3 steps or more, or when the person asks for a plan, plan with todo_write: write the whole list before the first step, and revise it when the plan changes. Set the whole list each time. Work the list in order, mark the task you are on active, and mark it done as soon as it is finished. Test before any fence. Do not use it for a single step, or for a list that the person asked you to write in your answer.",
        );
    });

    it("shows this session's list with a marker for each status", async () => {
        const lists = new Map<number, Task[]>([
            [
                7,
                [
                    { text: "one", status: "done" },
                    { text: "two", status: "active" },
                    { text: "three", status: "pending" },
                ],
            ],
            [8, [{ text: "only mine", status: "pending" }]],
        ]);
        const context = {};

        const first = await render(lists, 7, context);

        assert.equal(
            first.text,
            "When the work has 3 steps or more, or when the person asks for a plan, plan with todo_write: write the whole list before the first step, and revise it when the plan changes. Set the whole list each time. Work the list in order, mark the task you are on active, and mark it done as soon as it is finished. Test before any fence. Do not use it for a single step, or for a list that the person asked you to write in your answer.\n\n3 tasks, 1 done:\n[x] one\n[>] two\n[ ] three",
        );
        // It reads this module's document, for the session that asks, with the context of the request.
        assert.equal(first.calls.length, 1);
        assert.equal((first.calls[0][0] as { definition: { kind: string } }).definition.kind, "x.todos.list");
        assert.equal(first.calls[0][1], 7);
        assert.equal(first.calls[0][2], context);
        // Each session sees its own list, not another's.
        assert.match((await render(lists, 8)).text!, /\[ \] only mine$/);
    });

    it("gives the same text while the list is unchanged", async () => {
        // Two equal lists, each a fresh object: the text follows the list, not the object's identity.
        const before = new Map<number, Task[]>([[7, [{ text: "one", status: "active" }]]]);
        const after = new Map<number, Task[]>([[7, [{ text: "one", status: "active" }]]]);

        assert.equal((await render(before)).text, (await render(after)).text);
    });
});

group("the routes", () => {
    it("serves the owner's panel", () => {
        const { clients } = fakeWeb();
        assert.deepEqual(clients, [{ name: "todos", options: { access: "owner" } }]);
    });

    it("reads an empty list for a session with none", async () => {
        const { routes, request } = fakeWeb();
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items: [] });
    });

    it("writes a list, then reads it back", async () => {
        const { routes, request } = fakeWeb();
        const items = [{ text: "ship it", status: "active" }];
        const written = await routes.get("POST tasks/:conversation")!(request(7, { body: { items } }));
        assert.deepEqual(written, { items });
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items });
        // Each session has its own list.
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(8)), { items: [] });
    });

    it("tells the open tabs what the list is now", async () => {
        const { routes, sent, request } = fakeWeb();
        const items = [{ text: "ship it", status: "done" }];
        await routes.get("POST tasks/:conversation")!(request(7, { body: { items } }));
        assert.deepEqual(sent, [{ name: "todos", data: { conversation: 7, items } }]);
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
        await assert.rejects(handler(request(7, { body: { items: [{ text: "", status: "pending" }] } })), /Every task needs text/);
        await assert.rejects(handler(request(7, { body: { items: "nope" } })), /tasks must be a list/);
    });

    it("keeps the old list when a write is refused", async () => {
        const { routes, request } = fakeWeb();
        const items = [{ text: "keep me", status: "pending" }];
        await routes.get("POST tasks/:conversation")!(request(7, { body: { items } }));
        await assert.rejects(routes.get("POST tasks/:conversation")!(request(7, { body: { items: [{ text: "", status: "pending" }] } })));
        assert.deepEqual(await routes.get("GET tasks/:conversation")!(request(7)), { items });
    });
});
