// The cross-session overview, without a browser: the row state, the badge and the sort on their own, then the
// route over a fake web host that keeps each session's list and gate in memory and answers a session list.
import assert from "node:assert/strict";
import { describe as group, it } from "node:test";

import createTodos from "../todos.ts";
import type { Task } from "../todos/core.ts";
import { filterRows, overviewBadge, progressOf, rowState, sortRows } from "../todos/overview.ts";
import type { OverviewRow } from "../todos/overview.ts";

type Route = (request: unknown) => Promise<unknown>;

// One session's stored list, as the fake document keeps it.
type Stored = { items: Task[]; rev?: number };

type Gate = { on: boolean; cap: number; uncapped: boolean };

// A session as the route's `request.sessions()` gives it.
type Session = { id: number; title: string; cwd: string; archived: boolean; updatedAt: number };

const session = (id: number, updatedAt: number, archived = false): Session => ({
    id,
    title: `session ${id}`,
    cwd: "C:/dev/pi-pocket-todos",
    archived,
    updatedAt,
});

// A web host as the extension uses it: it records the routes, and stores one list and one gate for each session.
// The request's session list is the only source of ids, as in the app.
function fakeWeb(options: { sessions?: Session[]; lists?: Map<number, Stored>; gates?: Map<number, Gate> } = {}) {
    const sessions = options.sessions ?? [session(7, 300), session(8, 200)];
    const lists = options.lists ?? new Map<number, Stored>();
    const gates = options.gates ?? new Map<number, Gate>();
    const routes = new Map<string, Route>();

    const web = {
        client() {},
        route(method: string, path: string, handler: Route) {
            routes.set(`${method} ${path}`, handler);
        },
        send() {},
        error(status: number, message: string) {
            return Object.assign(new Error(message), { status });
        },
    };

    const request = (extra: Record<string, unknown> = {}) => ({
        sessions: () => sessions,
        context: {},
        // Each read answers for its own kind: the list, or the gate.
        snapshot: async (token: { definition: { kind: string } }, conversation: number) =>
            token.definition.kind === "x.todos.list" ? lists.get(conversation) : gates.get(conversation),
        // The list route's commit: the fake documents are the map's entries, made on the first write as the real
        // initial is.
        commit: async (run: (tx: unknown) => Promise<unknown>) =>
            run({
                doc: async (token: { definition: { kind: string; initial: () => Stored } }, conversation: number) => {
                    if (!lists.has(conversation)) {
                        lists.set(conversation, token.definition.initial());
                    }

                    return lists.get(conversation);
                },
            }),
        ...extra,
    });

    createTodos({ heldBack: () => undefined } as never, web as never);

    const overview = (extra: Record<string, unknown> = {}) =>
        routes.get("GET overview")!(request(extra)) as Promise<{ rows: OverviewRow[]; badge: string | number }>;

    return { sessions, lists, gates, routes, request, overview };
}

const ON: Gate = { on: true, cap: 5, uncapped: false };
const UNCAP: Gate = { on: true, cap: 5, uncapped: true };

group("rowState", () => {
    it("is clipboard-check when every task is done", () => {
        assert.equal(
            rowState([
                { text: "one", status: "done" },
                { text: "two", status: "done" },
            ]),
            "clipboard-check",
        );
    });

    it("is clipboard-clock when a task is active", () => {
        assert.equal(
            rowState([
                { text: "one", status: "done" },
                { text: "two", status: "active" },
            ]),
            "clipboard-clock",
        );
    });

    it("is clipboard when tasks wait and none is active", () => {
        assert.equal(
            rowState([
                { text: "one", status: "pending" },
                { text: "two", status: "pending" },
            ]),
            "clipboard",
        );
    });

    it("is never clipboard-check for an empty list", () => {
        assert.equal(rowState([]), "clipboard");
    });

    it("reads a subtask as a task: a pending step under a done task is not finished", () => {
        assert.equal(
            rowState([{ text: "parent", status: "done", subtasks: [{ text: "step", status: "pending" }] }]),
            "clipboard",
        );
        // The active step is the news, wherever it sits.
        assert.equal(
            rowState([{ text: "parent", status: "done", subtasks: [{ text: "step", status: "active" }] }]),
            "clipboard-clock",
        );
        assert.equal(
            rowState([{ text: "parent", status: "done", subtasks: [{ text: "step", status: "done" }] }]),
            "clipboard-check",
        );
    });
});

