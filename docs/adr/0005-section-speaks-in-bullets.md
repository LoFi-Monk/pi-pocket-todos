# ADR 0005: The section speaks in bullets, with the done tasks first

Status: accepted, 2026-12-18. The implementing card follows; until it lands, the shipped text is ADR 0001's.

## Context

The section's instructions were one long paragraph. The owner's live reading of it found three faults: a wall of prose is hard for a weaker model to follow; the rule "Test before any fence" used private jargon ("fence") a model must guess; and the list's display order put done tasks between the pending ones, so "work in order" and the visible list gave mixed signals.

## Decision

1. **The instructions are bullets**, each rule one line, the owner's approved wording (2026-12-18). The full text is pinned by the exact-text tests in `todos.test.ts`; it is not restated here, because 2 copies of it would drift.
2. **The list shows the done tasks first**, then the rest in stored order. The sort lives in `describe()`, so the tool's answer and the section show the same lines. A whole-list write typed back in display order settles after one revision bump, and the text is stable after that.
3. **An empty list says so**: under the `# TODOS` heading, "The list is empty.", then the revision line. Before this, the empty state was only the instructions plus a revision, which read as if the list had simply been lost.
4. **The heading `# TODOS` separates rules from state**, so the model can find the list fast and the empty state has a place to live.
5. **The work bullet bounds concurrency**: "keep one task active at a time". This amends ADR 0001 decision 5, which banned "keep one active" because an agent could park one active task just to satisfy the rule. The new wording bounds what may run at once; it does not demand that an active task always exist.
6. **The Persist line is rewritten** to say what happens and how to stop it: "**Persist is on:** You will automatically continue until all tasks are done, so keep working and mark each task done as it finishes. Only pause if blocked; the user can stop anytime with Stop loop." It replaces the "Work until done is on" line from ADR 0003, and it still carries no number from the cap.
7. **The cache rule is unchanged** (ADR 0001 decision 7, SPEC R7): the text is a function of the list, the revision, and the gate alone - no clock, no counters.

## Consequences

- The bullets are shorter than the paragraph they replace, so every request pays less.
- The blocked-task rule is new in the prompt: an agent stuck on a task now has a named next move.
- ADR 0001's decision 2 (the guide "includes the 3+ steps rule") still holds: the rule is the first bullet.
- The one settling revision bump after this lands is expected and tested; it is not a stale-write fault.

This replaces the paragraph text of ADR 0001's GUIDE and the gate line of ADR 0003, as amended.
