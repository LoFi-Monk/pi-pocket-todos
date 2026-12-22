// The panel in a real browser: the module loads in headless Chromium with a fake `pocket`, and the test drives its
// DOM - tick a task, add one, delete one, Clear done - and reads the status line's count after each step.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, it } from "node:test";

import { chromium, type Browser, type Page } from "playwright";

// The install that holds preact and htm, found the same way the other tests find the app's packages.
import { pocketRoot } from "../../scripts/pocket-resolve.mjs";

// The page: an import map for the 2 packages the app gives a module, and a fake `pocket` with the parts that
// todos/index.js uses. It has no backtick and no dollar-brace, so this template string holds it as it is.
const PAGE = `<!doctype html>
<html>
    <head>
        <meta charset="utf-8" />
        <title>todos panel</title>
        <link rel="stylesheet" href="/todos/style.css" />
        <style>
            /* The app's theme variables, so the panel's computed style is the one the app gives it. */
            :root {
                --bg: #ffffff;
                --text: #222222;
                --muted: #666666;
                --line: #dddddd;
                --line-strong: #bbbbbb;
                --card: #f4f4f4;
                --ok: #228877;
                --warn: #bb8800;
                --err: #cc3333;
                --accent: #3366cc;
                --spark: #ad8ee6;
            }
            /* The app's default dark theme (Pocket on Tokyo Night), so a test can read the timeline's marks on the
               ink ground, where the old --line and --line-strong nearly vanished. */
            :root[data-mode="dark"] {
                --bg: #1a1b26;
                --text: #c0caf5;
                --muted: #8389a8;
                --line: #2d2e3d;
                --line-strong: #3f4254;
                --card: #20212d;
                --ok: #9ece6a;
                --warn: #e0af68;
                --err: #f7768e;
                --accent: #7aa2f7;
                --spark: #ad8ee6;
            }
            /* The app's ground under the panel: without it, a dark-theme shot is light text on white. */
            body {
                background: var(--bg);
                color: var(--text);
            }
            /* The app's inline spinner, as pi-pocket's web/style.css draws it at default motion: this page has no
               app styles, and a screenshot of the running marker must show the spinner the app puts there. */
            .spinner {
                position: relative;
                display: inline-block;
                flex: none;
                width: 0.85em;
                height: 0.85em;
                min-width: 11px;
                min-height: 11px;
                vertical-align: -0.1em;
                background:
                    linear-gradient(var(--line), var(--line)) 0 0 / calc(50% - 1px) calc(50% - 1px) no-repeat,
                    linear-gradient(var(--line), var(--line)) 100% 0 / calc(50% - 1px) calc(50% - 1px) no-repeat,
                    linear-gradient(var(--line), var(--line)) 0 100% / calc(50% - 1px) calc(50% - 1px) no-repeat,
                    linear-gradient(var(--line), var(--line)) 100% 100% / calc(50% - 1px) calc(50% - 1px)
                        no-repeat;
            }
            .spinner::before {
                content: "";
                position: absolute;
                left: 0;
                top: 0;
                width: calc(50% - 1px);
                height: calc(50% - 1px);
                background: var(--accent);
                animation: quadrant 0.8s steps(1, end) infinite;
            }
            @keyframes quadrant {
                0% {
                    transform: translate(0, calc(100% + 2px));
                    background: var(--accent);
                }
                25% {
                    transform: translate(0, 0);
                    background: color-mix(in oklab, var(--accent) 67%, var(--spark));
                }
                50% {
                    transform: translate(calc(100% + 2px), 0);
                    background: color-mix(in oklab, var(--accent) 33%, var(--spark));
                }
                75% {
                    transform: translate(calc(100% + 2px), calc(100% + 2px));
                    background: var(--spark);
                }
            }
        </style>
        <script type="importmap">
            {
                "imports": {
                    "preact": "/vendor/preact.mjs",
                    "preact/hooks": "/vendor/hooks.mjs",
                    "htm": "/vendor/htm.mjs"
                }
            }
        </script>
    </head>
    <body>
        <div id="panel"></div>
        <script type="module">
            import { h, render } from "preact";
            import { useEffect, useState } from "preact/hooks";
            import htm from "htm";
            import setup from "/todos/index.js";

            const html = htm.bind(h);

            // The routes' memory: one list and one revision for each session. Each answer is a copy, as JSON gives.
            const lists = new Map([
                [
                    7,
                    {
                        items: [
                            { text: "write the test", status: "pending" },
                            { text: "read the panel", status: "done" },
                            { text: "ship it", status: "active" },
                        ],
                        rev: 0,
                    },
                ],
            ]);
            const writes = [];
            const gateWrites = [];
            // The notices the module raised: a level and its words.
            const notices = [];
            // The sweep's timer and cleanup: recorded, so no test waits an hour and the disposal is checked.
            const intervals = [];
            const cleared = [];
            const disposers = [];
            const cleanupCalls = [];
            const realSetInterval = window.setInterval;
            const realClearInterval = window.clearInterval;
            window.setInterval = (run, delay) => {
                intervals.push(delay);
                return realSetInterval(run, delay);
            };
            window.clearInterval = (id) => {
                cleared.push(id);
                return realClearInterval(id);
            };
            // The gate's memory: one setting for each session, the defaults until one is written.
            const gates = new Map();
            const styles = [];
            const toolCalls = [];
            const handlers = new Map();
            const conversationListeners = [];
            const conversation = 7;
            let statusItem = null;
            let panelState = null;
            // The session's run state, as the read answers it; a test changes it and opens the session again.
            let busy = false;

            const fail = (message, status) => Object.assign(new Error(message), { status });
            const copy = (stored) => ({
                items: stored.items.map((task) => ({ ...task })),
                rev: stored.rev,
            });
            // A read the test holds open, so a busy event can arrive while it is in flight: hold sets the flag,
            // and the read that follows answers only when the test releases it.
            let holdRead = false;

            // The settings route: the defaults, since this test never changes them.
            const settings = { gate: true, overview: true, cap: 5, uncapped: false };

            // The 2 routes, with their contract: items and rev in each answer, and 409 for a stale revision.
            async function api(path, body) {
                if (path === "cleanup") {
                    cleanupCalls.push(body);
                    return { retired: 0 };
                }

                if (path.startsWith("task-settings/")) return { ...settings };

                const gateMatch = path.match(/^tasks\\/(\\d+)\\/gate$/);

                if (gateMatch) {
                    const id = Number(gateMatch[1]);

                    if (!gates.has(id)) gates.set(id, { on: false, cap: 5, uncapped: false });

                    const stored = gates.get(id);

                    // The read carries the loop's count beside the gate; a write answers the gate alone.
                    if (body === undefined) return { ...stored, count: 0 };

                    gateWrites.push({ conversation: id, ...body });
                    Object.assign(stored, body);

                    return { ...stored };
                }

                const id = path.startsWith("tasks/") ? Number(path.slice("tasks/".length)) : NaN;

                if (!Number.isInteger(id)) {
                    throw fail("No such route: " + path, 404);
                }

                const stored = lists.get(id) ?? { items: [], rev: 0 };
                lists.set(id, stored);

                if (body === undefined) {
                    const answer = { ...copy(stored), busy };

                    if (holdRead) {
                        holdRead = false;

                        return new Promise((resolve) => {
                            window.__releaseRead = () => {
                                window.__released = true;
                                resolve(answer);
                            };
                        });
                    }

                    return answer;
                }

                writes.push({ conversation: id, items: body.items, rev: body.rev });

                // The server's cap, as cleanTasks gives it: the panel tests a refused long task.
                if (body.items.some((task) => task.text.length > 2000)) {
                    throw fail("A task has 2000 characters at most.", 400);
                }

                if (body.rev !== stored.rev) {
                    throw fail(
                        "The list changed since you read it; set the whole list again from this one.",
                        409,
                    );
                }

                // The server's cascade, as cleanTasks gives it: a done task is done with its steps. The panel
                // must never leave a pending step under a done parent, and this fake answers as the server does.
                stored.items = body.items.map((task) => {
                    if (task.status !== "done" || !Array.isArray(task.subtasks)) {
                        return task;
                    }

                    return { ...task, subtasks: task.subtasks.map((step) => ({ ...step, status: "done" })) };
                });
                stored.rev += 1;

                return copy(stored);
            }

            function status(spec) {
                const record = { ...spec };
                statusItem = record;
                window.__status = record;

                return {
                    update(patch) {
                        Object.assign(record, patch);
                    },
                    remove() {
                        if (statusItem === record) statusItem = null;
                        if (window.__status === record) window.__status = null;
                    },
                };
            }

            function panel(spec) {
                panelState = { spec, badge: undefined, removed: false };
                window.__panel = panelState;

                return {
                    update(patch) {
                        Object.assign(panelState, patch);
                    },
                    remove() {
                        panelState.removed = true;
                    },
                };
            }

            const pocket = {
                html,
                useEffect,
                useState,
                Loader: ({ label = "Loading" } = {}) =>
                    h(
                        "div",
                        { class: "loader", role: "status" },
                        h("span", { class: "spinner", "aria-label": label }),
                        h("span", null, label + "..."),
                    ),
                // The app's own spinner, which the panel uses in the marker: a span, as the app draws it.
                Spinner: ({ label = "Working" } = {}) =>
                    h("span", { class: "spinner", role: "img", "aria-label": label }),
                style: (path) => {
                    styles.push(path);
                },
                panel,
                status,
                sheet: (spec) => {
                    window.__sheet = spec;
                    return { update() {}, remove() {} };
                },
                openSheet: () => {},
                on: (name, handler) => {
                    // The app lets several listeners share an event name: index.js and the overview both
                    // listen for "todos", so the fake keeps a list, not one handler.
                    handlers.set(name, [...(handlers.get(name) ?? []), handler]);
                },
                onConversation: (listener) => {
                    conversationListeners.push(listener);
                    listener(conversation);
                },
                toolCall: (spec) => {
                    toolCalls.push(spec);
                },
                page: (spec) => {
                    toolCalls.push(spec);
                    return { update() {}, remove() {} };
                },
                rail: (spec) => {
                    toolCalls.push(spec);
                    return { update() {}, remove() {} };
                },
                api,
                conversationId: () => conversation,
                // The browser pocket shows a notice with notify(level, message); notice belongs to the server
                // Host, so the fake has none: a module call to it fails here as it would in the app.
                notify: (level, message) => notices.push({ level, message }),
                onDispose: (run) => {
                    disposers.push(run);
                },
            };

            setup(pocket);
            render(h(panelState.spec.component, {}), document.getElementById("panel"));

            // What the test reads and does from outside the page.
            window.__writes = writes;
            window.__gateWrites = gateWrites;
            window.__notices = notices;
            window.__intervals = intervals;
            window.__cleared = cleared;
            window.__disposers = disposers;
            window.__cleanupCalls = cleanupCalls;
            window.__fire = (name, data) => (handlers.get(name) ?? []).forEach((run) => run(data));
            window.__setBusy = (value) => {
                busy = value;
            };
            // Holds the next list read, and releases it: the answer carries the busy state of when it was sent.
            window.__holdRead = () => {
                holdRead = true;
            };
            // Opens the shown session again, so the panel takes a new read of the list and its busy state.
            window.__reopen = () => conversationListeners.forEach((run) => run(conversation));
            window.__gate = () => gates.get(7);
            window.__styles = styles;
            window.__toolCalls = toolCalls;
            window.__list = () => lists.get(7);
            // Another tab's write: a different list and a new revision, so a stale write is refused and the live list
            // is not the one this tab drew.
            window.__otherTab = () => {
                const stored = lists.get(7);
                stored.items = [
                    { text: "written elsewhere", status: "pending" },
                    { text: "and one done", status: "done" },
                ];
                stored.rev += 1;
            };
        </script>
    </body>
</html>
`;