group("overviewBadge", () => {
    const row = (over: Partial<OverviewRow>): OverviewRow => ({
        session: 1,
        title: "one",
        tasks: [{ text: "a", status: "pending" }],
        unfinished: 1,
        uncapped: false,
        updatedAt: 0,
        state: "clipboard",
        rev: 0,
        ...over,
    });

    it("is 0 with no rows: the rail hides a 0 badge", () => {
        assert.equal(overviewBadge([]), 0);
    });

    it("is ∞ when any listed run is uncapped", () => {
        assert.equal(overviewBadge([row({}), row({ uncapped: true })]), "∞");
    });

    it("counts the sessions with unfinished tasks, not the tasks", () => {
        assert.equal(overviewBadge([row({ unfinished: 3 }), row({ unfinished: 0 }), row({ unfinished: 1 })]), 2);
    });
});

group("sortRows", () => {
    const row = (session: number, uncapped: boolean, updatedAt: number): OverviewRow => ({
        session,
        title: `session ${session}`,
        tasks: [{ text: "a", status: "pending" }],
        unfinished: 1,
        uncapped,
        updatedAt,
        state: "clipboard",
        rev: 0,
    });

    it("puts uncapped runs first", () => {
        assert.deepEqual(
            sortRows([row(1, false, 900), row(2, true, 100)]).map((each) => each.session),
            [2, 1],
        );
    });

    it("then orders by the session's activity, newest first", () => {
        assert.deepEqual(
            sortRows([row(1, false, 100), row(2, false, 300), row(3, false, 200)]).map((each) => each.session),
            [2, 3, 1],
        );
    });

    it("breaks a tie by session id, so the answer has 1 order", () => {
        assert.deepEqual(
            sortRows([row(7, false, 100), row(9, false, 100)]).map((each) => each.session),
            [9, 7],
        );
    });

    it("does not change the rows it is given", () => {
        const rows = [row(1, false, 100), row(2, true, 50)];
        sortRows(rows);
        assert.deepEqual(
            rows.map((each) => each.session),
            [1, 2],
        );
    });

    it("Oldest reverses the activity order", () => {
        assert.deepEqual(
            sortRows([row(1, false, 100), row(2, false, 300), row(3, false, 200)], "oldest").map(
                (each) => each.session,
            ),
            [1, 3, 2],
        );
    });

    it("still puts an uncapped run first under Oldest", () => {
        assert.deepEqual(
            sortRows([row(1, false, 100), row(2, true, 900), row(3, false, 300)], "oldest").map((each) => each.session),
            [2, 1, 3],
        );
    });

    it("ends a tie by session id under Oldest too, so the answer has 1 order", () => {
        assert.deepEqual(
            sortRows([row(7, false, 100), row(9, false, 100)], "oldest").map((each) => each.session),
            [9, 7],
        );
    });
});

group("progressOf", () => {
    const tasks = (...statuses: Task["status"][]): Task[] =>
        statuses.map((status, index) => ({ text: `task ${index}`, status }));

    it("counts the done tasks and the total", () => {
        assert.deepEqual(progressOf(tasks("done", "active", "pending", "done")), {
            done: 2,
            total: 4,
            percent: 50,
        });
    });

    it("rounds the percent to the nearest whole number", () => {
        assert.equal(progressOf(tasks("done", "pending", "pending")).percent, 33);
        assert.equal(progressOf(tasks("done", "done", "pending")).percent, 67);
    });

    it("is 100% when every task is done", () => {
        assert.equal(progressOf(tasks("done", "done")).percent, 100);
    });

    it("is 0% for an empty list, never a division by zero", () => {
        assert.deepEqual(progressOf([]), { done: 0, total: 0, percent: 0 });
    });

    it("counts subtasks as task lines", () => {
        assert.deepEqual(
            progressOf([
                {
                    text: "parent",
                    status: "done",
                    subtasks: [
                        { text: "one", status: "pending" },
                        { text: "two", status: "done" },
                    ],
                },
                { text: "task", status: "pending" },
            ]),
            { done: 2, total: 4, percent: 50 },
        );
    });
});

