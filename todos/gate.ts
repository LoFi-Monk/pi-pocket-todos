/**
 * Persist: the opt-in gate that sends Pi on after an answer while tasks remain. It has its own
 * conversation-scoped document for its settings and for what a run has done, a generation hook that asks for the
 * continuation, and the routes that the panel reads and writes it with. It never touches the task list or its shape.
 */
import {
    defineDoc,
    defineTask,
    GenerationTask,
    hook,
    hookTask,
    LiveDoc,
    ToolResultEntry,
} from "@earendil-works/pi-durable";
import type { ConversationId, YieldDecision } from "@earendil-works/pi-durable";

import type { Host, Web, WebRequest } from "../_pocket.d.ts";
import { MAX_TASKS, Tasks, walk } from "./core.ts";
import { DEFAULT_SETTINGS, SettingsDoc, settingsOf } from "./settings.ts";
import type { Settings } from "./settings.ts";

/** The gate's settings for one session. */
export type GateState = { on: boolean; cap: number; uncapped: boolean };

/**
 * The event that a gate change sends to the browser module: the overview's rail badge reads the gate, so it must
 * hear of a cap, uncapped, or on/off change without a reload. The name follows `todos-settings`.
 */
export const GATE_EVENT = "todos-gate";

/**
 * What a `todos-gate` event carries: the effective gate, and - from the loop's step - the continuation count, and the
 * reason when it ended. A gate write sends only the gate, as it always did.
 */
export type GateNews = {
    conversation: ConversationId;
    gate: GateState;
    count?: number;
    ended?: LoopEnd;
};

/**
 * What one arming of the gate remembers, under the gate's `run`: how many continuations the loop took, the last
 * answers that got one, and why it ended when it did. It is not keyed by the run's task: a continuation hands the run
 * to a new generation task (Pi Durable's `handOver`), so the task id changes at every answer. The loop's reset points
 * are the gate going on or off, and the list having no task left. `ended` is display bookkeeping: it lets the loop's
 * end reach the panel once, not at every answer after it.
 */
export type RunState = { count: number; answers: string[]; ended?: LoopEnd };

/** Why a loop ended: every task is done, or the cap stopped it. */
export type LoopEnd = "done" | "cap";

/** A fresh loop state: no continuation yet. */
export const emptyRun = (): RunState => ({ count: 0, answers: [] });

/**
 * The gate document: the person's settings, each field only once they chose it, and the loop state beside them.
 * A field that is absent is not the session's to set: it reads from the settings (gateOf), so a session that only
 * armed follows the gear's cap.
 */
export type StoredGate = { on?: boolean; cap?: number; uncapped?: boolean; run?: RunState };

/** The loop's continuation count, as the Persist row shows it: 0 when no loop has run. */
export const countOf = (stored: StoredGate | undefined): number => stored?.run?.count ?? 0;

/**
 * The gate's settings and run state, in their own document: the list and its revision stay exactly as they are.
 * A fork starts with its own gate, off, because a fork is a new decision about continuing (ADR 0004).
 * A document's initial value cannot read another document, so the settings' defaults reach a new gate when it is
 * read (gateOf) and when it is written (the route's POST), never here.
 */
export const GateDoc = defineDoc<StoredGate>({
    kind: "x.todos.gate",
    version: 1,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    // Empty: every field a person did not choose reads from the settings, never from a copy made here.
    initial: () => ({}),
    checkpointWhen: () => false,
});

/** The gate that a session starts with: off, at the settings' default cap and uncapped flag. */
export function startGate(settings: Settings): GateState {
    return { on: false, cap: settings.cap, uncapped: settings.uncapped };
}

/**
 * The gate's settings as they are stored: off when the document is absent or a field is, and a missing cap or
 * uncapped flag reads from the settings' defaults, not from a literal.
 */
export function gateOf(
    stored: Partial<GateState> | undefined,
    start: GateState = startGate(DEFAULT_SETTINGS),
): GateState {
    return {
        on: stored?.on === true,
        cap: typeof stored?.cap === "number" ? stored.cap : start.cap,
        uncapped: typeof stored?.uncapped === "boolean" ? stored.uncapped : start.uncapped,
    };
}

/** The gate read's answer: the effective gate, and the loop's count for the row. */
export type GateRead = GateState & { count: number };