// The folder with the panel, and the Playwright module and hooks, as the browser imports them.
// This file sits 2 levels down (test/ui/), so 2 steps up is the repo root.
const folder = join(import.meta.dirname, "..", "..");
const served = new Map<string, { file: string; type: string }>([
    ["/todos/index.js", { file: join(folder, "todos", "index.js"), type: "text/javascript" }],
    // index.js imports the overview module, as the app's folder serves it.
    ["/todos/overview.js", { file: join(folder, "todos", "overview.js"), type: "text/javascript" }],
    ["/todos/settings.js", { file: join(folder, "todos", "settings.js"), type: "text/javascript" }],
    // The panel's own styles, so a test can read the layout it gives the controls.
    ["/todos/style.css", { file: join(folder, "todos", "style.css"), type: "text/css" }],
    [
        "/vendor/preact.mjs",
        { file: join(pocketRoot, "node_modules", "preact", "dist", "preact.mjs"), type: "text/javascript" },
    ],
    [
        "/vendor/hooks.mjs",
        { file: join(pocketRoot, "node_modules", "preact", "hooks", "dist", "hooks.mjs"), type: "text/javascript" },
    ],
    ["/vendor/htm.mjs", { file: join(pocketRoot, "node_modules", "htm", "dist", "htm.mjs"), type: "text/javascript" }],
]);

const shots = process.env.TODOS_SHOTS;

// The drawn task texts, in order: one helper for every test that reads the list.
const texts = (page: Page) => page.$$eval(".td-text", (nodes) => nodes.map((node) => node.textContent));

let server: Server;
let browser: Browser | undefined;
let base = "";

before(async () => {
    server = createServer((request, response) => {
        const url = request.url ?? "/";

        if (url === "/") {
            response.writeHead(200, { "content-type": "text/html" });
            response.end(PAGE);

            return;
        }

        const found = served.get(url);

        if (!found) {
            response.writeHead(404);
            response.end("not found");

            return;
        }

        response.writeHead(200, { "content-type": found.type });
        response.end(readFileSync(found.file));
    });

    // Port 0: the system gives a free port, so 2 runs never collide.
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/";

    browser = await chromium.launch();

    if (shots) {
        mkdirSync(shots, { recursive: true });
    }
});

after(async () => {
    await browser?.close();
    server?.close();
});