group("filterRows", () => {
    const row = (session: number, unfinished: number, uncapped = false): OverviewRow => ({
        session,
        title: `session ${session}`,
        tasks: [{ text: "a", status: unfinished === 0 ? "done" : "pending" }],
        unfinished,
        uncapped,
        updatedAt: 0,
        state: "clipboard",
        rev: 0,
    });

    it("keeps every row for All", () => {
        assert.deepEqual(
            filterRows([row(1, 0), row(2, 3)], "all").map((each) => each.session),
            [1, 2],
        );
    });

    it("keeps only the sessions still holding work for Unfinished", () => {
        assert.deepEqual(
            filterRows([row(1, 0), row(2, 3)], "unfinished").map((each) => each.session),
            [2],
        );
    });

    it("keeps only the finished sessions for Done", () => {
        assert.deepEqual(
            filterRows([row(1, 0), row(2, 3)], "done").map((each) => each.session),
            [1],
        );
    });

    it("keeps an uncapped run under every filter, so it is never forgotten", () => {
        const rows = [row(1, 0), row(2, 3), row(3, 3, true)];

        for (const filter of ["all", "unfinished", "done"] as const) {
            assert.ok(
                filterRows(rows, filter).some((each) => each.session === 3),
                `uncapped missing under ${filter}`,
            );
        }
    });
});
group("the overview route", () => {
    it("lists the visible sessions that have a task list, and no other", async () => {
        const lists = new Map<number, Stored>([
            [7, { items: [{ text: "seven's", status: "pending" }], rev: 0 }],
            [8, { items: [], rev: 0 }],
            [9, { items: [{ text: "not visible", status: "pending" }], rev: 0 }],
            [10, { items: [{ text: "archived", status: "pending" }], rev: 0 }],
        ]);
        // 9 is not in the session list, and 10 is archived.
        const { overview } = fakeWeb({
            sessions: [session(7, 300), session(8, 200), session(10, 100, true)],
            lists,
        });

        const { rows } = await overview();

        assert.deepEqual(
            rows.map((row) => row.session),
            [7],
        );
    });

    it("takes no session id from the request body", async () => {
        const lists = new Map<number, Stored>([[9, { items: [{ text: "hidden", status: "pending" }], rev: 0 }]]);
        const { overview } = fakeWeb({ lists });

        const { rows } = await overview({ body: { session: 9, conversation: 9 } });

        assert.deepEqual(rows, []);
    });

    it("gives each row its session, title, tasks, unfinished count, uncapped flag, time, state, and revision", async () => {
        const tasks: Task[] = [
            { text: "done", status: "done" },
            { text: "now", status: "active" },
            { text: "later", status: "pending" },
        ];
        const { overview } = fakeWeb({
            sessions: [session(7, 1234)],
            lists: new Map([[7, { items: tasks, rev: 4 }]]),
            gates: new Map([[7, UNCAP]]),
        });

        const { rows } = await overview();

        assert.deepEqual(rows, [
            {
                session: 7,
                title: "session 7",
                tasks,
                unfinished: 2,
                uncapped: true,
                updatedAt: 1234,
                state: "clipboard-clock",
                rev: 4,
            },
        ]);
    });

    it("counts a subtask in the row's unfinished count and its state", async () => {
        const tasks: Task[] = [{ text: "parent", status: "done", subtasks: [{ text: "step", status: "pending" }] }];
        const { overview } = fakeWeb({
            sessions: [session(7, 0)],
            lists: new Map([[7, { items: tasks, rev: 0 }]]),
        });

        const { rows } = await overview();

        // The parent is done, but its step is not: the row is not finished, and its icon says so.
        assert.equal(rows[0].unfinished, 1);
        assert.equal(rows[0].state, "clipboard");
    });

    it("reads a missing revision as 0, as the list route does", async () => {
        const { overview } = fakeWeb({
            sessions: [session(7, 0)],
            lists: new Map([[7, { items: [{ text: "a", status: "pending" }] }]]),
        });

        assert.equal((await overview()).rows[0].rev, 0);
    });

    it("accepts the empty list at the row's revision, and the row leaves the overview", async () => {
        const lists = new Map<number, Stored>([[7, { items: [{ text: "a", status: "done" }], rev: 2 }]]);
        const { routes, request, overview } = fakeWeb({ sessions: [session(7, 0)], lists });

        const answer = await routes.get("POST tasks/:conversation")!(
            request({ params: { conversation: "7" }, body: { items: [], rev: 2 } }),
        );

        assert.deepEqual(answer, { items: [], rev: 3 });
        assert.deepEqual((await overview()).rows, []);
    });

    it("refuses a stale revision, and the row keeps its list", async () => {
        const lists = new Map<number, Stored>([[7, { items: [{ text: "a", status: "done" }], rev: 2 }]]);
        const { routes, request, overview } = fakeWeb({ sessions: [session(7, 0)], lists });

        await assert.rejects(
            routes.get("POST tasks/:conversation")!(
                request({ params: { conversation: "7" }, body: { items: [], rev: 1 } }),
            ),
            (failure: Error & { status?: number }) => failure.status === 409 && /revision 2/.test(failure.message),
        );
        assert.equal(lists.get(7)!.rev, 2);
        assert.deepEqual(
            (await overview()).rows.map((row) => row.session),
            [7],
        );
    });

    it("keeps the gate's uncapped flag only while the gate is on", async () => {
        const lists = new Map<number, Stored>([[7, { items: [{ text: "a", status: "pending" }], rev: 0 }]]);
        const off = fakeWeb({ sessions: [session(7, 0)], lists, gates: new Map([[7, { ...UNCAP, on: false }]]) });

        assert.equal((await off.overview()).rows[0].uncapped, false);

        const on = fakeWeb({ sessions: [session(7, 0)], lists, gates: new Map([[7, ON]]) });

        assert.equal((await on.overview()).rows[0].uncapped, false);
    });

    it("puts uncapped runs first, then the newest session", async () => {
        const lists = new Map<number, Stored>(
            [7, 8, 9].map((each) => [each, { items: [{ text: "a", status: "pending" }], rev: 0 }]),
        );
        const { overview } = fakeWeb({
            sessions: [session(7, 100), session(8, 300), session(9, 200)],
            lists,
            gates: new Map([[7, UNCAP]]),
        });

        const { rows } = await overview();

        assert.deepEqual(
            rows.map((row) => row.session),
            [7, 8, 9],
        );
    });

    it("shows ∞ on the badge when any listed run is uncapped", async () => {
        const lists = new Map<number, Stored>([[7, { items: [{ text: "a", status: "done" }], rev: 0 }]]);
        const { overview } = fakeWeb({ sessions: [session(7, 0)], lists, gates: new Map([[7, UNCAP]]) });

        assert.equal((await overview()).badge, "∞");
    });

    it("otherwise shows the number of sessions with unfinished tasks", async () => {
        const lists = new Map<number, Stored>([
            [
                7,
                {
                    items: [
                        { text: "a", status: "done" },
                        { text: "b", status: "pending" },
                    ],
                    rev: 0,
                },
            ],
            [8, { items: [{ text: "c", status: "done" }], rev: 0 }],
            [9, { items: [{ text: "d", status: "active" }], rev: 0 }],
        ]);
        const { overview } = fakeWeb({ sessions: [session(7, 0), session(8, 0), session(9, 0)], lists });

        assert.equal((await overview()).badge, 2);
    });

    it("registers one route with no path part, so no session id can come from the address", async () => {
        const { routes, request } = fakeWeb();

        assert.ok(routes.has("GET overview"));
        assert.deepEqual(await routes.get("GET overview")!(request()), { rows: [], badge: 0 });
    });

    it("needs no session id: an empty session list gives an empty answer", async () => {
        const lists = new Map<number, Stored>([[7, { items: [{ text: "a", status: "pending" }], rev: 0 }]]);
        const { overview } = fakeWeb({ sessions: [], lists });

        assert.deepEqual(await overview(), { rows: [], badge: 0 });
    });
});
