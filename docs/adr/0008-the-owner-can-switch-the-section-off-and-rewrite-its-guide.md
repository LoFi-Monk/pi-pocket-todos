# ADR 0008: The owner can switch the section off and rewrite its guide

Status: accepted, 2026-12-20. Amended 2026-12-21 by the cto: the custom guide is armed by a switch.

## Amendment: the custom guide is armed by a switch

After the first release the owner asked for the field to open pre-filled with the words in effect, and for an explicit switch instead of the invisible "blank means built-in" rule. Decided:

1. **A new field, `useCustomPrompt`, boolean, off by default.** The effective guide is the armed, non-empty `promptText`; otherwise the built-in one. A non-empty `promptText` no longer applies on its own - point 3 above now reads "the armed, non-empty `promptText` replaces the guide paragraph only".
2. **The pair is never armed with empty words.** A write that would leave the stored settings armed with no text answers 400 with words and stores nothing. The check runs on the merged result, not the body: a partial write that only arms is fine when the wording is already stored.
3. **The sheet is a draft editor.** The switch sits beside the "Custom prompt wording" title: off - the built-in wording applies and the field below is a dimmed, editable draft; on - the field's words apply. The settings read carries the built-in guide's words so the sheet pre-fills from one source; the pinned text never gets a second copy in the browser module.
4. **A session that already holds custom wording keeps it as its draft and follows the built-in until it arms it.** The feature is a day old and the routes are owner-only, so the quiet period is the owner's own choice to make.
5. **A fork starts unarmed**, as `fork: "initial"` gives every default: an armed custom guide is a deliberate act, not an inheritance.

The exact-text tests still pin the built-in wording and the assembled tail; an armed guide is data, chosen and visible.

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