it("ticks, adds, deletes, clears done, and shows a refused stale write", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    const statusText = () => page.evaluate(() => (window as any).__status?.text ?? null);
    const badge = () => page.evaluate(() => (window as any).__panel?.badge ?? null);

    const shot = async (name: string) => {
        if (shots) {
            await page.screenshot({ path: join(shots, name + ".png") });
        }
    };

    // The first list: 1 done of 3, so the badge shows the 2 that are left.
    assert.equal(await statusText(), "1/3");
    assert.equal(await badge(), 2);
    await shot("1-list");

    // Tick the first task.
    await page.click(".td-task:nth-child(1) .td-check");
    await page.waitForFunction(() => (window as any).__status?.text === "2/3");
    assert.equal(await page.getAttribute(".td-task:nth-child(1)", "class"), "td-task td-done");
    assert.equal(await page.getAttribute(".td-task:nth-child(1) .td-check", "aria-pressed"), "true");
    await shot("2-ticked");

    // Add one: 2 done of 4.
    await page.fill(".td-add textarea", "new task");
    await page.click(".td-add button");
    await page.waitForFunction(() => (window as any).__status?.text === "2/4");
    assert.deepEqual(await texts(page), ["write the test", "read the panel", "ship it", "new task"]);
    await shot("3-added");

    // Delete the new one: back to 2 of 3. The mark shows on hover on a fine pointer, so point at the row first.
    await page.hover(".td-task:nth-child(4)");
    await page.click(".td-task:nth-child(4) .td-drop");
    await page.waitForFunction(() => (window as any).__status?.text === "2/3");
    assert.deepEqual(await texts(page), ["write the test", "read the panel", "ship it"]);
    await shot("4-deleted");

    // Clear done sits in the header, beside the count and the gear, and takes away the 2 done tasks in 1 tap.
    assert.equal(await page.locator(".td-head .td-clear-done").count(), 1);
    // The row above the Add field holds the other clear actions.
    assert.equal(
        await page.evaluate(() => {
            const add = document.querySelector(".td-add");
            const clear = document.querySelector(".td-clear");

            return Boolean(add && clear && clear.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING);
        }),
        true,
    );
    await page.click(".td-clear-done");
    await page.waitForFunction(() => (window as any).__status?.text === "0/1");
    assert.deepEqual(await texts(page), ["ship it"]);
    assert.equal(await page.locator(".td-clear-done").count(), 0);
    // The one task left is active, so Clear unfinished and Clear tasks are the actions that stay.
    assert.equal(await page.locator(".td-clear-unfinished").count(), 1);
    assert.equal(await page.locator(".td-clear-tasks").count(), 1);
    await shot("5-cleared");

    // Each write carried the revision it read, so the routes took all 4 in a row.
    assert.deepEqual(
        await page.evaluate(() => (window as any).__writes.map((write: { rev: number }) => write.rev)),
        [0, 1, 2, 3],
    );
    assert.deepEqual(await page.evaluate(() => (window as any).__list()), {
        items: [{ text: "ship it", status: "active" }],
        rev: 4,
    });
    // A write that lands raises no app notice.
    assert.deepEqual(await page.evaluate(() => (window as any).__notices), []);

    // Another tab writes first: this tab's next write is stale, and the panel shows the live list and the notice.
    await page.evaluate(() => (window as any).__otherTab());
    await page.click(".td-task:nth-child(1) .td-check");
    await page.waitForSelector(".td-notice");
    assert.match((await page.textContent(".td-notice")) ?? "", /Pi changed this list - showing its current state/);
    assert.equal(await statusText(), "1/2");
    assert.deepEqual(await texts(page), ["written elsewhere", "and one done"]);

    // The refusal also reaches the app's notice, once, as a warning with the settled words: a person who is not
    // looking at the panel sees it. The panel's alert is still there (read above), so the notice adds reach.
    assert.deepEqual(await page.evaluate(() => (window as any).__notices), [
        { level: "warning", message: "Tasks: the list changed while you worked — reloaded" },
    ]);

    // The notice is unmissable and near the list: full text size, bordered, and before the list it explains.
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".td-notice")!).fontSize), "14px");
    assert.notEqual(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-notice")!).borderTopStyle),
        "none",
    );
    assert.equal(
        await page.evaluate(() =>
            Boolean(
                document.querySelector(".td-notice")!.compareDocumentPosition(document.querySelector(".td-list")!) &
                Node.DOCUMENT_POSITION_FOLLOWING,
            ),
        ),
        true,
    );
    await shot("6-stale");

    // A throw in the panel would show here, not as a silent missing row.
    assert.deepEqual(failures, []);

    await page.close();
});

it("asks twice before clearing unfinished tasks, and shows the notice on a refused write", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    const writes = () => page.evaluate(() => (window as any).__writes.length);
    const label = async () => (await page.textContent(".td-clear-unfinished"))?.trim();

    // The first tap only arms it: the label asks again, and nothing is written.
    assert.equal(await label(), "Clear unfinished");
    await page.click(".td-clear-unfinished");
    assert.equal(await label(), "Sure? Tap again");
    assert.equal(await writes(), 0);

    // Another tab writes in between: the second tap is stale, so the panel shows the live list and the notice,
    // and the label is back, since a new revision disarms the confirm.
    await page.evaluate(() => (window as any).__otherTab());
    await page.click(".td-clear-unfinished");
    await page.waitForSelector(".td-notice");
    assert.match((await page.textContent(".td-notice")) ?? "", /Pi changed this list - showing its current state/);
    assert.equal(await label(), "Clear unfinished");
    assert.deepEqual(await texts(page), ["written elsewhere", "and one done"]);

    // On the live list the second tap writes: the done task stays, and the unfinished one goes.
    await page.click(".td-clear-unfinished");
    assert.equal(await label(), "Sure? Tap again");
    await page.click(".td-clear-unfinished");
    await page.waitForFunction(() => (window as any).__status?.text === "1/1");
    assert.deepEqual(await texts(page), ["and one done"]);
    // No unfinished task is left, so the action goes.
    assert.equal(await page.locator(".td-clear-unfinished").count(), 0);

    assert.deepEqual(failures, []);

    await page.close();
});

it("asks twice before clearing every task, and the two confirms stay apart", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    const writes = () => page.evaluate(() => (window as any).__writes.length);
    const label = async (selector: string) => (await page.textContent(selector))?.trim();

    // The first tap only arms Clear tasks: the label asks again, nothing is written, and the other confirm is not
    // armed by it.
    assert.equal(await label(".td-clear-tasks"), "Clear tasks");
    await page.click(".td-clear-tasks");
    assert.equal(await label(".td-clear-tasks"), "Sure? Tap again");
    assert.equal(await label(".td-clear-unfinished"), "Clear unfinished");
    assert.equal(await writes(), 0);

    // Another tab writes in between: the second tap is stale, so the notice shows, the live list replaces this
    // one, and the label is back.
    await page.evaluate(() => (window as any).__otherTab());
    await page.click(".td-clear-tasks");
    await page.waitForSelector(".td-notice");
    assert.match((await page.textContent(".td-notice")) ?? "", /Pi changed this list - showing its current state/);
    assert.equal(await label(".td-clear-tasks"), "Clear tasks");
    assert.deepEqual(await texts(page), ["written elsewhere", "and one done"]);

    // A new list from a normal write also puts the label back: arm it, then tick a task.
    await page.click(".td-clear-tasks");
    assert.equal(await label(".td-clear-tasks"), "Sure? Tap again");
    await page.click(".td-task:nth-child(1) .td-check");
    await page.waitForFunction(() => (window as any).__status?.text === "2/2");
    assert.equal(await label(".td-clear-tasks"), "Clear tasks");

    // The second tap on the live list writes the empty list: every task goes, done and unfinished alike, and the
    // clear actions go with them.
    await page.click(".td-clear-tasks");
    assert.equal(await label(".td-clear-tasks"), "Sure? Tap again");
    await page.click(".td-clear-tasks");
    await page.waitForFunction(() => (window as any).__list().items.length === 0);
    assert.deepEqual(await texts(page), []);
    assert.equal(await page.locator(".td-clear").count(), 0);
    assert.equal(await page.locator(".td-clear-done").count(), 0);
    // An empty list has nothing to count, so the status line goes too.
    assert.equal(await page.evaluate(() => (window as any).__status ?? null), null);

    assert.deepEqual(failures, []);

    await page.close();
});

