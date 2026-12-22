// The overview in a real browser: the browser module loads in headless Chromium with a fake `pocket`, and the test
// reads the rail button, the badge, the rows and their icons, and a tap on a row.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, it } from "node:test";

import { chromium, type Browser, type Page } from "playwright";

// The route's own helpers, so a row's count is what the route derives, not a number typed in the test.
import { overviewBadge, progressOf, rowState } from "../../todos/overview.ts";
import type { OverviewRow } from "../../todos/overview.ts";
import type { Task } from "../../todos/core.ts";

// The install that holds preact and htm, found the same way the other tests find the app's packages.
import { pocketRoot } from "../../scripts/pocket-resolve.mjs";

// The page: an import map for the 2 packages the app gives a module, and a fake `pocket` with the parts that
// todos/overview.js uses. It has no backtick and no dollar-brace, so this template string holds it as it is.
const PAGE = `<!doctype html>
<html>
    <head>
        <meta charset="utf-8" />
        <title>todos overview</title>
        <link rel="stylesheet" href="/todos/style.css" />
        <style>
            /* The app's theme variables, so the timeline's computed style is the one the app gives it. */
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
            /* The app's sheet frame: the head with its close button, 34 px on a fine pointer. */
            .sheet-head {
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 0 10px 0 20px;
            }
            .sheet-head > .icon-button {
                width: 34px;
                height: 34px;
                padding: 0;
                border: 0;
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
        <div class="sheet" id="frame">
            <header class="sheet-head">
                <h2>Tasks settings</h2>
                <button class="icon-button" id="close" aria-label="Close">x</button>
            </header>
            <div id="sheet"></div>
        </div>
        <div id="root"></div>
        <script type="module">
            import { h, render } from "preact";
            import { useEffect, useState } from "preact/hooks";
            import htm from "htm";
            import setup from "/todos/overview.js";

            const html = htm.bind(h);

            // The route's answer, which the test replaces: rows and badge, as todos/overview.ts gives them.
            window.__answer = {
                rows: [
                    {
                        session: 7,
                        title: "Seven",
                        tasks: [
                            { text: "one", status: "done" },
                            { text: "two", status: "active" },
                            { text: "four", status: "pending" },
                        ],
                        unfinished: 2,
                        uncapped: true,
                        updatedAt: 100,
                        state: "clipboard-clock",
                    },
                    {
                        session: 8,
                        title: "Eight",
                        tasks: [{ text: "three", status: "pending" }],
                        unfinished: 1,
                        uncapped: false,
                        updatedAt: 50,
                        state: "clipboard",
                    },
                ],
                badge: "∞",
            };
            const opened = [];
            const handlers = new Map();
            const styles = [];
            let railSpec = null;
            let pageSpec = null;

            const pocket = {
                html,
                useEffect,
                useState,
                Loader: () => h("span", { class: "loader" }, "loading"),
                Icon: (props) =>
                    h("svg", {
                        width: props.size ?? 18,
                        height: props.size ?? 18,
                        "data-icon-path": props.path ?? "",
                        "data-icon-name": props.name ?? "",
                    }),
                style: (path) => styles.push(path),
                conversationId: () => 7,
                onConversation: (listener) => listener(7),
                sheet: (spec) => {
                    window.__sheet = spec;
                    return { update() {}, remove() {} };
                },
                openSheet: () => {},
                api: async (path, body) => {
                    if (path === "overview") {
                        // Counted, so a test can see that an event read the route again, not just that it drew.
                        window.__reads = (window.__reads ?? 0) + 1;

                        return window.__answer;
                    }
                    if (path.startsWith("task-settings/")) return { gate: true, overview: true, cap: 5, uncapped: false };

                    const list = path.match(/^tasks\\/(\\d+)$/);

                    if (list && body !== undefined) {
                        window.__posts = window.__posts ?? [];
                        window.__posts.push({ session: Number(list[1]), ...body });
                        // The route's effect: the cleared list leaves the overview.
                        window.__answer = {
                            ...window.__answer,
                            rows: window.__answer.rows.filter((row) => row.session !== Number(list[1])),
                        };
                        window.__answer.badge = window.__answer.rows.filter((row) => row.unfinished > 0).length;

                        return { items: [], rev: body.rev + 1 };
                    }

                    throw Object.assign(new Error("No such route: " + path), { status: 404 });
                },
                on: (name, handler) => handlers.set(name, handler),
                openConversation: (id) => opened.push(id),
                page: (spec) => {
                    pageSpec = spec;
                    return { update() {}, remove() {} };
                },
                rail: (spec) => {
                    railSpec = { ...spec };
                    window.__rail = railSpec;
                    return {
                        update(patch) {
                            Object.assign(railSpec, patch);
                        },
                        remove() {
                            railSpec = null;
                        },
                    };
                },
            };

            setup(pocket);
            render(h(pageSpec.component, {}), document.getElementById("root"));
            // The settings sheet the app frame holds: its close button is the 44 px target the card lists.
            render(h(window.__sheet.component, {}), document.getElementById("sheet"));

            window.__page = pageSpec;
            window.__opened = opened;
            window.__styles = styles;
            window.__fire = (name, data) => handlers.get(name)?.(data);
        </script>
    </body>
</html>
`;