/** A write's fields: only those the person touched. */
export type GatePatch = Partial<GateState>;

/**
 * The fields from what the panel sends: any of on, cap, and uncapped, each checked only when it is there. A field
 * that is absent is not this write's to change: the document keeps what it had, and the rest reads from the
 * settings. An empty body is a write that changes nothing, and it answers the effective gate. The cap is a whole
 * number from 1 to the list's own limit: one continuation is for at least one task, and a list holds at most that
 * many.
 */
export function cleanGate(value: unknown): GatePatch {
    const gate = value as { on?: unknown; cap?: unknown; uncapped?: unknown } | null;
    const patch: GatePatch = {};

    if (gate?.on !== undefined) {
        if (typeof gate.on !== "boolean") {
            throw new Error("on must be true or false.");
        }

        patch.on = gate.on;
    }

    if (gate?.cap !== undefined) {
        const cap = gate.cap;

        if (typeof cap !== "number" || !Number.isInteger(cap) || cap < 1 || cap > MAX_TASKS) {
            throw new Error(`cap must be a whole number from 1 to ${MAX_TASKS}.`);
        }

        patch.cap = cap;
    }

    if (gate?.uncapped !== undefined) {
        if (typeof gate.uncapped !== "boolean") {
            throw new Error("uncapped must be true or false.");
        }

        patch.uncapped = gate.uncapped;
    }

    return patch;
}

/**
 * How many answers the replay ring keeps. A restart replays only the current call, so one would do; keeping the
 * last 4 means an older call that a restart replays still finds its answer after a few more continuations.
 */
export const RING = 4;

/** What the task decides on: the settings, the loop's state so far, the answer's id, and the tasks left. */
export type Step = {
    gate: GateState;
    state: RunState;
    /** The entry of the answer this call is for, or undefined when the run does not name it. */
    answer: string | undefined;
    /** Tasks that are pending or active. */
    remaining: number;
};

/**
 * Whether this call continues the run, and the loop state after it. It continues only when the gate is on, tasks
 * remain, the answer is not already in the ring, and the cap is not reached. The answer enters the ring only when
 * the call continues, so a replay of it finds it there and stops.
 */
export function nextStep(step: Step): { go: boolean; state: RunState } {
    const stop = { go: false, state: step.state };

    if (!step.gate.on) {
        return stop;
    }

    // Without the answer's id a replay cannot be told apart from a new call, so it never continues.
    if (step.answer === undefined || step.state.answers.includes(step.answer)) {
        return stop;
    }

    if (step.remaining === 0) {
        return stop;
    }

    if (!step.gate.uncapped && step.state.count >= step.gate.cap) {
        return stop;
    }

    return {
        go: true,
        state: {
            count: step.state.count + 1,
            answers: [step.answer, ...step.state.answers].slice(0, RING),
        },
    };
}

/** The message that sends Pi on: what is left, and which continuation this is. */
export function continueMessage(count: number, gate: GateState): string {
    const limit = gate.uncapped ? `continuation ${count}, uncapped` : `continuation ${count} of ${gate.cap}`;

    return `Tasks remain on your task list. Continue with the next task, in order, and mark each task done as soon as it is finished. Persist: ${limit}.`;
}

/** A harness-written block's diagnostic code, and the plan mode reason's first words (plan.ts). */
const BLOCKED = "blocked";
const PLAN_MODE = /plan mode/i;

/** The terminal state of a step, with its result: a continuation, or nothing. */
function terminal(result: YieldDecision | null) {
    return { status: "terminal" as const, outcome: { status: "completed" as const, result } };
}

/** What the step task is asked to do: decide the continuation, or only record the plan-mode disarm. */
export type GateStepInput = { disarm?: true };

/**
 * The step task, a child of the generation that asks for it. It decides in 1 commit: it reads the gate document,
 * writes the loop state (count, ring) and stores its decision as its own outcome in the same commit, so a replay
 * can never take a continuation twice.
 *
 * The state is in a document, not in `api.memo`, because a memo is first-write-wins: a second write to a name does
 * nothing (TaskRuntime.memo says so), so a count kept there would stop at 1 and the cap would never be reached.
 *
 * It is built with the extension's `web`, because a task has no event sender of its own and a step that turns the
 * gate off (a plan-mode block, a turned-off feature) must tell the overview's rail.
 */
