# SPEC

What must stay true in this fork. One sentence per rule. `settled`: we agreed. `open`: we decide it later.
Why lives in the ADRs; this page never explains, so it cannot disagree with them.

## Storage

- **R1.** The document kind is `x.todos.list`, and it is never renamed: a kind is stored data. `settled`. Check: none yet.
- **R2.** A list belongs to one session, and a fork starts with the list as it is. `settled`. Check: none yet.
- **R44.** A list carries `touchedAt` (epoch ms), written only when its items change, under the same rule as its revision: a write that changes nothing changes no timestamp, a stale write changes nothing, and a document stored before it reads as epoch 0, so it can be retired; it never appears in the section's text. `settled`. Check: `setList` in `todos.test.ts`. See ADR 0006.

## The tool

- **R3.** `todo_write` replaces the whole list, and there is no read tool: a write lands only when its revision is the stored one (R8). `settled`. Check: `todos.test.ts`. See ADR 0002.
- **R4.** A task is one line of at most 2000 characters with status `pending`, `active`, or `done`, and a list holds at most 50. `settled`. Check: `cleanTasks` in `todos.test.ts`.
- **R55.** A task holds optional `subtasks`, one level deep, validated as a task is; the 50-line cap counts them; a parent marked `done` cascades to its subtasks in every write path, and nothing rolls up. `settled`. Check: `todos.test.ts`. See ADR 0009.
- **R56.** The tool's schema carries `subtasks`, and the model's own nested list comes back indented in the next section, so the default guide never mentions them. `settled`. Check: `todos.test.ts`. See ADR 0009.
- **R5.** The tool's annotation does not claim it is read-only, because it writes the list. `settled`. Check: none yet.

## The section

- **R6.** The `todos` section shows the whole list of the session that made the request, read from its document through the section's input, and it still gives the proactive-use rules when the list is empty. `settled`. Check: `the todos section` in `todos.test.ts`. See ADR 0001, ADR 0005.
- **R7.** The section's text stays the same while the list, the gate's on/off, and the settings are unchanged, for the provider's cache. `settled`. Check: `the todos section` in `todos.test.ts`.
- **R42.** The displayed list shows the tasks in stored order in `describe()`, so the tool's answer and the section agree, and an empty list says "The list is empty." under the `# TASKS` heading. `settled`. Check: `describe` and `the todos section` in `todos.test.ts`. See ADR 0005.
- **R52.** The section honours the settings: `prompt: false` gives no section; an armed (`useCustomPrompt: true`) non-empty `promptText` replaces the guide paragraph while the `# TASKS` heading, the list, the revision line, and the Persist line stay assembled; an unarmed `promptText` is a draft that changes nothing; the defaults are `prompt` on, `promptText` empty, and `useCustomPrompt` off. `settled`. Check: `todos.test.ts`, `settings.test.ts`. See ADR 0008.
- **R53.** `promptText` is a string of at most 4000 characters, and the armed pair is never wordless: a write that would leave `useCustomPrompt` on with an empty `promptText` answers 400 with words and stores nothing, while a write that only arms over already-stored words succeeds, because the check runs on the merged result. `settled`. Check: `settings.test.ts`. See ADR 0008.
- **R54.** The settings read carries the built-in guide's words (`builtinPromptText`), so the sheet pre-fills from one source and the browser module keeps no copy of the pinned text. `settled`. Check: `settings.test.ts`, `settings-ui.test.ts`. See ADR 0008.

## Two writers

- **R8.** The panel and the tool are 2 writers on 1 list, and a write does not silently drop the other writer's change: each write is a compare-and-set on the list revision, and a stale write changes nothing. `settled`. Check: `a stale write after a panel edit` in `todos.test.ts`. See ADR 0002.

## The gate

