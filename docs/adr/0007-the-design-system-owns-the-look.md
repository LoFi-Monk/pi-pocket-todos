# ADR 0007: The design system owns the look

Status: accepted, 2026-12-18, after the design cards (43-53) landed and the owner approved the system as repo truth.

## Context

Tasks' screens were styled by hand, card by card, against the app's theme variables. Eleven design cards then built a design system: `.pi/design/` holds 35 tokens (light and dark), `guidelines.md` (voice, layout, colour, type, motion, do and don't), 15 component specimens, and the compiled `dist/` CSS; the Design canvas (group `todos`) holds the screen references: `todos-panel`, `todos-overview`, `todos-settings`, `todos-states`, `todos-panel-footer`, `todos-chrome`. The owner approved it as the repo's truth for the look.

## Decision

1. **`.pi/design/guidelines.md` and its tokens are the look's source of truth** for every Tasks screen, and the Design canvas group `todos` holds the screen references. The canvas artifacts are references; the code stays in `todos/`.
2. **A visual change updates the design files it touches in the same commit** as the code, and `design_system validate` passes before it lands. AGENTS.md points the way (commit `6e795d8`).
3. **A token's description records why its value is what it is.** The contrast fix is the model: the connector token is `#a3a3a3`, and its description names the ratio it serves (2.5:1 in light, 2.6:1 in dark) and the value it replaced (`#dddddd`, 1.4:1). The palette's neutral 200 step keeps `#dddddd` for the quiet border line - a palette step and a component's own token are different things, and the connector needs its own.
4. **The app's own theme variables still govern app chrome** - panel frames, app surfaces. The design tokens govern what Tasks draws inside them.
5. A card that changes a look without touching `.pi/design/`, or that touches `.pi/design/` without `design_system validate` passing, is a review finding.

## Consequences

- "It looks off" now has an address: the token, the specimen, or the canvas - not a debate in a card thread.
- Contrast and target-size rulings live with the values they rule on, so a later change inherits the reason.
- This does not displace ADR 0005: the section's words are the model's look, and their source is the pinned exact-text tests, not this system.
