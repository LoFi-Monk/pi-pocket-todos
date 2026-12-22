// Tasks settings, without a browser: the document's defaults and validation, the owner-only routes over a fake web
// host that keeps each session's documents in memory, and the gate's defaults that follow them.
import assert from "node:assert/strict";
import { describe as group, it } from "node:test";

import createTodos from "../todos.ts";
import { DEFAULT_SETTINGS, SettingsDoc, cleanSettings, settingsOf, GUIDE } from "../todos/settings.ts";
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
    it("is every feature on, the built-in guide, cap 5, capped, cleanup after 7 days, when nothing is stored", () => {
        assert.deepEqual(settingsOf(undefined), {
            gate: true,
            overview: true,
            cap: 5,
            uncapped: false,
            cleanDays: 7,
            prompt: true,
            promptText: "",
            useCustomPrompt: false,
        });
        assert.deepEqual(settingsOf(undefined), DEFAULT_SETTINGS);
    });

    it("fills a missing or mistyped field from the default", () => {
        assert.deepEqual(settingsOf({ cap: 9 }), { ...DEFAULT_SETTINGS, cap: 9 });
        assert.deepEqual(settingsOf({ gate: "no" } as never), DEFAULT_SETTINGS);
        assert.deepEqual(settingsOf({ uncapped: true, overview: false }), {
            ...DEFAULT_SETTINGS,
            overview: false,
            uncapped: true,
        });
        assert.deepEqual(settingsOf({ cleanDays: 0 }), { ...DEFAULT_SETTINGS, cleanDays: 0 });
        // The prompt fields read as their defaults when an older document has them not at all or mistyped.
        assert.deepEqual(settingsOf({ prompt: "no", promptText: 5 } as never), DEFAULT_SETTINGS);
        assert.deepEqual(settingsOf({ prompt: false, promptText: "mine" }), {
            ...DEFAULT_SETTINGS,
            prompt: false,
            promptText: "mine",
        });
        // An armed switch from an older document reads off: arming is a deliberate act, not an inheritance.
        assert.deepEqual(settingsOf({ useCustomPrompt: "yes" } as never), DEFAULT_SETTINGS);
        assert.deepEqual(settingsOf({ useCustomPrompt: true, promptText: "mine" }), {
            ...DEFAULT_SETTINGS,
            useCustomPrompt: true,
            promptText: "mine",
        });
    });

    it("takes the whole setting, checked", () => {
        const value = {
            gate: false,
            overview: false,
            cap: 9,
            uncapped: true,
            cleanDays: 0,
            prompt: false,
            promptText: "my own guide",
            useCustomPrompt: true,
        };

        assert.deepEqual(cleanSettings(value), value);
        assert.deepEqual(
            cleanSettings({
                gate: true,
                overview: true,
                cap: 1,
                uncapped: false,
                cleanDays: 365,
                prompt: true,
                promptText: "x".repeat(4000),
                useCustomPrompt: false,
            }),
            {
                gate: true,
                overview: true,
                cap: 1,
                uncapped: false,
                cleanDays: 365,
                prompt: true,
                promptText: "x".repeat(4000),
                useCustomPrompt: false,
            },
        );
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
            { gate: true, overview: true, cap: 5, uncapped: false, cleanDays: 7, prompt: "no" },
            { gate: true, overview: true, cap: 5, uncapped: false, cleanDays: 7, promptText: 5 },
            { gate: true, overview: true, cap: 5, uncapped: false, cleanDays: 7, promptText: "x".repeat(4001) },
            {
                gate: true,
                overview: true,
                cap: 5,
                uncapped: false,
                cleanDays: 7,
                prompt: true,
                promptText: "",
                useCustomPrompt: "yes",
            },
            // The pair is never armed with no words.
            {
                gate: true,
                overview: true,
                cap: 5,
                uncapped: false,
                cleanDays: 7,
                prompt: true,
                promptText: "",
                useCustomPrompt: true,
            },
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

    it("reads the defaults for a session with no settings, with the built-in words", async () => {
        const { routes, request } = fakeWeb();

        assert.deepEqual(await routes.get("GET task-settings/:conversation")!(request(7)), {
            ...DEFAULT_SETTINGS,
            builtinPromptText: GUIDE,
        });
    });

    it("writes the settings, reads them back, and tells the open tabs", async () => {
        const { routes, request, sent } = fakeWeb();
        const next = {
            gate: false,
            overview: true,
            cap: 9,
            uncapped: true,
            cleanDays: 30,
            prompt: false,
            promptText: "my own guide",
            useCustomPrompt: true,
        };

        assert.deepEqual(await routes.get("POST task-settings/:conversation")!(request(7, { body: next })), next);
        // The read gives the stored settings and the built-in words the sheet pre-fills from.
        assert.deepEqual(await routes.get("GET task-settings/:conversation")!(request(7)), {
            ...next,
            builtinPromptText: GUIDE,
        });
        // Each session has its own settings.
        assert.deepEqual(await routes.get("GET task-settings/:conversation")!(request(8)), {
            ...DEFAULT_SETTINGS,
            builtinPromptText: GUIDE,
        });
        assert.deepEqual(sent, [{ name: "todos-settings", data: { conversation: 7, settings: next } }]);
    });

    it("refuses to arm with no words, and stores nothing", async () => {
        const { routes, request, docs, key } = fakeWeb();

        await assert.rejects(
            routes.get("POST task-settings/:conversation")!(
                request(7, { body: { ...DEFAULT_SETTINGS, useCustomPrompt: true } }),
            ),
            (failure: { status?: number; message: string }) => {
                assert.equal(failure.status, 400);
                assert.match(failure.message, /promptText must be non-empty while useCustomPrompt is on/);

                return true;
            },
        );
        assert.equal(docs.get(key(SettingsDoc.definition.kind)), undefined);
    });

    it("arms over an already-stored wording with a partial write", async () => {
        const stored = { ...DEFAULT_SETTINGS, promptText: "kept words" };
        const { routes, request, docs, key } = fakeWeb({ settings: stored });

        // The body carries only the switch: the merged result holds the stored words, so it is accepted.
        assert.deepEqual(
            await routes.get("POST task-settings/:conversation")!(request(7, { body: { useCustomPrompt: true } })),
            { ...stored, useCustomPrompt: true },
        );
        assert.deepEqual(docs.get(key(SettingsDoc.definition.kind)), { ...stored, useCustomPrompt: true });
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

    it("answers 400 for a promptText that is not a string of at most 4000, and stores nothing", async () => {
        const { routes, request, docs, key } = fakeWeb();
        const good = { ...DEFAULT_SETTINGS, promptText: "my own guide" };

        for (const promptText of ["x".repeat(4001), 5, null, ["a"]] as never[]) {
            await assert.rejects(
                routes.get("POST task-settings/:conversation")!(request(7, { body: { ...good, promptText } })),
                (failure: { status?: number; message: string }) => {
                    assert.equal(failure.status, 400);
                    assert.match(failure.message, /promptText must be a string of at most 4000 characters/);

                    return true;
                },
            );
        }

        assert.equal(docs.get(key(SettingsDoc.definition.kind)), undefined);
    });

    it("keeps a stored field that the body leaves out, so an older sheet cannot reset it", async () => {
        const stored = { ...DEFAULT_SETTINGS, prompt: false, promptText: "my own guide", useCustomPrompt: true };
        const { routes, request } = fakeWeb({ settings: stored });
        // The sheet sends only the 5 fields it knows.
        const body = { gate: true, overview: true, cap: 9, uncapped: false, cleanDays: 7 };

        assert.deepEqual(await routes.get("POST task-settings/:conversation")!(request(7, { body })), {
            ...stored,
            cap: 9,
        });
    });

    it("answers 400 for a body that is not one object, and stores nothing", async () => {
        const { routes, request, docs, key } = fakeWeb();
        const handler = routes.get("POST task-settings/:conversation")!;

        for (const body of [null, 5, "gate=1", ["gate"], undefined]) {
            await assert.rejects(
                handler(request(7, { body })),
                (failure: { status?: number; message: string }) => {
                    assert.equal(failure.status, 400);
                    assert.match(failure.message, /settings must be an object/);

                    return true;
                },
                JSON.stringify(body),
            );
        }

        assert.equal(docs.get(key(SettingsDoc.definition.kind)), undefined);
    });

    it("sends the event only when the save changes something", async () => {
        const stored = { ...DEFAULT_SETTINGS, promptText: "my own guide" };
        const { routes, request, sent } = fakeWeb({ settings: stored });
        const handler = routes.get("POST task-settings/:conversation")!;

        // The same values again: saved, but no tab needs a redraw.
        assert.deepEqual(await handler(request(7, { body: stored })), stored);
        assert.deepEqual(sent, []);

        const changed = { ...stored, cap: 9 };
        assert.deepEqual(await handler(request(7, { body: changed })), changed);
        assert.deepEqual(sent, [{ name: "todos-settings", data: { conversation: 7, settings: changed } }]);
    });
});

group("the gate's defaults", () => {
    it("come from the settings for a gate that was never set", async () => {
        const { routes, request } = fakeWeb({ settings: { cap: 9, uncapped: true } });

        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(7)), {
            on: false,
            cap: 9,
            uncapped: true,
            count: 0,
        });
    });

    it("leave a gate that the person set as it is", async () => {
        const { routes, request } = fakeWeb({ settings: { cap: 9 }, gate: { on: true, cap: 3, uncapped: false } });

        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(7)), {
            on: true,
            cap: 3,
            uncapped: false,
            count: 0,
        });
    });
});