- **R9.** A continuation after the final answer has a cap, so the agent cannot loop: 5 by default, the session's whole number from 1 to 50, or uncapped only when the person sets it, with a warning that stays while it is. `settled`. Check: `gate.test.ts`, `todos-ui.test.ts`. See ADR 0003.
- **R14.** The gate's settings live in their own document, kind `x.todos.gate` (`on`, `cap`, `uncapped`, each stored only when the person set it), conversation-scoped with `fork: "initial"`: the list and its shape never hold them, and a fork starts with the gate off. `settled`. Check: `gate.test.ts`. See ADR 0003, ADR 0004, ADR 0006.
- **R15.** The gate is off by default, and the panel reads and writes it with `GET` and `POST tasks/:conversation/gate`, which check that the session is one the person can see: the POST takes any of `on`, `cap`, and `uncapped`, refuses a bad value with 400, stores only the fields it gives (an empty body writes nothing), and answers the effective gate. `settled`. Check: `gate.test.ts`.
- **R16.** After an answer, the hook continues the run only when the gate is on, tasks remain (pending or active), the host holds the session back for no reason, the run is not aborted, and the cap is not reached. `settled`. Check: `gate.test.ts`. See ADR 0003.
- **R17.** A hook call that a restart replays does not continue twice: the gate document keeps the loop's count and its last 4 continued answers across answers and generation tasks, and the continuation and that write are one commit. `settled`. Check: `gate.test.ts`.
- **R18.** A tool result that plan mode blocked turns the gate off, as Stop loop does. `settled`. Check: `gate.test.ts`.
- **R19.** New owner input pre-empts a continuation, and the extension does not use `message.sent` to disarm. `settled`. Check: `drops its continuation when new owner input is queued` in `gate.test.ts`.
- **R20.** Stop loop turns the gate off through its route, and the app's Stop stays the way to abort a run: the extension never calls the internal abort route. `settled`. Check: `todos-ui.test.ts`.
- **R21.** The section adds one line while the gate is on - "**Persist is on:** You will automatically continue until all tasks are done, so keep working and mark each task done as it finishes. Only pause if blocked; the user can stop anytime with Stop loop." - with no number from it, so a cap change does not change the text. `settled`. Check: `todos.test.ts`. See ADR 0005.
- **R22.** The loop's count and ring reset only when the gate is armed or disarmed, or when no task remains. `settled`. Check: `gate.test.ts`. See ADR 0003.
- **R58.** While a loop runs the Persist row shows the continuation count against its cap, and when the loop ends - at the cap or with every task done - one info notice names why it ended. `settled`. Check: `gate.test.ts`, `todos-ui.test.ts`.

## The overview

- **R22.** The overview is the route `GET overview`, which reads only `request.sessions()` and this module's own documents: it lists a session only when that session list has it, it leaves out an archived session, and it leaves out a session whose task list is empty. `settled`. Check: `overview.test.ts`. See ADR 0004.
- **R23.** The route sorts uncapped runs first, then by the session's `updatedAt`, newest first, with the session id as the last tie-break. `settled`. Check: `overview.test.ts`.
- **R24.** A run is uncapped when its gate is on and uncapped; the rail badge shows `∞` when any listed run is uncapped, and otherwise the number of listed sessions with unfinished tasks. `settled`. Check: `overview.test.ts`, `overview-ui.test.ts`.
- **R25.** A row's state is `clipboard-check` when every task is done, `clipboard-clock` when a task is active, and `clipboard` otherwise. `settled`. Check: `overview.test.ts`, `overview-ui.test.ts`.
- **R26.** The rail button uses the Lucide clipboard-list icon, and a click on a row opens its session with `pocket.openConversation`. `settled`. Check: `overview-ui.test.ts`.
- **R34.** A gate write that changes `on`, `cap`, or `uncapped` (the route, or a step that turns the gate off) sends the `todos-gate` event, and the overview reads its route again on it, so its rail badge follows without a reload. `settled`. Check: `gate.test.ts`, `overview-ui.test.ts`.
- **R35.** The overview page filters by All, Unfinished, or Done and sorts by Newest or Oldest (the defaults are All and Newest), and an uncapped run stays listed and first under every filter and sort. `settled`. Check: `overview.test.ts`, `overview-ui.test.ts`.
- **R36.** A row's title is `<title>` (`Session N` when the title is empty), followed by the session id in a chip, and below it a bar shows the done/total percent (rounded to the nearest whole number) and `done/total`. `settled`. Check: `overview.test.ts`, `overview-ui.test.ts`.
- **R37.** A row's task list is folded, collapsed by default, and a chevron beside the row toggles it without opening the session, while a click on the row itself opens the session. `settled`. Check: `overview-ui.test.ts`.
- **R40.** A row carries its list's revision, and a row with no unfinished task offers `Clear finished`, which writes an empty list at that revision: the row leaves the overview, and a stale revision keeps it and shows the notice. `settled`. Check: `overview.test.ts`, `overview-ui.test.ts`.

