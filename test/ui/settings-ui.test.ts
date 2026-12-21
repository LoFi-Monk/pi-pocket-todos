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
        <link rel="stylesheet" href="/todos/style.css" />
        <style>
            /* The app's own reset and theme variables, so the sheet's computed style is the one the app gives it. */
            * {
                box-sizing: border-box;
            }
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
                --accent-ink: #ffffff;
                --spark: #ad8ee6;
            }
            /* The app's default dark theme (Pocket on Tokyo Night). */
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
                --accent-ink: #1a1b26;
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
        <div id="panel"></div>
        <div class="sheet" id="frame">
            <header class="sheet-head">
                <h2>Tasks settings</h2>
                <button class="icon-button" id="close" aria-label="Close">x</button>
            </header>
            <div id="sheet"></div>
        </div>
        <div class="sheet" id="other-frame">
            <header class="sheet-head">
                <h2>Another sheet</h2>
                <button class="icon-button" id="other-close" aria-label="Close">x</button>
            </header>
        </div>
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
                [
                    conversation,
                    {
                        gate: true,
                        overview: true,
                        cap: 5,
                        uncapped: false,
                        cleanDays: 7,
                        prompt: true,
                        promptText: "",
                    },
                ],
                // A second session with its own values, for the save-after-a-switch case.
                [
                    8,
                    {
                        gate: true,
                        overview: true,
                        cap: 8,
                        uncapped: false,
                        cleanDays: 7,
                        prompt: true,
                        promptText: "Eight's wording",
                    },
                ],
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

            // A settings read that the test holds open, to see the window between a session switch and its load.
            const heldSettings = new Map();
            const heldWaiters = [];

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
                        prompt: true,
                        promptText: "",
                    };

                    if (body === undefined) {
                        if (heldSettings.get(id)) {
                            await new Promise((resolve) => heldWaiters.push({ id, resolve }));
                        }

                        return { ...stored };
                    }

                    // The server's own rule (todos/settings.ts): a wording over 4000 characters is refused and
                    // nothing is stored, so the sheet's warning and its kept draft are the real ones.
                    if (typeof body.promptText === "string" && body.promptText.length > 4000) {
                        throw fail("promptText must be a string of at most 4000 characters.", 400);
                    }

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
                openSheet: (id) => {
                    opened.push(id);
                    // The app closes the sheet and opens it again: a fresh mount, with no draft left over.
                    const holder = document.getElementById("sheet");
                    render(null, holder);
                    render(h(sheetSpec.component, {}), holder);
                },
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
            window.__holdSettings = (id) => heldSettings.set(id, true);
            window.__releaseSettings = (id) => {
                heldSettings.set(id, false);

                for (const waiter of heldWaiters.filter((waiter) => waiter.id === id)) {
                    waiter.resolve();
                }
            };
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
    ["/todos/style.css", { file: join(folder, "todos", "style.css"), type: "text/css" }],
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
        prompt: true,
        promptText: "",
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
        prompt: true,
        promptText: "",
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
        prompt: true,
        promptText: "",
    });

    // 0 is a real choice, never, not an empty field.
    await page.fill(".td-setting-clean", "0");
    await page.waitForFunction(() => (window as any).__settings()?.cleanDays === 0);

    assert.deepEqual(failures, []);

    await page.close();
});

it("flips the prompt switch, saves the custom wording, and refuses an over-long one", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");
    await page.click("#panel .td-gear");

    // The default: the switch is on, and the wording field is empty with the words that say what empty means.
    assert.equal(await page.getAttribute(".td-setting-prompt", "aria-checked"), "true");
    assert.equal(await page.inputValue(".td-setting-prompt-text"), "");
    assert.equal(
        await page.getAttribute(".td-setting-prompt-text", "placeholder"),
        "Leave empty to use the built-in wording",
    );

    // Off: the row says so, and the route stores prompt: false.
    await page.click(".td-setting-prompt");
    await page.waitForFunction(() => (window as any).__settings()?.prompt === false);
    assert.equal(await page.getAttribute(".td-setting-prompt", "aria-checked"), "false");

    // On again: the row says so, and the route stores prompt: true.
    await page.click(".td-setting-prompt");
    await page.waitForFunction(() => (window as any).__settings()?.prompt === true);
    assert.equal(await page.getAttribute(".td-setting-prompt", "aria-checked"), "true");

    // A wording typed and left saves, and closing and opening the sheet again shows what was stored.
    await page.fill(".td-setting-prompt-text", "Keep it short.");
    await page.locator(".td-setting-prompt-text").blur();
    await page.waitForFunction(() => (window as any).__settings()?.promptText === "Keep it short.");
    await page.click("#panel .td-gear");
    assert.equal(await page.inputValue(".td-setting-prompt-text"), "Keep it short.");

    // Empty saves "", which the section reads as the built-in wording, and it reopens empty with its placeholder.
    await page.fill(".td-setting-prompt-text", "");
    await page.locator(".td-setting-prompt-text").blur();
    await page.waitForFunction(() => (window as any).__settings()?.promptText === "");
    await page.click("#panel .td-gear");
    assert.equal(await page.inputValue(".td-setting-prompt-text"), "");

    // A wording typed and the switch tapped before it saves: the queued saves keep both changes.
    await page.fill(".td-setting-prompt-text", "Later wording.");
    await page.click(".td-setting-prompt");
    await page.waitForFunction(() => {
        const settings = (window as any).__settings();

        return settings?.promptText === "Later wording." && settings?.prompt === false;
    });
    assert.equal(await page.getAttribute(".td-setting-prompt", "aria-checked"), "false");

    // Over 4000 characters: the warning shows while typing, the route refuses the write, and nothing is stored.
    await page.fill(".td-setting-prompt-text", "x".repeat(4001));
    assert.match((await page.textContent(".td-setting-warning")) ?? "", /At most 4000 characters/);
    await page.locator(".td-setting-prompt-text").blur();
    await page.waitForSelector(".td-setting-error");
    assert.equal(await page.evaluate(() => (window as any).__settings()?.promptText), "Later wording.");
    // The refused text stays in the field, so it is not lost.
    assert.equal((await page.inputValue(".td-setting-prompt-text")).length, 4001);

    assert.deepEqual(failures, []);

    await page.close();
});

