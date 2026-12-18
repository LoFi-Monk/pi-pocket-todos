/**
 * The prompt section: the guide that Pi reads in every request, this session's list with its revision, and the
 * event that tells the open tabs what the list is now.
 */
import { section } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";

import type { Web } from "../_pocket.d.ts";
import { describe, Tasks } from "./core.ts";
import type { Task } from "./core.ts";
import { GateDoc, gateOf, startGate } from "./gate.ts";
import type { GateState } from "./gate.ts";
import { SettingsDoc, settingsOf } from "./settings.ts";

/**
 * The rule the section gives in every request. It is a constant, so the text moves only when the list moves.
 */
const GUIDE =
    "Current session task list. This section refreshes before every request. When earlier messages disagree, this list and its revision supersede every earlier task list, answer, and `todo_write` result. Use the list as the plan for multi-step work; the person's latest message decides what to do now. Use `todo_write` proactively when work has 3 or more distinct steps, when the person gives several tasks, or when they ask for a plan or todo list. When in doubt, use it. Write the whole list before the first step, and revise it when the plan changes. Call todo_write only when the list changes. Work the list in order, mark the task you are on active, and mark it done as soon as it is finished. Test before any fence. Do not use it for a single step, or for a list that the person asked you to write in your answer.";

/**
 * What Pi reads while the gate is on: that its next answer may not be its last, and that the list ends the loop.
 * It holds no number, so changing the cap does not change the text.
 */
const GATE_ON =
    "Work until done is on: after your answer you are sent on while tasks remain, so mark each finished task done. A person can stop it with Stop loop.";

/**
 * The section's text for a list: the guide always, then the list when it has tasks, the revision, and the gate's
 * line when it is on. It is a function of the stored documents alone - no clock, counter, or random order - so the
 * provider's cache holds while they are unchanged.
 */
function sectionText(items: Task[], rev: number, gate: GateState, gateFeature: boolean): string {
    const list = items.length === 0 ? "" : `\n\n${describe(items)}`;
    // A gate line while the feature is off would promise a continuation that the hook does not make.
    const gateLine = gateFeature && gate.on ? `\n\n${GATE_ON}` : "";

    // The revision rides with the text, so Pi can pass it to todo_write. A write with another one is refused.
    return `${GUIDE}${list}\n\nCurrent revision: ${rev}. Pass this number as \`rev\` to \`todo_write\`.${gateLine}`;
}

/** Tell the open tabs of a session what its list is now, with the revision that their next write must carry. */
export function publish(web: Web, conversation: ConversationId, items: Task[], rev: number) {
    web.send("todos", { conversation, items, rev });
}

/**
 * The `todos` section, one per extension load. Each request shows this session's own list, so an agent sees what
 * the panel and the tool wrote, also after compaction. The read goes through the section's input: the extension
 * reads no file itself.
 */
export function todosSection() {
    return section("todos", async (input, context) => {
        const stored = await input.read.snapshot(Tasks, input.conversationId, context);
        const settings = settingsOf(await input.read.snapshot(SettingsDoc, input.conversationId, context));
        const gate = gateOf(await input.read.snapshot(GateDoc, input.conversationId, context), startGate(settings));

        return sectionText(stored?.items ?? [], stored?.rev ?? 0, gate, settings.gate);
    });
}
