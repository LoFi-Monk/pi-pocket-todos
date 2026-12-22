# ADR 0009: One level of subtasks

Status: accepted, 2026-12-22.

## Context

The owner wants the task list to hold subtasks: a step that has steps of its own, shown nested in the panel, without changing the default prompt. The default guide stays pinned by exact-text tests (ADR 0005, ADR 0008), so the feature must teach itself.

## Decision

1. **A task holds optional `subtasks: a list of `{text, status}`, one level deep.** A subtask never nests. Text and status validation are the same as a task's: one line, at most 2000 characters, `pending`/`active`/`done`.
2. **The 50-task cap counts subtasks.** The section is injected into every request, so the list's whole size is a context budget; a subtask line costs what a task line costs.
3. **Marking a parent done marks its subtasks done.** One rule, applied in one place - the function that cleans and normalizes the items - so `todo_write` writes and panel ticks can never disagree about what "done" means. A flat tick that left a done parent over pending subtasks would ride into the next request as a contradiction in the model's own plan; the cascade is coherence, not convenience.
4. **No roll-up.** Subtasks all done does not complete the parent. The parent's text is a promise, not a folder; only its author marks it done. The cascade runs in one direction, with one exception: un-ticking a step of a done parent reopens that parent (the panel writes it pending in the same write), because a done parent over a pending step is the contradiction the cascade exists to prevent.
5. **The default guide is untouched.** The model learns subtasks from the tool schema (the field is visible) and from the echo - its own nested list comes back indented in the next request. The owner's custom wording (ADR 0008) can push harder per session, over the built-in.
6. **`describe` renders subtasks indented under their parent, in stored order, with the same status markers.** The overview's `done/total` and progress count subtasks; the gate's remaining count walks them; `active` stays one row at a time across the whole tree, as the guide already says.
7. **Back-compat:** a task with no `subtasks` field reads as having none. Lists that exist today render and behave exactly as before.

## Consequences

- The pinned tests for the section's list rendering change (they pin `describe`'s output); the guide's words do not. That is a reviewed code change, not a wording change.
- The panel needs a nested row and an add-subtask affordance, so the design pass (specimen + canvas, ADR 0007) comes before the panel card.
- A future second level is refused by design: the panel is a phone-width column, and the section is context.