## Clearing a list

- **R38.** The panel's `Clear done` action sits in the header beside the count and shows only while a task is done, and one row above the Add field holds `Clear unfinished`, which shows only while a task is pending or active, and `Clear tasks`, which shows while the list has any task. `settled`. Check: `todos-ui.test.ts`.
- **R39.** `Clear unfinished` and `Clear tasks` write on the second tap: the first tap changes the label to `Sure? Tap again` and writes nothing, a changed list puts the label back, `Clear unfinished` keeps the done tasks, and `Clear tasks` empties the list. `settled`. Check: `todos-ui.test.ts`.
- **R41.** The task lists say done and unfinished, never completed or incomplete. `settled`. Check: `todos-ui.test.ts`, `overview-ui.test.ts`.

## The panel

- **R50.** The panel draws the tasks as a vertical timeline of circles joined by a dotted connector, with no numbers: a done task is a green check circle, a pending one a grey circle, and the active one a `now` badge beside its text and the app's spinner while its session runs or a still ring while it does not; the server follows `run.started` and `run.ended` (a subagent's run counts for its session), sends the `todos-busy` event when the state changes, and the list read answers `busy`, so a tab opened mid-run shows the spinner at once. `settled`. Check: `todos-ui.test.ts`, `todos.test.ts`.
- **R51.** In the Add field, Enter adds the draft as a task and Shift+Enter keeps a newline, so a task can be a paragraph; a refused save keeps the draft. `settled`. Check: `todos-ui.test.ts`.
- **R57.** The panel draws a task's subtasks nested under it, one level, on their own rail, each with its own tick and delete: a parent's tick turns its subtasks done and un-ticking it leaves them as they are, a subtask's tick changes only it (and un-ticking a done step under a done parent puts that parent back to pending in the same write, so the cascade never turns the step back), a parent's `+` opens the Add field in step mode, and a parent's delete asks twice before it removes the branch. `settled`. Check: `todos-ui.test.ts`. See ADR 0009.
- **R59.** A refused write and a refused settings save each raise one warning notice through `pocket.notify`, alongside the panel's in-place alert. `settled`. Check: `todos-ui.test.ts`, `settings-ui.test.ts`.

## The sweep

- **R45.** The sweep is the owner-only route `POST cleanup`, and it takes no session id from the request: it retires only the unarchived sessions that `request.sessions()` gives, and each session's own `cleanDays` decides its list. `settled`. Check: `cleanup.test.ts`. See ADR 0006.
- **R46.** A list is stale only when `cleanDays` is more than 0 and its age is more than `cleanDays` days: exactly at the limit it is not stale, and a list with no `touchedAt` reads as epoch 0. `settled`. Check: `cleanup.test.ts`. See ADR 0006.
- **R47.** Each retirement is one commit for one document (`tx.retireDoc(Tasks, conversation)`), then one `todos` event with `retired: true`, which makes the panel show the empty list at revision 0 and remove the status line. `settled`. Check: `cleanup.test.ts`, `todos-ui.test.ts`. See ADR 0006.
- **R48.** The browser module calls the sweep once when it loads and once an hour after that, clears the timer when the module goes, and a failed call changes nothing in the panel. `settled`. Check: `todos-ui.test.ts`. See ADR 0006.

