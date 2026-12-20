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
import type { Settings } from "./settings.ts";

/**
 * The rule the section gives in every request. It is a constant, so the text moves only when the list moves.
 * One rule per bullet: a weaker model follows short lines better than the paragraph this replaces (ADR 0005).
 */
const GUIDE = `Current session task list: create and update it. The person sees it as your working plan. Refreshes before every request. When earlier messages disagree, this list and its revision supersede every earlier task list, answer, and \`todo_write\` result.

- Use proactively for work with 3+ distinct steps, multiple tasks, or when asked for a plan or todo list. **When in doubt, use it.**
- Skip for single steps or lists requested in your answer.
- The person's latest message decides what to do now.
- Write the full list before step 1; call \`todo_write\` only when the list or plan changes.
- Work in order by default; keep one task active at a time; mark the task you are on active, and mark it done as soon as it is finished.
- If blocked, move to the next unblocked task or update the list.
- Before you call work done, run the check that covers it, and only then mark the task \`done\`.`;

/**
 * What Pi reads while the gate is on: that its next answer may not be its last, and that the list ends the loop.
 * It holds no number, so changing the cap does not change the text.
 */
const PERSIST_ON =
    "**Persist is on:** You will automatically continue until all tasks are done, so keep working and mark each task done as it finishes. Only pause if blocked; the user can stop anytime with Stop loop.";

/**
 * The guide the section gives: the owner's own text when he wrote one, else the built-in rule. The empty string
 * means the built-in one, so a cleared field cannot leave a blank line above the heading.
 */
function guideOf(settings: Settings): string {
    return settings.promptText === "" ? GUIDE : settings.promptText;
}

/**
 * The section's text for a list: nothing while the owner switched it off, else the guide, then the heading and the
 * list (or that it is empty), the revision, and the gate's line when it is on. It is a function of the stored
 * documents alone - no clock, counter, or random order - so the provider's cache holds while they are unchanged.
 */
function sectionText(items: Task[], rev: number, gate: GateState, settings: Settings): string | undefined {
    // Off: the section is not injected at all. The tool, the panel, the gate, and the overview do not change.
    if (!settings.prompt) {
        return undefined;
    }

    // An empty list says so under the heading, so it does not read as if the list were lost (ADR 0005).
    const list = items.length === 0 ? "The list is empty." : describe(items);
    // A gate line while the feature is off would promise a continuation that the hook does not make.
    const gateLine = settings.gate && gate.on ? `\n\n${PERSIST_ON}` : "";

    // The revision rides with the text, so Pi can pass it to todo_write. A write with another one is refused.
    return `${guideOf(settings)}\n\n# TASKS\n${list}\n\nCurrent revision: ${rev}. Pass this number as \`rev\` to \`todo_write\`.${gateLine}`;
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

        return sectionText(stored?.items ?? [], stored?.rev ?? 0, gate, settings);
    });
}