it("grows the Add field with its text, scrolls it past 40% of the window, and saves a long task", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    const field = page.locator(".td-add textarea");
    const height = () =>
        page.evaluate(() => document.querySelector(".td-add textarea")!.getBoundingClientRect().height);
    // The inside of the field: its text height against the height it shows, so a test sees a scroll, not a guess.
    const inside = () =>
        page.evaluate(() => {
            const field = document.querySelector(".td-add textarea")!;
            const style = getComputedStyle(field);

            return {
                text: field.scrollHeight,
                shown: field.clientHeight,
                overflow: style.overflowY,
                resize: style.resize,
            };
        });

    // The field is a one-line textarea, not an input: it takes newlines, and it grows by itself, so no drag handle.
    assert.equal(await field.count(), 1);
    assert.equal(await field.getAttribute("rows"), "1");
    assert.equal(await field.getAttribute("maxlength"), null, "the server's cap is the only one");
    assert.equal((await inside()).resize, "none");

    // 4 lines grow it, and all 4 show: it is not scrolling yet.
    const start = await height();
    await field.click();
    for (let n = 1; n <= 4; n += 1) {
        if (n > 1) await page.keyboard.press("Shift+Enter");
        await page.keyboard.type(`line ${n}`);
    }
    const four = await height();
    assert.ok(four > start, `4 lines gave ${four}px, against ${start}px for one`);
    const short = await inside();
    assert.ok(short.text <= short.shown, `4 lines do not fit: ${short.text}px of text in ${short.shown}px`);

    // Shift+Enter is a newline, not an Add: 4 lines are still one draft, and no task arrived.
    assert.equal(await field.inputValue(), "line 1\nline 2\nline 3\nline 4");
    assert.equal(await page.locator(".td-task").count(), 3);

    // Past 40% of the window the field keeps that height and scrolls inside: the list stays in view.
    const viewport = page.viewportSize()!;
    await field.fill(Array.from({ length: 60 }, (_, at) => `line ${at + 1}`).join("\n"));
    const capped = await height();
    assert.ok(capped <= viewport.height * 0.4 + 1, `${capped}px is more than 40% of ${viewport.height}px`);
    const over = await inside();
    assert.equal(over.overflow, "auto");
    assert.ok(over.text > over.shown, `no scroll: ${over.text}px of text in ${over.shown}px`);

    // Enter adds, as it did in the one-line field, and the field drops back to one line for the next task.
    await field.fill("a task");
    await page.keyboard.press("Enter");
    await page.waitForFunction(
        () => (document.querySelector(".td-add textarea") as HTMLTextAreaElement | null)?.value === "",
    );
    await page.waitForFunction(() => (window as any).__status?.text === "1/4");
    assert.ok(Math.abs((await height()) - start) <= 1, "the field is one line again after the add");

    // A 500-character task saves and renders: the cap is for a paragraph now.
    await field.fill("x".repeat(500));
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).__status?.text === "1/5");
    assert.equal((await texts(page)).at(-1)?.length, 500);

    // A save the server refuses keeps the draft: the over-cap text is not thrown away, it is there to shorten.
    const tooLong = "y".repeat(2001);
    await field.fill(tooLong);
    await page.keyboard.press("Enter");
    await page.waitForSelector(".td-notice");
    assert.equal(await field.inputValue(), tooLong);
    assert.equal(await page.locator(".td-task").count(), 5);
    // The app's notice names the real cause for a refusal that is not stale: the route's words, not the
    // stale line, which is only true when the list moved under the edit.
    assert.deepEqual(await page.evaluate(() => (window as any).__notices), [
        { level: "warning", message: "Tasks: the value was refused: A task has 2000 characters at most." },
    ]);

    assert.deepEqual(failures, []);

    await page.close();
});

it("turns the gate on, sets its cap, warns while uncapped, and stops the loop", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-gate");

    // The controls read "Persist", and they sit below the Add field, not at the top of the panel.
    assert.equal((await page.textContent(".td-gate .td-gate-row span"))?.trim(), "Persist");
    assert.equal(
        await page.evaluate(() => {
            const add = document.querySelector(".td-add");
            const gate = document.querySelector(".td-gate");

            return Boolean(add && gate && add.compareDocumentPosition(gate) & Node.DOCUMENT_POSITION_FOLLOWING);
        }),
        true,
    );

    const toggle = page.locator(".td-gate input[type=checkbox]").nth(0);
    const uncapped = page.locator(".td-gate input[type=checkbox]").nth(1);
    const cap = page.locator(".td-cap");

    // Off at first: no Stop loop, no warning, and cap and uncapped are still adjustable: a default is set
    // before it is used (ADR 0006 item 5).
    assert.equal(await toggle.isChecked(), false);
    assert.equal(await cap.inputValue(), "5");
    assert.equal(await cap.isDisabled(), false);
    assert.equal(await uncapped.isDisabled(), false);
    assert.equal(await page.locator(".td-stop").count(), 0);
    assert.equal(await page.locator(".td-warn").count(), 0);

    // The row reads as one line per label, the cap is a small right-aligned number, and the row starts where the
    // Add field does.
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-gate-row span")!).whiteSpace),
        "nowrap",
    );
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".td-cap")!).textAlign), "right");
    const capBox = await cap.boundingBox();
    assert.deepEqual(
        capBox && { width: Math.round(capBox.width), height: Math.round(capBox.height) },
        { width: 56, height: 32 },
        "the cap field stays a compact number",
    );
    const addBox = await page.locator(".td-add textarea").boundingBox();
    const gateBox = await page.locator(".td-gate-row").first().boundingBox();
    assert.ok(addBox && gateBox && Math.abs(addBox.x - gateBox.x) <= 1, "the gate row lines up with the Add field");

    // Turn it on: the route stores it, Stop loop appears, and uncapped can now be changed. Persist sends only
    // its own switch: the cap and uncapped stay the settings' until the person chooses one.
    await toggle.check();
    await page.waitForSelector(".td-stop");
    assert.equal(await uncapped.isDisabled(), false);
    assert.deepEqual(await page.evaluate(() => (window as any).__gate()), { on: true, cap: 5, uncapped: false });
    assert.deepEqual(await page.evaluate(() => (window as any).__gateWrites.at(-1)), { conversation: 7, on: true });

    // A new cap, the widest one: clicking away (a blur, not Enter) saves it, and the field keeps it.
    await cap.fill("50");
    await page.click(".td-head");
    await page.waitForFunction(() => (window as any).__gate()?.cap === 50);
    assert.equal(await cap.inputValue(), "50");
    assert.deepEqual(await page.evaluate(() => (window as any).__gateWrites.at(-1)), { conversation: 7, cap: 50 });

    // A cap the server would refuse falls back to the stored one on blur, and writes nothing.
    const gateWrites = await page.evaluate(() => (window as any).__gateWrites.length);
    await cap.fill("0");
    await page.click(".td-head");
    await page.waitForFunction(() => (document.querySelector(".td-cap") as HTMLInputElement)?.value === "50");
    assert.equal(await page.evaluate(() => (window as any).__gateWrites.length), gateWrites);

    // A picture of the row with the widest cap, to read the field's width when TODOS_SHOTS is set.
    if (shots) {
        await page.screenshot({ path: join(shots, "7-gate-on.png") });
    }

    // Uncapped: the warning shows and sends only its own flag, and the cap stays editable: uncapped wins over
    // it anyway, and the value is kept for when it is unticked.
    await uncapped.check();
    await page.waitForSelector(".td-warn");
    assert.equal(await cap.isDisabled(), false);
    assert.match((await page.textContent(".td-warn")) ?? "", /Uncapped: Pi continues/);
    assert.equal(await page.evaluate(() => (window as any).__gate()?.uncapped), true);
    assert.deepEqual(await page.evaluate(() => (window as any).__gateWrites.at(-1)), {
        conversation: 7,
        uncapped: true,
    });

    // Stop loop turns the gate off and sends only the switch; the warning is for the uncapped setting, so it
    // stays, and the controls stay editable while the gate feature is on.
    await page.click(".td-stop");
    await page.waitForFunction(() => (window as any).__gate()?.on === false);
    assert.equal(await toggle.isChecked(), false);
    assert.equal(await uncapped.isDisabled(), false);
    assert.equal(await page.locator(".td-stop").count(), 0);
    assert.equal(await page.locator(".td-warn").count(), 1);
    assert.deepEqual(await page.evaluate(() => (window as any).__gateWrites.at(-1)), { conversation: 7, on: false });

    // A narrow width wraps the groups as whole rows: a label never breaks inside itself.
    await page.setViewportSize({ width: 240, height: 640 });
    assert.ok(
        (await page.evaluate(() => document.querySelector(".td-gate-row span")!.getBoundingClientRect().height)) < 20,
        "the Persist label stays on one line at a narrow width",
    );

    assert.deepEqual(failures, []);

    await page.close();
});

