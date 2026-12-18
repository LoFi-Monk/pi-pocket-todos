/**
 * Tasks (LoFi fork): a task list for each session that Pi keeps with a todo_write tool, and that people see
 * and change in a panel beside the conversation. It uses only this module's documents and public Pi Pocket
 * APIs: no outside files, secrets, processes, or network services.
 */
import { defineExtension } from "@earendil-works/pi-durable";

import type { Web } from "./_pocket.d.ts";
import { todosSection } from "./todos/prompt.ts";
import { registerRoutes, todoWrite } from "./todos/tool.ts";

// It returns `output`, so it needs version 2 of the extension API: Pi Pocket 0.18 says so, and does not load it.
export const pocketApi = 2;

export default function createTodos(_host: unknown, web: Web) {
    // The panel beside the conversation, in the owner's tabs.
    web.client("todos", { access: "owner" });

    const tool = todoWrite(web);
    registerRoutes(web);

    return defineExtension({ name: "todos", tools: [tool], sections: [todosSection()] });
}
