# pi-pocket-todos

The LoFi fork of `piromagnus/pi-pocket-todos` (MIT, brownfield): the Tasks extension for Pi Pocket. The work branch is `tasks-work`.

- `todos.ts` - the `todo_write` tool, the 2 routes, and the prompt section.
- `todos/` - the panel.

## Doc homes

- `AGENTS.md` - how we work.
- `docs/adr/` - why we chose something.
- `SPEC.md` - what must stay true.
- `board/` - who does what.

## Run and check

`npm run check` runs the tests with `node --test`; Node 24.13.0 runs the `.ts` files directly.

`@earendil-works/pi-durable` and `pi-ai` resolve from the Pi Pocket install through `scripts/pocket-resolve.mjs`. Nothing is copied into this repo.

## Keep these names

These public names are fixed. `SPEC.md` (R1, R10) and `docs/adr/` say why.

- doc kind `x.todos.list`
- extension name `todos`
- routes `GET tasks/:conversation` and `POST tasks/:conversation`
- panel id `todos`
- event `todos`
- tool `todo_write`

## Where things are

- Pi Pocket install: `C:\Users\lofim\AppData\Roaming\npm\node_modules\pi-pocket`; extension docs under `docs\extensions\`.
- Drop-in folder: `C:\Users\lofim\.pi-pocket\extensions`; its `node_modules\@earendil-works` holds `pi-durable` and `pi-ai`.
- This repo: `C:\dev\pi-pocket-todos`, with `board/`.
- Worktrees: `C:\Users\lofim\.pi-pocket\worktrees\card-N`.
- Node 24.13.0. Use `python`, never `python3`.

## Install

`scripts/install.mjs` copies `todos.ts` and `todos/` to `~/.pi-pocket/extensions`, moves `todos.gallery.json` to `.bak` on the first install, and restarts the app. It is planned, not written yet (card 8).
