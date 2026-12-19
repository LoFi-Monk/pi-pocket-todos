// Tasks settings, without a browser: the document's defaults and validation, the owner-only routes over a fake web
// host that keeps each session's documents in memory, and the gate's defaults that follow them.
import assert from "node:assert/strict";
import { describe as group, it } from "node:test";

import createTodos from "../todos.ts";
import { DEFAULT_SETTINGS, SettingsDoc, cleanSettings, settingsOf } from "../todos/settings.ts";
import type { Settings } from "../todos/settings.ts";
import { GateDoc } from "../todos/gate.ts";

type Route = (request: unknown) => Promise<unknown>;

type Gate = { on: boolean; cap: number; uncapped: boolean };

// A web host as the extension uses it: it records each route with its options, the events it sent, and stores the
// documents of a session by kind.
function fakeWeb(options: { settings?: Partial<Settings>; gate?: Partial<Gate> } = {}) {
    const docs = new Map<string, unknown>();
    const key = (kind: string, conversation = 7) => `${kind}:${conversation}`;

    if (options.settings !== undefined) {
        docs.set(key(SettingsDoc.definition.kind), { ...DEFAULT_SETTINGS, ...options.settings });
    }

    if (options.gate !== undefined) {
        docs.set(key(GateDoc.definition.kind), { on: false, cap: 5, uncapped: false, ...options.gate });
    }

    const routes = new Map<string, Route>();
    const routeOptions = new Map<string, unknown>();
    const sent: { name: string; data: unknown }[] = [];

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

    const request = (conversation: number, extra: Record<string, unknown> = {}) => ({
        params: { conversation: String(conversation) },
        sessions: () => [{ id: 7 }, { id: 8 }],
        context: {},
        snapshot: async (token: { definition: { kind: string } }) => docs.get(key(token.definition.kind, conversation)),
        commit: async (run: (tx: unknown) => Promise<unknown>) =>
            run({
                doc: async (token: { definition: { kind: string; initial: () => unknown } }) => {
                    const address = key(token.definition.kind, conversation);

                    if (!docs.has(address)) {
                        docs.set(address, token.definition.initial());
                    }

                    return docs.get(address);
                },
            }),
        ...extra,
    });

    createTodos({ heldBack: () => undefined } as never, web as never);

    return { docs, key, routes, routeOptions, sent, request };
}

group("the settings document", () => {
    it("is every feature on, cap 5, capped, cleanup after 7 days, when nothing is stored", () => {
        assert.deepEqual(settingsOf(undefined), {
            gate: true,
            overview: true,
            cap: 5,
            uncapped: false,
            cleanDays: 7,
        });
        assert.deepEqual(settingsOf(undefined), DEFAULT_SETTINGS);
    });

    it("fills a missing or mistyped field from the default", () => {
        assert.deepEqual(settingsOf({ cap: 9 }), { ...DEFAULT_SETTINGS, cap: 9 });
        assert.deepEqual(settingsOf({ gate: "no" } as never), DEFAULT_SETTINGS);
        assert.deepEqual(settingsOf({ uncapped: true, overview: false }), {
            gate: true,
            overview: false,
            cap: 5,
            uncapped: true,
            cleanDays: 7,
        });
        assert.deepEqual(settingsOf({ cleanDays: 0 }), { ...DEFAULT_SETTINGS, cleanDays: 0 });
    });

    it("takes the whole setting, checked", () => {
        const value = { gate: false, overview: false, cap: 9, uncapped: true, cleanDays: 0 };

        assert.deepEqual(cleanSettings(value), value);
        assert.deepEqual(cleanSettings({ gate: true, overview: true, cap: 1, uncapped: false, cleanDays: 365 }), {
            gate: true,
            overview: true,
            cap: 1,
            uncapped: false,
            cleanDays: 365,
        });
    });

    it("refuses a value the server cannot store", () => {
        for (const bad of [
            {},
            { gate: true },
            { gate: true, overview: true },
            { gate: true, overview: true, cap: 5 },
            { gate: "yes", overview: true, cap: 5, uncapped: false },
            { gate: true, overview: "yes", cap: 5, uncapped: false },
            { gate: true, overview: true, cap: 0, uncapped: false },
            { gate: true, overview: true, cap: 1.5, uncapped: false },
            { gate: true, overview: true, cap: "5", uncapped: false },
            { gate: true, overview: true, cap: 51, uncapped: false },
            { gate: true, overview: true, cap: 5, uncapped: "yes" },
            { gate: true, overview: true, cap: 5, uncapped: false },
            { gate: true, overview: true, cap: 5, uncapped: false, cleanDays: -1 },
            { gate: true, overview: true, cap: 5, uncapped: false, cleanDays: 1.5 },
            { gate: true, overview: true, cap: 5, uncapped: false, cleanDays: "7" },
            { gate: true, overview: true, cap: 5, uncapped: false, cleanDays: 366 },
        ]) {
            assert.throws(() => cleanSettings(bad), /must be/, JSON.stringify(bad));
        }
    });

    it("is one session's document, which a fork does not inherit", () => {
        assert.equal(SettingsDoc.definition.kind, "x.todos.settings");
        assert.equal(SettingsDoc.definition.scope, "conversation");
        assert.equal(SettingsDoc.definition.fork, "initial");
    });
});

