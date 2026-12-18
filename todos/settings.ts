/**
 * Tasks settings: which of the extension's features one session shows, and the cap and uncapped flag that a new gate
 * run starts with. They are this module's own document, never config.json: the owner-only routes below read and
 * write it, and every open tab hears of a change with the `todos-settings` event.
 */
import { defineDoc } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";

import type { Web, WebRequest } from "../_pocket.d.ts";
import { MAX_TASKS } from "./core.ts";

/** What a person can set for one session: the 2 features, and the start of its next gate run. */
export type Settings = { gate: boolean; overview: boolean; cap: number; uncapped: boolean };

/**
 * The cap a new gate run takes when the person sets no other: 5, as the gate started before the settings existed.
 * The gate's own fallback reads it from here, so the 2 cannot disagree.
 */
export const DEFAULT_CAP = 5;

/** Every feature on, cap 5, capped: what a session has before anyone changes anything. */
export const DEFAULT_SETTINGS: Settings = { gate: true, overview: true, cap: DEFAULT_CAP, uncapped: false };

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
    };
}

/**
 * The settings from what the sheet sends: all 4 fields, checked. The cap has the gate's own bound, because it is
 * the cap that the next gate run starts with: a whole number from 1 to the list's limit.
 */
export function cleanSettings(value: unknown): Settings {
    const settings = value as { gate?: unknown; overview?: unknown; cap?: unknown; uncapped?: unknown } | null;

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

    return { gate: settings.gate, overview: settings.overview, cap, uncapped: settings.uncapped };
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

    web.route(
        "GET",
        "task-settings/:conversation",
        async (request) => settingsOf(await request.snapshot(SettingsDoc, sessionOf(request), request.context)),
        { access: "owner" },
    );

    web.route(
        "POST",
        "task-settings/:conversation",
        async (request) => {
            const conversation = sessionOf(request);
            let next: Settings;

            try {
                next = cleanSettings(request.body);
            } catch (failure) {
                throw web.error(400, failure instanceof Error ? failure.message : "Invalid settings.");
            }

            // All 4 fields are written together, and the last choice wins: there is no revision, as for the gate.
            const saved = await request.commit(async (tx) => {
                Object.assign(await tx.doc(SettingsDoc, conversation), next);

                return next;
            });

            // Every open tab of the session re-renders from this: the panel, the overview, and the sheet.
            web.send("todos-settings", { conversation, settings: saved });

            return saved;
        },
        { access: "owner" },
    );
}