// The folder with the module, and the Playwright module and hooks, as the browser imports them.
// This file sits 2 levels down (test/ui/), so 2 steps up is the repo root.
const folder = join(import.meta.dirname, "..", "..");
const served = new Map<string, { file: string; type: string }>([
    ["/todos/overview.js", { file: join(folder, "todos", "overview.js"), type: "text/javascript" }],
    ["/todos/settings.js", { file: join(folder, "todos", "settings.js"), type: "text/javascript" }],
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
});

after(async () => {
    await browser?.close();
    server?.close();
});

it("shows the rows and their icons, the ∞ badge, a folded list with a progress bar, and opens a row's session", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-overview-row");

    // The rail button opens the page, with the clipboard-list icon and the route's badge.
    const rail = () => page.evaluate(() => (window as any).__rail);
    assert.equal((await rail()).page, "overview");
    assert.equal((await rail()).badge, "∞");
    assert.ok((await rail()).iconPath.length > 0);

    // The settings gear stays at the top of the page.
    assert.equal(await page.locator(".td-gear").count(), 1);

    // One row for each session, with its title and its session id in a chip after it.
    assert.equal(await page.locator(".td-overview-row").count(), 2);
    assert.deepEqual(await page.$$eval(".td-overview-title", (nodes) => nodes.map((n) => n.textContent)), [
        "Seven",
        "Eight",
    ]);
    assert.deepEqual(await page.$$eval(".td-session-chip", (nodes) => nodes.map((n) => n.textContent)), ["7", "8"]);

    // Each row's icon follows its state, and the states differ.
    assert.deepEqual(await page.$$eval(".td-overview-icon", (nodes) => nodes.map((n) => n.dataset.state)), [
        "clipboard-clock",
        "clipboard",
    ]);
    const paths = await page.$$eval(".td-overview-icon svg", (nodes) =>
        nodes.map((n) => n.getAttribute("data-icon-path")),
    );
    assert.equal(paths.length, 2);
    assert.ok(paths[0] && paths[1] && paths[0] !== paths[1]);

    // Each row's progress: 1 of 3 done and 0 of 1, as the bar's width, a percent and a fraction.
    assert.deepEqual(await page.$$eval(".td-overview-percent", (nodes) => nodes.map((n) => n.textContent)), [
        "33%",
        "0%",
    ]);
    assert.deepEqual(await page.$$eval(".td-overview-fraction", (nodes) => nodes.map((n) => n.textContent)), [
        "1/3",
        "0/1",
    ]);
    assert.deepEqual(
        await page.$$eval(".td-overview-track .td-fill", (nodes) => nodes.map((n) => (n as HTMLElement).style.width)),
        ["33%", "0%"],
    );

    // The tasks are folded at first, and the chevron opens them without opening the session.
    assert.equal(await page.locator(".td-overview-task").count(), 0);
    assert.equal(await page.locator(".td-overview-chevron").first().getAttribute("aria-expanded"), "false");
    await page.click(".td-overview-chevron");
    // The unfolded tasks are the panel's timeline: a circle per task, never a check or > text prefix.
    assert.deepEqual(await page.$$eval(".td-overview-task", (nodes) => nodes.map((n) => n.className)), [
        "td-overview-task td-done",
        "td-overview-task td-active",
        "td-overview-task td-pending",
    ]);
    assert.deepEqual(await page.$$eval(".td-overview-marker", (nodes) => nodes.map((n) => n.textContent)), [
        "✓",
        "",
        "",
    ]);
    assert.deepEqual(await page.$$eval(".td-overview-task-text", (nodes) => nodes.map((n) => n.textContent)), [
        "Done: one",
        "Active: two",
        "four",
    ]);
    // The status words are for a screen reader only, and the now badge marks the active stop, once.
    assert.deepEqual(await page.$$eval(".td-sr", (nodes) => nodes.map((n) => n.textContent)), ["Done: ", "Active: "]);
    assert.equal(await page.locator(".td-overview-task.td-active .td-now").count(), 1);
    assert.equal(await page.locator(".td-now").count(), 1);
    // Done is the success circle; its connector is solid, the steps ahead stay dotted, and the last ends the path.
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-overview-marker")!).backgroundColor),
        "rgb(34, 136, 119)",
    );
    assert.deepEqual(
        await page.$$eval(".td-overview-task", (nodes) =>
            nodes.map((n) => getComputedStyle(n, "::before").borderLeftStyle),
        ),
        ["solid", "dotted", "dotted"],
    );
    assert.equal(
        await page.evaluate(
            () => getComputedStyle(document.querySelector(".td-overview-task:last-child")!, "::before").content,
        ),
        "none",
    );
    // The list is a grid of 4 px rows, indented 8 px from the card's edge, like the design.
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-overview-tasks")!).display),
        "grid",
    );
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-overview-tasks")!).marginLeft),
        "8px",
    );
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-overview-task")!).padding),
        "4px",
    );
    assert.equal(await page.locator(".td-overview-chevron").first().getAttribute("aria-expanded"), "true");
    assert.deepEqual(await page.evaluate(() => (window as any).__opened), []);

    // A tap on the row opens the session that the row names, and the chevron folds the tasks again.
    await page.click(".td-overview-row");
    assert.deepEqual(await page.evaluate(() => (window as any).__opened), [7]);
    await page.click(".td-overview-chevron");
    assert.equal(await page.locator(".td-overview-task").count(), 0);

    // Another list change, with no uncapped run: the event reads again, and the badge is the count.
    await page.evaluate(() => {
        (window as any).__answer = {
            rows: [
                {
                    session: 8,
                    title: "Eight",
                    tasks: [{ text: "three", status: "pending" }],
                    unfinished: 1,
                    uncapped: false,
                    updatedAt: 50,
                    state: "clipboard",
                },
            ],
            badge: 1,
        };
        (window as any).__fire("todos");
    });
    await page.waitForFunction(() => (window as any).__rail?.badge === 1);
    await page.waitForFunction(() => document.querySelectorAll(".td-overview-row").length === 1);

    // A throw in the page would show here, not as a silent missing row.
    assert.deepEqual(failures, []);

    await page.close();
});

