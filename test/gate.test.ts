// The Work until done gate, without a browser: the decision on its own, then the generation hook over a fake API
// that keeps the documents and the run's memo in memory, and the 2 routes over a fake web host.
import assert from "node:assert/strict";
import { describe as group, it } from "node:test";

import { GenerationTask, LiveDoc } from "@earendil-works/pi-durable";

import createTodos from "../todos.ts";
import { Tasks } from "../todos/core.ts";
import type { Task } from "../todos/core.ts";
import { cleanGate, continueMessage, DEFAULT_CAP, gateOf, GateDoc, nextStep, RING, RUN_MEMO } from "../todos/gate.ts";
import type { GateState, RunState, Step } from "../todos/gate.ts";

// The conversations and tasks are branded numbers at run time: plain numbers stand in for them.
const id = (value: number) => value as never;

type Route = (request: unknown) => Promise<unknown>;

type Options = {
    gate?: GateState;
    list?: Task[];
    answer?: number;
    held?: string;
    entries?: Map<number, unknown>;
};

// A web host and a hook API as the extension uses them: documents by kind and session, the run's memo, the
// tool result entries, and the routes it registered. The real snapshot, commit and memo read the app's documents.
function fakeWeb(options: Options = {}) {
    const docs = new Map<string, unknown>();
    const key = (kind: string, conversation = 7) => `${kind}:${conversation}`;

    if (options.gate !== undefined) {
        docs.set(key(GateDoc.definition.kind), options.gate);
    }

    if (options.list !== undefined) {
        docs.set(key(Tasks.definition.kind), { items: options.list, rev: 0 });
    }

    docs.set(key(LiveDoc.definition.kind), { run: { yield: { answer: options.answer ?? 42, tasks: [] } } });

    const memos = new Map<string, unknown>();
    const routes = new Map<string, Route>();
    const entries = options.entries ?? new Map<number, unknown>();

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

    const api = {
        conversationId: id(7),
        taskId: id(1),
        snapshot: async (token: { definition: { kind: string } }) => docs.get(key(token.definition.kind)),
        memo: async (name: string, valueOrContext: unknown, maybeContext?: unknown) => {
            // (name, context) reads; (name, value, context) writes.
            if (maybeContext === undefined) {
                return memos.get(name);
            }

            memos.set(name, valueOrContext);

            return valueOrContext;
        },
        entry: async (_token: unknown, entryId: number) => entries.get(entryId),
    };

    const host = { heldBack: () => options.held };
    const extension = createTodos(host as never, web as never);
    const generation = extension.hooks!.find((each) => each.task === GenerationTask.definition.name)!;
    const handlers = generation.handlers as unknown as {
        onYield: (answer: unknown, api: unknown, context: unknown) => Promise<unknown>;
        afterTools: (assistant: unknown, results: number[], api: unknown, context: unknown) => Promise<unknown>;
    };

    const context = (aborted = false) => ({ abortSignal: { aborted } });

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

    return { docs, memos, routes, entries, api, handlers, context, request, extension, key };
}

const ON: GateState = { on: true, cap: 5, uncapped: false };

const step = (over: Partial<Step> = {}) =>
    nextStep({
        gate: ON,
        state: { count: 0, answers: [] },
        answer: "a1",
        remaining: 2,
        held: undefined,
        aborted: false,
        ...over,
    });

group("the gate document", () => {
    it("is off, capped at 5, when nothing is stored", () => {
        assert.deepEqual(gateOf(undefined), { on: false, cap: DEFAULT_CAP, uncapped: false });
    });

    it("fills a missing field from the default", () => {
        assert.deepEqual(gateOf({ cap: 3 } as GateState), { on: false, cap: 3, uncapped: false });
    });

    it("takes the whole setting, checked", () => {
        assert.deepEqual(cleanGate({ on: true, cap: 3, uncapped: true }), { on: true, cap: 3, uncapped: true });
        assert.deepEqual(cleanGate({ on: false, cap: 1, uncapped: false }), { on: false, cap: 1, uncapped: false });
    });

    it("refuses a value the server cannot store", () => {
        for (const bad of [
            {},
            { cap: 5, uncapped: false },
            { on: "yes", cap: 5, uncapped: false },
            { on: true, cap: 0, uncapped: false },
            { on: true, cap: 1.5, uncapped: false },
            { on: true, cap: "5", uncapped: false },
            { on: true, cap: 51, uncapped: false },
            { on: true, uncapped: false },
            { on: true, cap: 5, uncapped: "yes" },
            { on: true, cap: 5 },
        ]) {
            assert.throws(() => cleanGate(bad), /must be/, JSON.stringify(bad));
        }
    });
});

