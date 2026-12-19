// The stale-list sweep, without a browser: the age decision on its own, then the owner-only route over a fake web
// host that keeps each session's list and settings in memory and records the commits and the events.
import assert from "node:assert/strict";
import { describe as group, it } from "node:test";

import createTodos from "../todos.ts";
import { isStale } from "../todos/cleanup.ts";
import { Tasks } from "../todos/core.ts";
import type { Task } from "../todos/core.ts";
import { SettingsDoc } from "../todos/settings.ts";
import type { Settings } from "../todos/settings.ts";

type Route = (request: unknown) => Promise<unknown>;

// One session's stored list, as the fake document keeps it: a document stored before a field has none of it.
type Stored = { items: Task[]; rev?: number; touchedAt?: number };

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

// A web host as the extension uses it: it records each route with its options, the events it sent, and the
// documents it retired. The real snapshot and commit read the app's documents; here Maps do the same job.
function fakeWeb(
    options: {
        lists?: Map<number, Stored>;
        settings?: Map<number, Partial<Settings>>;
        sessions?: { id: number; archived?: boolean }[];
    } = {},
) {
    const lists = options.lists ?? new Map<number, Stored>();
    const settings = options.settings ?? new Map<number, Partial<Settings>>();
    const sessions = options.sessions ?? [{ id: 7 }, { id: 8 }];
    const routes = new Map<string, Route>();
    const routeOptions = new Map<string, unknown>();
    const sent: { name: string; data: unknown }[] = [];
    const retired: { kind: string; conversation: number }[] = [];
    let commits = 0;

    const web = {
        client() {},
        route(method: string, path: string, handler: Route, more?: unknown) {
            routes.set(`${method} ${path}`, handler);
            routeOptions.set(`${method} ${path}`, more);
        },
        send(name: string, data: unknown) {
            sent.push({ name, data });
        },
        error(status: number, message: string) {
            return Object.assign(new Error(message), { status });
        },
    };

    const request = (body: Record<string, unknown> = {}) => ({
        params: {},
        body,
        context: {},
        sessions: () => sessions,
        snapshot: async (token: { definition: { kind: string } }, conversation: number) => {
            const kind = token.definition.kind;

            if (kind === Tasks.definition.kind) {
                return lists.get(conversation);
            }

            if (kind === SettingsDoc.definition.kind) {
                return settings.get(conversation);
            }

            return undefined;
        },
        commit: async (run: (tx: unknown) => Promise<unknown>) => {
            commits += 1;

            return run({
                retireDoc: async (token: { definition: { kind: string } }, conversation: number) => {
                    retired.push({ kind: token.definition.kind, conversation });
                    lists.delete(conversation);
                },
            });
        },
    });

    const extension = createTodos({ heldBack: () => undefined } as never, web as never);

    return { lists, settings, routes, routeOptions, sent, retired, request, extension, commits: () => commits };
}

group("isStale", () => {
    it("keeps a list younger than the limit", () => {
        assert.equal(isStale(NOW - 6 * DAY, 7, NOW), false);
    });

    it("is not stale exactly at the limit, only past it", () => {
        assert.equal(isStale(NOW - 7 * DAY, 7, NOW), false);
        assert.equal(isStale(NOW - 7 * DAY - 1, 7, NOW), true);
    });

    it("never cleans at 0, however old the list is", () => {
        assert.equal(isStale(0, 0, NOW), false);
    });

    it("reads a list with no touchedAt as epoch 0, so it is old", () => {
        assert.equal(isStale(undefined, 7, NOW), true);
    });
});

