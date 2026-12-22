/**
 * Tasks settings: which of the extension's features one session shows, the cap and uncapped flag that a new gate
 * run starts with, and how many days an untouched list stays. They are this module's own document, never
 * config.json: the owner-only routes below read and write it, and every open tab hears of a change with the
 * `todos-settings` event.
 */
import { defineDoc } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";

import type { Web, WebRequest } from "../_pocket.d.ts";
import { MAX_TASKS } from "./core.ts";

/**
 * What a person can set for one session: the 3 features, the start of its next gate run, the cleanup age, and the
 * task list prompt with its own wording.
 */
export type Settings = {
    gate: boolean;
    overview: boolean;
    cap: number;
    uncapped: boolean;
    cleanDays: number;
    prompt: boolean;
    promptText: string;
    useCustomPrompt: boolean;
};

/**
 * The rule the section gives in every request. It is a constant, so the text moves only when the list moves.
 * One rule per bullet: a weaker model follows short lines better than the paragraph this replaces (ADR 0005).
 * It lives here, with the settings, because the settings read hands it to the sheet and the section gives it.
 */
export const GUIDE = `Current session task list: create and update it. The person sees it as your working plan. Refreshes before every request. When earlier messages disagree, this list and its revision supersede every earlier task list, answer, and \`todo_write\` result.

- Use proactively for work with 3+ distinct steps, multiple tasks, or when asked for a plan or todo list. **When in doubt, use it.**
- Skip for single steps or lists requested in your answer.
- The person's latest message decides what to do now.
- Write the full list before step 1; call \`todo_write\` only when the list or plan changes.
- Work in order by default; keep one task active at a time; mark the task you are on active, and mark it done as soon as it is finished.
- If blocked, move to the next unblocked task or update the list.
- Before you call work done, run the check that covers it, and only then mark the task \`done\`.`;

/**
 * The cap a new gate run takes when the person sets no other: 5, as the gate started before the settings existed.
 * The gate's own fallback reads it from here, so the 2 cannot disagree.
 */
export const DEFAULT_CAP = 5;

/** How old an untouched list is before the sweep retires it, in days, unless the person sets another. */
export const DEFAULT_CLEAN_DAYS = 7;

/** The most days the cleanup can be set to: a year. 0 is its own case, never. */
export const MAX_CLEAN_DAYS = 365;

/** The most characters the owner's own guide can hold: the built-in one is far shorter. */
export const MAX_PROMPT_TEXT = 4000;

/**
 * Every feature on, the built-in guide, cap 5, capped, cleanup after 7 days: what a session has before anyone
 * changes anything.
 */
export const DEFAULT_SETTINGS: Settings = {
    gate: true,
    overview: true,
    cap: DEFAULT_CAP,
    uncapped: false,
    cleanDays: DEFAULT_CLEAN_DAYS,
    prompt: true,
    promptText: "",
    useCustomPrompt: false,
};

/**
 * One session's settings, in their own document: the list and the gate keep their shapes.
 * `scope: "conversation"` because the gate and the panel are per session, and the routes take a session id.
 * `fork: "initial"`: a fork is a new decision about continuing (ADR 0004), and an inherited uncapped default would
 * carry a dangerous setting into it; the defaults are one tap in the gear away.
 */
export const SettingsDoc = defineDoc<Settings>({
    kind: "x.todos.settings",
    version: 1,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ ...DEFAULT_SETTINGS }),
    checkpointWhen: () => false,
});

/**
 * The settings as they are stored: a field that is absent, or not of its type, reads as its default. It trusts the
 * document, as gateOf does, because every write goes through cleanSettings.
 */
export function settingsOf(stored: Partial<Settings> | undefined): Settings {
    return {
        gate: typeof stored?.gate === "boolean" ? stored.gate : DEFAULT_SETTINGS.gate,
        overview: typeof stored?.overview === "boolean" ? stored.overview : DEFAULT_SETTINGS.overview,
        cap: typeof stored?.cap === "number" ? stored.cap : DEFAULT_SETTINGS.cap,
        uncapped: typeof stored?.uncapped === "boolean" ? stored.uncapped : DEFAULT_SETTINGS.uncapped,
        cleanDays: typeof stored?.cleanDays === "number" ? stored.cleanDays : DEFAULT_SETTINGS.cleanDays,
        prompt: typeof stored?.prompt === "boolean" ? stored.prompt : DEFAULT_SETTINGS.prompt,
        promptText: typeof stored?.promptText === "string" ? stored.promptText : DEFAULT_SETTINGS.promptText,
        useCustomPrompt:
            typeof stored?.useCustomPrompt === "boolean" ? stored.useCustomPrompt : DEFAULT_SETTINGS.useCustomPrompt,
    };
}

/**
 * The settings from what the sheet sends: all 8 fields, checked. The cap has the gate's own bound, because it is
 * the cap that the next gate run starts with: a whole number from 1 to the list's limit. The cleanup age is a whole
 * number of days from 0 (never) to a year. The prompt text is the owner's own guide, at most 4000 characters; the
 * armed switch decides whether it applies, and the pair is refused when it would apply no words. The check runs on
 * the merged result, so a write that only arms is fine over an already-stored wording.
 */
