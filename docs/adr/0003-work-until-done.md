# ADR 0003: Work until done

Status: accepted, 2026-12-18.

## Context

A run ends at Pi's answer, even when the task list still has work: the person must type "continue" for each step. The list already says what is left, so the extension can send Pi on by itself. But an agent that continues without a bound spends turns and money with nobody watching: SPEC R9 kept the cap open, and card 7 held the feature until the module split.

Pi Durable gives a generation hook 2 places to act. `onYield(answer, api, context)` runs after each final answer, and it can return `{ kind: "continue", continue }` to append a user message and go on in the same run. A continuation starts the run's turn count over (Pi Durable's README), so the harness's own `maxTurns` does not bound this loop: the extension must. `afterTools(assistant, results, api, context)` runs after a round's tool calls, with each result's entry id.

A hook can read documents but not write them: `HookApi` has `snapshot()`, `memo()`, and entry reads, and no commit. `api.memo` is kept with the task and survives a restart, so it holds what one run must remember, and a hook that runs again after a restart finds it.

## Decision

1. **The gate has its own document.** `x.todos.gate` holds `{ on, cap, uncapped }`, with `scope: "conversation"`, `history: "latest"`, `fork: "initial"`, and version 1. Its initial value is `{ on: false, cap: 5, uncapped: false }`. The task list `x.todos.list` and its shape are never touched. A fork starts with the gate off, because a fork is a new decision about continuing (ADR 0004).
2. **The gate is off by default and the person sets it.** The panel reads and writes it with `GET` and `POST tasks/:conversation/gate`, which check that the session is one the person can see, as the list routes do. The cap is a whole number from 1 to 50: one continuation is for at least one task, and a list holds 50 at most.
3. **`onYield` continues only when all of this holds**: the gate is on; the run is not disarmed; the answer is not already in the replay ring; `host.heldBack(conversationId)` returns no reason (a spend limit stops it); at least one task is pending or active; the run is not aborted (`context.abortSignal`); and the cap is not reached, unless the person set it uncapped.
4. **The cap counts continuations of one run**, in the run's memo. The default is 5. A new message from a person starts a new run, with a new count.
5. **Uncapped is the person's explicit choice, and it warns.** The panel shows a warning that stays while `uncapped` is set, and the app's Stop is still there. The section says the gate is on, with no number, so a cap change does not change the section's text.
6. **A 4-ID replay ring stops a replayed call.** A hook can run again after a restart. The memo keeps the last 4 answer ids that got a continuation, and an id enters the ring only when the call continues. A replay finds its answer there and stops. A restart between the memo write and the continuation loses at most one continuation, and never takes one twice. The answer's id is `pi.live.run.yield.answer`, read with `api.snapshot(LiveDoc, …)`; a call that cannot name its answer does not continue.
7. **A plan-mode block disarms the run.** Plan mode blocks a call with `{ block: reason }`, and the harness writes an error result whose diagnostics hold code `blocked` with the message `Tool call blocked: <reason>` (hooks.md). `afterTools` reads the round's result entries, and a `blocked` diagnostic whose message names plan mode sets `disarmed` in the same memo. The stored gate stays as the person set it: a hook cannot write a document, and plan mode is temporary.
8. **Stop loop is the gate's own stop.** The panel's button posts `{ on: false }`. The app's Stop aborts the run, and stays separate: the extension never calls the internal abort route.
9. **A person's new input pre-empts the continuation.** The harness drops a yield continuation when a user message is queued. The extension does not use `message.sent` to disarm.
10. **The section adds one line only while the gate is on**, and the line holds no number. R7 holds while the list and the gate's on/off are unchanged.

## Consequences

- An answer is no longer always the end of a run: Pi goes on by itself while tasks remain, so a person sees up to `cap` more answers than they typed.
- The cap, and the host's spend limit, bound the loop. Uncapped has no bound from the extension.
- Pi can end the loop by marking the tasks done, or by emptying the list.
- A plan-mode block ends the loop for that run, and the next run works again.
- The panel and the hook read and write 2 documents, so the section makes 2 reads per request.
- A fork's gate starts off, so the fork does not inherit a loop that is on.
