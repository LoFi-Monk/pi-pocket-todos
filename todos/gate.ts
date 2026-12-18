/**
 * Work until done: the opt-in gate that sends Pi on after an answer while tasks remain. It has its own
 * conversation-scoped document for its settings, a generation hook that continues the run, and the routes that
 * the panel reads and writes it with. It never touches the task list or its shape.
 */
import { defineDoc, GenerationTask, hook, LiveDoc, ToolResultEntry } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";

import type { Host, Web, WebRequest } from "../_pocket.d.ts";
import { MAX_TASKS, Tasks } from "./core.ts";

/** The gate's settings for one session. */
export type GateState = { on: boolean; cap: number; uncapped: boolean };

/** The number of continuations a run takes when the person sets no other cap. */
export const DEFAULT_CAP = 5;

/**
 * The gate's settings, in their own document: the list and its revision stay exactly as they are. A fork starts
 * with its own gate, off, because a fork is a new decision about continuing (ADR 0004).
 */
export const GateDoc = defineDoc<GateState>({
    kind: "x.todos.gate",
    version: 1,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ on: false, cap: DEFAULT_CAP, uncapped: false }),
    checkpointWhen: () => false,
});

/** The gate as it is stored: off, cap 5, capped when the document is absent or a field is. */
export function gateOf(stored: GateState | undefined): GateState {
    return {
        on: stored?.on === true,
        cap: typeof stored?.cap === "number" ? stored.cap : DEFAULT_CAP,
        uncapped: stored?.uncapped === true,
    };
}

/**
 * The gate from what the panel sends: all 3 fields, checked. The cap is a whole number from 1 to the list's own
 * limit: one continuation is for at least one task, and a list holds at most that many.
 */
export function cleanGate(value: unknown): GateState {
    const gate = value as { on?: unknown; cap?: unknown; uncapped?: unknown } | null;

    if (typeof gate?.on !== "boolean") {
        throw new Error("on must be true or false.");
    }

    const cap = gate.cap;

    if (typeof cap !== "number" || !Number.isInteger(cap) || cap < 1 || cap > MAX_TASKS) {
        throw new Error(`cap must be a whole number from 1 to ${MAX_TASKS}.`);
    }

    if (typeof gate.uncapped !== "boolean") {
        throw new Error("uncapped must be true or false.");
    }

    return { on: gate.on, cap, uncapped: gate.uncapped };
}

/**
 * What one run remembers between its hook calls, kept in `api.memo`: how many continuations it took, the last
 * answers that got one, and whether a plan-mode block ended the loop.
 */
export type RunState = { count: number; answers: string[]; disarmed?: true };

const EMPTY: RunState = { count: 0, answers: [] };

/** The memo's name for the run state. */
export const RUN_MEMO = "todos.gate.run";

/**
 * How many answers the replay ring keeps. A restart replays only the current call, so one would do; keeping the
 * last 4 means an older call that a restart replays still finds its answer after a few more continuations.
 */
export const RING = 4;

/** What the hook must decide on, gathered from the documents, the host, and the context. */
export type Step = {
    gate: GateState;
    state: RunState;
    /** The entry of the answer this call is for, or undefined when the run does not name it. */
    answer: string | undefined;
    /** Tasks that are pending or active.
     */
    remaining: number;
    /** The host's reason that Pi cannot start work now, such as a spend limit. */
    held: string | undefined;
    aborted: boolean;
};

/**
 * Whether this hook call continues the run, and the run state after it. It continues only when the gate is on,
 * tasks remain, the host holds nothing back, the answer is not already in the ring, and the cap is not reached.
 * The answer enters the ring only when the call continues, so a replay of it finds it there and stops.
 */
export function nextStep(step: Step): { go: boolean; state: RunState } {
    const stop = { go: false, state: step.state };

    if (step.aborted) {
        return stop;
    }

    if (!step.gate.on || step.state.disarmed === true) {
        return stop;
    }

    // Without the answer's id a replay cannot be told apart from a new call, so it never continues.
    if (step.answer === undefined || step.state.answers.includes(step.answer)) {
        return stop;
    }

    if (step.held !== undefined || step.remaining === 0) {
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

    return `Tasks remain on your task list. Continue with the next task, in order, and mark each task done as soon as it is finished. Work until done: ${limit}.`;
}

/** A harness-written block's diagnostic code, and the plan mode reason's first words (plan.ts). */
const BLOCKED = "blocked";
const PLAN_MODE = /plan mode/i;

/**
 * The generation hook. `onYield` continues the run; `afterTools` reads the round's tool results, and a call that
 * plan mode blocked ends the loop for the run.
 */
export function gateHook(host: Host) {
    return hook(GenerationTask, {
        // A block is an error result that the harness writes, with a `blocked` diagnostic (hooks.md). Plan mode
        // blocks a call with a reason that starts "Plan mode is on:", so the message tells it from another hook's
        // block. The memo reaches onYield because both hooks run in the same generation task.
        afterTools: async (_assistant, results, api, context) => {
            const gate = gateOf(await api.snapshot(GateDoc, api.conversationId, context));

            if (!gate.on) {
                return undefined;
            }

            const state = (await api.memo<RunState>(RUN_MEMO, context)) ?? EMPTY;

            for (const result of results) {
                const entry = await api.entry(ToolResultEntry, result, context);
                const blocked = entry?.data.diagnostics.some(
                    (diagnostic) => diagnostic.code === BLOCKED && PLAN_MODE.test(diagnostic.message),
                );

                if (blocked) {
                    await api.memo<RunState>(RUN_MEMO, { ...state, disarmed: true }, context);

                    return undefined;
                }
            }

            return undefined;
        },
        onYield: async (_answer, api, context) => {
            const gate = gateOf(await api.snapshot(GateDoc, api.conversationId, context));
            const list = await api.snapshot(Tasks, api.conversationId, context);
            // The answer's entry names this call while the answer's tasks decide: the run keeps it in pi.live.
            const live = await api.snapshot(LiveDoc, api.conversationId, context);
            const state = (await api.memo<RunState>(RUN_MEMO, context)) ?? EMPTY;
            const answer = live?.run?.yield?.answer;

            const step = nextStep({
                gate,
                state,
                answer: answer === undefined ? undefined : String(answer),
                remaining: (list?.items ?? []).filter((task) => task.status !== "done").length,
                held: host.heldBack(api.conversationId),
                aborted: context.abortSignal?.aborted === true,
            });

            if (!step.go) {
                return undefined;
            }

            await api.memo<RunState>(RUN_MEMO, step.state, context);

            return { kind: "continue", continue: continueMessage(step.state.count, gate) };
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

        return gateOf(await request.snapshot(GateDoc, conversation, request.context));
    });

    web.route("POST", "tasks/:conversation/gate", async (request) => {
        const conversation = sessionOf(request);
        let next: GateState;

        try {
            next = cleanGate(request.body);
        } catch (failure) {
            throw web.error(400, failure instanceof Error ? failure.message : "Invalid gate.");
        }

        // The whole setting is written at once: there is no revision, because the last choice wins for a switch.
        return request.commit(async (tx) => {
            Object.assign(await tx.doc(GateDoc, conversation), next);

            return next;
        });
    });
}
