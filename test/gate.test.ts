// The Persist gate, without a browser: the decision on its own, then the generation hook and the step task
// it asks for, over a fake API that keeps the documents in memory, and the 2 routes over a fake web host.
import assert from "node:assert/strict";
import { describe as group, it } from "node:test";

import { GenerationTask, LiveDoc } from "@earendil-works/pi-durable";

import createTodos from "../todos.ts";
import { Tasks } from "../todos/core.ts";
import type { Task } from "../todos/core.ts";
import { cleanGate, continueMessage, gateOf, GateDoc, nextStep, RING } from "../todos/gate.ts";
import type { GateState, RunState, StoredGate } from "../todos/gate.ts";
import { DEFAULT_CAP, SettingsDoc } from "../todos/settings.ts";
import type { Settings } from "../todos/settings.ts";

// The conversations and tasks are branded numbers at run time: plain numbers stand in for them.
const id = (value: number) => value as never;

type Route = (request: unknown) => Promise<unknown>;

type Options = {
    gate?: Partial<StoredGate>;
    settings?: Partial<Settings>;
    list?: Task[];
    answer?: number;
    held?: string;
    entries?: Map<number, unknown>;
};

// What a hook asked for: the task, and its input.
type Asked = { task: { definition: { phases: Record<string, unknown> } }; input: unknown };