export function gateStep(web: Web) {
    return defineTask<GateStepInput, { phase: "decide" }, YieldDecision | null>({
        name: "todos.gate-step",
        version: 1,
        initial: () => ({ phase: "decide" }),
        phases: {
            decide: async (task, runtime, context) => {
                const conversation = runtime.conversationId;
                // The settings decide whether the gate feature is on at all, and what a new run starts with.
                const settings = settingsOf(await runtime.snapshot(SettingsDoc, conversation, context));
                // The answer comes from the live state, which the commit cannot read.
                const live = await runtime.snapshot(LiveDoc, conversation, context);
                const answer = live?.run?.yield?.answer;
                const list = await runtime.snapshot(Tasks, conversation, context);
                // A subtask is a task line: a pending step keeps the loop going, also under a done parent.
                const remaining = walk(list?.items ?? []).filter((each) => each.status !== "done").length;
                // The gate as it stands after a turn-off, when it was on: what the tabs must hear, sent after the
                // commit, so a rolled-back commit sends nothing.
                let changed: GateState | undefined;
                // What the row must hear from the loop itself: a new count, or why it ended.
                let news: GateNews | undefined;

                const decision = await runtime.commit(async (tx) => {
                    const doc = await tx.doc(GateDoc, conversation);

                    // The same end as Stop loop: the gate goes off, and the next arming starts a new loop.
                    const turnOff = () => {
                        const wasOn = doc.on === true;
                        doc.on = false;
                        doc.run = emptyRun();

                        if (wasOn) {
                            changed = gateOf(doc, startGate(settings));
                        }
                    };

                    if (task.input.disarm === true) {
                        turnOff();

                        return terminal(null);
                    }

                    if (!settings.gate) {
                        // The feature is off: no continuation, and a gate left on is cleared as Stop loop does.
                        turnOff();

                        return terminal(null);
                    }

                    if (doc.on !== true) {
                        return terminal(null);
                    }

                    // A gate that was never set takes the cap and uncapped flag of the settings' defaults.
                    const gate = gateOf(doc, startGate(settings));
                    const state = doc.run ?? emptyRun();

                    // Nothing is left: the loop is over, so the next one starts with a fresh count. A loop that
                    // ran says once that every task is done; the marker keeps it from saying it at every answer.
                    if (remaining === 0) {
                        if (state.count > 0 && state.ended !== "done") {
                            doc.run = { ...emptyRun(), ended: "done" };
                            news = { conversation, gate, count: 0, ended: "done" };
                        } else {
                            doc.run = state.ended === "done" ? state : emptyRun();
                        }

                        return terminal(null);
                    }

                    const step = nextStep({
                        gate,
                        state,
                        answer: answer === undefined ? undefined : String(answer),
                        remaining,
                    });

                    if (!step.go) {
                        // The cap is the reason to name when it stopped the loop: once, not at every answer after.
                        if (
                            answer !== undefined &&
                            !gate.uncapped &&
                            step.state.count >= gate.cap &&
                            step.state.ended !== "cap"
                        ) {
                            doc.run = { ...step.state, ended: "cap" };
                            news = { conversation, gate, count: step.state.count, ended: "cap" };
                        }

                        return terminal(null);
                    }

                    // Only the loop state is written: a cap the person never chose stays absent, so the gear's
                    // cap still reaches this session at every read.
                    doc.run = step.state;
                    news = { conversation, gate, count: step.state.count };

                    return terminal({ continue: continueMessage(step.state.count, gate) });
                }, context);

                if (changed !== undefined) {
                    web.send(GATE_EVENT, { conversation, gate: changed });
                }

                if (news !== undefined) {
                    web.send(GATE_EVENT, news);
                }

                return decision;
            },
        },
        abort: (_task, runtime, context) =>
            runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
    });
}

/** The step task that `gateStep` builds: the hook asks for this very task, the one the extension registers. */
type GateStepTask = ReturnType<typeof gateStep>;

/**
 * The generation hook. `onYield` asks for a step while the gate is on, the run is not aborted, and the host holds
 * nothing back; `afterTools` reads the round's tool results, and a call that plan mode blocked asks for a step that
 * disarms the run.
 */
