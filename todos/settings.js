// Tasks settings: the gear, the settings sheet, and the settings of the session that the tab shows. index.js and
// overview.js each call setupSettings(pocket); the first call adds the sheet and the event listener, and the second
// shares them. A change from the server reaches every open tab through the `todos-settings` event.

/**
 * Lucide `settings`: a gear. The app's own icon list has no gear (`sliders` is another icon), so it is drawn here as
 * a 24×24 stroked path, as the app's icons are.
 */
export const GEAR =
    "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6z";

/** The server's defaults, for the first drawing before the route answers, and after it fails. */
const DEFAULTS = {
    gate: true,
    overview: true,
    cap: 5,
    uncapped: false,
    cleanDays: 7,
    prompt: true,
    promptText: "",
    useCustomPrompt: false,
    builtinPromptText: "",
};

/** The server's cap on the owner's own guide (MAX_PROMPT_TEXT in todos/settings.ts), so the sheet warns first. */
const MAX_PROMPT_TEXT = 4000;

/** One setup for each `pocket`: the panel and the overview are 1 browser module, and it shares it. */
const setups = new WeakMap();

/**
 * Sets the settings up once for a `pocket`, and answers what the panel and the overview share: `subscribe` for a
 * drawing, `current` for the value now, and `open` for the gear.
 */
