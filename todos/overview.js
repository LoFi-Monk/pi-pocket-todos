// Tasks' overview: the rail button, its badge, and the page that lists every visible session's task list. index.js
// calls setupOverview with `pocket` beside its own setup, so one browser module serves both. A tap on a row opens
// that session.

// The icons are the Lucide ones, 24×24 stroked paths, drawn here because the app's own icon names have no
// clipboard-list. Each comment names the Lucide icon it draws.

import setupSettings, { GEAR } from "./settings.js";

/** Lucide `clipboard-list`: the rail button. */
const CLIPBOARD_LIST =
    "M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2M9 2h6a1 1 0 011 1v2a1 1 0 01-1 1H9a1 1 0 01-1-1V3a1 1 0 011-1zM12 11h4M12 16h4M8 11h.01M8 16h.01";

/** Lucide `clipboard`: tasks wait, none is active. */
const CLIPBOARD =
    "M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2M9 2h6a1 1 0 011 1v2a1 1 0 01-1 1H9a1 1 0 01-1-1V3a1 1 0 011-1z";

/** Lucide `clipboard-clock`: a task is in progress, with a clock face on the clipboard. */
const CLIPBOARD_CLOCK =
    "M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2M9 2h6a1 1 0 011 1v2a1 1 0 01-1 1H9a1 1 0 01-1-1V3a1 1 0 011-1zM12 11a4 4 0 100 8 4 4 0 000-8zM12 13v2.5l1.8 1.2";

/** Lucide `clipboard-check`: every task is done. */
const CLIPBOARD_CHECK =
    "M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2M9 2h6a1 1 0 011 1v2a1 1 0 01-1 1H9a1 1 0 01-1-1V3a1 1 0 011-1zM9 14l2 2 4-4";

/** The icon of each row state, by the state's name that the route answers. */
const ROW_ICONS = {
    "clipboard-check": CLIPBOARD_CHECK,
    "clipboard-clock": CLIPBOARD_CLOCK,
    clipboard: CLIPBOARD,
};

export default function setupOverview(pocket) {
    const { html, useEffect, useState, Icon } = pocket;
    // The settings sheet and the session's settings, which the panel already set up when it loaded first.
    const settings = setupSettings(pocket);

    /** The last answer of the overview route: its rows, its badge, and what went wrong. */
    let shown = { rows: [], badge: null, error: null };
    /** What the page's drawing listens to. */
    const listeners = new Set();
    let rail = null;
    let overviewPage = null;

    const publish = (value) => {
        shown = value;

        for (const listener of listeners) {
            listener(shown);
        }

        // The badge is the route's, so the rail button and the page never disagree about it.
        rail?.update({ badge: shown.badge });
    };

    const load = () => {
        pocket.api("overview").then(
            (answer) => publish({ rows: answer.rows, badge: answer.badge, error: null }),
            // A failed read keeps the last rows: an old count is better than an empty rail.
            (failure) => publish({ rows: shown.rows, badge: shown.badge, error: failure.message }),
        );
    };

    /** The page: a row for each session with a task list, its tasks, and how many are unfinished. */
    function Overview() {
        const [state, setState] = useState(shown);

        useEffect(() => {
            setState(shown);
            listeners.add(setState);
            // Opening the page reads again: a list can change while the rail badge waits for its event.
            load();

            return () => listeners.delete(setState);
        }, []);

        if (state.rows.length === 0) {
            return html`<div class="td-overview">
                <div class="td-overview-bar">
                    ${
                        state.error === null
                            ? html`<p class="muted small">No session has a task list.</p>`
                            : html`<p class="td-error small" role="alert">${state.error}</p>`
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
            </div>`;
        }

        return html`<div class="td-overview">
            <div class="td-overview-bar">
                <p class="td-overview-head muted small">
                    ${state.rows.length === 1 ? "1 session with tasks" : `${state.rows.length} sessions with tasks`}
                    ${state.badge === "∞" ? " · an uncapped run" : ""}
                </p>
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
            <ul class="td-overview-list">
                ${state.rows.map(
                    (row) =>
                        html`<li>
                            <button class="td-overview-row" onClick=${() => pocket.openConversation(row.session)}>
                                <span class="td-overview-icon" data-state=${row.state}>
                                    <${Icon} path=${ROW_ICONS[row.state]} size=${18} />
                                </span>
                                <span class="td-overview-main">
                                    <span class="td-overview-title">${row.title || `Session ${row.session}`}</span>
                                    <span class="td-overview-tasks">
                                        ${row.tasks.map(
                                            (task) =>
                                                html`<span class=${`td-overview-task td-${task.status}`}>
                                                    ${task.status === "done" ? "✓ " : task.status === "active" ? "> " : ""}${task.text}
                                                </span>`,
                                        )}
                                    </span>
                                </span>
                                <span class="td-overview-count">
                                    ${row.unfinished === 0 ? "done" : `${row.unfinished} left`}
                                </span>
                                ${row.uncapped ? html`<span class="td-overview-flag" title="Uncapped run">∞</span>` : null}
                            </button>
                        </li>`,
                )}
            </ul>
            ${state.error === null ? null : html`<p class="td-error small" role="alert">${state.error}</p>`}
        </div>`;
    }

    // The page and the rail button are there only while the session's settings keep the overview on: a feature
    // that is off adds nothing to the app, and back cannot open its page.
    const applyOverview = (state) => {
        if (state.overview) {
            if (overviewPage === null) {
                overviewPage = pocket.page({ id: "overview", title: "Task overview", component: Overview });
            }

            if (rail === null) {
                rail = pocket.rail({
                    id: "overview",
                    title: "Task overview",
                    iconPath: CLIPBOARD_LIST,
                    page: "overview",
                    // A rail added again after the feature came back keeps the count it had.
                    badge: shown.badge,
                });
            }

            return;
        }

        rail?.remove();
        rail = null;
        overviewPage?.remove();
        overviewPage = null;
    };

    settings.subscribe(applyOverview);
    applyOverview(settings.current());

    // A list change or a gate change is the cue to read the overview again: the rail badge follows both, so a cap
    // change or a gate turned on or off shows without a reload.
    pocket.on("todos", () => load());
    pocket.on("todos-gate", () => load());
    load();
}