it("shows the loop's count in the Persist row, and says why the loop ended", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-gate");

    // Arming the gate draws no count yet: the loop has not continued.
    await page.locator(".td-gate input[type=checkbox]").nth(0).check();
    await page.waitForSelector(".td-stop");
    assert.equal(await page.locator(".td-gate-count").count(), 0);

    const fire = (data: unknown) => page.evaluate((data) => (window as any).__fire("todos-gate", data), data);
    const count = async () => (await page.locator(".td-gate-count").textContent())?.trim();

    // Each continuation sends the step's count: after the second one the row reads "2 of 5".
    await fire({ conversation: 7, gate: { on: true, cap: 5, uncapped: false }, count: 1 });
    assert.equal(await count(), "1 of 5");
    await fire({ conversation: 7, gate: { on: true, cap: 5, uncapped: false }, count: 2 });
    assert.equal(await count(), "2 of 5");

    // Uncapped: the same count, against no cap.
    await fire({ conversation: 7, gate: { on: true, cap: 5, uncapped: true }, count: 2 });
    assert.equal(await count(), "2, no cap");

    // The loop stopped at the cap: one info notice names it, with the cap it stopped at, and the row keeps no
    // count, as it keeps none when every task is done - a loop that cannot go on is not running.
    await fire({ conversation: 7, gate: { on: true, cap: 5, uncapped: false }, count: 5, ended: "cap" });
    assert.deepEqual(await page.evaluate(() => (window as any).__notices), [
        { level: "info", message: "Persist loop stopped at the cap (5)" },
    ]);
    assert.equal(await page.locator(".td-gate-count").count(), 0);

    // A raised cap lets it go on: the count comes back against the new cap.
    await fire({ conversation: 7, gate: { on: true, cap: 7, uncapped: false }, count: 5 });
    assert.equal(await count(), "5 of 7");

    // Every task done: the finished words, one notice for the one event, and no count.
    await fire({ conversation: 7, gate: { on: true, cap: 5, uncapped: false }, count: 0, ended: "done" });
    assert.deepEqual(await page.evaluate(() => (window as any).__notices.slice(1)), [
        { level: "info", message: "Persist loop finished: all tasks done" },
    ]);
    assert.equal(await page.locator(".td-gate-count").count(), 0);

    assert.deepEqual(failures, []);

    await page.close();
});

it("uses the warning colour for the uncapped warning and keeps the error colour for failures", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-gate");

    // The browser's own value for a token: a probe resolves var(--name) against the theme in force.
    const token = (name: string) =>
        page.evaluate((name) => {
            const probe = document.createElement("div");
            probe.style.color = `var(${name})`;
            document.body.append(probe);
            const color = getComputedStyle(probe).color;
            probe.remove();

            return color;
        }, name);
    const color = (selector: string) =>
        page.evaluate((selector) => getComputedStyle(document.querySelector(selector)!).color, selector);
    // A state the page cannot show on demand (a failed gate write) is read from the rule itself.
    const declared = (selector: string) =>
        page.evaluate((selector) => {
            for (const sheet of document.styleSheets) {
                for (const rule of sheet.cssRules) {
                    if (rule instanceof CSSStyleRule && rule.selectorText === selector) return rule.style.color;
                }
            }

            return null;
        }, selector);

    // Show the warning: the gate on, then uncapped.
    await page.locator(".td-gate input[type=checkbox]").nth(0).check();
    await page.waitForSelector(".td-stop");
    await page.locator(".td-gate input[type=checkbox]").nth(1).check();
    await page.waitForSelector(".td-warn");

    for (const mode of ["", "dark"]) {
        await page.evaluate((mode) => {
            document.documentElement.dataset.mode = mode;
        }, mode);

        const label = mode === "" ? "light" : mode;

        // The warning is a caution, not a failure: it takes --warn, the token the design holds for the flag.
        assert.equal(await color(".td-warn"), await token("--warn"), `the uncapped warning is not --warn in ${label}`);
        // Stop loop is a failure action, so it keeps --err.
        assert.equal(await color(".td-stop"), await token("--err"), `Stop loop is not --err in ${label}`);
    }

    assert.equal(await declared(".td-error"), "var(--err)");
    assert.equal(await declared(".td-drop:hover"), "var(--err)");
    assert.equal(await declared(".td-notice"), "var(--err)");

    // The refused write draws the notice, and its colour on screen is the error colour.
    const field = page.locator(".td-add textarea");
    // 1 over the server's cap (MAX_TEXT is 2000 in todos/core.ts), so the write is refused.
    await field.fill("y".repeat(2001));
    await page.keyboard.press("Enter");
    await page.waitForSelector(".td-notice");
    assert.equal(await color(".td-notice"), await token("--err"));

    assert.deepEqual(failures, []);

    await page.close();
});

it("keeps the footer tight: Clear directly above Add, 4 px gaps, and Add at the bottom of an empty list", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-clear");

    // The clear row is the field's own row: no element sits between them.
    assert.equal(
        await page.evaluate(() => {
            const clear = document.querySelector(".td-clear");
            const add = document.querySelector(".td-add");

            return clear !== null && clear.nextElementSibling === add;
        }),
        true,
    );

    // The footer is tighter than the panel's 12 px: 4 above the field, 4 below it.
    const gaps = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? null;
        const clear = box(".td-clear");
        const add = box(".td-add");
        const gate = box(".td-gate");

        if (clear === null || add === null || gate === null) return null;

        return { above: add.top - clear.bottom, below: gate.top - add.bottom };
    });

    assert.notEqual(gaps, null, "the clear row, the Add form and the gate row are all drawn");
    // Layout can leave a fraction of a pixel: half a pixel of tolerance, not a whole one.
    assert.ok(Math.abs(gaps!.above - 4) <= 0.5, `the gap above Add is ${gaps!.above}, not 4`);
    assert.ok(Math.abs(gaps!.below - 4) <= 0.5, `the gap below Add is ${gaps!.below}, not 4`);

    // Empty the list: Clear goes away, and Add keeps the bottom: only the gate row and its 4 px gap stay under it.
    await page.click(".td-clear-tasks");
    await page.click(".td-clear-tasks");
    await page.waitForSelector(".td-clear", { state: "detached" });

    const footer = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? null;
        const panel = box(".td-panel");
        const add = box(".td-add");
        const gate = box(".td-gate");

        if (panel === null || add === null || gate === null) return null;

        // Both sides are unrounded geometry: what sits under Add, against the gate row and its 4 px gap.
        return { belowAdd: panel.bottom - add.bottom, gateBlock: gate.height + 4 };
    });

    assert.notEqual(footer, null, "the panel, the Add form and the gate row are all drawn");
    assert.ok(
        Math.abs(footer!.belowAdd - footer!.gateBlock) <= 0.5,
        `only the gate row and its 4 px gap stay under Add: ${footer!.belowAdd} against ${footer!.gateBlock}`,
    );
    assert.deepEqual(failures, []);

    await page.close();
});

