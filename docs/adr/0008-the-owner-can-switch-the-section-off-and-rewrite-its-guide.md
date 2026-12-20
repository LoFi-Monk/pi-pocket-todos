# ADR 0008: The owner can switch the section off and rewrite its guide

Status: accepted, 2026-12-20.

## Context

The section's words are pinned by exact-text tests (ADR 0005), so every wording change is a code change with a review. The owner wants two things the tests cannot give: to tweak the guide himself without a card round, and to switch the whole section off for sessions that do not need it. Trail's `showDiscipline` flag set the pattern: a boolean feature field in a settings document, default on, one switch in the settings UI.

## Decision

1. **Two fields join the settings document** (`x.todos.settings`, ADR/R27): `prompt`, a boolean, on by default; `promptText`, a string, empty by default. Empty means "use the built-in guide".
2. **`prompt: false` removes the section from the context entirely.** The `todo_write` tool stays - the list still works when the model calls it - and the panel, the gate, and the overview do not change. What disappears is the injected text, which is the whole point of the switch.
3. **`promptText` replaces the guide only.** The `# TASKS` heading, the list, the revision line, and the Persist line are assembled by the code and are never editable: the revision contract ("pass this number as `rev`") and the gate's wording stay pinned, whatever the guide says. A custom guide that contradicts them cannot break the compare-and-set.
4. **The default guide ships in code and stays under the exact-text tests.** The override is data in a document, not a code change, so the tests keep pinning the default and a session with no settings still reads the reviewed wording.
5. **Validation caps the override**: a string of at most 4000 characters; anything else answers 400 with words and stores nothing, as `cleanDays` does (R43). The settings routes stay owner-only, and the `todos-settings` event still tells the open tabs.
6. The section is still a function of the stored documents alone - now including the settings - so the provider's cache rule (R7) holds: the text moves only when a document moves.

## Consequences

- The exact-text tests remain the contract for what ships; the settings carry what the owner writes over it, per session.
- A session with the section off runs the gate blind if `Persist` is on: the model gets no reminder of the loop. That is the owner's trade to make; the gear keeps the two switches apart so he can see it.
- If a future wording change should reach every session that never overrode the guide, it still can: only a non-empty `promptText` replaces the built-in one.