## Look

- **R49.** Every Tasks screen's look follows `.pi/design/guidelines.md` and its tokens, with the Design canvas group `todos` as the screen references; a visual change updates the design files it touches in the same commit as the code, and `design_system validate` passes before it lands. `settled`. Check: `.pi/design/`, `design_system validate`. See ADR 0007.

## Settings

- **R27.** The settings live in this module's own conversation-scoped document, kind `x.todos.settings` (`gate`, `overview`, `cap`, `uncapped`, `cleanDays`, `prompt`, `promptText`, `useCustomPrompt`), with `fork: "initial"`, and the extension never edits `config.json`. `settled`. Check: `settings.test.ts`.
- **R43.** `cleanDays` ("Clean up after N days") is a whole number of days from 0 to 365, 7 by default, and 0 means never; a bad value answers 400 with words and stores nothing. `settled`. Check: `settings.test.ts`, `settings-ui.test.ts`. See ADR 0006.
- **R28.** The owner reads and writes them with `GET` and `POST task-settings/:conversation`, which are owner-only and check that the session is one this person can see. `settled`. Check: `settings.test.ts`.
- **R29.** `gate`, `overview`, `uncapped`, `prompt`, and `useCustomPrompt` are booleans and `cap` is a whole number from 1 to 50; a bad value answers 400 with words and stores nothing. `settled`. Check: `settings.test.ts`.
- **R30.** A save sends the `todos-settings` event with the session and the new settings, so every open tab redraws. `settled`. Check: `settings-ui.test.ts`.
- **R31.** With the gate feature off, the panel hides the gate controls, the section gives no gate line, and the hook neither arms nor continues; a step that runs anyway clears the gate. `settled`. Check: `gate.test.ts`, `todos.test.ts`, `settings-ui.test.ts`.
- **R32.** With the overview feature off, the overview's rail button and page are removed. `settled`. Check: `settings-ui.test.ts`.
- **R33.** A gate that was never set reads the settings' `cap` and `uncapped` as its defaults, and a gate that the person set overrides them, so a gear change reaches a session that never chose one and not one that did. `settled`. Check: `settings.test.ts`, `gate.test.ts`. See ADR 0006.
- **R49.** The panel's cap and uncapped controls stay editable while the gate feature is on, Persist and Stop loop send only `{ on }`, uncapped sends only `{ uncapped }`, and the cap sends only `{ cap }` on blur, keeping a valid typed value and falling back to the stored one when it is not. `settled`. Check: `todos-ui.test.ts`. See ADR 0006.

## Names and access

- **R10.** The extension name `todos`, the routes `GET`/`POST tasks/:conversation`, the panel id `todos`, and the event `todos` stay as they are. `settled`. Check: none yet.
- **R11.** The panel and the routes are for the owner alone, and a route checks that the session is one the person can see. `settled`. Check: `todos.test.ts`.
- **R12.** It reads no file, secret, or session content, starts no process, and uses no network. `settled`. Check: none yet.
- **R13.** The injected text opens with the list as the working plan the person sees ("Current session task list: create and update it. The person sees it as your working plan.") and the precedence rule (this list and its revision supersede every earlier task list, answer, and `todo_write` result), then the person's latest message deciding what to do now, the proactive trigger with when-in-doubt, the skip cases, the whole-list write and only-on-change rules, work in order with one active at a time, the blocked-task move, running the check before calling work done, and the list with `[ ]`, `[>]`, `[x]`, each rule as one bullet, with the list under a `# TASKS` heading. `settled`. Check: `the todos section` in `todos.test.ts`. See ADR 0001, ADR 0005.