it("calls the sweep on load, registers the hourly timer, and clears it when the module goes", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    // One catch-up call at load, with no session id: the route reads the sessions itself.
    assert.deepEqual(await page.evaluate(() => (window as any).__cleanupCalls), [{}]);
    // One timer, an hour.
    assert.deepEqual(await page.evaluate(() => (window as any).__intervals), [60 * 60 * 1000]);

    // The module's disposal clears it.
    await page.evaluate(() => (window as any).__disposers.forEach((run: () => void) => run()));
    assert.equal(await page.evaluate(() => (window as any).__cleared.length), 1);

    assert.deepEqual(failures, []);

    await page.close();
});

it("drops the panel's list when the sweep retires its session", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    // A write first, so the panel shows revision 1: a plain rev-0 event would be ignored as a slower answer.
    await page.click(".td-task:nth-child(1) .td-check");
    await page.waitForFunction(() => (window as any).__status?.text === "2/3");

    // Another session's retirement changes nothing in this tab.
    await page.evaluate(() => (window as any).__fire("todos", { conversation: 8, retired: true }));
    assert.equal(await page.locator(".td-task").count(), 3);

    await page.evaluate(() => (window as any).__fire("todos", { conversation: 7, retired: true }));
    await page.waitForFunction(() => document.querySelectorAll(".td-task").length === 0);
    // Nothing is left to count, so the status line goes too.
    assert.equal(await page.evaluate(() => (window as any).__status ?? null), null);

    assert.deepEqual(failures, []);

    await page.close();
});

it("draws a step timeline, and the active spinner follows the run's busy state live", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    const shot = async (name: string) => {
        if (shots) {
            await page.screenshot({ path: join(shots, name + ".png") });
        }
    };

    // The 3 markers: pending is a plain circle, done a check circle, and active a ring while idle.
    assert.equal(await page.locator(".td-task:nth-child(1) .td-check-pending").count(), 1);
    assert.equal(await page.locator(".td-task:nth-child(2) .td-check-done").count(), 1);
    assert.equal((await page.locator(".td-task:nth-child(2) .td-check-done").textContent())?.trim(), "✓");
    assert.equal(await page.locator(".td-task:nth-child(3) .td-check-ring").count(), 1);
    assert.equal(await page.locator(".td-check-busy").count(), 0);
    await shot("8-timeline-idle");
    // Done is the green circle.
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-check-done")!).backgroundColor),
        "rgb(34, 136, 119)",
    );

    // The connector runs between steps as a dotted line, and stops at the last one.
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-task")!, "::before").borderLeftStyle),
        "dotted",
    );
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-task:last-child")!, "::before").content),
        "none",
    );

    // The session starts running: the event swaps the ring for the app's spinner, with no reload.
    await page.evaluate(() => (window as any).__fire("todos-busy", { conversation: 7, busy: true }));
    // The spinner is the app's own: this page has no app styles, so the test reads that it is there, not a size.
    await page.waitForSelector(".td-check-busy .spinner", { state: "attached" });
    assert.equal(await page.locator(".td-check-ring").count(), 0);
    assert.equal(await page.locator(".td-panel.td-busy").count(), 1);

    // The "now" badge is on the active stop, right after its text, and only there; it is a filled pill.
    assert.equal(await page.locator(".td-task:nth-child(3) .td-main .td-text + .td-now").count(), 1);
    assert.equal(await page.locator(".td-now").count(), 1);
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-now")!).backgroundColor),
        "rgb(51, 102, 204)",
    );
    await shot("9-timeline-busy");

    // It stops: the still ring comes back.
    await page.evaluate(() => (window as any).__fire("todos-busy", { conversation: 7, busy: false }));
    await page.waitForSelector(".td-check-ring");
    assert.equal(await page.locator(".td-check-busy").count(), 0);

    // A tab that opens mid-run reads the busy state with its list: the spinner shows before any event.
    await page.evaluate(() => {
        (window as any).__setBusy(true);
        (window as any).__reopen();
    });
    await page.waitForSelector(".td-check-busy .spinner", { state: "attached" });

    // The marker holds valid button content: the app's Spinner is a span, not Loader's div.
    assert.equal(await page.locator(".td-check-busy div").count(), 0);

    // A read sent while idle, held open until after the run starts, must not put the spinner back to idle when
    // it lands: its busy state is older than the event.
    await page.evaluate(() => {
        (window as any).__setBusy(false);
        (window as any).__holdRead();
        (window as any).__reopen();
    });
    await page.waitForFunction(() => typeof (window as any).__releaseRead === "function");
    await page.evaluate(() => (window as any).__fire("todos-busy", { conversation: 7, busy: true }));
    await page.evaluate(() => (window as any).__releaseRead());
    await page.waitForFunction(() => (window as any).__released === true);
    assert.equal(await page.locator(".td-check-busy .spinner").count(), 1);
    await shot("10-timeline-held-read");

    assert.deepEqual(failures, []);

    await page.close();
});

