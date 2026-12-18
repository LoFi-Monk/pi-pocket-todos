# ADR 0004: Archiving a session discards its task state

Status: accepted, 2026-12-18. ADR 0003 is reserved for the Work until done gate.

## Context

A task list is working state, not an artifact that must remain with an archived session. The session's transcript and tool calls already preserve the story of the work. Keeping the list and gate documents after archive can also make stale work appear active again.

## Decision

1. Archiving a session retires its `x.todos.list` document and its gate document.
2. Unarchiving a session starts with an empty task list and no armed gate. The old list can be reconstructed from the transcript when needed, but it is not restored automatically.
3. Clearing a list does **not** retire its document. The empty document keeps the latest revision as a tombstone, so a stale writer cannot silently restore an old list.
4. No startup purge is part of this feature. Archive is a product-level retirement of task state, not permanent database maintenance.
5. The overview hides archived sessions, whether their documents have already been retired or not.

## Consequences

- Unarchiving never resumes an old gate or task list automatically.
- The transcript remains the historical record; the task list does not need to remain as a second artifact.
- The exact retirement transaction, fork behavior, and unarchive behavior must be verified before implementation. Those mechanics do not change this decision.

This replaces the assumption that task documents remain for the session's full database lifetime.