it("keeps a queued save on its own session's settings after a session switch", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");
    await page.click("#panel .td-gear");

    // Save in session 7, so its answer is the last one the queue knows.
    await page.fill(".td-setting-prompt-text", "Seven's wording.");
    await page.locator(".td-setting-prompt-text").blur();
    await page.waitForFunction(() => (window as any).__settings()?.promptText === "Seven's wording.");

    // Another session, with other values: the sheet shows 8's own settings.
    await page.evaluate(() => (window as any).__setConversation(8));
    await page.waitForFunction(
        () =>
            (document.querySelector(".td-setting-prompt-text") as HTMLTextAreaElement | null)?.value ===
            "Eight's wording",
    );

    // A save there carries 8's values, not session 7's last answer.
    await page.fill(".td-setting-prompt-text", "For eight.");
    await page.locator(".td-setting-prompt-text").blur();
    await page.waitForFunction(() => (window as any).__settings()?.promptText === "For eight.");
    const saved = await page.evaluate(() => (window as any).__settingsWrites.at(-1));
    assert.equal(saved.conversation, 8);
    assert.equal(saved.cap, 8);
    assert.equal(saved.promptText, "For eight.");

    assert.deepEqual(failures, []);

    await page.close();
});

it("does not save with the previous session's values while the new session loads", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");
    await page.click("#panel .td-gear");

    // A saved wording in session 7, so the sheet and the queue hold 7's values.
    await page.fill(".td-setting-prompt-text", "Seven's wording.");
    await page.locator(".td-setting-prompt-text").blur();
    await page.waitForFunction(() => (window as any).__settings()?.promptText === "Seven's wording.");

    // Open session 8, whose settings answer is held: the sheet still shows session 7's values.
    await page.evaluate(() => (window as any).__holdSettings(8));
    await page.evaluate(() => (window as any).__setConversation(8));
    await page.waitForFunction(
        () =>
            (document.querySelector(".td-setting-prompt-text") as HTMLTextAreaElement | null)?.value ===
            "Seven's wording.",
    );

    // A tap in that window must not write 7's cap and wording into session 8.
    await page.click(".td-setting-prompt");
    await page.evaluate(() => (window as any).__releaseSettings(8));
    await page.waitForFunction(
        () =>
            (document.querySelector(".td-setting-prompt-text") as HTMLTextAreaElement | null)?.value ===
            "Eight's wording",
    );

    assert.deepEqual(
        await page.evaluate(() => (window as any).__settingsWrites.filter((write: any) => write.conversation === 8)),
        [],
    );
    assert.equal(await page.evaluate(() => (window as any).__settings()?.cap), 8);
    assert.equal(await page.evaluate(() => (window as any).__settings()?.prompt), true);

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

it("draws the design system's checkbox, 56x32 number fields, and 44 px rows, in light and dark", async () => {
    const page: Page = await browser!.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));

    await page.goto(base);
    await page.waitForSelector(".td-task");
    await page.click("#panel .td-gear");

    const read = (selector: string, property: string) =>
        page.evaluate(
            ([selector, property]) =>
                getComputedStyle(document.querySelector(selector) as Element).getPropertyValue(property),
            [selector, property] as [string, string],
        );
    // A colour changes with a transition, so the test waits for the value it expects instead of reading mid-way.
    const waitsFor = (selector: string, property: string, expected: string) =>
        page.waitForFunction(
            ([selector, property, expected]) =>
                getComputedStyle(document.querySelector(selector) as Element).getPropertyValue(property) === expected,
            [selector, property, expected] as [string, string, string],
        );
    const box = async (selector: string) => {
        const found = await page.locator(selector).first().boundingBox();

        return found && { width: Math.round(found.width), height: Math.round(found.height) };
    };

    // Every row is a 44 px target, whatever its control.
    for (const row of await page.locator(".td-setting").all()) {
        const found = await row.boundingBox();

        assert.ok(found && found.height >= 44, `a setting row is ${found?.height} tall, under 44`);
    }

    // The checkbox is the design system's, not the browser's: an 18 px box, accent-filled when checked, with a tick.
    assert.deepEqual(await box(".td-setting-gate"), { width: 18, height: 18 });
    assert.equal(await read(".td-setting-gate", "appearance"), "none");
    assert.equal(await read(".td-setting-gate", "background-color"), "rgb(51, 102, 204)");
    assert.equal(await read(".td-setting-gate", "border-top-color"), "rgb(51, 102, 204)");
    assert.equal(await read(".td-setting-gate + .td-setting-check-mark", "opacity"), "1");
    // Unchecked: the quiet surface with the strong line, and no tick.
    assert.equal(await read(".td-setting-uncapped", "background-color"), "rgb(244, 244, 244)");
    assert.equal(await read(".td-setting-uncapped", "border-top-color"), "rgb(187, 187, 187)");
    assert.equal(await read(".td-setting-uncapped + .td-setting-check-mark", "opacity"), "0");

    // The number fields are 56 x 32 px, right-aligned, with tabular figures.
    assert.deepEqual(await box(".td-setting-cap"), { width: 56, height: 32 });
    assert.deepEqual(await box(".td-setting-clean"), { width: 56, height: 32 });
    assert.equal(await read(".td-setting-cap", "text-align"), "right");
    assert.equal(await read(".td-setting-cap", "font-variant-numeric"), "tabular-nums");

    // The prompt switch is the design system's: a 48 x 24 px track in a 44 px target, accent-filled when on, and
    // the wording field is a touch target at the least.
    assert.deepEqual(await box(".td-setting-switch-track"), { width: 48, height: 24 });
    assert.ok((await box(".td-setting-prompt"))!.height >= 44);
    assert.equal(await read(".td-setting-prompt .td-setting-switch-track", "background-color"), "rgb(51, 102, 204)");
    assert.ok((await box(".td-setting-prompt-text"))!.height >= 44);

    // Hover takes the strong line; focus draws the accent ring.
    await page.hover(".td-setting-cap");
    await waitsFor(".td-setting-cap", "border-top-color", "rgb(187, 187, 187)");
    await page.focus(".td-setting-cap");
    await waitsFor(".td-setting-cap", "border-top-color", "rgb(51, 102, 204)");
    assert.equal(await read(".td-setting-cap", "outline-style"), "solid");
    assert.equal(await read(".td-setting-cap", "outline-color"), "rgb(51, 102, 204)");

    // The sheet's close is the app's, but this sheet gives it a 44 px target at every pointer; another sheet keeps
    // the app's 34 px.
    assert.deepEqual(await box("#close"), { width: 44, height: 44 });
    assert.deepEqual(await box("#other-close"), { width: 34, height: 34 });

    // Dark mode: the same look on the ink ground, from the dark accent, ink and line.
    await page.evaluate(() => {
        document.documentElement.dataset.mode = "dark";
    });
    await waitsFor(".td-setting-gate", "background-color", "rgb(122, 162, 247)");
    assert.equal(await read(".td-setting-gate + .td-setting-check-mark", "border-right-color"), "rgb(26, 27, 38)");
    await waitsFor(".td-setting-uncapped", "border-top-color", "rgb(63, 66, 84)");
    assert.equal(await read(".td-setting-uncapped", "background-color"), "rgb(32, 33, 45)");
    await waitsFor(".td-setting-prompt .td-setting-switch-track", "background-color", "rgb(122, 162, 247)");
    assert.equal(await read(".td-setting-prompt .td-setting-switch-knob", "background-color"), "rgb(26, 27, 38)");

    assert.deepEqual(failures, []);

    await page.close();
});

it("lifts the settings fields to 16 px on a touch screen", async () => {
    // A phone: 390 x 844 with a touch screen, so the pointer is coarse and iOS would zoom into a smaller field.
    const phone = await browser!.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await phone.newPage();

    await page.goto(base);
    await page.waitForSelector(".td-task");
    await page.click("#panel .td-gear");

    const fontSize = (selector: string) =>
        page.evaluate((selector) => getComputedStyle(document.querySelector(selector) as Element).fontSize, selector);

    assert.equal(await fontSize(".td-setting-cap"), "16px");
    assert.equal(await fontSize(".td-setting-clean"), "16px");
    assert.equal(await fontSize(".td-setting-prompt-text"), "16px");

    await phone.close();
});