it("nests a task's steps, ticks the branch both ways, adds a step with +, and deletes it twice", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    const shot = async (name: string) => {
        if (shots) {
            await page.screenshot({ path: join(shots, name + ".png") });
        }
    };

    // A list with one parent that has a step in each status, and one plain task after it. The page's stored list is
    // the same object the routes answer from, so the test sets it and fires the event a write would.
    await page.evaluate(() => {
        const stored = (window as any).__list();
        stored.items = [
            {
                text: "build the branch",
                status: "pending",
                subtasks: [
                    { text: "step pending", status: "pending" },
                    { text: "step active", status: "active" },
                    { text: "step done", status: "done" },
                ],
            },
            { text: "plain task", status: "pending" },
        ];
        stored.rev += 1;
        (window as any).__fire("todos", { conversation: 7, items: stored.items, rev: stored.rev });
    });
    await page.waitForSelector(".td-subs .td-sub");

    // The branch is drawn nested, one level, with a step in each status and each text under its parent.
    assert.equal(await page.locator(".td-task.td-branch").count(), 1);
    assert.equal(await page.locator(".td-subs .td-sub").count(), 3);
    assert.equal(await page.locator(".td-sub.td-pending").count(), 1);
    assert.equal(await page.locator(".td-sub.td-active").count(), 1);
    assert.equal(await page.locator(".td-sub.td-done").count(), 1);
    assert.deepEqual(await page.$$eval(".td-sub .td-text", (nodes) => nodes.map((node) => node.textContent)), [
        "step pending",
        "step active",
        "step done",
    ]);
    // One level only: no step holds steps of its own.
    assert.equal(await page.locator(".td-sub .td-sub, .td-sub .td-subs").count(), 0);

    // The active step wears the now badge; its parent's circle carries the cue too, with no badge of its own.
    assert.equal(await page.locator(".td-sub.td-active .td-now").count(), 1);
    assert.equal(await page.locator(".td-task.td-branch > .td-row .td-now").count(), 0);
    assert.equal(await page.locator(".td-task.td-branch-active > .td-row .td-check-ring").count(), 1);
    // The cue is the same accent as the active step's ring, not just a class name.
    assert.equal(
        await page.evaluate(
            () =>
                getComputedStyle(document.querySelector(".td-task.td-branch-active > .td-row .td-check")!)
                    .borderTopColor,
        ),
        await page.evaluate(
            () => getComputedStyle(document.querySelector(".td-sub.td-active .td-check")!).borderTopColor,
        ),
    );

    // The parent's circle is 20 px, the step's 16, and the step's tap is still 44.
    assert.equal(Math.round((await page.locator(".td-task.td-branch > .td-row .td-check").boundingBox())!.width), 20);
    assert.equal(Math.round((await page.locator(".td-sub .td-check").first().boundingBox())!.width), 16);
    assert.deepEqual(
        await page.evaluate(() => {
            const after = getComputedStyle(document.querySelector(".td-sub .td-check")!, "::after");

            return { width: Number.parseFloat(after.width), height: Number.parseFloat(after.height) };
        }),
        { width: 44, height: 44 },
    );

    // The count and the status line measure steps too: 1 done of 5 lines.
    assert.equal(await page.textContent(".td-count"), "1/5");
    assert.equal(await page.evaluate(() => (window as any).__status?.text), "1/5");
    await shot("11-branch");

    // A phone: the branch keeps its 2 rails and its 16 px steps, and nothing scrolls sideways.
    await page.setViewportSize({ width: 390, height: 844 });
    await shot("14-branch-390");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.setViewportSize({ width: 1280, height: 720 });

    // The same branch on the app's dark default.
    await page.evaluate(() => (document.documentElement.dataset.mode = "dark"));
    await shot("16-branch-dark");
    await page.evaluate(() => (document.documentElement.dataset.mode = ""));

    // Ticking a step turns only it: the parent stays pending, and nothing rolls up.
    await page.click(".td-sub:nth-child(1) .td-check");
    await page.waitForFunction(() => document.querySelectorAll(".td-sub.td-done").length === 2);
    assert.deepEqual(await page.$$eval(".td-sub", (nodes) => nodes.map((node) => node.className)), [
        "td-sub td-done",
        "td-sub td-active",
        "td-sub td-done",
    ]);
    assert.equal(
        await page.getAttribute(".td-task.td-branch", "class"),
        "td-task td-pending td-branch td-branch-active",
    );
    assert.deepEqual(
        await page.evaluate(() => (window as any).__writes.at(-1).items[0].subtasks.map((step: any) => step.status)),
        ["done", "active", "done"],
    );

    // Ticking the parent turns its steps' ticks: every step is done with it.
    await page.click(".td-task.td-branch > .td-row .td-check");
    await page.waitForFunction(() => document.querySelectorAll(".td-sub.td-done").length === 3);
    assert.equal(await page.getAttribute(".td-task.td-branch", "class"), "td-task td-done td-branch");
    assert.equal(await page.locator(".td-sub.td-done .td-check-done").count(), 3);
    assert.deepEqual(
        await page.evaluate(() => (window as any).__writes.at(-1).items[0].subtasks.map((step: any) => step.status)),
        ["done", "done", "done"],
    );
    await shot("12-branch-done");

    // Un-ticking the parent leaves its steps done: the cascade runs one way, and nothing rolls up.
    await page.click(".td-task.td-branch > .td-row .td-check");
    await page.waitForFunction(() => document.querySelector(".td-task.td-branch")?.classList.contains("td-pending"));
    assert.equal(await page.locator(".td-sub.td-done").count(), 3);
    assert.equal(await page.getAttribute(".td-task.td-branch", "class"), "td-task td-pending td-branch");

    // And ticking it again turns them all done, as before.
    await page.click(".td-task.td-branch > .td-row .td-check");
    await page.waitForFunction(() => document.querySelector(".td-task.td-branch")?.classList.contains("td-done"));
    assert.equal(await page.locator(".td-sub.td-done").count(), 3);

    // A step un-ticked under a done parent reopens the branch: the parent goes pending in the same write, so the
    // server's cascade keeps the step pending. The stored list is what counts, not the sent payload.
    await page.click(".td-sub:nth-child(1) .td-check");
    await page.waitForFunction(() => document.querySelectorAll(".td-sub.td-pending").length === 1);
    assert.equal(await page.getAttribute(".td-task.td-branch", "class"), "td-task td-pending td-branch");
    assert.deepEqual(
        await page.evaluate(() => ({
            parent: (window as any).__list().items[0].status,
            steps: (window as any).__list().items[0].subtasks.map((step: any) => step.status),
        })),
        { parent: "pending", steps: ["pending", "done", "done"] },
    );

    // + opens step mode: the chip names the parent, and the field asks for a step.
    await page.hover(".td-task.td-branch > .td-row");
    await page.click(".td-task.td-branch .td-add-sub");
    await page.waitForSelector(".td-step-chip");
    assert.equal(await page.textContent(".td-step-chip-task"), "build the branch");
    assert.equal(await page.getAttribute(".td-add textarea", "placeholder"), "Add a step");
    // The chip's close is a 44 px tap, though the chip is 32 px tall.
    const close = (await page.locator(".td-step-chip-close").boundingBox())!;
    assert.ok(close.width >= 44 && close.height >= 44, `the chip close is ${close.width}x${close.height}`);
    await shot("13-step-mode");

    // A write from elsewhere changes the list, not the step: the chip and the field stay in step mode, and the
    // typed line goes under the parent, never into the list as a task.
    await page.click(".td-task:nth-child(2) .td-check");
    await page.waitForFunction(() => document.querySelector(".td-task:nth-child(2)")?.classList.contains("td-done"));
    assert.equal(await page.textContent(".td-step-chip-task"), "build the branch");
    assert.equal(await page.getAttribute(".td-add textarea", "placeholder"), "Add a step");

    // The step it adds goes under the parent, not into the list as a task, and the chip closes after it.
    await page.fill(".td-add textarea", "added step");
    await page.click(".td-add .button");
    await page.waitForFunction(() => document.querySelectorAll(".td-sub").length === 4);
    assert.deepEqual(await page.$$eval(".td-sub .td-text", (nodes) => nodes.map((node) => node.textContent)), [
        "step pending",
        "step active",
        "step done",
        "added step",
    ]);
    assert.equal(await page.locator(".td-task").count(), 2);
    // The parent is open now, so the new step is stored pending too.
    assert.equal(await page.locator(".td-sub:nth-child(4).td-pending").count(), 1);
    assert.equal(await page.locator(".td-step-chip").count(), 0);

    // A step's own delete acts at once: no arm, no second tap.
    await page.hover(".td-sub:nth-child(4)");
    await page.click(".td-sub:nth-child(4) .td-drop");
    await page.waitForFunction(() => document.querySelectorAll(".td-sub").length === 3);

    // A parent with steps asks twice, as the clear links do: the first tap arms it, the second removes the branch.
    await page.hover(".td-task.td-branch > .td-row");
    const writes = await page.evaluate(() => (window as any).__writes.length);
    await page.click(".td-task.td-branch > .td-row .td-drop");
    assert.equal(await page.textContent(".td-task.td-branch .td-drop"), "Sure? Tap again");
    assert.equal(await page.locator(".td-task.td-branch .td-add-sub").count(), 0);
    assert.equal(await page.evaluate(() => (window as any).__writes.length), writes);
    await shot("15-armed-delete");

    await page.click(".td-task.td-branch .td-drop");
    await page.waitForFunction(() => document.querySelectorAll(".td-task").length === 1);
    assert.equal(await page.locator(".td-subs").count(), 0);
    assert.deepEqual(await texts(page), ["plain task"]);

    assert.deepEqual(failures, []);

    await page.close();
});

