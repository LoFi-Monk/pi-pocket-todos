# ADR 0005: The section speaks in bullets, with the done tasks first

Status: accepted, 2026-12-18. The implementing card follows; until it lands, the shipped text is ADR 0001's.

## Context

The section's instructions were one long paragraph. The owner's live reading of it found three faults: a wall of prose is hard for a weaker model to follow; the rule "Test before any fence" used private jargon ("fence") a model must guess; and the list's display order put done tasks between the pending ones, so "work in order" and the visible list gave mixed signals.

## Decision

1. **The instructions are bullets**, each rule one line, the owner's approved wording (2026-12-18; opening line and heading amended the same day, below). The full text is pinned by the exact-text tests in `todos.test.ts`; it is not restated here, because 2 copies of it would drift.
2. **The list shows in stored order.** The stored order is the order the person and the agent gave it; the agent echoes the list back on every whole-list write, so a display that matches the stored order makes that echo a no-op with no reordering to think about. (Done-first display was tried first, on the reasoning that a finished block reads as a progress narrative; the owner and the CTO reverted it on 2026-12-18 before any release shipped it: the section's audience is the agent, not the person, and the panel and the overview already give the person the narrative. This item records the revert.)
3. **An empty list says so**: under the `# TASKS` heading, "The list is empty.", then the revision line. Before this, the empty state was only the instructions plus a revision, which read as if the list had simply been lost.
4. **The heading `# TASKS` separates rules from state**, so the model can find the list fast and the empty state has a place to live. (Amended 2026-12-18 by the owner: the heading was `# TODOS` when this ADR was accepted; the tool's opening line was also amended to "Create and update this session's task list. The person sees it as your working plan.", and the proactive trigger stays in both the section and the tool description by the owner's ruling, over the CTO's one-home recommendation.)
5. **The work bullet bounds concurrency**: "keep one task active at a time". This amends ADR 0001 decision 5, which banned "keep one active" because an agent could park one active task just to satisfy the rule. The new wording bounds what may run at once; it does not demand that an active task always exist.
6. **The Persist line is rewritten** to say what happens and how to stop it: "**Persist is on:** You will automatically continue until all tasks are done, so keep working and mark each task done as it finishes. Only pause if blocked; the user can stop anytime with Stop loop." It replaces the "Work until done is on" line from ADR 0003, and it still carries no number from the cap.
7. **The cache rule is unchanged** (ADR 0001 decision 7, SPEC R7): the text is a function of the list, the revision, and the gate alone - no clock, no counters.

## Consequences

- The bullets are shorter than the paragraph they replace, so every request pays less.
- The blocked-task rule is new in the prompt: an agent stuck on a task now has a named next move.
- ADR 0001's decision 2 (the guide "includes the 3+ steps rule") still holds: the rule is the first bullet.
- The list's display order is its stored order (item 2 as amended), so a whole-list echo is a no-op and no settling bump exists.

This replaces the paragraph text of ADR 0001's GUIDE and the gate line of ADR 0003, as amended.
