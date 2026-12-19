# ADR 0004: Session lifecycle and task state

Status: accepted, 2026-12-18. ADR 0003 is reserved for the Work until done gate. This amendment reverses the original archive-retirement decision after the lifecycle research.

## Context

A task list is working state, not an artifact that must remain after a session is removed. The transcript and tool calls already preserve the story of the work.

The first version of this ADR required retirement on archive. Research showed that archive only changes visibility: it does not stop the agent, its event has no transaction, and a later `todo_write` can recreate the document. Retiring there would be unsafe and unreliable.

## Decision

1. Archiving does **not** retire task documents. The overview hides archived sessions, and unarchiving leaves the previous list and gate state intact.
2. Permanent session removal is the lifecycle point for task-state retirement. The list and gate documents must be retired in a commit that can re-check the removal state, not in a lifecycle-event listener without a transaction.
3. Clearing a list does **not** need to keep a revision tombstone: a cleared or cleaned list may be retired, and a document that is absent reads as a fresh empty list at revision 0, as every session's first write already does. The stale-write refusal of ADR 0002 still guards every write. (Amended 2026-12-18 by ADR 0006: the tombstone's claimed protection was overstated, so the cleanup retires instead of emptying.)
4. Existing forks keep their own copies of the list. A gate with `fork: "initial"` is not copied, so a fork starts with its gate off.
5. No startup purge is part of this feature. `retireDoc` detaches the current document; permanent database-row deletion remains separate owner-controlled maintenance.

## Consequences

- Archive and unarchive do not destroy or recreate task state.
- Removal must not leave a live route or agent able to recreate the retired documents.
- The removal-path commit still needs an implementation check before coding. If the drop-in cannot participate safely, removal keeps its current access blocking and no retirement is attempted.

This replaces the original decision that archiving discards task state.
