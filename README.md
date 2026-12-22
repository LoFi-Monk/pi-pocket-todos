# Tasks (LoFi fork)

Author: Pierre Marrec. MIT license.

A task list for each Pi Pocket session. Pi keeps it with its `todo_write` tool, and people see it in a panel beside the conversation, with a count in the status line under the message box.

It works as the task lists of other agent harnesses do: the model sets the whole list each time, one task is `active`, and a task is `done` as soon as it is finished. The list belongs to the session, so a fork continues it, and a new session starts empty.

## Why this project is different

This is the owner's brownfield fork of `piromagnus/pi-pocket-todos`, not a cookie-cutter project: it keeps the original design and adds our own conventions beside it. Four homes, no overlap:

- `AGENTS.md` - how we work.
- The ADRs - why we chose something.
- `SPEC.md` - what must stay true.
- The board - who does what. It lives in its own repo: https://github.com/LoFi-Monk/pi-pocket-todos-board.

## Install

Copy `todos.ts` and the `todos/` browser folder into the data folder's `extensions/` folder (default `~/.pi-pocket/extensions/`):

```sh
mkdir -p ~/.pi-pocket/extensions
cp todos.ts ~/.pi-pocket/extensions/
cp -R todos ~/.pi-pocket/extensions/
```

Open **Menu → Extensions** and turn on `todos`. A drop-in starts off. Do not copy `_pocket.d.ts`: Pi Pocket supplies its own types in the drop-in folder.

## Use

- **Pi** calls `todo_write` for work of three steps or more, and for a plan that someone asks for. Its prompt section tells it when, and to mark a task `active` before it starts it.
- **The panel** shows the list beside the conversation as a vertical step timeline: each row has a circle (a done task is a filled green circle with a tick and a solid green connector, the active task is an accent ring with a `now` pill and a spinner while the session runs, a pending task is a ring on a dotted connector, and the last row has no line) and a delete `×`. A task with steps shows them nested under it on a second rail, and its `+` adds a step. The top bar holds `done/total` (a step counts as a task), a progress bar, **Clear done** and the settings gear. Above the Add field sit **Clear unfinished** and **Clear tasks**; each asks twice before it writes. The Add field is a textarea that grows with its text up to 40% of the window and then scrolls inside: Enter adds, Shift+Enter makes a new line. Under it the Persist row holds the gate: the **Persist** switch, the **cap** number and **uncapped**, with a **Stop loop** link while the gate is on and a warning line while uncapped is on. The top bar and the places get a button for it.
- **The status line** shows `done/total` (a step counts as a task), with the active task as its tooltip. A tap opens the panel, with a 44 px target on touch screens. It goes away while the list is empty.
- **The settings sheet** (the gear) sets **Persist**, **Task overview**, the default cap, the default uncapped flag, the days after which an untouched list is cleaned up (0 = never), and the task list prompt: **Show the task list prompt** switches the whole section off and on, the **Custom prompt wording** field opens with the words in effect, and the switch beside its title arms them - unarmed, the built-in guide applies and the field is a dimmed draft (the heading, the list, the revision line, and the Persist line always stay code-assembled).
- **The overview page** (**Task overview**, opened from its rail button, with a badge of the sessions that have unfinished tasks or `∞` while an uncapped run is listed) lists every visible session's list: filter All / Unfinished / Done, sort Newest / Oldest, a chevron that folds the tasks, a progress bar with a percent and `done/total`, the session id as a chip, `∞` for an uncapped run, and **Clear finished** on a finished list; a row opens the session. An unfolded row shows the panel's timeline, with a task's steps nested under it, and the bar, its percent and `done/total` count every step. On the overview page the gear is disabled, with the hint "Open a session to change its task settings".
- **The transcript** shows a `todo_write` call as "update tasks · 1/3 done".

## What it reads and writes

Only its own data, and only through public Pi Pocket APIs:

- One document per session, kind `x.todos.list`, with the list and its revision; one, kind `x.todos.gate`, with the gate's switches and run state; and one, kind `x.todos.settings`, with the 8 session settings (Persist, Task overview, default cap, default uncapped, clean-up days, the prompt switch, its custom wording, and the switch that arms it).
- Routes, for the owner alone, each checking that the session is one the person can see: `GET` and `POST tasks/:conversation` for the list (the GET also says whether the session runs now); `GET` and `POST tasks/:conversation/gate` for the gate; `GET` and `POST task-settings/:conversation` for the settings; `GET overview`, listing the visible sessions that have a list; and `POST cleanup`, retiring lists untouched for their session's clean-up days.
- Events: `todos` (the list changed or was retired), `todos-gate` (the gate changed), `todos-settings` (the settings changed), and `todos-busy` (a run started or stopped, so the spinner follows it).

It reads no file, no secret, and no message content; the overview reads only the session ids, titles and updated times the app's session list gives. It starts no process, and uses no network.

## Check it

```sh
npm run check      # the typecheck, the unit tests, then the formatting check
npm run check:ui   # the panel, the settings sheet and the overview page in headless Chromium
```

The unit tests cover the tool, the routes, the gate, the settings, the cleanup sweep, the overview, the install script, and the words it refuses. `format:check` runs `prettier --check .`: `.prettierrc` holds the style, and `.prettierignore` holds the files it must not read.

`check` runs every unit test file in `test/` by pattern, so a new `test/*.test.ts` runs without editing `package.json`. `check:ui` runs every `test/ui/*.test.ts` (`todos-ui.test.ts`, `settings-ui.test.ts`, `overview-ui.test.ts`): each starts a small server, loads the panel, the settings sheet or the overview page with a fake `pocket`, and drives its DOM. It is not part of `check`, because it starts a browser and a server, so the pre-commit hook stays fast and headless-free.

After `npm ci` (or `npm install`), install Chromium with `npx playwright install chromium`. The browser cache on this machine had revision 1217 and Playwright 1.66.1 expects 1260, so the install was needed. If `npx` fails with `'node' is not recognized` (cmd has no nodejs folder on PATH), run `node node_modules/playwright-core/cli.js install chromium`.

Set `TODOS_SHOTS` to a folder to keep a screenshot of each step (`screenshots/` is ignored by git):

```sh
TODOS_SHOTS=screenshots npm run check:ui
```

## Publish it

The code is at `piromagnus/pi-pocket-todos`, and the gallery entry is `entries/todos.json` in `TannerMidd/pi-pocket-extensions`. To publish a new version: commit the files there, then set `source.commit` and the SHA-256 and size of each file in that entry.

In **Menu → Extensions → Installed**, **Share…** on `todos` writes that entry for you, with the description from the module's comment and the hash of each file, and opens a pull request.