export function cleanSettings(value: unknown): Settings {
    const settings = value as {
        gate?: unknown;
        overview?: unknown;
        cap?: unknown;
        uncapped?: unknown;
        cleanDays?: unknown;
        prompt?: unknown;
        promptText?: unknown;
        useCustomPrompt?: unknown;
    } | null;

    if (typeof settings?.gate !== "boolean") {
        throw new Error("gate must be true or false.");
    }

    if (typeof settings?.overview !== "boolean") {
        throw new Error("overview must be true or false.");
    }

    const cap = settings.cap;

    if (typeof cap !== "number" || !Number.isInteger(cap) || cap < 1 || cap > MAX_TASKS) {
        throw new Error(`cap must be a whole number from 1 to ${MAX_TASKS}.`);
    }

    if (typeof settings.uncapped !== "boolean") {
        throw new Error("uncapped must be true or false.");
    }

    const cleanDays = settings.cleanDays;

    if (typeof cleanDays !== "number" || !Number.isInteger(cleanDays) || cleanDays < 0 || cleanDays > MAX_CLEAN_DAYS) {
        throw new Error(`cleanDays must be a whole number from 0 to ${MAX_CLEAN_DAYS}.`);
    }

    if (typeof settings.prompt !== "boolean") {
        throw new Error("prompt must be true or false.");
    }

    const promptText = settings.promptText;

    // The type check comes first: a number has no length, and a null would throw a worse word than this one.
    if (typeof promptText !== "string" || promptText.length > MAX_PROMPT_TEXT) {
        throw new Error(`promptText must be a string of at most ${MAX_PROMPT_TEXT} characters.`);
    }

    if (typeof settings.useCustomPrompt !== "boolean") {
        throw new Error("useCustomPrompt must be true or false.");
    }

    // The pair is never armed with no words: the section would drop its guide paragraph. The stored wording
    // fills the merge first, so arming alone succeeds when words are already there.
    if (settings.useCustomPrompt && promptText === "") {
        throw new Error("promptText must be non-empty while useCustomPrompt is on.");
    }

    return {
        gate: settings.gate,
        overview: settings.overview,
        cap,
        uncapped: settings.uncapped,
        cleanDays,
        prompt: settings.prompt,
        promptText,
        useCustomPrompt: settings.useCustomPrompt,
    };
}

/**
 * The owner-only routes for the settings: `GET` and `POST task-settings/:conversation`. The fixed first part cannot
 * collide with `tasks/:conversation`, `tasks/:conversation/gate`, or `overview`.
 */
export function registerSettingsRoutes(web: Web) {
    // The same rule as the list routes': the session must be one this person can see.
    const sessionOf = (request: WebRequest): ConversationId => {
        const id = Number(request.params.conversation);
        const seen = request.sessions().some((session) => session.id === id);

        if (!Number.isSafeInteger(id) || id <= 0 || !seen) {
            throw web.error(404, "No such session.");
        }

        return id as unknown as ConversationId;
    };

    // The read carries the built-in guide's words, so the sheet pre-fills from one source and never keeps a
    // second copy of the pinned text.
    web.route(
        "GET",
        "task-settings/:conversation",
        async (request) => ({
            ...settingsOf(await request.snapshot(SettingsDoc, sessionOf(request), request.context)),
            builtinPromptText: GUIDE,
        }),
        { access: "owner" },
    );

    web.route(
        "POST",
        "task-settings/:conversation",
        async (request) => {
            const conversation = sessionOf(request);
            const body: unknown = request.body;

            // One plain object: an array would spread into the merge as its indices, and a primitive as nothing.
            if (typeof body !== "object" || body === null || Array.isArray(body)) {
                throw web.error(400, "settings must be an object.");
            }

            // The stored settings fill a field the body leaves out: a sheet that does not know a newer field yet
            // must not reset it to its default. A session with none gets the defaults.
            const stored = settingsOf(await request.snapshot(SettingsDoc, conversation, request.context));
            let next: Settings;

            try {
                next = cleanSettings({ ...stored, ...body });
            } catch (failure) {
                throw web.error(400, failure instanceof Error ? failure.message : "Invalid settings.");
            }

            // All 7 fields are written together, and the last choice wins: there is no revision, as for the gate.
            const saved = await request.commit(async (tx) => {
                Object.assign(await tx.doc(SettingsDoc, conversation), next);

                return next;
            });

            // Only a real change is news: the panel, the overview, and the sheet re-render from this event, so a
            // saved form with the same values must not redraw every open tab.
            const changed = (Object.keys(next) as (keyof Settings)[]).some((name) => next[name] !== stored[name]);

            if (changed) {
                web.send("todos-settings", { conversation, settings: saved });
            }

            return saved;
        },
        { access: "owner" },
    );
}