export default function setupSettings(pocket) {
    if (setups.has(pocket)) {
        return setups.get(pocket);
    }

    const { html, useEffect, useState } = pocket;

    /** The session the value is for, its settings, and what went wrong. */
    let value = { conversation: null, ...DEFAULTS, error: null };
    /** What the panel's, the overview's, and the sheet's drawings listen to. */
    const listeners = new Set();
    /**
     * The saves run one at a time, each on the last answer of its session: a switch tapped while the wording field
     * saves cannot send the wording it saw before that save. `conversation` and `latest` say which session that
     * answer belongs to, so a save never starts from another session's settings; null means the drawing's state is
     * the base.
     */
    const queue = { pending: Promise.resolve(), conversation: null, latest: null };

    const publish = (conversation, settings, error = null) => {
        // The built-in words come with the read; an event carries only the settings, so it keeps the last ones.
        const builtinPromptText = settings?.builtinPromptText || value.builtinPromptText;
        value = { conversation, ...DEFAULTS, ...settings, builtinPromptText, error };

        // Every drawing of a session updates the base of its next save: a load, an event, or a save's answer.
        queue.conversation = conversation;
        queue.latest = conversation === null ? null : { ...DEFAULTS, ...settings };

        for (const listener of listeners) {
            listener(value);
        }
    };

    const subscribe = (listener) => {
        listeners.add(listener);

        return () => listeners.delete(listener);
    };

    /**
     * The sheet: the 2 features, the start of a gate run, and the cleanup age. Each change sends the whole setting,
     * as the gate's controls do, and the answer redraws every open tab of the session.
     */
    function SettingsSheet() {
        const [state, setState] = useState(value);
        // The cap and cleanup fields while the person edits them: the text they typed, so an empty or half-typed
        // number stays visible until blur, when an invalid one falls back to the stored value.
        const [capEditing, setCapEditing] = useState(false);
        const [capDraft, setCapDraft] = useState("");
        const [cleanEditing, setCleanEditing] = useState(false);
        const [cleanDraft, setCleanDraft] = useState("");
        // The wording while the person edits it: null shows the saved one. A refused draft stays, so its text is
        // never lost, and the warning under it says why it did not save.
        const [promptDraft, setPromptDraft] = useState(null);

        useEffect(() => {
            setState(value);

            return subscribe(setState);
        }, []);

        // `done` runs only when the route took the write: the wording clears its draft then, and keeps it on a
        // refusal, so the person's text stays on screen to fix. The save joins the queue, so it reads the settings
        // that the save before it left, not the ones this drawing began with.
        const save = (patch, done) => {
            const conversation = pocket.conversationId();

            if (conversation === null) {
                return;
            }

            queue.pending = queue.pending
                .catch(() => {})
                .then(async () => {
                    // Only this session's last answer is a base: after a switch, the other session's values are not.
                    // A state from another session is no base either, while the new one's settings load.
                    const base =
                        queue.conversation === conversation && queue.latest !== null
                            ? queue.latest
                            : state.conversation === conversation
                              ? state
                              : null;

                    // No base belongs to this session yet, so the save is dropped: the person taps again once its
                    // settings load. Writing the previous session's values would be worse.
                    if (base === null) {
                        return;
                    }

                    const next = {
                        gate: base.gate,
                        overview: base.overview,
                        cap: base.cap,
                        uncapped: base.uncapped,
                        cleanDays: base.cleanDays,
                        prompt: base.prompt,
                        promptText: base.promptText,
                        useCustomPrompt: base.useCustomPrompt,
                        ...patch,
                    };

                    try {
                        const answer = await pocket.api(`task-settings/${conversation}`, next);

                        // The person may have opened another session while it saved: its sheet keeps its own
                        // values, and its draft is not cleared by this answer.
                        if (pocket.conversationId() !== conversation) {
                            return;
                        }

                        publish(conversation, answer);
                        done?.();
                    } catch (failure) {
                        // The built-in words are not the route's to lose: the field keeps its ghost after a refusal.
                        setState({ ...base, builtinPromptText: state.builtinPromptText, error: failure.message });
                        // The app's notice carries the refusal outside the sheet, with the route's reason; the
                        // sheet's error stays in place under the field.
                        pocket.notify("warning", `Tasks: the value was refused: ${failure.message}`);
                    }
                });
        };

        /**
         * A checkbox in the design system's look: the input draws the 18 px box, and the tick beside it is a span,
         * because Safari gives an input no pseudo-elements. The class stays on the input, where the app and the tests
         * find it.
         */
        const Check = (className, checked, onChange) =>
            html`<span class="td-setting-check">
                <input class=${className} type="checkbox" checked=${checked} onChange=${onChange} />
                <span class="td-setting-check-mark" aria-hidden="true"></span>
            </span>`;

        /**
         * The design system's switch: a button with a track and a knob, 44 px of target around a 48 x 24 px track.
         * `aria-checked` carries the state, for the person's screen reader and for the test.
         */
        const Switch = (className, checked, label, onChange) =>
            html`<button
                class=${`td-setting-switch ${className}`}
                type="button"
                role="switch"
                aria-checked=${checked ? "true" : "false"}
                aria-label=${label}
                onClick=${onChange}
            >
                <span class="td-setting-switch-track"><span class="td-setting-switch-knob"></span></span>
            </button>`;

        // The wording field shows the draft, else the stored words, else the built-in ones it opens with.
        const shownPrompt = promptDraft ?? (state.promptText === "" ? state.builtinPromptText : state.promptText);
        // A draft is dimmed: the whole group while the section is off, and the field alone while it is unarmed.
        const groupDimmed = !state.prompt;
        const fieldDimmed = !groupDimmed && !state.useCustomPrompt;
        const promptTooLong = promptDraft !== null && promptDraft.length > MAX_PROMPT_TEXT;
        // The server refuses an armed pair with no words, so the sheet says it before the save.
        const promptArmedEmpty = state.useCustomPrompt && shownPrompt === "";

        /**
         * The arm switch: arming applies the field's words - the draft, the stored wording, or the built-in ones
         * the field opens with - and disarming keeps the stored wording as the draft for the next arm.
         */
        const armPrompt = () => {
            if (state.useCustomPrompt) {
                // Disarming keeps the stored wording as the draft. The blur before this tap already saved a valid
                // edit, or refused it; a cleared field's empty draft is dropped, so it cannot overwrite that
                // stored wording on the next blur.
                save({ useCustomPrompt: false }, () => setPromptDraft((draft) => (draft === "" ? null : draft)));

                return;
            }

            save({
                useCustomPrompt: true,
                promptText: promptDraft ?? (state.promptText === "" ? state.builtinPromptText : state.promptText),
            });
        };

        return html`<div class="td-settings">
            <label class="td-setting">
                <span>
                    Persist
                    <span class="muted small">Show the gate and let it continue a run.</span>
                </span>
                ${Check("td-setting-gate", state.gate, (event) => save({ gate: event.currentTarget.checked }))}
            </label>
            <label class="td-setting">
                <span>
                    Task overview
                    <span class="muted small">Show the overview page and its rail button.</span>
                </span>
                ${Check("td-setting-overview", state.overview, (event) => save({ overview: event.currentTarget.checked }))}
            </label>
            <label class="td-setting">
                <span>
                    Show the task list prompt
                    <span class="muted small">Give Pi the task list and its rules in every request.</span>
                </span>
                ${Switch("td-setting-prompt", state.prompt, "Show the task list prompt", () =>
                    save({ prompt: !state.prompt }),
                )}
            </label>
            <div class=${`td-setting td-setting-stack td-setting-prompt-group${groupDimmed ? " td-setting-dim" : ""}`}>
                <div class="td-setting-head">
                    <span>
                        Custom prompt wording
                        <span class="muted small"
                            >${
                                groupDimmed
                                    ? "The task list prompt is off: Pi gets no section. The wording is kept."
                                    : state.useCustomPrompt
                                      ? "It replaces the built-in guide; the list and its revision line stay."
                                      : "The built-in guide applies; this wording is a draft until you arm it."
                            }</span
                        >
                    </span>
                    ${Switch("td-setting-prompt-arm", state.useCustomPrompt, "Use this wording", armPrompt)}
                </div>
                <textarea
                    class=${`td-setting-prompt-text${fieldDimmed ? " td-setting-dim" : ""}`}
                    rows="4"
                    placeholder=${state.builtinPromptText}
                    aria-label="Custom prompt wording"
                    value=${shownPrompt}
                    onInput=${(event) => setPromptDraft(event.currentTarget.value)}
                    onBlur=${() => {
                        if (promptDraft === null || promptDraft === state.promptText) {
                            setPromptDraft(null);

                            return;
                        }

                        // The route checks the length and the armed pair: a refused text stays here with its words.
                        save({ promptText: promptDraft }, () => setPromptDraft(null));
                    }}
                ></textarea>
                ${
                    promptArmedEmpty
                        ? html`<p class="td-warn td-setting-warning" role="alert">Write the wording first.</p>`
                        : null
                }
                ${
                    promptTooLong
                        ? html`<p class="td-warn td-setting-warning" role="alert">
                              At most ${MAX_PROMPT_TEXT} characters: an over-long wording is not saved.
                          </p>`
                        : null
                }
            </div>
            <label class="td-setting">
                <span>
                    Default cap
                    <span class="muted small">What a gate run starts with, before its own cap changes it.</span>
                </span>
                <input
                    class="td-setting-cap"
                    type="number"
                    min="1"
                    max="50"
                    value=${capEditing ? capDraft : String(state.cap)}
                    onFocus=${() => {
                        setCapDraft(String(state.cap));
                        setCapEditing(true);
                    }}
                    onInput=${(event) => {
                        const text = event.currentTarget.value;
                        const cap = Number(text);

                        setCapDraft(text);

                        // A whole number in range is saved as it is typed; an empty or out-of-range field waits.
                        if (Number.isInteger(cap) && cap >= 1 && cap <= 50) {
                            save({ cap });
                        }
                    }}
                    onBlur=${() => setCapEditing(false)}
                />
            </label>
            <label class="td-setting">
                <span>
                    Default uncapped
                    <span class="muted small">A new gate run has no cap until the person changes it.</span>
                </span>
                ${Check("td-setting-uncapped", state.uncapped, (event) => save({ uncapped: event.currentTarget.checked }))}
            </label>
            <label class="td-setting">
                <span>
                    Clean up after N days
                    <span class="muted small"
                        >A list that nobody changes for this many days leaves the overview. 0 = never.</span
                    >
                </span>
                <input
                    class="td-setting-clean"
                    type="number"
                    min="0"
                    max="365"
                    value=${cleanEditing ? cleanDraft : String(state.cleanDays)}
                    onFocus=${() => {
                        setCleanDraft(String(state.cleanDays));
                        setCleanEditing(true);
                    }}
                    onInput=${(event) => {
                        const text = event.currentTarget.value;
                        const cleanDays = Number(text);

                        setCleanDraft(text);

                        // A whole number in range is saved as it is typed; an empty or out-of-range field waits.
                        if (Number.isInteger(cleanDays) && cleanDays >= 0 && cleanDays <= 365) {
                            save({ cleanDays });
                        }
                    }}
                    onBlur=${() => setCleanEditing(false)}
                />
            </label>
            ${state.error === null ? null : html`<p class="td-warn td-setting-error small" role="alert">${state.error}</p>`}
        </div>`;
    }

    pocket.sheet({ id: "todos-settings", title: "Tasks settings", component: SettingsSheet, size: "form" });

    // Another tab, or this one's route, saved: take the answer, so every drawing shows the same settings.
    pocket.on("todos-settings", ({ conversation, settings }) => {
        if (conversation === pocket.conversationId()) {
            publish(conversation, settings);
        }
    });

    // The settings of the session that the tab shows, at once and each time another one opens.
    pocket.onConversation((conversation) => {
        if (conversation === null) {
            publish(null, DEFAULTS);

            return;
        }

        // Until this session's settings arrive, the queue holds nothing for it: a save in that window must not
        // build on the session that was shown before.
        queue.conversation = conversation;
        queue.latest = null;

        pocket.api(`task-settings/${conversation}`).then(
            (answer) => {
                // The person may have opened another session while it loaded.
                if (pocket.conversationId() === conversation) {
                    publish(conversation, answer);
                }
            },
            (failure) => publish(conversation, DEFAULTS, failure.message),
        );
    });

    const api = { subscribe, current: () => value, open: () => pocket.openSheet("todos-settings") };
    setups.set(pocket, api);

    return api;
}
