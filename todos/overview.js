// Tasks' overview: the rail button, its badge, and the page that lists every visible session's task list. index.js
// calls setupOverview with `pocket` beside its own setup, so one browser module serves both. A tap on a row opens
// that session; the chevron beside it folds its tasks.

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

/** Lucide `chevron-right`: the task list is folded. */
const CHEVRON_RIGHT = "m9 18 6-6-6-6";

/** Lucide `chevron-down`: the task list is open. */
const CHEVRON_DOWN = "m6 9 6 6 6-6";

/** The icon of each row state, by the state's name that the route answers. */
const ROW_ICONS = {
    "clipboard-check": CLIPBOARD_CHECK,
    "clipboard-clock": CLIPBOARD_CLOCK,
    clipboard: CLIPBOARD,
};

/** The page's filter buttons, in their order: every row, the runs still holding work, the finished ones. */
const FILTERS = [
    ["all", "All"],
    ["unfinished", "Unfinished"],
    ["done", "Done"],
];

/** The page's sort buttons, in their order: the latest session activity first, or the earliest. */
const SORTS = [
    ["newest", "Newest"],
    ["oldest", "Oldest"],
];

// The page is plain JS, served as it is, so it cannot import the route's TS helpers: these 3 copies are the page's
// own. The unit test pins the TS ones, and the UI test pins these in a browser.

/**
 * The rows the filter keeps: an uncapped run under every filter, since a hidden run is one the person can forget
 * to stop, and the other rows by whether work remains.
 */
const keepsRow = (row, filter) =>
    filter === "all" || row.uncapped || (filter === "unfinished" ? row.unfinished > 0 : row.unfinished === 0);

/** Uncapped first, then the chosen direction on the session's activity, then the id: always 1 order. */
const compareRows = (order) => (a, b) =>
    Number(b.uncapped) - Number(a.uncapped) ||
    (order === "oldest" ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt) ||
    b.session - a.session;

/** A task and its steps, in stored order: the page counts and draws both the same way (ADR 0009). */
const stepsOf = (task) => [task, ...(task.subtasks ?? [])];

/**
 * Done and total, and the bar's width: the percent rounded to the nearest whole number. A step counts as a task,
 * so the bar agrees with the route's unfinished count (ADR 0009).
 */
const progressOf = (tasks) => {
    const all = tasks.flatMap(stepsOf);
    const total = all.length;
    const done = all.filter((task) => task.status === "done").length;

    return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100) };
};

/** The status word a screen reader reads before a task's text: the marker is visual only. */
const wordOf = (status) => (status === "done" ? "Done: " : status === "active" ? "Active: " : "");

/** The hint the overview gear carries when the page has no session: settings are per session (R27). */
const NO_SESSION_HINT = "Open a session to change its task settings";

/**
 * What a refused clear says. The panel shows the same words for the same reason: the list on screen is not the one
 * the person tapped, so the notice explains the row that stayed.
 */