group("the gate's decision", () => {
    it("continues while tasks remain", () => {
        const result = step();

        assert.equal(result.go, true);
        assert.deepEqual(result.state, { count: 1, answers: ["a1"] });
    });

    it("counts a pending or an active task as remaining: the caller counts what is not done", () => {
        assert.equal(step({ remaining: 1 }).go, true);
        assert.equal(step({ remaining: 0 }).go, false);
    });

    it("stops at the cap", () => {
        assert.equal(step({ state: { count: 5, answers: [] } }).go, false);
        assert.equal(step({ state: { count: 4, answers: [] } }).go, true);
    });

    it("ignores the cap when uncapped", () => {
        assert.equal(step({ gate: { ...ON, uncapped: true }, state: { count: 99, answers: [] } }).go, true);
    });

    it("stops when the gate is off", () => {
        assert.equal(step({ gate: { ...ON, on: false } }).go, false);
    });

    it("stops when a plan-mode block disarmed the run", () => {
        assert.equal(step({ state: { count: 0, answers: [], disarmed: true } }).go, false);
    });

    it("stops when the host holds the session back, such as a spend limit", () => {
        assert.equal(step({ held: "The spend limit of this session is reached." }).go, false);
    });

    it("stops when the run is aborted", () => {
        assert.equal(step({ aborted: true }).go, false);
    });

    it("stops when the answer has no id, since a replay could not be told apart", () => {
        assert.equal(step({ answer: undefined }).go, false);
    });

    it("refuses a replayed answer, and keeps the state as it was", () => {
        const first = step();

        assert.equal(first.go, true);

        const replay = step({ state: first.state });

        assert.equal(replay.go, false);
        assert.deepEqual(replay.state, first.state);
    });

    it("keeps the last 4 answers, so a 5th pushes the oldest out", () => {
        let state: RunState = { count: 0, answers: [] };

        for (let index = 1; index <= 5; index += 1) {
            const result = step({ state, answer: `a${index}` });

            assert.equal(result.go, true);
            state = result.state;
        }

        assert.equal(state.answers.length, RING);
        assert.deepEqual(state.answers, ["a5", "a4", "a3", "a2"]);
    });
});

group("the continue message", () => {
    it("names the continuation and the cap", () => {
        assert.match(continueMessage(2, ON), /continuation 2 of 5/);
    });

    it("says uncapped when it is", () => {
        assert.match(continueMessage(7, { ...ON, uncapped: true }), /continuation 7, uncapped/);
    });
});

