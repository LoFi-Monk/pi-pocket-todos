// Tasks' browser module: a panel beside the conversation with the session's task list, an item in the status line that
// opens it, the words of the `todo_write` calls, and the rail overview of the task lists across sessions. The app loads
// it and calls its default export with `pocket`, the app's API for extensions (docs/extensions.md).

import setupOverview from "./overview.js";
import setupSettings, { GEAR } from "./settings.js";

/** The version of `pocket` this module was written for: an older app does not load it. */
export const pocketApi = 1;

/** A tick, as a 24×24 stroked path like the app's own icons. */
const TICK = "M5 12.5l4.5 4.5L19 7";

/**
 * What a refused stale write says. The panel already shows the live list at that point, so the words explain why it
 * is not the one the person edited, in the place they look after a tap.
 */
const STALE_NOTICE = "Pi changed this list - showing its current state";

/**
 * What a refused list write tells the app's notice: a short line for a person who is not looking at the panel,
 * while the panel's own alert stays as the explanation in place.
 */
const REFUSED_NOTICE = "Tasks: the list changed while you worked — reloaded";

export default function setup(pocket) {
    const { html, useEffect, useState, Spinner } = pocket;

    pocket.style("style.css");

    // The settings sheet, its gear, and the settings of the session that the tab shows: the overview shares them.
    const settings = setupSettings(pocket);

    /**
     * The list of the session that the tab shows, with the revision a write must carry: one copy for the panel and
     * the status line.
     */
    let shown = { conversation: null, items: [], rev: 0, busy: false, error: null };
    /**
     * The gate of the session that the tab shows, as the server merges it: its own choices over the settings, and
     * the loop's count for the row. A control sends only the fields the person touched, so it never freezes the
     * others.
     */
    let gate = { conversation: null, on: false, cap: 5, uncapped: false, count: 0, error: null };
    /** What the panel's drawing listens to. */
    const listeners = new Set();
    const gateListeners = new Set();
    /**
     * Counts the busy changes from events. A read carries the busy state of when it was sent, so a read sent before
     * an event must not bring its older state back when it lands after it.
     */
    let busyEpoch = 0;
    let panel = null;
    let item = null;

    /** Where a tap on the status line goes: the panel, or a page on an app that has no panels. */
    const opens = typeof pocket.panel === "function" ? { panel: "todos" } : { page: "todos" };

    /** Every task line, steps too: the unit the counts measure, as the section and the overview count them. */
    const lines = (items) => items.flatMap((task) => [task, ...(task.subtasks ?? [])]);

    /** A count of steps with its noun: 1 step, 2 steps. */
    const stepCount = (count) => `${count} ${count === 1 ? "step" : "steps"}`;

    /** The status line, and the panel's button: how many tasks are done, and which one Pi works on now. */
    const draw = () => {
        const all = lines(shown.items);
        const done = all.filter((task) => task.status === "done").length;
        const active = all.find((task) => task.status === "active");

        panel?.update({ badge: all.length - done });

        if (typeof pocket.status !== "function") {
            return;
        }

        if (all.length === 0) {
            item?.remove();
            item = null;

            return;
        }

        const spec = {
            id: "todos",
            text: `${done}/${all.length}`,
            short: `${done}/${all.length}`,
            title: active ? `Now: ${active.text}` : `${done} of ${all.length} tasks done`,
            ...opens,
        };

        if (item) {
            item.update(spec);
        } else {
            item = pocket.status(spec);
        }
    };

    const publish = (conversation, items, rev, error = null, busy) => {
        if (conversation === shown.conversation && rev < shown.rev) {
            // A slower answer can arrive after a newer event: keep the newer list, and show only its message.
            if (error === null) {
                return;
            }

            rev = shown.rev;
            items = shown.items;
            // The answer is older than the list on screen, so its busy state is older too: keep the shown one.
            busy = undefined;
        }

        // A write or a stale answer keeps the busy state of its own conversation; a new one starts idle.
        const nextBusy = busy ?? (conversation === shown.conversation ? shown.busy : false);

        shown = { conversation, items, rev, busy: nextBusy, error };

        for (const listener of listeners) {
            listener(shown);
        }

        draw();
    };

    /**
     * The list of a retired session: the sweep detached its document, so the panel shows the empty list at
     * revision 0 and the status line goes. It is not a stale answer, so it skips publish's revision check.
     */
    const dropped = (conversation) => {
        shown = { conversation, items: [], rev: 0, busy: false, error: null };

        for (const listener of listeners) {
            listener(shown);
        }

        draw();
    };

    const publishGate = (conversation, value, error = null) => {
        // A gate write's answer carries no count: the loop it did not touch keeps the one on screen. Arming or
        // disarming starts a new loop, so its count is 0.
        const keeps = conversation === gate.conversation && value.on === true && gate.on === true;
        const count = typeof value.count === "number" ? value.count : keeps ? gate.count : 0;

        gate = {
            conversation,
            on: value.on === true,
            cap: typeof value.cap === "number" ? value.cap : 5,
            uncapped: value.uncapped === true,
            count,
            error,
        };

        for (const listener of gateListeners) {
            listener(gate);
        }
    };

    /** The panel: the list, with a box to tick each task, a field to add one, and what went wrong. */
    function Tasks() {
        const [state, setState] = useState(shown);
        const [gateState, setGateState] = useState(gate);
        const [settingsState, setSettingsState] = useState(settings.current());
        const [draft, setDraft] = useState("");
        // The cap field while the person edits it: the text they typed, so an empty or half-typed number stays
        // visible, and the stored cap comes back only when blur finds it invalid or unchanged.
        const [capDraft, setCapDraft] = useState(null);
        const [capEditing, setCapEditing] = useState(false);
        // The clear action a first tap armed, and the revision it saw: a new list changes it, so the label returns.
        // The kind keeps one confirm from arming the other.
        const [sure, setSure] = useState(null);
        // The task whose Add field is in step mode (the task's index and text when + opened it), and the task
        // delete a first tap armed (with the revision it saw): a new list disarms the delete, and step mode follows
        // its task by text, so a list change never sends the typed step as a top-level task.
        const [stepOf, setStepOf] = useState(null);
        const [dropArmed, setDropArmed] = useState(null);
        // A step that cannot be added as one, such as a parent that another writer removed: the draft stays.
        const [addError, setAddError] = useState(null);

        useEffect(() => {
            setState(shown);
            listeners.add(setState);

            return () => listeners.delete(setState);
        }, []);

        useEffect(() => {
            setGateState(gate);
            gateListeners.add(setGateState);

            return () => gateListeners.delete(setGateState);
        }, []);

        useEffect(() => {
            setSettingsState(settings.current());

            return settings.subscribe(setSettingsState);
        }, []);

        // The stored cap moved (this tab's answer, another tab, a new read): follow it unless the person is typing.
        useEffect(() => {
            if (!capEditing) {
                setCapDraft(null);
            }
        }, [gateState.cap]);

        /**
         * Send the list the person made, with the revision this tab read. It shows at once, and a refusal replaces
         * it with the live list and a clear notice. The handlers read `shown`, which is always what the server has,
         * not what this drawing saw. It answers whether the write landed, so the Add field can keep a refused draft.
         */
        const write = (items) => {
            const conversation = pocket.conversationId();

            if (conversation === null) {
                return Promise.resolve(false);
            }

            const before = shown;
            const rev = shown.rev;

            publish(conversation, items, rev);

            return pocket.api(`tasks/${conversation}`, { items, rev }).then(
                (answer) => {
                    publish(conversation, answer.items, answer.rev);

                    return true;
                },
                (failure) => {
                    if (failure.status !== 409) {
                        publish(conversation, before.items, before.rev, failure.message);
                        // The app's notice says the real cause, with the route's words, as the settings
                        // sheet's does; the panel's alert explains it in place.
                        pocket.notify("warning", `Tasks: the value was refused: ${failure.message}`);

                        return false;
                    }

                    // The list moved under this edit: show the live one with the notice, so the person can redo it.
                    // A 409 is not a fault of their edit, so it gets its own words, not the server's long sentence.
                    pocket.notify("warning", REFUSED_NOTICE);
                    pocket.api(`tasks/${conversation}`).then(
                        (answer) => publish(conversation, answer.items, answer.rev, STALE_NOTICE),
                        () => publish(conversation, before.items, before.rev, failure.message),
                    );

                    return false;
                },
            );
        };

        /**
         * Tick a task. A task marked done is done with its steps, so they turn done in the same write (the server
         * cascades too); un-ticking leaves them as they are, since nothing rolls up.
         */
        const toggle = (at) => {
            write(
                shown.items.map((task, index) => {
                    if (index !== at) {
                        return task;
                    }

                    if (task.status === "done") {
                        return { ...task, status: "pending" };
                    }

                    const subtasks = task.subtasks?.map((subtask) => ({ ...subtask, status: "done" }));

                    return { ...task, status: "done", ...(subtasks === undefined ? {} : { subtasks }) };
                }),
            );
        };

        /**
         * Tick 1 step, and only it. A done parent is done with its steps, so un-ticking one under it means the
         * branch is not done: the parent goes back to pending in the same write, and the server's cascade has
         * nothing to turn back.
         */
        const toggleSub = (at, subAt) => {
            write(
                shown.items.map((task, index) => {
                    if (index !== at || task.subtasks === undefined) {
                        return task;
                    }

                    const subtasks = task.subtasks.map((subtask, s) =>
                        s === subAt ? { ...subtask, status: subtask.status === "done" ? "pending" : "done" } : subtask,
                    );
                    const reopened = task.status === "done" && subtasks.some((subtask) => subtask.status !== "done");

                    return { ...task, ...(reopened ? { status: "pending" } : {}), subtasks };
                }),
            );
        };

        /** A task with this step list: an empty one is no list, the shape that cleanTasks stores. */
        const withSubs = (task, subtasks) =>
            subtasks.length === 0 ? { text: task.text, status: task.status } : { ...task, subtasks };

        /** Delete 1 step at once: a step is small, and the branch above it stays. */
        const dropSub = (at, subAt) => {
            write(
                shown.items.map((task, index) => {
                    if (index !== at || task.subtasks === undefined) {
                        return task;
                    }

                    return withSubs(
                        task,
                        task.subtasks.filter((_, s) => s !== subAt),
                    );
                }),
            );
        };

        /** Whether the delete at this index is armed for the list on screen. */
        const isArmed = (at) => dropArmed?.index === at && dropArmed.rev === state.rev;

        /**
         * Delete a task. A task with steps asks twice, as the clear links do: the first tap arms it for this
         * revision and writes nothing, the second removes the branch. A task without steps goes at once.
         */
        const dropTask = (at, task) => {
            if ((task.subtasks?.length ?? 0) > 0 && !isArmed(at)) {
                setDropArmed({ index: at, rev: shown.rev });

                return;
            }

            setDropArmed(null);
            write(shown.items.filter((_, index) => index !== at));
        };

        /** Clear done removes every finished line: a done task with its steps, and a done step under an open one. */
        const clearDone = () => {
            write(
                shown.items.flatMap((task) => {
                    if (task.status === "done") {
                        return [];
                    }

                    const was = task.subtasks ?? [];
                    const kept = was.filter((subtask) => subtask.status !== "done");

                    if (kept.length === was.length) {
                        return [task];
                    }

                    return [withSubs(task, kept)];
                }),
            );
        };

        /**
         * Grow the field to its text, up to the CSS cap, past which it scrolls inside. The height goes back to
         * auto first: an inline height is a floor, so the box could never shrink past it.
         */
        const grow = (field) => {
            field.style.height = "auto";
            // scrollHeight leaves out the border: add its 2 px, or the last line sits under the edge.
            field.style.height = `${field.scrollHeight + 2}px`;
        };

        const add = (field) => {
            const text = draft.trim();

            if (text === "") {
                return;
            }

            // MAX_TEXT in core.ts is the only cap: the field takes the whole paragraph, and the server refuses
            // one that is too long.
            const sent = draft;
            // Step mode follows its task by index, then by text: a list change moves it, and only a lost task stops
            // it. A step is never sent as a top-level task without the person knowing.
            const at = stepOf === null ? -1 : stepIndex(shown.items);

            if (stepOf !== null && at === -1) {
                setAddError(`"${stepOf.text}" is gone - tap + on a task again.`);

                return;
            }

            const items =
                at !== -1
                    ? shown.items.map((task, index) =>
                          index === at
                              ? {
                                    ...task,
                                    subtasks: [
                                        ...(task.subtasks ?? []),
                                        // A done parent's steps are done: write it as the server stores it.
                                        { text, status: task.status === "done" ? "done" : "pending" },
                                    ],
                                }
                              : task,
                      )
                    : [...shown.items, { text, status: "pending" }];

            write(items).then((landed) => {
                // A refused write keeps the text, so the person can shorten it. Text typed meanwhile stays too.
                if (!landed || field.value !== sent) {
                    return;
                }

                // The grown height would stay on the empty field, so the next task starts on one line.
                field.style.height = "";
                setDraft("");
                setAddError(null);
                setStepOf(null);
            });
        };

        const submit = (event) => {
            event.preventDefault();
            add(event.currentTarget.querySelector("textarea"));
        };

        const edit = (event) => {
            setDraft(event.currentTarget.value);
            grow(event.currentTarget);
        };

        const keys = (event) => {
            // Enter adds, as it did in the one-line field, and Shift+Enter keeps the newline a paragraph needs.
            // An IME uses Enter to confirm its text, so a composing key must never add.
            if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                add(event.currentTarget);
            }
        };

        /**
         * Clear unfinished asks twice: the first tap arms it for the current revision and writes nothing, the
         * second keeps only the done tasks. Any new list changes the revision, so the label returns by itself
         * after a write, a refusal, or another tab's change.
         */
        const clearUnfinished = () => {
            if (sure?.kind !== "unfinished" || sure.rev !== shown.rev) {
                setSure({ kind: "unfinished", rev: shown.rev });

                return;
            }

            setSure(null);
            write(shown.items.filter((task) => task.status === "done"));
        };

        /**
         * Clear tasks asks twice as Clear unfinished does: the second tap writes the empty list, so every task
         * goes, done and unfinished alike. Its own kind and revision keep the 2 confirms apart.
         */
        const clearTasks = () => {
            if (sure?.kind !== "tasks" || sure.rev !== shown.rev) {
                setSure({ kind: "tasks", rev: shown.rev });

                return;
            }

            setSure(null);
            write([]);
        };

        /** Whether the confirm of 1 clear action is armed for the list on screen. */
        const armed = (kind) => sure?.kind === kind && sure.rev === state.rev;

        /**
         * Send 1 change of the gate: only the fields the person touched. The server merges the rest from the
         * session's settings and answers the effective gate, which the panel shows, so a refused write shows its
         * reason and leaves the controls as they were.
         */
        const writeGate = (patch) => {
            const conversation = pocket.conversationId();

            if (conversation === null) {
                return;
            }

            pocket.api(`tasks/${conversation}/gate`, patch).then(
                (answer) => publishGate(conversation, answer),
                (failure) => publishGate(conversation, gate, failure.message),
            );
        };

        if (state.conversation !== pocket.conversationId()) {
            return html`<div class="td-panel"><${Spinner} /></div>`;
        }

        // Every task line, steps too: the same progress the section and the overview count. A list without
        // steps counts exactly as it did before them.
        const all = lines(state.items);
        const done = all.filter((task) => task.status === "done").length;
        const unfinished = all.length - done;
        const percent = all.length === 0 ? 0 : Math.round((done / all.length) * 100);
        // The spinner turns only while the session runs: a still ring says the same without pretending to move.
        const busy = state.busy === true;
        /**
         * A task's or step's circle: its status, the accent cue while it is current (or a step under it is), and
         * the app's spinner in place of the ring while the session runs. Spinner, not Loader: Loader is a div with
         * a label, and a div inside the button is invalid.
         */
        const marker = (line, { spinning, cue }, onTick) =>
            html`<button
                class=${`td-check td-check-${line.status}${spinning ? " td-check-busy" : cue ? " td-check-ring" : ""}`}
                aria-pressed=${line.status === "done"}
                aria-label=${`Done: ${line.text}`}
                title=${line.status === "done" ? "Not done" : "Done"}
                onClick=${onTick}
            >
                ${spinning ? html`<${Spinner} label="Running" />` : line.status === "done" ? "✓" : null}
            </button>`;
        // The task whose Add field is in step mode: the chip names it, and the parent is found again by index or
        // text, so a list change moves the step instead of closing it.
        const stepIndex = (items) => {
            if (stepOf === null) {
                return -1;
            }

            if (items[stepOf.index]?.text === stepOf.text) {
                return stepOf.index;
            }

            return items.findIndex((task) => task.text === stepOf.text);
        };
        const stepAt = stepOf === null ? -1 : stepIndex(state.items);
        const stepTarget = stepAt === -1 ? null : state.items[stepAt];
        // The loop's count beside the switch while it can still go on: against the cap, or none while uncapped.
        // At the cap the loop has ended, so no count shows, as after the last task is done.
        const loopCount =
            gateState.on && gateState.count > 0 && (gateState.uncapped || gateState.count < gateState.cap)
                ? gateState.uncapped
                    ? `${gateState.count}, no cap`
                    : `${gateState.count} of ${gateState.cap}`
                : null;

        return html`<div class=${`td-panel${busy ? " td-busy" : ""}`}>
            <div class="td-head">
                <span class="td-count">${done}/${all.length}</span>
                <span class="td-bar"><span class="td-fill" style=${`width:${percent}%`}></span></span>
                ${
                    // Back in the header, where the owner looks for it: 1 tap clears the done tasks.
                    done === 0
                        ? null
                        : html`<button class="td-link td-clear-done" onClick=${clearDone}>Clear done</button>`
                }
                <button
                    class="td-gear"
                    type="button"
                    aria-label="Tasks settings"
                    title="Tasks settings"
                    onClick=${() => settings.open()}
                >
                    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d=${GEAR} /></svg>
                </button>
            </div>
            ${
                // Above the list, beside the controls: a refused write means the list on screen is not the edited
                // one, so this is an alert at full size, not a footnote under it.
                state.error === null ? null : html`<p class="td-notice" role="alert">${state.error}</p>`
            }
            ${
                state.items.length === 0
                    ? html`<p class="muted small">
                          No tasks. Pi writes them with its todo_write tool, or add one here.
                      </p>`
                    : html`<ul class="td-list">
                          ${state.items.map((task, index) => {
                              const subs = task.subtasks ?? [];
                              const branch = subs.length > 0;
                              const branchActive = subs.some((subtask) => subtask.status === "active");
                              const armedHere = isArmed(index);
                              // A parent whose step is active carries the cue on its own circle too, so the outer
                              // rail shows where the work is; its text stays and it gets no now badge.
                              const cue = task.status === "active" || (branchActive && task.status === "pending");
                              const spinning = cue && busy;

                              return html`<li
                                  class=${`td-task td-${task.status}${branch ? " td-branch" : ""}${
                                      branchActive ? " td-branch-active" : ""
                                  }`}
                              >
                                  <div class="td-row">
                                      ${marker(task, { spinning, cue }, () => toggle(index))}
                                      <span class="td-main">
                                          <span class="td-text">${task.text}</span>
                                          ${task.status === "active" ? html`<span class="td-now">now</span>` : null}
                                      </span>
                                      <span class=${`td-acts${armedHere ? " is-arming" : ""}`}>
                                          ${
                                              armedHere
                                                  ? null
                                                  : html`<button
                                                        class="td-act td-add-sub"
                                                        type="button"
                                                        aria-label=${`Add a step under: ${task.text}`}
                                                        title="Add a step"
                                                        onClick=${() => {
                                                            setStepOf({ index, text: task.text });
                                                            setAddError(null);
                                                        }}
                                                    >
                                                        +
                                                    </button>`
                                          }
                                          <button
                                              class=${`td-act td-drop${armedHere ? " td-armed" : ""}`}
                                              type="button"
                                              aria-label=${
                                                  armedHere
                                                      ? `Confirm delete: ${task.text} and its ${stepCount(subs.length)}`
                                                      : subs.length === 0
                                                        ? `Delete: ${task.text}`
                                                        : `Delete: ${task.text} and its ${stepCount(subs.length)}`
                                              }
                                              title=${armedHere ? "Tap again to delete" : "Delete"}
                                              onClick=${() => dropTask(index, task)}
                                          >
                                              ${armedHere ? "Sure? Tap again" : "×"}
                                          </button>
                                      </span>
                                  </div>
                                  ${
                                      branch
                                          ? html`<ul class="td-subs">
                                                ${subs.map(
                                                    (subtask, subAt) =>
                                                        html`<li class=${`td-sub td-${subtask.status}`}>
                                                            ${marker(
                                                                subtask,
                                                                {
                                                                    spinning: subtask.status === "active" && busy,
                                                                    cue: subtask.status === "active",
                                                                },
                                                                () => toggleSub(index, subAt),
                                                            )}
                                                            <span class="td-main">
                                                                <span class="td-text">${subtask.text}</span>
                                                                ${
                                                                    subtask.status === "active"
                                                                        ? html`<span class="td-now">now</span>`
                                                                        : null
                                                                }
                                                            </span>
                                                            <span class="td-acts">
                                                                <button
                                                                    class="td-act td-drop"
                                                                    type="button"
                                                                    aria-label=${`Delete: ${subtask.text}`}
                                                                    title="Delete"
                                                                    onClick=${() => dropSub(index, subAt)}
                                                                >
                                                                    ×
                                                                </button>
                                                            </span>
                                                        </li>`,
                                                )}
                                            </ul>`
                                          : null
                                  }
                              </li>`;
                          })}
                      </ul>`
            }
            ${
                // The list's other 2 clear actions, above the field that adds to it: each one shows only while it
                // would change the list, so an empty action is never there to tap.
                state.items.length === 0
                    ? null
                    : html`<div class="td-clear">
                          ${
                              unfinished === 0
                                  ? null
                                  : html`<button class="td-link td-clear-unfinished" onClick=${clearUnfinished}>
                                        ${armed("unfinished") ? "Sure? Tap again" : "Clear unfinished"}
                                    </button>`
                          }
                          <button class="td-link td-clear-tasks" onClick=${clearTasks}>
                              ${armed("tasks") ? "Sure? Tap again" : "Clear tasks"}
                          </button>
                      </div>`
            }
            <form class="td-add" onSubmit=${submit}>
                ${
                    // Step mode: the chip says which task the next line goes under, and its × goes back to a task.
                    // It stays while the task does, and says so when another writer removed it.
                    stepOf === null
                        ? null
                        : html`<div class=${`td-step-chip${stepTarget === null ? " td-step-chip-gone" : ""}`}>
                              <span class="td-step-chip-text">
                                  Step under: <span class="td-step-chip-task">${stepOf.text}</span>
                              </span>
                              <button
                                  class="td-step-chip-close"
                                  type="button"
                                  aria-label="Add a task instead"
                                  title="Add a task instead"
                                  onClick=${() => {
                                      setStepOf(null);
                                      setAddError(null);
                                  }}
                              >
                                  ×
                              </button>
                          </div>`
                }
                ${addError === null ? null : html`<p class="td-error small td-add-error" role="alert">${addError}</p>`}
                <textarea
                    rows="1"
                    placeholder=${stepOf === null ? "Add a task" : "Add a step"}
                    aria-label=${stepOf === null ? "Add a task" : "Add a step"}
                    value=${draft}
                    onInput=${edit}
                    onKeyDown=${keys}
                ></textarea>
                <button class="button" type="submit">Add</button>
            </form>
            ${
                // The gate feature off hides its controls: the hook does not arm or continue, so they would lie.
                // It sits under the Add field: the controls are set once, not watched, so the list keeps the top.
                settingsState.gate
                    ? html`<div class="td-gate">
                              <label class="td-gate-row">
                                  <input
                                      type="checkbox"
                                      checked=${gateState.on}
                                      onChange=${(event) => writeGate({ on: event.currentTarget.checked })}
                                  />
                                  <span>Persist</span>
                                  ${loopCount === null ? null : html`<span class="td-gate-count">${loopCount}</span>`}
                              </label>
                              <label class="td-gate-row">
                                  <span>cap</span>
                                  <input
                                      class="td-cap"
                                      type="number"
                                      min="1"
                                      max="50"
                                      value=${capDraft ?? gateState.cap}
                                      onFocus=${() => {
                                          setCapEditing(true);
                                          setCapDraft(String(gateState.cap));
                                      }}
                                      onInput=${(event) => setCapDraft(event.currentTarget.value)}
                                      onBlur=${() => {
                                          setCapEditing(false);

                                          const cap = Number(capDraft);
                                          const valid = Number.isInteger(cap) && cap >= 1 && cap <= 50;

                                          // A cap the server would take, and a change: save it, and keep it shown
                                          // until the answer lands. Anything else falls back to the stored cap, so
                                          // the field never shows a value that is not set.
                                          if (valid && cap !== gateState.cap) {
                                              writeGate({ cap });
                                          } else {
                                              setCapDraft(null);
                                          }
                                      }}
                                  />
                              </label>
                              <label class="td-gate-row">
                                  <input
                                      type="checkbox"
                                      checked=${gateState.uncapped}
                                      onChange=${(event) => writeGate({ uncapped: event.currentTarget.checked })}
                                  />
                                  <span>uncapped</span>
                              </label>
                              ${
                                  gateState.on
                                      ? html`<button class="td-link td-stop" onClick=${() => writeGate({ on: false })}>
                                            Stop loop
                                        </button>`
                                      : null
                              }
                          </div>
                          ${
                              gateState.uncapped
                                  ? html`<p class="td-warn small" role="status">
                                        Uncapped: Pi continues after each answer while tasks remain, with no limit. Stop
                                        it with Stop loop, or the app's Stop.
                                    </p>`
                                  : null
                          }
                          ${
                              gateState.error === null
                                  ? null
                                  : html`<p class="td-error small" role="alert">${gateState.error}</p>`
                          }`
                    : null
            }
        </div>`;
    }

    if (typeof pocket.panel === "function") {
        panel = pocket.panel({ id: "todos", title: "Tasks", component: Tasks, iconPath: TICK });
    } else {
        pocket.page({ id: "todos", title: "Tasks", component: Tasks });
        pocket.rail({ id: "todos", title: "Tasks", iconPath: TICK, page: "todos" });
    }

    // The list of the session that the tab shows, at once and each time another one opens.
    pocket.onConversation((conversation) => {
        if (conversation === null) {
            publish(null, [], 0);
            publishGate(null, { on: false, cap: 5, uncapped: false });

            return;
        }

        // The busy state at the moment this read is sent: an event after it is newer than the read's answer.
        const epoch = busyEpoch;

        pocket.api(`tasks/${conversation}`).then(
            (answer) => {
                // The person may have opened another session while it loaded.
                if (pocket.conversationId() === conversation) {
                    // Busy comes with the read, so a tab opened mid-run shows the spinner before any event arrives.
                    // An event that arrived while this read went is newer than its busy state, so drop that only.
                    publish(
                        conversation,
                        answer.items,
                        answer.rev,
                        null,
                        epoch === busyEpoch ? answer.busy === true : undefined,
                    );
                }
            },
            (failure) => publish(conversation, [], 0, failure.message),
        );

        pocket.api(`tasks/${conversation}/gate`).then(
            (answer) => {
                if (pocket.conversationId() === conversation) {
                    publishGate(conversation, answer);
                }
            },
            (failure) => publishGate(conversation, { on: false, cap: 5, uncapped: false }, failure.message),
        );
    });

    // The session started or stopped running: the active task's marker follows it, with no reload and no write.
    pocket.on("todos-busy", ({ conversation, busy }) => {
        if (conversation !== shown.conversation) {
            return;
        }

        busyEpoch += 1;
        shown = { ...shown, busy: busy === true };

        for (const listener of listeners) {
            listener(shown);
        }

        // No draw(): busy changes only the panel's marker, which the listeners redraw. The status line and the
        // badge read the list, not the run, so they stay as they are.
    });

    // A change from Pi's tool, another tab, or the sweep: take its revision too, so the next write is not refused.
    pocket.on("todos", ({ conversation, items, rev, retired }) => {
        if (conversation !== pocket.conversationId()) {
            return;
        }

        // A retirement reads as revision 0, which publish would take for a slower old answer: drop it here.
        if (retired === true) {
            dropped(conversation);

            return;
        }

        publish(conversation, items, rev);
    });

    // The gate changed: a write from this tab or another, or the loop's own step. The Persist row reads the
    // count from it, and a loop that ended says why - the step sends that once, so this raises one notice.
    pocket.on("todos-gate", ({ conversation, gate: value, count, ended }) => {
        if (conversation !== pocket.conversationId()) {
            return;
        }

        publishGate(conversation, count === undefined ? value : { ...value, count });

        if (ended === "done" || ended === "cap") {
            pocket.notice(
                "info",
                ended === "done"
                    ? "Persist loop finished: all tasks done"
                    : `Persist loop stopped at the cap (${value.cap})`,
            );
        }
    });

    // The sweep runs on the server, in a route: a module-level timer cannot commit documents. The first call is the
    // catch-up for what aged while no tab was open, and the hourly one keeps it current while this tab is.
    const sweep = () =>
        pocket.api("cleanup", {}).catch(() => {
            // A failed sweep is not the panel's problem: the next call tries again.
        });

    sweep();
    const sweepTimer = setInterval(sweep, 60 * 60 * 1000);
    pocket.onDispose(() => clearInterval(sweepTimer));

    pocket.toolCall({
        tool: "todo_write",
        iconPath: TICK,
        label: () => "update tasks",
        subject: (args) => {
            const items = Array.isArray(args?.tasks) ? args.tasks : [];
            const done = items.filter((task) => task?.status === "done").length;

            return items.length === 0 ? "clear" : `${done}/${items.length} done`;
        },
        summary: () => ({ verb: "updated", noun: "task list" }),
    });

    // The rail overview is its own page and button, beside the panel or the status line.
    setupOverview(pocket);
}
