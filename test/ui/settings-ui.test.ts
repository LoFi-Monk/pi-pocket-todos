// The settings sheet in a real browser: the module loads in headless Chromium with a fake `pocket`, and the test
// clicks the gear, reads the sheet's defaults, changes a toggle, and fires a published event.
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
// todos/index.js, todos/settings.js, and todos/overview.js use. It has no backtick and no dollar-brace, so this
// template string holds it as it is.
const PAGE = `<!doctype html>
<html>
    <head>
        <meta charset="utf-8" />
        <title>todos settings</title>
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
        <div id="sheet"></div>
        <div id="overview"></div>
        <script type="module">
            import { h, render } from "preact";
            import { useEffect, useState } from "preact/hooks";
            import htm from "htm";
            import setup from "/todos/index.js";

            const html = htm.bind(h);

            let conversation = 7;
            const lists = new Map([[conversation, { items: [{ text: "one", status: "pending" }], rev: 0 }]]);
            const gates = new Map();
            const settings = new Map([
                [conversation, { gate: true, overview: true, cap: 5, uncapped: false, cleanDays: 7 }],
            ]);
            const settingsWrites = [];
            const opened = [];
            const handlers = new Map();
            const conversationListeners = [];
            let panelSpec = null;
            let sheetSpec = null;
            let pageSpec = null;
            let railSpec = null;
            let railRemoved = false;

            const fail = (message, status) => Object.assign(new Error(message), { status });

            async function api(path, body) {
                const settingsMatch = path.match(/^task-settings\\/(\\d+)$/);

                if (settingsMatch) {
                    const id = Number(settingsMatch[1]);
                    const stored = settings.get(id) ?? {
                        gate: true,
                        overview: true,
                        cap: 5,
                        uncapped: false,
                        cleanDays: 7,
                    };

                    if (body === undefined) return { ...stored };

                    settingsWrites.push({ conversation: id, ...body });
                    settings.set(id, { ...body });

                    return { ...body };
                }

                const gateMatch = path.match(/^tasks\\/(\\d+)\\/gate$/);

                if (gateMatch) {
                    const id = Number(gateMatch[1]);

                    if (!gates.has(id)) gates.set(id, { on: false, cap: 5, uncapped: false });

                    const stored = gates.get(id);

                    if (body === undefined) return { ...stored };

                    Object.assign(stored, body);

                    return { ...stored };
                }

                if (path === "overview") return { rows: [], badge: 0 };

                const listMatch = path.match(/^tasks\\/(\\d+)$/);

                if (listMatch) {
                    const id = Number(listMatch[1]);
                    const stored = lists.get(id) ?? { items: [], rev: 0 };
                    lists.set(id, stored);

                    if (body === undefined) return { items: stored.items.map((task) => ({ ...task })), rev: stored.rev };

                    stored.items = body.items;
                    stored.rev += 1;

                    return { items: stored.items.map((task) => ({ ...task })), rev: stored.rev };
                }

                throw fail("No such route: " + path, 404);
            }

            const pocket = {
                html,
                useEffect,
                useState,
                Loader: () => h("span", { class: "loader" }, "loading"),
                style: () => {},
                onDispose: () => {},
                conversationId: () => conversation,
                onConversation: (listener) => {
                    conversationListeners.push(listener);
                    listener(conversation);
                },
                on: (name, handler) => handlers.set(name, handler),
                api,
                panel: (spec) => {
                    panelSpec = spec;
                    return { update() {}, remove() {} };
                },
                status: () => ({ update() {}, remove() {} }),
                sheet: (spec) => {
                    sheetSpec = spec;
                    return { update() {}, remove() {} };
                },
                openSheet: (id) => opened.push(id),
                page: (spec) => {
                    pageSpec = spec;
                    return { update() {}, remove() {} };
                },
                rail: (spec) => {
                    railSpec = { ...spec };
                    return {
                        update(patch) {
                            Object.assign(railSpec, patch);
                        },
                        remove() {
                            railRemoved = true;
                        },
                    };
                },
                toolCall: () => {},
            };

            setup(pocket);
            render(h(panelSpec.component, {}), document.getElementById("panel"));
            render(h(sheetSpec.component, {}), document.getElementById("sheet"));
            render(h(pageSpec.component, {}), document.getElementById("overview"));

            // What the test reads and does from outside the page.
            window.__opened = opened;
            window.__settings = () => settings.get(conversation);
            window.__settingsWrites = settingsWrites;
            window.__railRemoved = () => railRemoved;
            window.__fire = (name, data) => handlers.get(name)?.(data);
            // The tab's route changes: the app calls each onConversation listener with the new id, null on Home.
            window.__setConversation = (id) => {
                conversation = id;

                for (const listener of conversationListeners) listener(id);
            };
        </script>
    </body>
</html>
`;