group("the sweep route", () => {
    it("is owner-only, at a path that cannot collide with the other routes", () => {
        const { routes, routeOptions } = fakeWeb();

        assert.ok(routes.has("POST cleanup"));
        assert.deepEqual(routeOptions.get("POST cleanup"), { access: "owner" });
    });

    it("takes no session id from the body: it sweeps only the visible sessions", async () => {
        const lists = new Map<number, Stored>([
            [7, { items: [{ text: "old", status: "pending" }], touchedAt: Date.now() - 8 * DAY }],
            [9, { items: [{ text: "not visible", status: "pending" }], touchedAt: Date.now() - 8 * DAY }],
        ]);
        const { routes, request, retired } = fakeWeb({ sessions: [{ id: 7 }], lists });

        const answer = await routes.get("POST cleanup")!(request({ conversation: 9, sessions: [9] }));

        assert.deepEqual(answer, { retired: 1 });
        assert.deepEqual(retired, [{ kind: Tasks.definition.kind, conversation: 7 }]);
    });

    it("retires each stale document in its own commit, with one event for each", async () => {
        const old = Date.now() - 8 * DAY;
        const lists = new Map<number, Stored>([
            [7, { items: [{ text: "one", status: "pending" }], rev: 2, touchedAt: old }],
            [8, { items: [{ text: "two", status: "done" }], rev: 1, touchedAt: old }],
        ]);
        const { routes, request, retired, sent, commits } = fakeWeb({ lists });

        await routes.get("POST cleanup")!(request());

        assert.equal(commits(), 2);
        assert.deepEqual(retired, [
            { kind: Tasks.definition.kind, conversation: 7 },
            { kind: Tasks.definition.kind, conversation: 8 },
        ]);
        // rev 0 after retirement, so the panel needs the marker to drop the list it shows.
        assert.deepEqual(sent, [
            { name: "todos", data: { conversation: 7, retired: true } },
            { name: "todos", data: { conversation: 8, retired: true } },
        ]);
    });

    it("keeps a fresh list", async () => {
        const lists = new Map<number, Stored>([
            [7, { items: [{ text: "new", status: "active" }], touchedAt: Date.now() - DAY }],
        ]);
        const { routes, request, retired } = fakeWeb({ lists, sessions: [{ id: 7 }] });

        assert.deepEqual(await routes.get("POST cleanup")!(request()), { retired: 0 });
        assert.deepEqual(retired, []);
    });

    it("never cleans a session whose own setting is 0", async () => {
        const lists = new Map<number, Stored>([
            [7, { items: [{ text: "old", status: "pending" }], touchedAt: Date.now() - 300 * DAY }],
        ]);
        const settings = new Map<number, Partial<Settings>>([[7, { cleanDays: 0 }]]);
        const { routes, request, retired } = fakeWeb({ lists, settings, sessions: [{ id: 7 }] });

        await routes.get("POST cleanup")!(request());

        assert.deepEqual(retired, []);
    });

    it("lets each session's own setting decide, with 7 days when it has none", async () => {
        const twoDays = Date.now() - 2 * DAY;
        const lists = new Map<number, Stored>([
            [7, { items: [{ text: "short setting", status: "pending" }], touchedAt: twoDays }],
            [8, { items: [{ text: "long setting", status: "pending" }], touchedAt: twoDays }],
            [9, { items: [{ text: "no setting", status: "pending" }], touchedAt: Date.now() - 8 * DAY }],
        ]);
        const settings = new Map<number, Partial<Settings>>([
            [7, { cleanDays: 1 }],
            [8, { cleanDays: 30 }],
        ]);
        const { routes, request, retired } = fakeWeb({
            lists,
            settings,
            sessions: [{ id: 7 }, { id: 8 }, { id: 9 }],
        });

        await routes.get("POST cleanup")!(request());

        assert.deepEqual(
            retired.map((each) => each.conversation),
            [7, 9],
        );
    });

    it("skips a session with no list, and an empty one", async () => {
        const lists = new Map<number, Stored>([[7, { items: [], rev: 3, touchedAt: Date.now() - 30 * DAY }]]);
        const { routes, request, retired, commits } = fakeWeb({ lists });

        await routes.get("POST cleanup")!(request());

        // An empty list is already gone from the overview, so there is nothing to detach.
        assert.equal(commits(), 0);
        assert.deepEqual(retired, []);
    });

    it("retires a list stored before touchedAt, since it reads as old", async () => {
        const lists = new Map<number, Stored>([[7, { items: [{ text: "old", status: "pending" }], rev: 3 }]]);
        const { routes, request, retired } = fakeWeb({ lists, sessions: [{ id: 7 }] });

        await routes.get("POST cleanup")!(request());

        assert.deepEqual(retired, [{ kind: Tasks.definition.kind, conversation: 7 }]);
    });

    it("leaves an archived session alone, so unarchiving keeps its list", async () => {
        const lists = new Map<number, Stored>([
            [7, { items: [{ text: "old", status: "pending" }], touchedAt: Date.now() - 30 * DAY }],
        ]);
        const { routes, request, retired } = fakeWeb({ lists, sessions: [{ id: 7, archived: true }] });

        await routes.get("POST cleanup")!(request());

        assert.deepEqual(retired, []);
    });
});
