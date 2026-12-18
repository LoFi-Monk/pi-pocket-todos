// Typecheck with the app's own types: the tests resolve the Pi Pocket packages at run time
// (scripts/pocket-resolve.mjs), and the typecheck resolves the same ones at compile time.
// Pi Pocket's own tsconfig holds absolute machine paths, so this writes a gitignored one from pocketRoot.
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { pocketRoot } from "./pocket-resolve.mjs";

const repo = path.join(import.meta.dirname, "..");
const shims = path.join(repo, ".typecheck");
const config = path.join(repo, "tsconfig.typecheck.json");

// JSON paths use forward slashes on every platform.
const fromInstall = (...parts) =>
    path.join(pocketRoot, "node_modules", ...parts).split(path.sep).join("/");

await mkdir(shims, { recursive: true });

// The drop-in runs with Pi Pocket's _pocket.d.ts beside it; rootDirs finds this copy at the same relative name.
await copyFile(path.join(pocketRoot, "types", "pocket.d.ts"), path.join(shims, "_pocket.d.ts"));

// pi-ai's main entry no longer exports TypeBox's Type, but the drop-in gets it from a shim (scripts/pi-ai-compat.mjs).
await writeFile(
    path.join(shims, "pi-ai.d.ts"),
    'export * from "@earendil-works/pi-ai-real";\nexport { Type } from "typebox";\n',
);

await writeFile(
    config,
    JSON.stringify(
        {
            extends: "./tsconfig.json",
            compilerOptions: {
                types: ["node"],
                // Pi Pocket installs its packages' types here. Its @types/node is newer than the Node 24
                // runtime, so an API can typecheck but not exist at run time.
                typeRoots: [fromInstall("@types")],
                // _pocket.d.ts is not in this repo: a relative import of it also looks in the shim folder.
                rootDirs: [".", ".typecheck"],
                // The same packages that the resolve hook gives the tests.
                paths: {
                    "@earendil-works/pi-ai": ["./.typecheck/pi-ai.d.ts"],
                    "@earendil-works/pi-ai-real": [
                        fromInstall("@earendil-works", "pi-ai", "dist", "index.d.ts"),
                    ],
                    "@earendil-works/pi-durable": [
                        fromInstall("@earendil-works", "pi-durable", "dist", "index.d.ts"),
                    ],
                    "@earendil-works/pi-durable/env": [
                        fromInstall("@earendil-works", "pi-durable", "dist", "env", "index.d.ts"),
                    ],
                    "@earendil-works/pi-schema": [
                        fromInstall("@earendil-works", "pi-schema", "dist", "index.d.ts"),
                    ],
                    "@earendil-works/chord/context": [
                        fromInstall("@earendil-works", "chord", "dist", "context", "index.d.ts"),
                    ],
                    "@earendil-works/pi-coding-agent": [
                        fromInstall("@earendil-works", "pi-coding-agent", "dist", "index.d.ts"),
                    ],
                    preact: [fromInstall("preact", "src", "index.d.ts")],
                    "preact/hooks": [fromInstall("preact", "hooks", "src", "index.d.ts")],
                    typebox: [fromInstall("typebox", "build", "index.d.mts")],
                },
            },
        },
        null,
        2,
    ) + "\n",
);

const tsc = path.join(repo, "node_modules", "typescript", "bin", "tsc");
const { status } = spawnSync(process.execPath, [tsc, "-p", config], { stdio: "inherit" });

process.exit(status ?? 1);