// The folder with the modules, and the Playwright module and hooks, as the browser imports them.
// This file sits 2 levels down (test/ui/), so 2 steps up is the repo root.
const folder = join(import.meta.dirname, "..", "..");
const served = new Map<string, { file: string; type: string }>([
    ["/todos/index.js", { file: join(folder, "todos", "index.js"), type: "text/javascript" }],
    ["/todos/settings.js", { file: join(folder, "todos", "settings.js"), type: "text/javascript" }],
    ["/todos/overview.js", { file: join(folder, "todos", "overview.js"), type: "text/javascript" }],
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

it("opens the sheet from each gear, saves a toggle, and follows a published event", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    // Both gears open the same sheet: the panel's, and the overview page's.
    await page.click("#panel .td-gear");
    await page.click("#overview .td-gear");
    assert.deepEqual(await page.evaluate(() => (window as any).__opened), ["todos-settings", "todos-settings"]);

    // The sheet shows the stored settings, the defaults for a session that never changed them.
    assert.equal(await page.isChecked(".td-setting-gate"), true);
    assert.equal(await page.isChecked(".td-setting-overview"), true);
    assert.equal(await page.inputValue(".td-setting-cap"), "5");
    assert.equal(await page.isChecked(".td-setting-uncapped"), false);
    // The sheet names the feature as the panel does: Persist.
    assert.match((await page.textContent(".td-setting")) ?? "", /Persist/);

    // Turn the gate feature off: the whole setting goes to the route, and the panel's gate controls go.
    await page.uncheck(".td-setting-gate");
    await page.waitForFunction(() => (window as any).__settings()?.gate === false);
    assert.deepEqual(await page.evaluate(() => (window as any).__settingsWrites.at(-1)), {
        conversation: 7,
        gate: false,
        overview: true,
        cap: 5,
        uncapped: false,
        cleanDays: 7,
    });
    await page.waitForFunction(() => document.querySelectorAll(".td-gate").length === 0);

    // Another tab saves a cap: the event redraws this sheet.
    await page.evaluate(() =>
        (window as any).__fire("todos-settings", {
            conversation: 7,
            settings: { gate: false, overview: true, cap: 9, uncapped: false, cleanDays: 7 },
        }),
    );
    await page.waitForFunction(
        () => (document.querySelector(".td-setting-cap") as HTMLInputElement | null)?.value === "9",
    );

    // Turning the overview off takes its rail button away.
    await page.evaluate(() =>
        (window as any).__fire("todos-settings", {
            conversation: 7,
            settings: { gate: false, overview: false, cap: 9, uncapped: false, cleanDays: 7 },
        }),
    );
    await page.waitForFunction(() => (window as any).__railRemoved() === true);

    // A throw in a module would show here, not as a silent missing control.
    assert.deepEqual(failures, []);

    await page.close();
});

it("saves a new Default cap from the sheet and shows it again after blur", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    // The panel gear, in a session view: the cap field takes a new number and the route stores it.
    await page.click("#panel .td-gear");
    await page.fill(".td-setting-cap", "9");
    await page.waitForFunction(() => (window as any).__settings()?.cap === 9);
    assert.deepEqual(await page.evaluate(() => (window as any).__settingsWrites.at(-1)), {
        conversation: 7,
        gate: true,
        overview: true,
        cap: 9,
        uncapped: false,
        cleanDays: 7,
    });

    // The field can be cleared while typing: it stays empty until blur, then shows the stored cap again.
    await page.fill(".td-setting-cap", "");
    assert.equal(await page.inputValue(".td-setting-cap"), "");
    await page.locator(".td-setting-cap").blur();
    assert.equal(await page.inputValue(".td-setting-cap"), "9");

    // Reopening the sheet (a new focus and read) still shows the saved number.
    await page.click("#panel .td-gear");
    await page.focus(".td-setting-cap");
    assert.equal(await page.inputValue(".td-setting-cap"), "9");

    assert.deepEqual(failures, []);

    await page.close();
});

it("shows the cleanup days, saves a new one, and takes 0 as never", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    await page.click("#panel .td-gear");
    // The stored default, and the words that say what 0 means.
    assert.equal(await page.inputValue(".td-setting-clean"), "7");
    assert.match((await page.textContent(".td-settings")) ?? "", /Clean up after N days/);
    assert.match((await page.textContent(".td-settings")) ?? "", /0 = never/);

    await page.fill(".td-setting-clean", "30");
    await page.waitForFunction(() => (window as any).__settings()?.cleanDays === 30);
    assert.deepEqual(await page.evaluate(() => (window as any).__settingsWrites.at(-1)), {
        conversation: 7,
        gate: true,
        overview: true,
        cap: 5,
        uncapped: false,
        cleanDays: 30,
    });

    // 0 is a real choice, never, not an empty field.
    await page.fill(".td-setting-clean", "0");
    await page.waitForFunction(() => (window as any).__settings()?.cleanDays === 0);

    assert.deepEqual(failures, []);

    await page.close();
});

it("disables the overview gear with a hint when no session is shown, and enables it with one", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");

    // A session is shown: the gear works as before and there is no hint.
    assert.equal(await page.isDisabled("#overview .td-gear"), false);
    assert.equal(await page.locator("#overview .td-gear-hint").count(), 0);

    // No session (the Home page): the gear is disabled and the hint is readable beside it.
    await page.evaluate(() => (window as any).__setConversation(null));
    await page.waitForFunction(
        () => (document.querySelector("#overview .td-gear") as HTMLButtonElement | null)?.disabled === true,
    );
    assert.equal(
        (await page.textContent("#overview .td-gear-hint"))?.trim(),
        "Open a session to change its task settings",
    );
    assert.equal(await page.getAttribute("#overview .td-gear", "title"), "Open a session to change its task settings");

    // A session again: the gear comes back and the hint goes.
    await page.evaluate(() => (window as any).__setConversation(7));
    await page.waitForFunction(
        () => (document.querySelector("#overview .td-gear") as HTMLButtonElement | null)?.disabled === false,
    );
    assert.equal(await page.locator("#overview .td-gear-hint").count(), 0);

    assert.deepEqual(failures, []);

    await page.close();
});