// A web host and a task runtime as the extension uses them: documents by kind and session, the run's memo, the
// tool result entries, and the routes it registered. The real snapshot and commit read the app's documents.
function fakeWeb(options: Options = {}) {
    const docs = new Map<string, unknown>();
    const key = (kind: string, conversation = 7) => `${kind}:${conversation}`;

    if (options.gate !== undefined) {
        docs.set(key(GateDoc.definition.kind), { ...options.gate });
    }

    if (options.settings !== undefined) {
        docs.set(key(SettingsDoc.definition.kind), { ...options.settings });
    }

    if (options.list !== undefined) {
        docs.set(key(Tasks.definition.kind), { items: options.list, rev: 0 });
    }

    const setLive = (answer: number, taskId = 1) =>
        docs.set(key(LiveDoc.definition.kind), { run: { taskId, yield: { answer, tasks: [] } } });

    setLive(options.answer ?? 42);

    const memos = new Map<string, unknown>();
    const routes = new Map<string, Route>();
    const entries = options.entries ?? new Map<number, unknown>();
    const sent: { name: string; data: unknown }[] = [];
    let outcome: unknown;

    const web = {
        client() {},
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

    const snapshot = async (token: { definition: { kind: string } }) => docs.get(key(token.definition.kind));

    const api = {
        conversationId: id(7),
        taskId: id(1),
        snapshot,
        // The real memo is first-write-wins: a second write to a name keeps the first value (TaskRuntime.memo).
        memo: async (name: string, valueOrContext: unknown, maybeContext?: unknown) => {
            if (maybeContext === undefined) {
                return memos.get(name);
            }

            const winner = memos.has(name) ? memos.get(name) : valueOrContext;

            memos.set(name, winner);

            return winner;
        },
        entry: async (_token: unknown, entryId: number) => entries.get(entryId),
    };

    const context = (aborted = false) => ({ abortSignal: { aborted } });

    const runtime = () => ({
        conversationId: id(7),
        taskId: id(1),
        snapshot,
        entry: api.entry,
        commit: async (change: (tx: unknown, current: unknown) => Promise<unknown>) => {
            const tx = {
                doc: async (token: { definition: { kind: string; initial: () => unknown } }) => {
                    const address = key(token.definition.kind);

                    if (!docs.has(address)) {
                        docs.set(address, token.definition.initial());
                    }

                    return docs.get(address);
                },
            };

            outcome = await change(tx, {});
        },
    });

    // Run the step task that a hook asked for, as the harness would: its phase, with the runtime.
    const runStep = async (asked: Asked) => {
        const phase = asked.task.definition.phases.decide as (
            task: unknown,
            runtime: unknown,
            context: unknown,
        ) => Promise<void>;

        await phase({ input: asked.input }, runtime(), context());
    };

    const host = { heldBack: () => options.held };
    const extension = createTodos(host as never, web as never);
    const generation = extension.hooks!.find((each) => each.task === GenerationTask.definition.name)!;
    const handlers = generation.handlers as unknown as {
        onYield: (answer: unknown, api: unknown, context: unknown) => Promise<unknown>;
        afterTools: (assistant: unknown, results: number[], api: unknown, context: unknown) => Promise<unknown>;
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

    return {
        docs,
        key,
        routes,
        entries,
        sent,
        api,
        handlers,
        context,
        request,
        extension,
        setLive,
        runStep,
        outcome: () => outcome,
    };
}

const ON: GateState = { on: true, cap: 5, uncapped: false };

const run = (over: Partial<RunState> = {}): RunState => ({ count: 0, answers: [], ...over });

const step = (over: Partial<Parameters<typeof nextStep>[0]> = {}) =>
    nextStep({ gate: ON, state: run(), answer: "a1", remaining: 2, ...over });

/** The gate document that the fake stored. */
const gateDoc = (fake: ReturnType<typeof fakeWeb>) => fake.docs.get(fake.key(GateDoc.definition.kind)) as StoredGate;

/** An item queued in the inbox: owner input (`steer`, `followUp`), or a write such as a reset. */
type InboxItem = { mode: "steer" | "followUp" | "write"; entry?: { head?: "self" | number } };

/**
 * The continuation the harness would take from the step's decision, modeled from pi-durable: after the onYield tasks
 * are terminal, `concludeAnswer` takes the first continuation only when the inbox holds no steer or followUp item and
 * no queued reset (`takesContinuation` in dist/harness/generation.js; `hasQueuedReset` in dist/harness/inbox.js).
 * Otherwise the answer stands and the queued owner input is placed instead. The gate cannot see the inbox: HookApi
 * has no inbox read, so the harness is what pre-empts it, and the test models that rule over the gate's real decision.
 */
const concluded = (decision: unknown, inbox: InboxItem[] = []) => {
    const continuation = (decision as { outcome?: { result?: { continue?: unknown } } } | undefined)?.outcome?.result
        ?.continue;
    const taken =
        continuation !== undefined &&
        !inbox.some((item) => item.mode === "steer" || item.mode === "followUp") &&
        !inbox.some((item) => item.mode === "write" && item.entry?.head === "self");

    return taken ? continuation : undefined;
};

group("the gate document", () => {
    it("is off, capped at 5, when nothing is stored", () => {
        assert.deepEqual(gateOf(undefined), { on: false, cap: DEFAULT_CAP, uncapped: false });
    });

    it("fills a missing field from the default", () => {
        assert.deepEqual(gateOf({ cap: 3 }), { on: false, cap: 3, uncapped: false });
    });

    it("starts empty, so a new gate reads every field from the settings", () => {
        assert.deepEqual(GateDoc.definition.initial(), {});
    });

    it("takes any of the 3 fields, each checked only when it is there", () => {
        assert.deepEqual(cleanGate({ on: true }), { on: true });
        assert.deepEqual(cleanGate({ cap: 3 }), { cap: 3 });
        assert.deepEqual(cleanGate({ uncapped: true }), { uncapped: true });
        assert.deepEqual(cleanGate({ on: true, cap: 3, uncapped: true }), { on: true, cap: 3, uncapped: true });
        assert.deepEqual(cleanGate({ on: false, cap: 1, uncapped: false }), {
            on: false,
            cap: 1,
            uncapped: false,
        });
        // An empty body is a write that changes nothing: it gives no field, and it is not an error.
        assert.deepEqual(cleanGate({}), {});
    });

    it("refuses a value the server cannot store", () => {
        for (const bad of [
            { on: "yes" },
            { cap: 0 },
            { cap: 1.5 },
            { cap: "5" },
            { cap: 51 },
            { uncapped: "yes" },
            { on: true, cap: 5, uncapped: "yes" },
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
        assert.equal(step({ state: run({ count: 5 }) }).go, false);
        assert.equal(step({ state: run({ count: 4 }) }).go, true);
    });

    it("ignores the cap when uncapped", () => {
        assert.equal(step({ gate: { ...ON, uncapped: true }, state: run({ count: 99 }) }).go, true);
    });

    it("stops when the gate is off", () => {
        assert.equal(step({ gate: { ...ON, on: false } }).go, false);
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
        let state = run();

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
    const asks = (result: unknown) => result as { kind?: string; tasks: Asked[] } | undefined;

    it("asks for a step while the gate is on", async () => {
        const { handlers, api, context } = fakeWeb({ gate: ON });
        const result = asks(await handlers.onYield({}, api, context()));

        assert.equal(result?.kind, "tasks");
        assert.equal(result?.tasks.length, 1);
        assert.deepEqual(result?.tasks[0].input, {});
    });

    it("asks for nothing when the gate is off", async () => {
        const { handlers, api, context } = fakeWeb({ gate: { ...ON, on: false } });

        assert.equal(await handlers.onYield({}, api, context()), undefined);
    });

    it("asks for nothing when the host holds the session back", async () => {
        const { handlers, api, context } = fakeWeb({ gate: ON, held: "The spend limit of this session is reached." });

        assert.equal(await handlers.onYield({}, api, context()), undefined);
    });

    it("asks for nothing when the run is aborted", async () => {
        const { handlers, api, context } = fakeWeb({ gate: ON });

        assert.equal(await handlers.onYield({}, api, context(true)), undefined);
    });

    it("asks for nothing when the gate feature is off", async () => {
        const { handlers, api, context } = fakeWeb({ gate: ON, settings: { gate: false } });

        assert.equal(await handlers.onYield({}, api, context()), undefined);
    });

    it("asks for a disarm step when plan mode blocks a tool call", async () => {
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
        const { handlers, api, context } = fakeWeb({ gate: ON, entries });
        const result = asks(await handlers.afterTools(1, [9], api, context()));

        assert.deepEqual(result?.tasks[0].input, { disarm: true });
    });

    it("asks for nothing when another hook blocks a call", async () => {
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
        const { handlers, api, context } = fakeWeb({ gate: ON, entries });

        assert.equal(await handlers.afterTools(1, [9], api, context()), undefined);
    });
});

group("the step task", () => {
    const ask = async (fake: ReturnType<typeof fakeWeb>) => {
        const result = (await fake.handlers.onYield({}, fake.api, fake.context())) as {
            tasks: Asked[];
        };

        return result.tasks[0];
    };

    it("continues while tasks remain, and stores the run state in the gate document", async () => {
        const fake = fakeWeb({ gate: ON, list: [{ text: "one", status: "pending" }] });

        await fake.runStep(await ask(fake));

        assert.deepEqual(fake.outcome(), {
            status: "terminal",
            outcome: { status: "completed", result: { continue: continueMessage(1, ON) } },
        });
        assert.deepEqual(gateDoc(fake).run, { count: 1, answers: ["42"] });
        // The continuation tells the row its count: the gate itself is unchanged.
        assert.deepEqual(fake.sent, [{ name: "todos-gate", data: { conversation: 7, gate: ON, count: 1 } }]);
    });

    it("counts past 1 and stops at the cap, so a later write lands", async () => {
        const fake = fakeWeb({ gate: { ...ON, cap: 2 }, list: [{ text: "one", status: "pending" }] });

        await fake.runStep(await ask(fake));
        fake.setLive(43);
        await fake.runStep(await ask(fake));

        assert.equal(gateDoc(fake).run?.count, 2);

        fake.setLive(44);
        await fake.runStep(await ask(fake));

        assert.deepEqual(fake.outcome(), { status: "terminal", outcome: { status: "completed", result: null } });
        // The 3rd answer changed nothing: the cap stopped it before the ring.
        assert.deepEqual(gateDoc(fake).run, { count: 2, answers: ["43", "42"], ended: "cap" });
        // The end reaches the row once: the next answer at the cap says nothing again.
        assert.deepEqual(fake.sent.at(-1), {
            name: "todos-gate",
            data: { conversation: 7, gate: { ...ON, cap: 2 }, count: 2, ended: "cap" },
        });
        const sent = fake.sent.length;

        fake.setLive(45);
        await fake.runStep(await ask(fake));
        assert.equal(fake.sent.length, sent);
    });

    it("says once that the loop finished when every task is done", async () => {
        const fake = fakeWeb({
            gate: { ...ON, run: { count: 2, answers: ["43", "42"] } },
            list: [{ text: "one", status: "done" }],
        });

        await fake.runStep(await ask(fake));

        assert.deepEqual(fake.sent, [
            { name: "todos-gate", data: { conversation: 7, gate: ON, count: 0, ended: "done" } },
        ]);
        assert.deepEqual(gateDoc(fake).run, { count: 0, answers: [], ended: "done" });

        // A later answer at the same end says nothing new.
        fake.setLive(44);
        await fake.runStep(await ask(fake));
        assert.equal(fake.sent.length, 1);
    });

    it("ignores the cap when uncapped", async () => {
        const fake = fakeWeb({ gate: { ...ON, cap: 1, uncapped: true }, list: [{ text: "one", status: "pending" }] });

        await fake.runStep(await ask(fake));
        fake.setLive(43);
        await fake.runStep(await ask(fake));

        assert.equal(gateDoc(fake).run?.count, 2);
    });

    it("does not continue when every task is done", async () => {
        const fake = fakeWeb({ gate: ON, list: [{ text: "one", status: "done" }] });

        await fake.runStep(await ask(fake));

        assert.deepEqual(fake.outcome(), { status: "terminal", outcome: { status: "completed", result: null } });
        // Nothing is left, so the loop state is cleared, and a task added later starts a new loop.
        assert.deepEqual(gateDoc(fake).run, { count: 0, answers: [] });
    });

    it("continues while a subtask is pending, even under a done task", async () => {
        const fake = fakeWeb({
            gate: ON,
            list: [
                {
                    text: "parent",
                    status: "done",
                    subtasks: [{ text: "step", status: "pending" }],
                },
            ],
        });

        await fake.runStep(await ask(fake));

        // The parent is done, but its step is not: the loop goes on, so a step is never lost under a tick.
        assert.deepEqual(fake.outcome(), {
            status: "terminal",
            outcome: { status: "completed", result: { continue: continueMessage(1, ON) } },
        });
    });

    it("stops the loop when the list is cleared to empty through the route", async () => {
        const fake = fakeWeb({ gate: ON, list: [{ text: "one", status: "pending" }] });

        // The panel's Clear unfinished: the whole list, with only the done tasks kept - here none.
        await fake.routes.get("POST tasks/:conversation")!(fake.request(7, { body: { items: [], rev: 0 } }));

        const stored = fake.docs.get(fake.key(Tasks.definition.kind)) as {
            items: Task[];
            rev: number;
            touchedAt?: number;
        };

        // The stamp is the clock's, so the test checks that it moved with the change, not its value.
        assert.deepEqual({ items: stored.items, rev: stored.rev }, { items: [], rev: 1 });
        assert.equal(typeof stored.touchedAt, "number");

        await fake.runStep(await ask(fake));

        // Nothing remains, so the step continues no run, and the next arming starts with a fresh count.
        assert.deepEqual(fake.outcome(), { status: "terminal", outcome: { status: "completed", result: null } });
        assert.deepEqual(gateDoc(fake).run, { count: 0, answers: [] });
    });

    it("drops its continuation when new owner input is queued", async () => {
        const fake = fakeWeb({ gate: ON, list: [{ text: "one", status: "pending" }] });

        await fake.runStep(await ask(fake));

        // The step did decide to continue: with no owner input, the harness takes that continuation.
        assert.equal(concluded(fake.outcome()), continueMessage(1, ON));

        // A queued steer, a queued followUp, or a pending reset each drop it, so the owner's input runs first
        // (ADR 0003, rule 9). Each case fails if a continuation is taken in that state.
        for (const inbox of [
            [{ mode: "steer" }],
            [{ mode: "followUp" }],
            [{ mode: "write", entry: { head: "self" } }],
        ] as InboxItem[][]) {
            assert.equal(concluded(fake.outcome(), inbox), undefined, JSON.stringify(inbox));
        }
    });

    it("does not continue twice for the same answer", async () => {
        const fake = fakeWeb({ gate: ON, list: [{ text: "one", status: "pending" }] });

        await fake.runStep(await ask(fake));
        await fake.runStep(await ask(fake));

        assert.equal(gateDoc(fake).run?.count, 1);
        assert.deepEqual(fake.outcome(), { status: "terminal", outcome: { status: "completed", result: null } });
    });

    it("clears a gate left on when the gate feature is off", async () => {
        const fake = fakeWeb({ gate: ON, list: [{ text: "one", status: "pending" }], settings: { gate: false } });
        // A step that was already queued when the feature went off: the hook would not ask for it now.
        const step = fake.extension.tasks!.find((each) => each.definition.name === "todos.gate-step")!;

        await fake.runStep({ task: step, input: {} });

        assert.deepEqual(fake.outcome(), { status: "terminal", outcome: { status: "completed", result: null } });
        assert.equal(gateDoc(fake).on, false);
        assert.deepEqual(gateDoc(fake).run, { count: 0, answers: [] });
        // The gate went off behind the panel's back, so the tabs hear it.
        assert.deepEqual(fake.sent, [
            { name: "todos-gate", data: { conversation: 7, gate: { on: false, cap: 5, uncapped: false } } },
        ]);
    });

    it("takes the settings' cap for a gate that never set one, and does not copy it in", async () => {
        const fake = fakeWeb({ gate: { on: true }, settings: { cap: 2 }, list: [{ text: "one", status: "pending" }] });

        await fake.runStep(await ask(fake));

        // The run continues at the settings' cap 2...
        assert.equal(gateDoc(fake).run?.count, 1);
        assert.deepEqual(fake.outcome(), {
            status: "terminal",
            outcome: {
                status: "completed",
                result: { continue: continueMessage(1, { on: true, cap: 2, uncapped: false }) },
            },
        });
        // ...and the document still has no cap of its own, so the gear's next cap reaches it too.
        assert.equal(gateDoc(fake).cap, undefined);
    });

    it("keeps the count across generation tasks, so the cap still applies", async () => {
        const fake = fakeWeb({ gate: { ...ON, cap: 2 }, list: [{ text: "one", status: "pending" }] });

        // Each answer is a new generation task: Pi Durable hands the run over at each continuation (handOver).
        fake.setLive(42, 1);
        await fake.runStep(await ask(fake));
        fake.setLive(43, 2);
        await fake.runStep(await ask(fake));

        assert.equal(gateDoc(fake).run?.count, 2);

        fake.setLive(44, 3);
        await fake.runStep(await ask(fake));

        assert.deepEqual(fake.outcome(), { status: "terminal", outcome: { status: "completed", result: null } });
        assert.deepEqual(gateDoc(fake).run, { count: 2, answers: ["43", "42"], ended: "cap" });
    });

    it("keeps the replay ring across generation tasks", async () => {
        const fake = fakeWeb({ gate: ON, list: [{ text: "one", status: "pending" }] });

        fake.setLive(42, 1);
        await fake.runStep(await ask(fake));
        // The same answer, in a new generation task: the ring still holds it, so it does not continue twice.
        fake.setLive(42, 2);
        await fake.runStep(await ask(fake));

        assert.equal(gateDoc(fake).run?.count, 1);
        assert.deepEqual(fake.outcome(), { status: "terminal", outcome: { status: "completed", result: null } });
    });

    it("turns the gate off after a continuation, when plan mode blocks a tool call", async () => {
        const entries = new Map<number, unknown>([
            [
                9,
                {
                    data: {
                        diagnostics: [
                            {
                                severity: "error",
                                code: "blocked",
                                message: "Tool call blocked: Plan mode is on: The todo_write tool can change things.",
                            },
                        ],
                    },
                },
            ],
        ]);
        const fake = fakeWeb({ gate: ON, list: [{ text: "one", status: "pending" }], entries });

        // The count first moves to 1.
        await fake.runStep(await ask(fake));
        assert.equal(gateDoc(fake).run?.count, 1);

        const disarm = (await fake.handlers.afterTools(1, [9], fake.api, fake.context())) as { tasks: Asked[] };
        await fake.runStep(disarm.tasks[0]);

        // The same end as Stop loop: the gate is off, and the loop state is cleared.
        assert.equal(gateDoc(fake).on, false);
        assert.deepEqual(gateDoc(fake).run, { count: 0, answers: [] });
        // The overview's badge reads the gate, so the disarm is sent to the tabs, after the continuation's count.
        assert.deepEqual(fake.sent, [
            { name: "todos-gate", data: { conversation: 7, gate: ON, count: 1 } },
            { name: "todos-gate", data: { conversation: 7, gate: { on: false, cap: 5, uncapped: false } } },
        ]);

        // Then the hook asks for nothing, whatever the ring would say.
        fake.setLive(43);
        assert.equal(await fake.handlers.onYield({}, fake.api, fake.context()), undefined);
    });
});

group("the gate routes", () => {
    it("reads the defaults for a session with no gate", async () => {
        const { routes, request } = fakeWeb();

        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(7)), {
            on: false,
            cap: DEFAULT_CAP,
            uncapped: false,
            count: 0,
        });
    });

    it("carries the loop's count in the read, and not the ring", async () => {
        const { routes, request } = fakeWeb({ gate: { ...ON, run: { count: 2, answers: ["42"] } } });

        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(7)), {
            on: true,
            cap: DEFAULT_CAP,
            uncapped: false,
            count: 2,
        });
    });

    it("writes the gate, then reads it back", async () => {
        const { routes, request } = fakeWeb();
        const next = { on: true, cap: 3, uncapped: true };

        assert.deepEqual(await routes.get("POST tasks/:conversation/gate")!(request(7, { body: next })), next);
        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(7)), { ...next, count: 0 });
    });

    it("sends no event on a read", async () => {
        const { routes, request, sent } = fakeWeb();

        await routes.get("GET tasks/:conversation/gate")!(request(7));

        assert.deepEqual(sent, []);
    });

    it("sends the gate event on each write that changes the gate", async () => {
        const { routes, request, sent } = fakeWeb();
        const post = (body: unknown) => routes.get("POST tasks/:conversation/gate")!(request(7, { body }));

        // Arm, change the cap, change uncapped, disarm: each one is news for the overview's rail.
        await post({ on: true });
        await post({ cap: 2 });
        await post({ uncapped: true });
        await post({ on: false });

        assert.deepEqual(sent, [
            { name: "todos-gate", data: { conversation: 7, gate: { on: true, cap: 5, uncapped: false } } },
            { name: "todos-gate", data: { conversation: 7, gate: { on: true, cap: 2, uncapped: false } } },
            { name: "todos-gate", data: { conversation: 7, gate: { on: true, cap: 2, uncapped: true } } },
            { name: "todos-gate", data: { conversation: 7, gate: { on: false, cap: 2, uncapped: true } } },
        ]);
    });

    it("sends nothing when a write changes nothing", async () => {
        const { routes, request, sent } = fakeWeb({ gate: ON });

        await routes.get("POST tasks/:conversation/gate")!(request(7, { body: { on: true } }));

        assert.deepEqual(sent, []);
    });

    it("stores only the fields the body gives, so a session that only armed follows the gear", async () => {
        const { routes, request, docs, key } = fakeWeb();

        assert.deepEqual(await routes.get("POST tasks/:conversation/gate")!(request(7, { body: { on: true } })), {
            on: true,
            cap: DEFAULT_CAP,
            uncapped: false,
        });

        const stored = docs.get(key(GateDoc.definition.kind)) as StoredGate;

        assert.equal(stored.on, true);
        // Absent, not copied from the settings: the effective cap is the settings' at every read.
        assert.equal("cap" in stored, false);
        assert.equal("uncapped" in stored, false);
    });

    it("answers the effective gate for an empty body, and writes nothing", async () => {
        const { routes, request, docs, key } = fakeWeb({ gate: { on: true }, settings: { cap: 9 } });

        assert.deepEqual(await routes.get("POST tasks/:conversation/gate")!(request(7, { body: {} })), {
            on: true,
            cap: 9,
            uncapped: false,
        });
        assert.deepEqual(docs.get(key(GateDoc.definition.kind)), { on: true });
    });

    it("follows the gear's cap in a session that never chose one, and keeps a chosen one", async () => {
        const { routes, request } = fakeWeb();
        const postGate = (body: unknown) => routes.get("POST tasks/:conversation/gate")!(request(7, { body }));
        const readGate = async () => (await routes.get("GET tasks/:conversation/gate")!(request(7))) as GateState;
        const gear = (cap: number) =>
            routes.get("POST task-settings/:conversation")!(
                request(7, { body: { gate: true, overview: true, cap, uncapped: false, cleanDays: 7 } }),
            );

        // Arming writes only the switch, so the cap is the gear's at every read.
        await postGate({ on: true });
        await gear(9);
        assert.equal((await readGate()).cap, 9);

        // The person's own choice overrides the gear for this session.
        await postGate({ cap: 3 });
        await gear(12);
        assert.equal((await readGate()).cap, 3);
    });

    it("keeps the loop state when only the cap changes", async () => {
        const loop = { count: 2, answers: ["42", "41"] };
        const { routes, request, docs, key } = fakeWeb({ gate: { ...ON, run: loop } });

        await routes.get("POST tasks/:conversation/gate")!(request(7, { body: { cap: 7 } }));

        const stored = docs.get(key(GateDoc.definition.kind)) as StoredGate;
        assert.deepEqual(stored.run, loop);
        assert.equal(stored.cap, 7);
    });

    it("starts a new loop when the gate is armed or disarmed", async () => {
        const loop = { count: 2, answers: ["42", "41"] };
        const { routes, request, docs, key } = fakeWeb({ gate: { ...ON, run: loop } });
        const post = (body: unknown) => routes.get("POST tasks/:conversation/gate")!(request(7, { body }));
        const stored = () => docs.get(key(GateDoc.definition.kind)) as StoredGate;

        // Disarm, as Stop loop does.
        await post({ on: false });
        assert.deepEqual(stored().run, { count: 0, answers: [] });

        // Arm again: the count starts over.
        docs.set(key(GateDoc.definition.kind), { on: false, cap: 5, uncapped: false, run: loop });
        await post({ on: true });
        assert.deepEqual(stored().run, { count: 0, answers: [] });
    });

    it("keeps each session's gate apart", async () => {
        const { routes, request } = fakeWeb();

        await routes.get("POST tasks/:conversation/gate")!(request(7, { body: ON }));

        assert.deepEqual(await routes.get("GET tasks/:conversation/gate")!(request(8)), {
            on: false,
            cap: DEFAULT_CAP,
            uncapped: false,
            count: 0,
        });
    });

    it("answers 400 for a gate it cannot store", async () => {
        const { routes, request } = fakeWeb();

        await assert.rejects(
            routes.get("POST tasks/:conversation/gate")!(request(7, { body: { on: true, cap: 0 } })),
            /cap must be a whole number from 1 to 50/,
        );
        await assert.rejects(
            routes.get("POST tasks/:conversation/gate")!(request(7, { body: { on: "yes" } })),
            /on must be true or false/,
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