export function gateHook(host: Host, step: GateStepTask) {
    return hook(GenerationTask, {
        // A block is an error result that the harness writes, with a `blocked` diagnostic (hooks.md). Plan mode
        // blocks a call with a reason that starts "Plan mode is on:", so the message tells it from another hook's
        // block.
        afterTools: async (_assistant, results, api, context) => {
            const settings = settingsOf(await api.snapshot(SettingsDoc, api.conversationId, context));

            if (!settings.gate) {
                return undefined;
            }

            const gate = gateOf(await api.snapshot(GateDoc, api.conversationId, context), startGate(settings));

            if (!gate.on) {
                return undefined;
            }

            for (const result of results) {
                const entry = await api.entry(ToolResultEntry, result, context);
                const blocked = entry?.data.diagnostics.some(
                    (diagnostic) => diagnostic.code === BLOCKED && PLAN_MODE.test(diagnostic.message),
                );

                if (blocked) {
                    return { tasks: [hookTask(step, { disarm: true })] };
                }
            }

            return undefined;
        },
        onYield: async (_answer, api, context) => {
            const settings = settingsOf(await api.snapshot(SettingsDoc, api.conversationId, context));
            const gate = gateOf(await api.snapshot(GateDoc, api.conversationId, context), startGate(settings));

            // The hook checks what the task cannot: the person's settings, the host's spend limit, and an abort.
            if (!settings.gate || !gate.on || context.abortSignal?.aborted === true) {
                return undefined;
            }

            if (host.heldBack(api.conversationId) !== undefined) {
                return undefined;
            }

            return { kind: "tasks", tasks: [hookTask(step, {})] };
        },
    });
}

/** The 2 routes that the panel reads and writes the gate with. */
export function registerGateRoutes(web: Web) {
    // The same rule as the list routes': the session must be one this person can see.
    const sessionOf = (request: WebRequest): ConversationId => {
        const id = Number(request.params.conversation);
        const seen = request.sessions().some((session) => session.id === id);

        if (!Number.isSafeInteger(id) || id <= 0 || !seen) {
            throw web.error(404, "No such session.");
        }

        return id as unknown as ConversationId;
    };

    web.route("GET", "tasks/:conversation/gate", async (request) => {
        const conversation = sessionOf(request);
        const settings = settingsOf(await request.snapshot(SettingsDoc, conversation, request.context));
        const doc = await request.snapshot(GateDoc, conversation, request.context);

        // The effective gate, and how many continuations the loop took: the row shows the count, and the ring is
        // still the gate's own business. A gate never set starts at the settings' defaults.
        const read: GateRead = { ...gateOf(doc, startGate(settings)), count: countOf(doc) };

        return read;
    });

    web.route("POST", "tasks/:conversation/gate", async (request) => {
        const conversation = sessionOf(request);
        let patch: GatePatch;

        try {
            patch = cleanGate(request.body);
        } catch (failure) {
            throw web.error(400, failure instanceof Error ? failure.message : "Invalid gate.");
        }

        // Only the fields the body gives are written, never the loop state, except that a change of `on` starts a
        // new loop: the count and the ring belong to one arming. A field the body leaves out is read from the
        // session's settings (gateOf), so an armed session that never chose a cap follows the gear's. The last
        // choice wins for a switch, so there is no revision.
        let changed = false;
        const saved = await request.commit(async (tx) => {
            const doc = await tx.doc(GateDoc, conversation);
            const settings = settingsOf(await tx.doc(SettingsDoc, conversation));
            const start = startGate(settings);
            const before = gateOf(doc, start);
            // The gate this write leaves behind: the patch over the document, defaults from the settings.
            const after = gateOf({ ...doc, ...patch }, start);

            if (after.on !== before.on) {
                doc.run = emptyRun();
            }

            if (patch.on !== undefined) {
                doc.on = patch.on;
            }

            if (patch.cap !== undefined) {
                doc.cap = patch.cap;
            }

            if (patch.uncapped !== undefined) {
                doc.uncapped = patch.uncapped;
            }

            changed = after.on !== before.on || after.cap !== before.cap || after.uncapped !== before.uncapped;

            // The effective gate, not the stored fields: the panel sees the merged values either way.
            return after;
        });

        // A write that changed nothing sends nothing, so a saved form is not a refresh. The overview's badge
        // reads the gate, so the tabs hear a real change without a reload.
        if (changed) {
            web.send(GATE_EVENT, { conversation, gate: saved });
        }

        return saved;
    });
}
