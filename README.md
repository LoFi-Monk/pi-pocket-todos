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
- **The panel** shows the list beside the conversation: a box to tick a task, a field to add one, a delete button on each row, and **Clear done**. The top bar and the places get a button for it.
- **The status line** shows `done/total`, with the active task as its tooltip. A tap opens the panel. It goes away while the list is empty.
- **The transcript** shows a `todo_write` call as "update tasks · 1/3 done".

## What it reads and writes

Only its own data, and only through public Pi Pocket APIs:

- One document per session, kind `x.todos.list`, with the list.
- Two routes, `GET tasks/:conversation` and `POST tasks/:conversation`, for the owner alone. A route checks that the session is one the person can see.
- One event, `todos`, that tells the open tabs what the list is now.

It reads no file, no secret, and no session content, starts no process, and uses no network.

## Check it

```sh
npm run check      # the typecheck, the unit tests, then the formatting check
npm run check:ui   # the panel in headless Chromium: tick, add, delete, Clear done
```

The unit tests cover the tool, the routes, and the words it refuses. `format:check` runs `prettier --check .`: `.prettierrc` holds the style, and `.prettierignore` holds the files it must not read.

`check` runs every unit test file in `test/` by pattern, so a new `test/*.test.ts` runs without editing `package.json`. `check:ui` runs `test/ui/todos-ui.test.ts`: it starts a small server, loads the panel with a fake `pocket`, and drives its DOM. It is not part of `check`, because it starts a browser and a server, so the pre-commit hook stays fast and headless-free.

After `npm ci` (or `npm install`), install Chromium with `npx playwright install chromium`. The browser cache on this machine had revision 1217 and Playwright 1.66.1 expects 1260, so the install was needed. If `npx` fails with `'node' is not recognized` (cmd has no nodejs folder on PATH), run `node node_modules/playwright-core/cli.js install chromium`.

Set `TODOS_SHOTS` to a folder to keep a screenshot of each step (`screenshots/` is ignored by git):

```sh
TODOS_SHOTS=screenshots npm run check:ui
```

## Publish it

The code is at `piromagnus/pi-pocket-todos`, and the gallery entry is `entries/todos.json` in `TannerMidd/pi-pocket-extensions`. To publish a new version: commit the files there, then set `source.commit` and the SHA-256 and size of each file in that entry.

In **Menu → Extensions → Installed**, **Share…** on `todos` writes that entry for you, with the description from the module's comment and the hash of each file, and opens a pull request.