it("unfolds a parent's steps on its timeline, and the progress counts them", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-overview-row");

    // 3 parents and 4 steps: a done parent with its 2 done steps, a parent holding an active step, and a plain one.
    const tasks: Task[] = [
        {
            text: "one",
            status: "done",
            subtasks: [
                { text: "a", status: "done" },
                { text: "b", status: "done" },
            ],
        },
        {
            text: "two",
            status: "pending",
            subtasks: [
                { text: "c", status: "active" },
                { text: "d", status: "pending" },
            ],
        },
        { text: "four", status: "pending" },
    ];
    const bar = progressOf(tasks);
    const row: OverviewRow = {
        session: 7,
        title: "Seven",
        tasks,
        unfinished: bar.total - bar.done,
        uncapped: false,
        updatedAt: 100,
        state: rowState(tasks),
        rev: 0,
    };

    await page.evaluate(
        (answer) => {
            (window as any).__answer = answer;
            (window as any).__fire("todos");
        },
        { rows: [row], badge: overviewBadge([row]) },
    );
    await page.waitForFunction(() => document.querySelectorAll(".td-overview-row").length === 1);

    // The route counts a step as a task: 3 done of 7 lines (the done parent and its 2 done steps), 43%.
    assert.deepEqual(bar, { done: 3, total: 7, percent: 43 });
    assert.deepEqual(await page.$$eval(".td-overview-fraction", (nodes) => nodes.map((n) => n.textContent)), ["3/7"]);
    assert.deepEqual(await page.$$eval(".td-overview-percent", (nodes) => nodes.map((n) => n.textContent)), ["43%"]);
    assert.deepEqual(
        await page.$$eval(".td-overview-track .td-fill", (nodes) => nodes.map((n) => (n as HTMLElement).style.width)),
        ["43%"],
    );

    // The row's unfinished count comes from the route, steps included, so the Done filter leaves it out and
    // Unfinished keeps it; no Clear finished action shows while a step is not done.
    assert.equal(await page.locator(".td-overview-clear").count(), 0);
    await page.getByRole("group", { name: "Filter" }).getByRole("button", { name: "Done" }).click();
    assert.equal(await page.locator(".td-overview-row").count(), 0);
    await page.getByRole("group", { name: "Filter" }).getByRole("button", { name: "Unfinished" }).click();
    assert.equal(await page.locator(".td-overview-row").count(), 1);

    await page.click(".td-overview-chevron");

    // The steps are their own rows under the parent, in stored order, each with its status and text.
    assert.deepEqual(await page.$$eval(".td-overview-sub", (nodes) => nodes.map((n) => n.className)), [
        "td-overview-sub td-done",
        "td-overview-sub td-done",
        "td-overview-sub td-active",
        "td-overview-sub td-pending",
    ]);
    assert.deepEqual(
        await page.$$eval(".td-overview-sub .td-overview-task-text", (nodes) => nodes.map((n) => n.textContent)),
        ["Done: a", "Done: b", "Active: c", "d"],
    );
    // A done step has its tick; the active step wears the only now badge, and its parent shows the cue without one.
    assert.deepEqual(
        await page.$$eval(".td-overview-sub .td-overview-marker", (nodes) => nodes.map((n) => n.textContent)),
        ["✓", "✓", "", ""],
    );
    assert.equal(await page.locator(".td-now").count(), 1);
    assert.equal(await page.locator(".td-overview-sub.td-active .td-now").count(), 1);
    assert.deepEqual(
        await page.$$eval(".td-overview-task", (nodes) => nodes.map((n) => n.classList.contains("td-branch-active"))),
        [false, true, false],
    );

    // The second rail is 28 px in from the parent's edge; the branch bar joins it to the first step's circle.
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-overview-subs")!).marginLeft),
        "28px",
    );
    assert.equal(
        await page.evaluate(
            () => getComputedStyle(document.querySelector(".td-overview-sub:first-child")!, "::after").borderTopStyle,
        ),
        "solid",
    );
    // A done parent's branch is success green, as its own rail is; a done step's inner rail is solid too.
    assert.deepEqual(
        await page.$$eval(".td-overview-sub", (nodes) =>
            nodes.map((n) => getComputedStyle(n, "::before").borderLeftStyle),
        ),
        ["solid", "solid", "dotted", "dotted"],
    );

    assert.deepEqual(failures, []);

    await page.close();
});

