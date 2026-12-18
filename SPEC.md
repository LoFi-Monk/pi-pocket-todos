# SPEC

What must stay true in this fork. One sentence per rule. `settled`: we agreed. `open`: we decide it later.
Why lives in the ADRs; this page never explains, so it cannot disagree with them.

## Storage

- **R1.** The document kind is `x.todos.list`, and it is never renamed: a kind is stored data. `settled`. Check: none yet.
- **R2.** A list belongs to one session, and a fork starts with the list as it is. `settled`. Check: none yet.

## The tool

- **R3.** `todo_write` replaces the whole list, and there is no read tool: a write lands only when its revision is the stored one (R8). `settled`. Check: `todos.test.ts`. See ADR 0002.
- **R4.** A task is one line of at most 200 characters with status `pending`, `active`, or `done`, and a list holds at most 50. `settled`. Check: `cleanTasks` in `todos.test.ts`.
- **R5.** The tool's annotation does not claim it is read-only, because it writes the list. `settled`. Check: none yet.

## The section

- **R6.** The `todos` section shows the whole list of the session that made the request, read from its document through the section's input, and it still gives the 3+ steps line when the list is empty. `settled`. Check: `the todos section` in `todos.test.ts`. See ADR 0001.
- **R7.** The section's text stays the same while the list and the gate's on/off are unchanged, for the provider's cache. `settled`. Check: `the todos section` in `todos.test.ts`.

## Two writers

- **R8.** The panel and the tool are 2 writers on 1 list, and a write does not silently drop the other writer's change: each write is a compare-and-set on the list revision, and a stale write changes nothing. `settled`. Check: `a stale write after a panel edit` in `todos.test.ts`. See ADR 0002.

## The gate

- **R9.** A continuation after the final answer has a cap, so the agent cannot loop: 5 by default, the session's whole number from 1 to 50, or uncapped only when the person sets it, with a warning that stays while it is. `settled`. Check: `gate.test.ts`, `todos-ui.test.ts`. See ADR 0003.
- **R14.** The gate's settings live in their own document, kind `x.todos.gate` (`on`, `cap`, `uncapped`), conversation-scoped with `fork: "initial"`: the list and its shape never hold them, and a fork starts with the gate off. `settled`. Check: `gate.test.ts`. See ADR 0003, ADR 0004.
- **R15.** The gate is off by default, and the panel reads and writes it with `GET` and `POST tasks/:conversation/gate`, which stay as they are and check that the session is one the person can see. `settled`. Check: `gate.test.ts`.
- **R16.** After an answer, the hook continues the run only when the gate is on, tasks remain (pending or active), the host holds the session back for no reason, the run is not aborted, and the cap is not reached. `settled`. Check: `gate.test.ts`. See ADR 0003.
- **R17.** A hook call that a restart replays does not continue twice: the gate document keeps the loop's count and its last 4 continued answers across answers and generation tasks, and the continuation and that write are one commit. `settled`. Check: `gate.test.ts`.
- **R18.** A tool result that plan mode blocked turns the gate off, as Stop loop does. `settled`. Check: `gate.test.ts`.
- **R19.** New owner input pre-empts a continuation, and the extension does not use `message.sent` to disarm. `settled`. Check: none yet.
- **R20.** Stop loop turns the gate off through its route, and the app's Stop stays the way to abort a run: the extension never calls the internal abort route. `settled`. Check: `todos-ui.test.ts`.
- **R21.** The section adds one line while the gate is on, with no number from it, so a cap change does not change the text. `settled`. Check: `todos.test.ts`.
- **R22.** The loop's count and ring reset only when the gate is armed or disarmed, or when no task remains. `settled`. Check: `gate.test.ts`. See ADR 0003.

## The overview

- **R22.** The overview is the route `GET overview`, which reads only `request.sessions()` and this module's own documents: it lists a session only when that session list has it, it leaves out an archived session, and it leaves out a session whose task list is empty. `settled`. Check: `overview.test.ts`. See ADR 0004.
- **R23.** It sorts uncapped runs first, then by the session's `updatedAt`, newest first, with the session id as the last tie-break. `settled`. Check: `overview.test.ts`.
- **R24.** A run is uncapped when its gate is on and uncapped; the rail badge shows `∞` when any listed run is uncapped, and otherwise the number of listed sessions with unfinished tasks. `settled`. Check: `overview.test.ts`, `overview-ui.test.ts`.
- **R25.** A row's state is `clipboard-check` when every task is done, `clipboard-clock` when a task is active, and `clipboard` otherwise. `settled`. Check: `overview.test.ts`, `overview-ui.test.ts`.
- **R26.** The rail button uses the Lucide clipboard-list icon, and a click on a row opens its session with `pocket.openConversation`. `settled`. Check: `overview-ui.test.ts`.

## Names and access

- **R10.** The extension name `todos`, the routes `GET`/`POST tasks/:conversation`, the panel id `todos`, and the event `todos` stay as they are. `settled`. Check: none yet.
- **R11.** The panel and the routes are for the owner alone, and a route checks that the session is one the person can see. `settled`. Check: `todos.test.ts`.
- **R12.** It reads no file, secret, or session content, starts no process, and uses no network. `settled`. Check: none yet.
- **R13.** The injected text holds the rule that the section refreshes before every request and that the list and its revision supersede every earlier task list, answer, and `todo_write` result, with the person's latest message deciding what to do now, the proactive trigger that uses `todo_write` for 3 or more distinct steps, several tasks, or a plan or todo list, and when in doubt, writes the whole list before the first step and revises it when the plan changes, the instruction to call `todo_write` only when the list changes, the instruction to work the list in order, mark the current task active, mark it done when finished, and test before any fence, and the list with `[ ]`, `[>]`, `[x]`. `settled`. Check: `the todos section` in `todos.test.ts`. See ADR 0001.
