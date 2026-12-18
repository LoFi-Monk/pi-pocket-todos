// The overview in a real browser: the browser module loads in headless Chromium with a fake `pocket`, and the test
// reads the rail button, the badge, the rows and their icons, and a tap on a row.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, it } from "node:test";

import { chromium, type Browser, type Page } from "playwright";

// The install that holds preact and htm, found the same way the other tests find the app's packages.
import { pocketRoot } from "../../scripts/pocket-resolve.mjs";

// The page: an import map for the 2 packages the app gives a module, and a fake `pocket` with the parts that
// todos/overview.js uses. It has no backtick and no dollar-brace, so this template string holds it as it is.
const PAGE = `<!doctype html>
<html>
    <head>
        <meta charset="utf-8" />
        <title>todos overview</title>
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
                        ],
                        unfinished: 1,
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
                Icon: (props) => h("svg", { "data-icon-path": props.path ?? "", "data-icon-name": props.name ?? "" }),
                style: (path) => styles.push(path),
                conversationId: () => 7,
                onConversation: (listener) => listener(7),
                sheet: (spec) => {
                    window.__sheet = spec;
                    return { update() {}, remove() {} };
                },
                openSheet: () => {},
                api: async (path) => {
                    if (path === "overview") return window.__answer;
                    if (path.startsWith("task-settings/")) return { gate: true, overview: true, cap: 5, uncapped: false };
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

it("shows the rows and their icons, the ∞ badge, a count badge, and opens a row's session", async () => {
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

    // One row for each session, in the route's order, with its title and its tasks.
    assert.equal(await page.locator(".td-overview-row").count(), 2);
    assert.deepEqual(await page.$$eval(".td-overview-title", (nodes) => nodes.map((n) => n.textContent)), [
        "Seven",
        "Eight",
    ]);
    assert.deepEqual(await page.$$eval(".td-overview-task", (nodes) => nodes.map((n) => n.textContent.trim())), [
        "✓ one",
        "> two",
        "three",
    ]);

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

    // A tap on a row opens the session that the row names.
    await page.click(".td-overview-row");
    assert.deepEqual(await page.evaluate(() => (window as any).__opened), [7]);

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
