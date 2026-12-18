// Copies this fork's drop-in into Pi Pocket's extensions folder.
//
// Restart Pi Pocket after it runs: the app loads a drop-in at startup, so it keeps the old files until it starts
// again. This script restarts nothing: the install is owner-supervised, and only the owner restarts the app.

import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const defaultDest = () => path.join(os.homedir(), ".pi-pocket", "extensions");

// Returns one plain line for each thing it did, so the CLI prints them and a test can read them.
// The destination is a parameter, not a constant, so a test never touches the owner's real folder.
export async function install({ dest = defaultDest(), source = repo } = {}) {
    const lines = [];
    const entry = path.join(source, "todos.ts");
    const panel = path.join(source, "todos");

    // Both are checked before any write, so a folder that is not the fork's repo leaves the destination as it was.
    for (const needed of [entry, panel]) {
        if (!existsSync(needed)) {
            throw new Error(`Missing ${path.relative(source, needed)} in ${source}: this is not the fork's repo.`);
        }
    }

    await mkdir(dest, { recursive: true });

    // Overwrite: the fork's files must replace the old drop-in's, or the app keeps running the old code.
    await copyFile(entry, path.join(dest, "todos.ts"));
    lines.push(`copied todos.ts -> ${path.join(dest, "todos.ts")}`);

    // recursive merges the folder, so a file we no longer ship stays until the owner removes it; force overwrites ours.
    await cp(panel, path.join(dest, "todos"), { recursive: true, force: true });
    lines.push(`copied todos/ -> ${path.join(dest, "todos")}`);

    // The gallery's record lets it offer updates and removal, and an update would overwrite the fork, so the first
    // install retires it. Rename, never delete: the record is the only way back to the gallery's entry.
    const gallery = path.join(dest, "todos.gallery.json");
    const backup = `${gallery}.bak`;
    if (existsSync(gallery)) {
        if (existsSync(backup)) {
            // A second rename would destroy the first backup, which is the only copy of the old record.
            lines.push(`kept ${gallery}: ${backup} already holds the first backup, check it by hand`);
        } else {
            await rename(gallery, backup);
            lines.push(
                `renamed todos.gallery.json -> todos.gallery.json.bak, so the gallery stops managing the old entry`,
            );
        }
    }

    return lines;
}

// --dest is the more specific request, so it wins over the variable; both exist so a test can use a temp folder.
function destination(argv) {
    const at = argv.indexOf("--dest");
    if (at !== -1) {
        const value = argv[at + 1];
        if (!value) throw new Error("--dest needs a folder after it.");
        return value;
    }
    return process.env.PI_POCKET_EXTENSIONS || defaultDest();
}

// Only when run as a command: the test imports install() from this file, and must not start an install.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        for (const line of await install({ dest: destination(process.argv.slice(2)) })) {
            console.log(line);
        }
        console.log("Restart Pi Pocket to load the new files.");
    } catch (error) {
        console.error(`install: ${error.message}`);
        process.exitCode = 1;
    }
}