group("the settings routes", () => {
    it("are owner-only, on a path that cannot collide with the list, the gate, or the overview", () => {
        const { routes, routeOptions } = fakeWeb();

        for (const path of ["GET task-settings/:conversation", "POST task-settings/:conversation"]) {
            assert.ok(routes.has(path), path);
            assert.deepEqual(routeOptions.get(path), { access: "owner" }, path);
        }
    });

    it("reads the defaults for a session with no settings", async () => {
        const { routes, request } = fakeWeb();

        assert.deepEqual(await routes.get("GET task-settings/:conversation")!(request(7)), DEFAULT_SETTINGS);
    });

    it("writes the settings, reads them back, and tells the open tabs", async () => {
        const { routes, request, sent } = fakeWeb();
        const next = { gate: false, overview: true, cap: 9, uncapped: true, cleanDays: 30 };

        assert.deepEqual(await routes.get("POST task-settings/:conversation")!(request(7, { body: next })), next);
        assert.deepEqual(await routes.get("GET task-settings/:conversation")!(request(7)), next);
        // Each session has its own settings.
        assert.deepEqual(await routes.get("GET task-settings/:conversation")!(request(8)), DEFAULT_SETTINGS);
        assert.deepEqual(sent, [{ name: "todos-settings", data: { conversation: 7, settings: next } }]);
    });

    it("refuses a session this person cannot see, as the list routes do", async () => {
        const { routes, request } = fakeWeb();

        for (const method of ["GET", "POST"]) {
            const handler = routes.get(`${method} task-settings/:conversation`)!;

            await assert.rejects(handler(request(9, { body: DEFAULT_SETTINGS })), /No such session/);
            await assert.rejects(handler(request(0, { body: DEFAULT_SETTINGS })), /No such session/);
            await assert.rejects(handler({ ...request(7), params: { conversation: "abc" } }), /No such session/);
        }
    });

    it("answers 400 with words for a bad value, and stores nothing", async () => {
        const { routes, request, docs, key } = fakeWeb();

        await assert.rejects(
            routes.get("POST task-settings/:conversation")!(
                request(7, { body: { gate: true, overview: true, cap: -1, uncapped: false, cleanDays: 7 } }),
            ),
            (failure: { status?: number; message: string }) => {
                assert.equal(failure.status, 400);
                assert.match(failure.message, /cap must be a whole number from 1 to 50/);

                return true;
            },
        );
        // The cleanup age has its own bound, and its refusal stores nothing either.
        await assert.rejects(
            routes.get("POST task-settings/:conversation")!(
                request(7, { body: { gate: true, overview: true, cap: 5, uncapped: false, cleanDays: 366 } }),
            ),
            (failure: { status?: number; message: string }) => {
                assert.equal(failure.status, 400);
                assert.match(failure.message, /cleanDays must be a whole number from 0 to 365/);

                return true;
            },
        );
        assert.equal(docs.get(key(SettingsDoc.definition.kind)), undefined);
    });
});

group("the gate's defaults", () => {
    it("come from the settings for a gate that was never set", async () => {
        const { routes, request } = fakeWeb({ settings: { cap: 9, uncapped: true } });

        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(7)), {
            on: false,
            cap: 9,
            uncapped: true,
        });
    });

    it("leave a gate that the person set as it is", async () => {
        const { routes, request } = fakeWeb({ settings: { cap: 9 }, gate: { on: true, cap: 3, uncapped: false } });

        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(7)), {
            on: true,
            cap: 3,
            uncapped: false,
        });
    });
});