it("refreshes the rail badge on a gate event, with no reload", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-overview-row");

    // The gate stays capped: a list event shows the count.
    await page.evaluate(() => {
        (window as any).__answer = {
            rows: [
                {
                    session: 8,
                    title: "Eight",
                    tasks: [{ text: "three", status: "pending" }],
                    unfinished: 1,
                    uncapped: false,
                    updatedAt: 50,
                    state: "clipboard",
                },
            ],
            badge: 1,
        };
        (window as any).__fire("todos");
    });
    await page.waitForFunction(() => (window as any).__rail?.badge === 1);

    // The person turns the gate on uncapped: only the gate event arrives, and the rail badge becomes ∞ with no
    // reload.
    await page.evaluate(() => {
        (window as any).__answer = {
            rows: [
                {
                    session: 8,
                    title: "Eight",
                    tasks: [{ text: "three", status: "pending" }],
                    unfinished: 1,
                    uncapped: true,
                    updatedAt: 50,
                    state: "clipboard",
                },
            ],
            badge: "∞",
        };
        (window as any).__fire("todos-gate", { conversation: 8, gate: { on: true, cap: 5, uncapped: true } });
    });
    await page.waitForFunction(() => (window as any).__rail?.badge === "∞");

    // The open page's rows follow the same event: the row now shows the ∞ flag.
    assert.equal(await page.locator(".td-overview-flag").count(), 1);

    assert.deepEqual(failures, []);

    await page.close();
});

