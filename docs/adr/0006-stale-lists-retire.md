# ADR 0006: Stale lists retire, and the cap is chosen once

Status: accepted, 2026-12-18. The implementing cards follow; until they land, the shipped behavior is ADR 0004's.

## Context

Two decisions from the owner's live use of the extension.

First, task lists that nobody touches for days linger in the overview forever. The owner wants an age-based cleanup: a list untouched for 7 days goes. ADR 0004's item 3 kept an empty document as a "revision tombstone" so a stale writer could not silently restore an old list. That reason does not survive inspection: a stale writer is refused either way (its old revision never matches a fresh document's 0), and no scheme stops a writer that reads the live list and deliberately retypes an old one. A document that is absent already reads as a fresh empty list at revision 0 - that is how every session's first write works. The tombstone bought nothing provable, so it goes.

Second, the gate's `cap` froze the moment a session armed Persist, because arming wrote all 3 fields at once. The gear's default cap therefore never reached a session that had ever armed - the opposite of what the owner expects from a default.

## Decision

1. **The cleanup is a setting**: `Clean up after N days` in the gear, default 7, `0` means never. It lives in `x.todos.settings`.
2. **Each list carries `touchedAt`**, written when the items change, under the same rule as the revision: a write that changes nothing changes no timestamp.
3. **The sweep retires the document** of every session whose list is older than the setting says. Retiring detaches it; reads come back as a fresh empty list at revision 0, and the session leaves the overview. The sweep runs from the app's tabs: the browser module calls an owner-only sweep route when it loads and once an hour after that, and a tab's call catches up on everything that aged while no tab was open. A server-side timer is not used: a module has no supported way to commit documents outside a request, and the cleanup's only observable effect is in a UI that exists only while a tab is open. The sweep publishes the `todos` event per retired session, so an open panel drops the list at once. (Mechanism amended 2026-12-18 after the coder's constraint research.)
4. **The cap follows the gear until a session chooses one.** Arming writes only the on/off switch; `cap` and `uncapped` stay unset and keep reading from the settings (the `gateOf` fallback that already exists). A person's explicit cap or uncapped choice in a session's panel overrides the gear for that session.
5. **The panel's cap field is editable whenever the gate feature is on**, not only while Persist is armed: a default is set before it is used. The typed value saves on blur and stays.
6. No startup purge is any part of this. Revision history behind a live cache is left alone; retiring is the limit of automatic cleanup.

This amends ADR 0004 item 3: clearing a list may retire its document; a cleared or cleaned list reads as a fresh empty list, and the stale-write refusal still guards every write through the revision check that ADR 0002 established.
