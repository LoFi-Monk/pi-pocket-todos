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
- **R7.** The section's text stays the same while the list is unchanged, for the provider's cache. `settled`. Check: `the todos section` in `todos.test.ts`.

## Two writers

- **R8.** The panel and the tool are 2 writers on 1 list, and a write does not silently drop the other writer's change: each write is a compare-and-set on the list revision, and a stale write changes nothing. `settled`. Check: `a stale write after a panel edit` in `todos.test.ts`. See ADR 0002.

## The gate

- **R9.** A check after the final answer has a cap, so the agent cannot loop. `open`: the cap. Check: none yet.

## Names and access

- **R10.** The extension name `todos`, the routes `GET`/`POST tasks/:conversation`, the panel id `todos`, and the event `todos` stay as they are. `settled`. Check: none yet.
- **R11.** The panel and the routes are for the owner alone, and a route checks that the session is one the person can see. `settled`. Check: `todos.test.ts`.
- **R12.** It reads no file, secret, or session content, starts no process, and uses no network. `settled`. Check: none yet.
- **R13.** The injected text holds the rule that the section refreshes before every request and that the list and its revision supersede every earlier task list, answer, and `todo_write` result, with the person's latest message deciding what to do now, the proactive trigger that uses `todo_write` for 3 or more distinct steps, several tasks, or a plan or todo list, and when in doubt, writes the whole list before the first step and revises it when the plan changes, the instruction to call `todo_write` only when the list changes, the instruction to work the list in order, mark the current task active, mark it done when finished, and test before any fence, and the list with `[ ]`, `[>]`, `[x]`. `settled`. Check: `the todos section` in `todos.test.ts`. See ADR 0001.