it("reads again when the page becomes visible or the window gets focus", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-overview-row");
    assert.equal(await page.locator(".td-overview-row").count(), 2);

    const reads = () => page.evaluate(() => (window as any).__reads);
    const before = await reads();

    // The tab was hidden while a list changed: no event came in that time, so the page still shows the old rows.
    await page.evaluate(() => {
        (window as any).__answer = {
            rows: [
                {
                    session: 8,
                    title: "Eight",
                    tasks: [{ text: "three", status: "pending" }],
                    unfinished: 1,
                    uncapped: false,
                    updatedAt: 50,
                    state: "clipboard",
                },
            ],
            badge: 1,
        };
    });
    assert.equal(await page.locator(".td-overview-row").count(), 2);

    // Shown again: a visibilitychange to visible reads the route again, and the page draws the new rows.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForFunction(() => document.querySelectorAll(".td-overview-row").length === 1);
    assert.ok((await reads()) > before, "a visibility change reads the route again");

    // A window focus is the other way back into view: it reads again too.
    const afterVisible = await reads();
    await page.evaluate(() => {
        (window as any).__answer = {
            rows: [
                {
                    session: 7,
                    title: "Seven",
                    tasks: [{ text: "one", status: "done" }],
                    unfinished: 0,
                    uncapped: false,
                    updatedAt: 100,
                    state: "clipboard-check",
                },
            ],
            badge: 0,
        };
    });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(
        () =>
            document.querySelectorAll(".td-overview-row").length === 1 &&
            document.querySelector(".td-overview-title")?.textContent === "Seven" &&
            document.querySelector(".td-session-chip")?.textContent === "7",
    );
    assert.ok((await reads()) > afterVisible, "a window focus reads the route again");

    assert.deepEqual(failures, []);

    await page.close();
});