const STALE_NOTICE = "Pi changed this list - showing its current state";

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

    /**
     * Read the route again. `error` is shown with the new rows, for a read that follows a refused write: the
     * notice then sits beside the live list it explains.
     */
    const load = (error = null) => {
        pocket.api("overview").then(
            (answer) => publish({ rows: answer.rows, badge: answer.badge, error }),
            // A failed read keeps the last rows: an old count is better than an empty rail.
            (failure) => publish({ rows: shown.rows, badge: shown.badge, error: failure.message }),
        );
    };

    /**
     * Clear a finished row: the empty list at the row's revision. The route skips an empty list, so the row leaves
     * after the read. A stale revision keeps the row, and the read shows the live list with the notice.
     */
    const clearFinished = (row) => {
        pocket.api(`tasks/${row.session}`, { items: [], rev: row.rev }).then(
            () => load(),
            (failure) => {
                if (failure.status === 409) {
                    load(STALE_NOTICE);

                    return;
                }

                publish({ rows: shown.rows, badge: shown.badge, error: failure.message });
            },
        );
    };

    /** The page: a row for each session with a task list, its progress, and its tasks under a chevron. */
    function Overview() {
        const [state, setState] = useState(shown);
        // The settings of the session the tab shows: the gear follows its conversation as the route changes.
        const [settingsState, setSettingsState] = useState(settings.current());
        const [filter, setFilter] = useState("all");
        const [sort, setSort] = useState("newest");
        // Folded by default: the page is a list of sessions, and each task list opens on demand.
        const [unfolded, setUnfolded] = useState(() => new Set());

        useEffect(() => {
            setSettingsState(settings.current());

            return settings.subscribe(setSettingsState);
        }, []);

        useEffect(() => {
            setState(shown);
            listeners.add(setState);
            // Opening the page reads again: a list can change while the rail badge waits for its event.
            load();

            // The page can stay mounted while the tab is hidden or another window covers it, and a change then
            // has no event to hear: read again when it comes back into view.
            const onVisible = () => {
                if (document.visibilityState === "visible") {
                    load();
                }
            };

            document.addEventListener("visibilitychange", onVisible);
            // A wrapper, so the window event is not read as the load's error argument.
            const onFocus = () => load();
            window.addEventListener("focus", onFocus);

            return () => {
                listeners.delete(setState);
                document.removeEventListener("visibilitychange", onVisible);
                window.removeEventListener("focus", onFocus);
            };
        }, []);

        const toggle = (session) => {
            setUnfolded((was) => {
                const next = new Set(was);

                if (next.has(session)) {
                    next.delete(session);
                } else {
                    next.add(session);
                }

                return next;
            });
        };

        // The route's rows, then the page's filter and order: the route never filters, since the badge counts
        // every session it listed. filter() is a new array, so sort() here changes nothing else.
        const rows = state.rows.filter((row) => keepsRow(row, filter)).sort(compareRows(sort));

        const chips = (values, current, pick, label) =>
            html`<div class="td-overview-chips" role="group" aria-label=${label}>
                ${values.map(
                    ([value, text]) =>
                        html`<button
                            class="td-chip"
                            type="button"
                            aria-pressed=${current === value ? "true" : "false"}
                            onClick=${() => pick(value)}
                        >
                            ${text}
                        </button>`,
                )}
            </div>`;

        /** One task's marker, text and now badge: a parent row and a nested step share them. */
        const taskFace = (task) =>
            html`<span class="td-overview-marker" aria-hidden="true">${task.status === "done" ? "✓" : null}</span>
                <span class="td-overview-task-main">
                    <span class="td-overview-task-text"
                        >${
                            wordOf(task.status) === "" ? null : html`<span class="td-sr">${wordOf(task.status)}</span>`
                        }${task.text}</span
                    >
                    ${task.status === "active" ? html`<span class="td-now">now</span>` : null}
                </span>`;

        /** One task on the timeline: its own row, and its steps on the second rail under it. */
        const taskView = (task) => {
            const steps = task.subtasks ?? [];
            // An active step marks the parent's circle too, so the outer rail shows where the work is; the parent
            // keeps its text and takes no now badge of its own (the design's rule).
            const branchActive =
                task.status !== "done" && task.status !== "active" && steps.some((step) => step.status === "active");

            return html`<li
                class=${`td-overview-task td-${task.status}${steps.length === 0 ? "" : " td-branch"}${
                    branchActive ? " td-branch-active" : ""
                }`}
            >
                ${taskFace(task)}
                ${
                    steps.length === 0
                        ? null
                        : html`<ul class="td-overview-subs">
                              ${steps.map(
                                  (step) =>
                                      html`<li class=${`td-overview-sub td-${step.status}`}>${taskFace(step)}</li>`,
                              )}
                          </ul>`
                }
            </li>`;
        };

        /** One session: the chevron that folds its tasks, the row that opens it, and the tasks when open. */
        const rowView = (row) => {
            const open = unfolded.has(row.session);
            const bar = progressOf(row.tasks);

            return html`<li class="td-overview-item">
                <div class="td-overview-line">
                    <button
                        class="td-overview-chevron"
                        type="button"
                        aria-expanded=${open ? "true" : "false"}
                        aria-label=${open ? "Hide tasks" : "Show tasks"}
                        title=${open ? "Hide tasks" : "Show tasks"}
                        onClick=${() => toggle(row.session)}
                    >
                        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                            <path d=${open ? CHEVRON_DOWN : CHEVRON_RIGHT} />
                        </svg>
                    </button>
                    <button
                        class="td-overview-row"
                        type="button"
                        data-session=${row.session}
                        onClick=${() => pocket.openConversation(row.session)}
                    >
                        <span class="td-overview-icon" data-state=${row.state}>
                            <${Icon} path=${ROW_ICONS[row.state]} size=${18} />
                        </span>
                        <span class="td-overview-main">
                            <span class="td-overview-head">
                                <span class="td-overview-title">${row.title || `Session ${row.session}`}</span>
                                <span class="td-session-chip">${row.session}</span>
                            </span>
                            <span class="td-overview-progress">
                                <span class="td-bar td-overview-track" aria-hidden="true">
                                    <span class="td-fill" style=${`width: ${bar.percent}%`}></span>
                                </span>
                                <span class="td-overview-percent">${bar.percent}%</span>
                                <span class="td-overview-fraction">${bar.done}/${bar.total}</span>
                            </span>
                        </span>
                        ${row.uncapped ? html`<span class="td-overview-flag" title="Uncapped run">∞</span>` : null}
                    </button>
                    ${
                        // Only a finished list can be cleared: with a task left, the action would drop it.
                        row.unfinished === 0
                            ? html`<button
                                  class="td-overview-clear"
                                  type="button"
                                  title="Clear this finished list"
                                  onClick=${() => clearFinished(row)}
                              >
                                  Clear finished
                              </button>`
                            : null
                    }
                </div>
                ${
                    open
                        ? html`<ul class="td-overview-tasks">
                              ${row.tasks.map(taskView)}
                          </ul>`
                        : null
                }
            </li>`;
        };

        let body;

        if (state.rows.length === 0) {
            body = state.error === null ? html`<p class="muted small">No session has a task list.</p>` : null;
        } else if (rows.length === 0) {
            body = html`<p class="muted small">No session matches this filter.</p>`;
        } else {
            body = html`<ul class="td-overview-list">
                ${rows.map(rowView)}
            </ul>`;
        }

        // The settings sheet saves to the session the tab shows, so with none shown the gear has nothing to save to.
        const sessionShown = settingsState.conversation !== null;

        return html`<div class="td-overview">
            <div class="td-overview-bar">
                ${
                    state.rows.length === 0
                        ? null
                        : html`<p class="td-overview-head muted small">
                              ${
                                  state.rows.length === 1
                                      ? "1 session with tasks"
                                      : `${state.rows.length} sessions with tasks`
                              }
                              ${state.badge === "∞" ? " · an uncapped run" : ""}
                          </p>`
                }
                ${sessionShown ? null : html`<span class="td-gear-hint muted small">${NO_SESSION_HINT}</span>`}
                <button
                    class="td-gear"
                    type="button"
                    aria-label=${sessionShown ? "Tasks settings" : NO_SESSION_HINT}
                    title=${sessionShown ? "Tasks settings" : NO_SESSION_HINT}
                    disabled=${!sessionShown}
                    onClick=${() => settings.open()}
                >
                    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d=${GEAR} /></svg>
                </button>
            </div>
            ${
                state.rows.length === 0
                    ? null
                    : html`<div class="td-overview-controls">
                          ${chips(FILTERS, filter, setFilter, "Filter")} ${chips(SORTS, sort, setSort, "Sort")}
                      </div>`
            }
            ${body} ${state.error === null ? null : html`<p class="td-error small" role="alert">${state.error}</p>`}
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
