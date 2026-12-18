// Resolve @earendil-works/* from the Pi Pocket install, so the tests run without npm install.
// Usage: node --import ./scripts/pocket-resolve.mjs --test test/
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

// PI_POCKET_HOME wins, so a checkout of the app can be tested. Then the global npm root, then the places npm
// installs to when its folder is not on PATH (Windows keeps it in APPDATA\npm).
const candidates = [process.env.PI_POCKET_HOME];

try {
    const asked = execSync("npm root -g", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

    candidates.push(path.join(asked.trim(), "pi-pocket"));
} catch {
    // npm is not on this PATH: the fallbacks below cover it.
}

if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, "npm", "node_modules", "pi-pocket"));
candidates.push("/usr/local/lib/node_modules/pi-pocket", "/usr/lib/node_modules/pi-pocket");

const root = candidates.find((each) => each && existsSync(each));

if (!root) {
    throw new Error("Cannot find the Pi Pocket install. Set PI_POCKET_HOME to its folder.");
}

// The UI test serves preact and htm from the install to the browser, so it needs the folder itself.
export const pocketRoot = root;

// A file inside the app: the default resolver walks up from it and finds the app's own node_modules.
const inside = pathToFileURL(path.join(root, "index.js")).href;
const compat = new URL("./pi-ai-compat.mjs", import.meta.url).href;

registerHooks({
    resolve(specifier, context, nextResolve) {
        // Pi Pocket's loader gives a drop-in this shim instead of pi-ai itself; the shim imports the real one.
        if (specifier === "@earendil-works/pi-ai" && context.parentURL !== compat) {
            return { url: compat, shortCircuit: true };
        }

        // The app's packages, and typebox, which the shim needs and only the app has installed.
        if (specifier.startsWith("@earendil-works/") || specifier === "typebox") {
            return nextResolve(specifier, { ...context, parentURL: inside });
        }

        return nextResolve(specifier, context);
    },
});
