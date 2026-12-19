// The installer, on a temp folder: it copies the fork's drop-in, retires the gallery record once, and changes
// nothing else. It never runs against the real extensions folder, which is the owner's to change.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";

import { install } from "../scripts/install.mjs";

const repo = path.resolve(import.meta.dirname, "..");

// A new empty destination for each test, removed after it, so no test depends on another's leftovers.
async function fresh(t: { after: (fn: () => Promise<void>) => void }) {
    const work = await mkdtemp(path.join(os.tmpdir(), "pi-pocket-todos-install-"));
    t.after(() => rm(work, { recursive: true, force: true }));
    const dest = path.join(work, "extensions");
    await mkdir(dest, { recursive: true });
    return dest;
}

it("copies the drop-in and retires the gallery record on the first run", async (t) => {
    const dest = await fresh(t);
    const gallery = path.join(dest, "todos.gallery.json");
    await writeFile(gallery, '{"id":"todos"}');

    await install({ dest });

    assert.equal(
        await readFile(path.join(dest, "todos.ts"), "utf8"),
        await readFile(path.join(repo, "todos.ts"), "utf8"),
        "todos.ts is copied as it is",
    );
    // The shipped list, pinned: the entry's modules beside the panel and its style.
    const shipped = [
        "cleanup.ts",
        "core.ts",
        "gate.ts",
        "index.js",
        "overview.js",
        "overview.ts",
        "prompt.ts",
        "settings.js",
        "settings.ts",
        "style.css",
        "tool.ts",
    ];
    assert.deepEqual((await readdir(path.join(repo, "todos"))).sort(), shipped, "todos/ holds the shipped files");
    for (const file of shipped) {
        assert.ok(existsSync(path.join(dest, "todos", file)), `${file} is copied`);
    }
    assert.ok(!existsSync(gallery), "the gallery record is renamed away");
    assert.equal(await readFile(`${gallery}.bak`, "utf8"), '{"id":"todos"}', "it is kept as the backup");
});

it("never overwrites the backup on a later run", async (t) => {
    const dest = await fresh(t);
    const gallery = path.join(dest, "todos.gallery.json");
    const backup = `${gallery}.bak`;
    await writeFile(gallery, '{"id":"todos"}');
    await install({ dest });
    // The gallery can put its record back after an update; the backup of the first run must survive that.
    await writeFile(gallery, '{"id":"todos","again":true}');
    await writeFile(backup, "the first backup");

    await install({ dest });

    assert.equal(await readFile(backup, "utf8"), "the first backup", "the backup is as it was");
    assert.ok(existsSync(gallery), "the gallery record is never deleted");
});

it("creates no node_modules and leaves the rest of the destination alone", async (t) => {
    const dest = await fresh(t);
    const other = path.join(dest, "another-extension.js");
    await writeFile(other, "keep me");

    await install({ dest });

    assert.ok(!existsSync(path.join(dest, "node_modules")), "no node_modules is made");
    assert.equal(await readFile(other, "utf8"), "keep me", "another extension is untouched");
});

it("exits 1 with a clear message when the repo is missing its files", async (t) => {
    const dest = await fresh(t);
    // The script finds its source beside itself, so a copy in a bare folder stands in for a wrong repo.
    const fake = path.join(path.dirname(dest), "fake");
    await mkdir(path.join(fake, "scripts"), { recursive: true });
    await copyFile(path.join(repo, "scripts", "install.mjs"), path.join(fake, "scripts", "install.mjs"));

    const run = spawnSync(process.execPath, [path.join(fake, "scripts", "install.mjs"), "--dest", dest], {
        encoding: "utf8",
    });

    assert.equal(run.status, 1, "it fails");
    assert.match(run.stderr, /Missing todos\.ts/, "the message names the missing file");
    assert.ok(!existsSync(path.join(dest, "todos.ts")), "it copies nothing");
});

it("replaces the files of an old drop-in", async (t) => {
    const dest = await fresh(t);
    await mkdir(path.join(dest, "todos"), { recursive: true });
    await writeFile(path.join(dest, "todos.ts"), "the old entry");
    await writeFile(path.join(dest, "todos", "index.js"), "the old panel");

    await install({ dest });

    assert.equal(
        await readFile(path.join(dest, "todos.ts"), "utf8"),
        await readFile(path.join(repo, "todos.ts"), "utf8"),
        "the entry is the fork's",
    );
    assert.equal(
        await readFile(path.join(dest, "todos", "index.js"), "utf8"),
        await readFile(path.join(repo, "todos", "index.js"), "utf8"),
        "the panel file is the fork's",
    );
});
