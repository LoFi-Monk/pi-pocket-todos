# pi-pocket-todos

The LoFi fork of `piromagnus/pi-pocket-todos` (MIT, brownfield): the Tasks extension for Pi Pocket. The work branch is `tasks-work`.

- `todos.ts` - the `todo_write` tool, the 2 routes, and the prompt section.
- `todos/` - the panel.

Doc homes: README.md, "Why this project is different".

## Run and check

`npm run check` runs the typecheck, then the unit tests, then the formatting check (`prettier --check .`), and `npm run check:ui` runs the panel test in Chromium. `check` leaves out the UI test: it starts a browser and a server, so the hook stays fast and headless-free. Node 24.13.0 runs the `.ts` files directly.

`.prettierrc` holds the style: 4 spaces, 120 columns, and `endOfLine: auto`, because a Windows checkout has CRLF line ends. `.prettierignore` holds what it must not read: dependencies, the lock file, the generated typecheck files, test output, and the board's folder.

`@earendil-works/pi-durable` and `pi-ai` resolve from the Pi Pocket install through `scripts/pocket-resolve.mjs`. Nothing is copied into this repo.

## Keep these names

These public names are fixed and never renamed. `SPEC.md` holds the rules, and `docs/adr/` the reasons.

- doc kind `x.todos.list`
- extension name `todos`
- routes `GET tasks/:conversation` and `POST tasks/:conversation`
- panel id `todos`
- event `todos`
- tool `todo_write`

## Where things are

A path is relative to this file's folder, or starts at `~`, the owner's home folder.

- This repo: this folder, `pi-pocket-todos` under the dev root, with `board/`. Worktrees: `~/.pi-pocket/worktrees/card-N`.
- Pi Pocket install: `~/AppData/Roaming/npm/node_modules/pi-pocket`; its extension docs are under `docs/extensions/`.
- Drop-in folder: `~/.pi-pocket/extensions`; its `node_modules/@earendil-works` holds `pi-durable` and `pi-ai`.
- Node 24.13.0. Use `python`, never `python3`.
- `.pi/design/` holds the design system: `tokens.json`, `tokens.dark.json`, 35 tokens in all, `guidelines.md` (voice, layout, colour, type, motion, do and don't), 15 specimens in `components/`, and the compiled `dist/` CSS. Read `guidelines.md` before changing the look of a Tasks screen; check with the `design_system` tool, action `validate`.
- The Design canvas (group `todos`) holds the screen references: `todos-panel`, `todos-overview`, `todos-settings`, `todos-states`, `todos-panel-footer`, `todos-chrome`. Preview the latest version of one with `design_preview`; the artifacts are references, the code is in `todos/`.

## Install

`npm run install:ext` runs `scripts/install.mjs`. It copies `todos.ts` and `todos/` to `~/.pi-pocket/extensions` (a `--dest <dir>` argument, or `PI_POCKET_EXTENSIONS` when set, overrides the folder), and on the first install it moves `todos.gallery.json` to `.bak`, so the gallery stops managing the old entry. It does not restart the app: the restart after it is owner-supervised.