it("offers Clear finished only on a finished row, posts the empty list at its revision, and the row leaves", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-overview-row");

    // One finished list, and one with a task left.
    await page.evaluate(() => {
        (window as any).__answer = {
            rows: [
                {
                    session: 7,
                    title: "Seven",
                    tasks: [{ text: "one", status: "done" }],
                    unfinished: 0,
                    uncapped: false,
                    updatedAt: 100,
                    state: "clipboard-check",
                    rev: 3,
                },
                {
                    session: 8,
                    title: "Eight",
                    tasks: [{ text: "two", status: "pending" }],
                    unfinished: 1,
                    uncapped: false,
                    updatedAt: 50,
                    state: "clipboard",
                    rev: 1,
                },
            ],
            badge: 1,
        };
        (window as any).__fire("todos");
    });
    await page.waitForFunction(() => document.querySelectorAll(".td-overview-row").length === 2);

    // Only the finished row offers it.
    assert.equal(await page.locator(".td-overview-clear").count(), 1);
    assert.equal(await page.locator(".td-overview-item").first().locator(".td-overview-clear").count(), 1);
    assert.equal(await page.locator(".td-overview-item").nth(1).locator(".td-overview-clear").count(), 0);

    await page.click(".td-overview-clear");
    await page.waitForFunction(() => document.querySelectorAll(".td-overview-row").length === 1);

    // The write is the empty list at the row's revision, and the row's tap did not open the session.
    assert.deepEqual(await page.evaluate(() => (window as any).__posts), [{ session: 7, items: [], rev: 3 }]);
    assert.deepEqual(await page.evaluate(() => (window as any).__opened), []);

    assert.deepEqual(failures, []);

    await page.close();
});

it("filters by All, Unfinished, Done, sorts Newest and Oldest, and pins an uncapped run under each", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-overview-row");

    // 3 sessions: 9 is uncapped and has no title, 7 still holds work, 8 is finished.
    await page.evaluate(() => {
        (window as any).__answer = {
            rows: [
                {
                    session: 9,
                    title: "",
                    tasks: [{ text: "nine", status: "pending" }],
                    unfinished: 1,
                    uncapped: true,
                    updatedAt: 300,
                    state: "clipboard",
                },
                {
                    session: 7,
                    title: "Seven",
                    tasks: [
                        { text: "one", status: "done" },
                        { text: "two", status: "active" },
                    ],
                    unfinished: 1,
                    uncapped: false,
                    updatedAt: 100,
                    state: "clipboard-clock",
                },
                {
                    session: 8,
                    title: "Eight",
                    tasks: [{ text: "three", status: "done" }],
                    unfinished: 0,
                    uncapped: false,
                    updatedAt: 50,
                    state: "clipboard-check",
                },
            ],
            badge: "∞",
        };
        (window as any).__fire("todos");
    });
    await page.waitForFunction(() => document.querySelectorAll(".td-overview-row").length === 3);

    // The row's session id is the data attribute, so the order reads without the title text.
    const order = () =>
        page.$$eval(".td-overview-row", (nodes) => nodes.map((n) => Number((n as HTMLElement).dataset.session)));
    const press = (group: string, name: string) =>
        page.getByRole("group", { name: group }).getByRole("button", { name }).click();
    const pressed = (group: string, name: string) =>
        page.getByRole("group", { name: group }).getByRole("button", { name }).getAttribute("aria-pressed");

    // The defaults are All and Newest: uncapped first, then the latest activity.
    assert.deepEqual(await order(), [9, 7, 8]);
    assert.equal(await pressed("Filter", "All"), "true");
    assert.equal(await pressed("Sort", "Newest"), "true");

    // An empty title falls back to the session's number, and the id still follows it as a chip.
    assert.deepEqual(await page.$$eval(".td-overview-title", (nodes) => nodes.map((n) => n.textContent)), [
        "Session 9",
        "Seven",
        "Eight",
    ]);
    assert.deepEqual(await page.$$eval(".td-session-chip", (nodes) => nodes.map((n) => n.textContent)), [
        "9",
        "7",
        "8",
    ]);

    // Unfinished keeps the sessions still holding work, and the uncapped run.
    await press("Filter", "Unfinished");
    assert.deepEqual(await order(), [9, 7]);
    assert.equal(await pressed("Filter", "Unfinished"), "true");
    assert.equal(await pressed("Filter", "All"), "false");

    // Done keeps the finished sessions, and still the uncapped run: a hidden run is one that is forgotten.
    await press("Filter", "Done");
    assert.deepEqual(await order(), [9, 8]);

    // Oldest reverses the activity order, under the pinned run.
    await press("Filter", "All");
    await press("Sort", "Oldest");
    assert.deepEqual(await order(), [9, 8, 7]);
    assert.equal(await pressed("Sort", "Newest"), "false");

    // Every filter under Oldest still starts with the uncapped run.
    for (const filter of ["Unfinished", "Done", "All"]) {
        await press("Filter", filter);
        assert.equal((await order())[0], 9, `uncapped not first under ${filter}`);
    }

    assert.deepEqual(failures, []);

    await page.close();
});