it("Clear done clears finished lines at once, and keeps an open parent with its unfinished steps", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    await page.evaluate(() => {
        const stored = (window as any).__list();
        stored.items = [
            {
                text: "open parent",
                status: "pending",
                subtasks: [
                    { text: "done step", status: "done" },
                    { text: "waiting step", status: "pending" },
                ],
            },
            { text: "one-step parent", status: "pending", subtasks: [{ text: "its only step", status: "active" }] },
            { text: "done task", status: "done", subtasks: [{ text: "done child", status: "done" }] },
        ];
        stored.rev += 1;
        (window as any).__fire("todos", { conversation: 7, items: stored.items, rev: stored.rev });
    });
    await page.waitForSelector(".td-subs .td-sub");

    // The singular label: one step, not "1 steps".
    assert.equal(
        await page.getAttribute(".td-task:nth-child(2) .td-drop", "aria-label"),
        "Delete: one-step parent and its 1 step",
    );

    // Clear done acts at once, as the guideline says: nothing unfinished is lost, so it needs no second tap.
    await page.click(".td-clear-done");
    await page.waitForFunction(() => document.querySelectorAll(".td-sub").length === 2);
    // The open parent stays with its waiting step, the done step and the done branch are gone.
    assert.deepEqual(await texts(page), ["open parent", "waiting step", "one-step parent", "its only step"]);
    assert.equal(await page.locator(".td-task").count(), 2);
    assert.equal(await page.locator(".td-drop.td-armed").count(), 0);

    assert.deepEqual(failures, []);

    await page.close();
});

it("keeps the pending ring and the connector legible in the light and the dark theme", async () => {
    const page: Page = await browser!.newPage();

    await page.goto(base);
    await page.waitForSelector(".td-task");

    // Each mark's contrast against the panel's ground, read from the browser's own colors: the ring must hold 3:1
    // or more, and the connector 2.5:1 or more, in both the light test theme and the app's dark default.
    const ratios = (mode: string) =>
        page.evaluate((mode) => {
            document.documentElement.dataset.mode = mode;

            // --bg is a token, so a probe element resolves it to the color the browser computes.
            const probe = document.createElement("div");
            probe.style.background = "var(--bg)";
            document.body.append(probe);
            const ground = getComputedStyle(probe).backgroundColor;
            probe.remove();

            // color-mix() serializes as color(srgb r g b) with 0..1 channels; a plain color as rgb() with 0..255.
            const channels = (color: string) => {
                const numbers = (color.match(/[\d.]+/g) ?? []).map(Number);
                const [r, g, b, alpha = 1] = color.startsWith("color(")
                    ? [numbers[0] * 255, numbers[1] * 255, numbers[2] * 255, numbers[3]]
                    : numbers;

                // A translucent mark would be measured as opaque and could pass wrongly; both marks are opaque.
                if (alpha !== 1) throw new Error(`cannot measure a translucent color: ${color}`);

                return [r, g, b];
            };
            const luminance = (color: string) => {
                const [r, g, b] = channels(color).map((channel) => {
                    const value = channel / 255;

                    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
                });

                return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const ratio = (color: string) => {
                const [high, low] = [luminance(color), luminance(ground)].sort((a, b) => b - a);

                return (high + 0.05) / (low + 0.05);
            };
            const style = (selector: string, pseudo?: string) => {
                const element = document.querySelector(selector)!;

                return pseudo ? getComputedStyle(element, pseudo) : getComputedStyle(element);
            };

            return {
                connector: ratio(style(".td-task", "::before").borderLeftColor),
                ring: ratio(style(".td-check-pending").borderTopColor),
            };
        }, mode);

    const light = await ratios("");

    assert.ok(light.ring >= 3, `the pending ring is ${light.ring.toFixed(2)}:1 in light, under 3:1`);
    assert.ok(light.connector >= 2.5, `the connector is ${light.connector.toFixed(2)}:1 in light, under 2.5:1`);

    const dark = await ratios("dark");

    assert.ok(dark.ring >= 3, `the pending ring is ${dark.ring.toFixed(2)}:1 in dark, under 3:1`);
    assert.ok(dark.connector >= 2.5, `the connector is ${dark.connector.toFixed(2)}:1 in dark, under 2.5:1`);

    await page.close();
});

it("gives every panel control a 44 px target on a phone, and 24 px at least on a desktop", async () => {
    // A control's target is its box or its hit-area pseudo-element, whichever is larger: the 20 px circle
    // carries a 44 px hit area, so the test must measure the tap, not the drawing.
    const targetSize = (page: Page, selector: string) =>
        page.evaluate((selector) => {
            const element = document.querySelector(selector);

            if (!element) throw new Error(`no element for ${selector}`);

            const box = element.getBoundingClientRect();
            const hit = getComputedStyle(element, "::after");
            const hitWidth = hit.content === "none" ? 0 : Number.parseFloat(hit.width);
            const hitHeight = hit.content === "none" ? 0 : Number.parseFloat(hit.height);

            return {
                width: Math.max(box.width, Number.isFinite(hitWidth) ? hitWidth : 0),
                height: Math.max(box.height, Number.isFinite(hitHeight) ? hitHeight : 0),
            };
        }, selector);
    const exactBox = async (page: Page, selector: string) => {
        const found = await page.locator(selector).first().boundingBox();

        return found && { width: Math.round(found.width), height: Math.round(found.height) };
    };
    const controls = [
        ".td-task:nth-child(1) .td-check",
        ".td-task:nth-child(1) .td-drop",
        ".td-gear",
        ".td-clear-done",
        ".td-clear-unfinished",
        ".td-clear-tasks",
        ".td-gate-row",
        ".td-add textarea",
        ".td-add .button",
    ];

    // A phone: 390 x 844 with a touch screen, so the pointer is coarse and the delete mark is not hover-only.
    const phone = await browser!.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await phone.newPage();

    await page.goto(base);
    await page.waitForSelector(".td-task");

    for (const selector of controls) {
        const size = await targetSize(page, selector);

        assert.ok(size.width >= 44 && size.height >= 44, `${selector} is ${size.width}x${size.height}, under 44`);
    }

    // The row is 44 tall, so the circle's hit area fills it and ends at its edge: a point in the next row hits
    // the next row's check, never this one's.
    assert.equal((await exactBox(page, ".td-task"))?.height, 44);
    assert.equal(
        await page.evaluate(() => {
            const rows = document.querySelectorAll(".td-task");
            const next = rows[1].getBoundingClientRect();

            return document.elementFromPoint(next.left + 2, next.top + 2)?.closest(".td-task") === rows[1];
        }),
        true,
    );
    // The gate's rows grow with the pointer, and its checkbox stays 18 px; the cap stays a compact number.
    assert.equal((await exactBox(page, ".td-gate-row"))?.height, 44);
    assert.deepEqual(await exactBox(page, ".td-gate input[type=checkbox]"), { width: 18, height: 18 });
    assert.deepEqual(await exactBox(page, ".td-cap"), { width: 56, height: 32 });

    await phone.close();

    // A desktop: a fine pointer. Targets may be smaller, but no control is under 24.
    const desktop = await browser!.newContext({ viewport: { width: 1280, height: 800 } });
    const desk = await desktop.newPage();

    await desk.goto(base);
    await desk.waitForSelector(".td-task");

    // The checkbox is 18 px by design, and its label row is the target, so the row is what the 24 px rule reads.
    for (const selector of [...controls, ".td-cap"]) {
        const size = await targetSize(desk, selector);

        assert.ok(size.width >= 24 && size.height >= 24, `${selector} is ${size.width}x${size.height}, under 24`);
    }

    // The fine pointer keeps the compact sizes: a 32 px clear link and gate row.
    assert.equal((await exactBox(desk, ".td-clear-tasks"))?.height, 32);
    assert.equal((await exactBox(desk, ".td-gate-row"))?.height, 32);

    await desktop.close();
});
