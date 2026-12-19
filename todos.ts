/**
 * Tasks (LoFi fork): a task list for each session that Pi keeps with a todo_write tool, and that people see
 * and change in a panel beside the conversation. It uses only this module's documents and public Pi Pocket
 * APIs: no outside files, secrets, processes, or network services.
 */
import { defineExtension } from "@earendil-works/pi-durable";

import type { Host, Web } from "./_pocket.d.ts";
import { registerCleanupRoute } from "./todos/cleanup.ts";
import { gateHook, gateStep, registerGateRoutes } from "./todos/gate.ts";
import { registerOverviewRoute } from "./todos/overview.ts";
import { todosSection } from "./todos/prompt.ts";
import { registerSettingsRoutes } from "./todos/settings.ts";
import { registerRoutes, todoWrite, trackRunning } from "./todos/tool.ts";

// It returns `output`, so it needs version 2 of the extension API: Pi Pocket 0.18 says so, and does not load it.
export const pocketApi = 2;

export default function createTodos(host: Host, web: Web) {
    // The panel beside the conversation, in the owner's tabs.
    web.client("todos", { access: "owner" });

    const tool = todoWrite(web);
    // One step task, for both the hook's requests and the extension's list: they must be the same task.
    const step = gateStep(web);
    registerRoutes(web);
    // The panel's spinner follows the session's runs; an older app has no run events, so it shows an idle ring.
    trackRunning(host, web);
    registerGateRoutes(web);
    registerOverviewRoute(web);
    registerSettingsRoutes(web);
    registerCleanupRoute(web);

    return defineExtension({
        name: "todos",
        tools: [tool],
        sections: [todosSection()],
        // The step task is the gate's only writer: a hook reads documents, and a task it asks for commits.
        tasks: [step],
        // The gate reads the host for a spend limit, so it stops when the session is held back.
        hooks: [gateHook(host, step)],
    });
}