it("keeps a 736 px reading measure, 44 px controls, and a title at 2 lines on a phone", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    // A desktop window: the reading measure is the column's, never the whole window.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(base);
    await page.waitForSelector(".td-overview-row");

    // A finished row draws Clear finished, and a title longer than 2 lines proves the clamp on the phone.
    const longTitle = "Fix the stale write notice when a list changes under a clear action";
    await page.evaluate((title) => {
        (window as any).__answer = {
            rows: [
                {
                    session: 7,
                    title,
                    tasks: [{ text: "one", status: "done" }],
                    unfinished: 0,
                    uncapped: false,
                    updatedAt: 100,
                    state: "clipboard-check",
                    rev: 3,
                },
            ],
            badge: 0,
        };
        (window as any).__fire("todos");
    }, longTitle);
    await page.waitForFunction(
        () =>
            document.querySelectorAll(".td-overview-row").length === 1 &&
            document.querySelectorAll(".td-overview-clear").length === 1,
    );

    // At 1280 px the column and its list stay in the reading measure.
    const width = (selector: string) =>
        page.evaluate(
            (selector) => (document.querySelector(selector) as HTMLElement).getBoundingClientRect().width,
            selector,
        );
    for (const selector of [".td-overview", ".td-overview-list"]) {
        assert.ok((await width(selector)) <= 736, `${selector} is ${await width(selector)} wide, over 736`);
    }

    // Every control the card lists is a 44 px target, in both directions.
    const boxes = (selector: string) =>
        page.$$eval(selector, (nodes) =>
            nodes.map((node) => {
                const box = (node as HTMLElement).getBoundingClientRect();

                return { width: Math.round(box.width), height: Math.round(box.height) };
            }),
        );
    for (const selector of [".td-chip", ".td-overview-chevron", ".td-gear", ".td-overview-clear"]) {
        const found = await boxes(selector);
        assert.ok(found.length > 0, `${selector} is not drawn`);
        for (const box of found) {
            assert.ok(box.width >= 44 && box.height >= 44, `${selector} is ${box.width}x${box.height}`);
        }
    }

    // The settings sheet's close is the app's 34 px button, grown to 44 by this sheet's own rule.
    assert.deepEqual(await boxes("#close"), [{ width: 44, height: 44 }]);

    // The chips are sm text, not the xs a count takes.
    assert.equal(
        await page.evaluate(() => getComputedStyle(document.querySelector(".td-chip") as Element).fontSize),
        "14px",
    );

    // A phone: the long title wraps to 2 lines and is cut there, instead of the 1-line ellipsis.
    await page.setViewportSize({ width: 390, height: 844 });
    const title = await page.evaluate(() => {
        const node = document.querySelector(".td-overview-title") as HTMLElement;
        // One line of the same inherited text, measured by the browser: no line-height is assumed. The probe goes
        // on the page's column, not beside the title, where the clamped title would leave it no width.
        const probe = document.createElement("span");
        probe.textContent = "one line";
        document.querySelector(".td-overview")!.appendChild(probe);
        const lineHeight = probe.getBoundingClientRect().height;
        probe.remove();

        return {
            text: node.textContent,
            clamp: (getComputedStyle(node) as any).webkitLineClamp as string,
            lines: Math.round(node.getBoundingClientRect().height / lineHeight),
        };
    });
    assert.equal(title.text, longTitle);
    assert.equal(title.clamp, "2");
    assert.equal(title.lines, 2);

    assert.deepEqual(failures, []);

    await page.close();
});