group("the generation hook", () => {
    it("continues the run while tasks remain", async () => {
        const { handlers, api, context } = fakeWeb({ gate: ON, list: [{ text: "one", status: "pending" }] });
        const result = await handlers.onYield({}, api, context());

        assert.deepEqual(result, { kind: "continue", continue: continueMessage(1, ON) });
    });

    it("does not continue when every task is done", async () => {
        const { handlers, api, context } = fakeWeb({ gate: ON, list: [{ text: "one", status: "done" }] });

        assert.equal(await handlers.onYield({}, api, context()), undefined);
    });

    it("does not continue when the gate is off", async () => {
        const { handlers, api, context } = fakeWeb({
            gate: { ...ON, on: false },
            list: [{ text: "one", status: "pending" }],
        });

        assert.equal(await handlers.onYield({}, api, context()), undefined);
    });

    it("does not continue past the cap, and keeps the count in the run's memo", async () => {
        const { handlers, api, context, docs, key } = fakeWeb({
            gate: { ...ON, cap: 1 },
            list: [{ text: "one", status: "pending" }],
        });

        assert.ok(await handlers.onYield({}, api, context()));
        // The next answer, so the replay ring lets it through, and the cap stops it.
        docs.set(key(LiveDoc.definition.kind), { run: { yield: { answer: 43, tasks: [] } } });
        assert.equal(await handlers.onYield({}, api, context()), undefined);
    });

    it("does not continue twice for the same answer, also after the memo is read again", async () => {
        const { handlers, api, context } = fakeWeb({ gate: ON, list: [{ text: "one", status: "pending" }] });

        assert.ok(await handlers.onYield({}, api, context()));
        assert.equal(await handlers.onYield({}, api, context()), undefined);
    });

    it("does not continue when the host holds the session back", async () => {
        const { handlers, api, context } = fakeWeb({
            gate: ON,
            list: [{ text: "one", status: "pending" }],
            held: "The spend limit of this session is reached.",
        });

        assert.equal(await handlers.onYield({}, api, context()), undefined);
    });

    it("does not continue when the run is aborted", async () => {
        const { handlers, api, context } = fakeWeb({ gate: ON, list: [{ text: "one", status: "pending" }] });

        assert.equal(await handlers.onYield({}, api, context(true)), undefined);
    });

    it("disarms the run when plan mode blocks a tool call, so the answer does not continue", async () => {
        const entries = new Map<number, unknown>([
            [
                9,
                {
                    data: {
                        diagnostics: [
                            {
                                severity: "error",
                                code: "blocked",
                                message:
                                    "Tool call blocked: Plan mode is on: The todo_write tool can change things, so it is blocked.",
                            },
                        ],
                    },
                },
            ],
        ]);
        const { handlers, api, context, memos } = fakeWeb({
            gate: ON,
            list: [{ text: "one", status: "pending" }],
            entries,
        });

        await handlers.afterTools(1, [9], api, context());

        assert.deepEqual(memos.get(RUN_MEMO), { count: 0, answers: [], disarmed: true });
        assert.equal(await handlers.onYield({}, api, context()), undefined);
    });

    it("keeps the run armed when another hook blocks a call", async () => {
        const entries = new Map<number, unknown>([
            [
                9,
                {
                    data: {
                        diagnostics: [
                            {
                                severity: "error",
                                code: "blocked",
                                message: "Tool call blocked: Force-pushing is turned off here.",
                            },
                        ],
                    },
                },
            ],
        ]);
        const { handlers, api, context } = fakeWeb({
            gate: ON,
            list: [{ text: "one", status: "pending" }],
            entries,
        });

        await handlers.afterTools(1, [9], api, context());

        assert.ok(await handlers.onYield({}, api, context()));
    });
});

group("the gate routes", () => {
    it("reads the defaults for a session with no gate", async () => {
        const { routes, request } = fakeWeb();

        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(7)), {
            on: false,
            cap: DEFAULT_CAP,
            uncapped: false,
        });
    });

    it("writes the gate, then reads it back", async () => {
        const { routes, request } = fakeWeb();
        const next = { on: true, cap: 3, uncapped: true };

        assert.deepEqual(await routes.get("POST tasks/:conversation/gate")!(request(7, { body: next })), next);
        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(7)), next);
    });

    it("keeps each session's gate apart", async () => {
        const { routes, request } = fakeWeb();

        await routes.get("POST tasks/:conversation/gate")!(request(7, { body: ON }));

        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(8)), {
            on: false,
            cap: DEFAULT_CAP,
            uncapped: false,
        });
    });

    it("answers 400 for a gate it cannot store", async () => {
        const { routes, request } = fakeWeb();

        await assert.rejects(
            routes.get("POST tasks/:conversation/gate")!(request(7, { body: { on: true, cap: 0, uncapped: false } })),
            /cap must be a whole number from 1 to 50/,
        );
    });

    it("refuses a session this person cannot see", async () => {
        const { routes, request } = fakeWeb();

        for (const method of ["GET", "POST"]) {
            const handler = routes.get(`${method} tasks/:conversation/gate`)!;

            await assert.rejects(
                handler(request(9, { body: { on: true, cap: 5, uncapped: false } })),
                /No such session/,
            );
        }
    });
});
