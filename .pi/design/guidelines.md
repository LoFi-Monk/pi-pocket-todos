# Tasks face guidelines

The Tasks extension is one face in three places: the panel beside the conversation, the Task overview page, and the Tasks settings sheet - plus its marks in the app's own frame (the rail button, the status line, the transcript's tool-call line). A person must recognise the same list in every place.

## Voice

- Say what happened, in plain words. A refused write says "Pi changed this list - showing its current state", never "409" or "conflict".
- Name a control by its action: Add, Clear done, Clear unfinished, Clear tasks, Clear finished, Stop loop. No noun piles, no invented metaphor.
- One number answers at a glance: the count is done over total (2/5), the bar is its percent. The same relation gets the same words everywhere.
- The active task wears the word "now". A running task says Running to a screen reader even when the spinner says it visually.
- An armed confirm says so on its own label - "Sure? Tap again" - and disarms itself when the list it armed against has changed.
- A warning teaches, in one line: what runs, how far, and how to stop it. "Uncapped: Pi continues after each answer while tasks remain, with no limit. Stop it with Stop loop, or the app's Stop."
- In the panel's gate the words are Persist, cap and uncapped. The settings sheet has 7 rows - Persist, Task overview, Show the task list prompt, Custom prompt wording, Default cap, Default uncapped, Clean up after N days - each with a hint line in plain words under it.
- A step is a step, never a subtask in the interface: the parent's + says "Add a step under: <task>", the field in step mode says "Add a step" and its chip says "Step under: <task>" with the task name at 600, and an armed delete says "Sure? Tap again" as the clear links do.
- An empty state says how work begins: "No tasks. Pi writes them with its todo_write tool, or add one here."

## Layout

- The panel is a column beside the conversation: 400 px at desktop (never under 320), the whole screen below 1100 px under the app's own bar. The app draws the bar and the page head; the extension draws only what is inside.
- The Add field sits at the bottom of the panel, where the eye ends; the clear actions sit right above it and the list keeps the top.
- The list is one path, not a stack of rows: rows touch, so the connector runs circle to circle - dotted ahead of work, solid in success green leaving a done task - and the last task ends the path.
- A task can carry one level of steps, never deeper. The parent keeps its 20 px circle on the outer rail; its steps sit 28 px in (space-7) on a second, inner rail with 16 px circles. A short branch bar joins the outer rail's right edge to the first step's circle at its centre height, and the outer rail runs on to the next parent task; when the parent is the last task, its rail stops level with the branch. The last step ends the inner rail.
- A parent's actions sit at its right: + (add a step) beside × (delete), each its own 44 px button. The + opens the Add field in step mode: a chip above the field reads "Step under: <task>" and the placeholder reads "Add a step"; the chip's × returns to adding a task. A step has only the delete action.
- Space comes from the space tokens, a scale from 2 to 28 px (2, 4, 6, 8, 10, 12, 14, 16, 28). The same relation gets the same gap: rows 4 to 6, sections 12 to 14.
- The overview page: the app's header, a one-line count, the filter and sort groups, then one card per session in a reading measure (736 px), not across a whole wide window. Folded by default; a chevron unfolds the tasks, and the row itself opens the session - two buttons side by side, so a chevron tap never opens anything.
- The settings sheet: one row per setting, its name and hint on the left, its control on the right. A field that needs the width - the wording - stacks under its name. The app's sheet frame supplies the head and the close.
- Make every touch target at least 44 px. A small visual may sit inside a larger hit area - the 20 px parent circle and the 16 px step circle each carry a 44 px hit area that fills their 44 px row.
- Fields lift to 16 px (text-base) on touch screens, so iOS never zooms the page into a field.
- Nothing scrolls sideways. A sheet and a panel never grow past the window; only the middle scrolls, and its last row stays reachable.

## Colour

- The face follows the theme; meaning keeps its colour. Every colour is a role token, in both modes. In the app the extension reads the live theme; the design canvas cannot, so designs carry a snapshot, and at runtime the accent follows the active theme.
- Accent marks what is current or open: the ring and text of the active task, the now badge, an open rail button or status-line item, the rail count badge, and focus rings. Never decoration.
- Success is done: the filled circle, the solid connector leaving a done task, and the bar's fill. Danger is what went wrong: the refused-write notice and its border, error lines, delete hover, and Stop loop. Warning is the uncapped ∞ flag and the uncapped warning line.
- State is never colour alone. Done also strikes through and mutes; active also weighs 600 and says now; running turns the spinner; every error carries its own words.
- The task timeline keeps its own two roles: the pending circle (ring) holds 3:1 or more on the panel in both modes, and the dotted connector stays quieter than the circle - a faint hairline in light, about 2.6:1 in dark so it reads on the ink ground. Steps use the same two roles on both rails; the branch bar takes the parent's state (solid success when the parent is done) and the inner rail leaving a done step turns solid success like any other row.
- A glyph on a fill reads by contrast: accent-ink on accent, on success. In light mode success and warning darken to hold 4.5:1 on their grounds.
- A refused write is a bordered alert at 14 px above the list it explains, not a footnote under it.
- In the settings sheet an inline field warning takes the warning colour, also when the route refuses the value. The Danger roles stay for the refused-write notice, error lines, delete hover, and Stop loop.

## Type

- One family, the app's own. Three sizes from the tokens: xs 12 for counts, chips, badges and hints; sm 14 for rows, controls and settings; base 16 for the headers the app draws. The overview's filter and sort chips are 44 px controls, so they take sm, not xs.
- Every count, percent and session id uses tabular numbers, so digits do not dance when a number changes.
- A title that runs long wraps to 2 lines and then is cut with an ellipsis. Task text wraps anywhere, because tasks are typed free.

## Motion

- Motion is short, one property at a time: 140 ms for hover and state changes, 160 ms for the bar's fill.
- The spinner is the app's own, 800 ms a turn, and it runs only while the session runs. A still ring says active; the turning one says running. A step shows the now badge, the accent ring and the spinner exactly as a parent row does; active always looks the same wherever it sits. A parent whose step is active shows the active cue on its own circle too - accent ring when still, spinner while running - with its text unchanged and no now badge, so the outer rail shows where the work is.
- Under prefers-reduced-motion the app shortens every animation and transition to a blink; a specimen that animates stops it itself.

## Do

- Reuse the 15 specimens and their states before drawing any new control.
- Show every state a screen has: empty, running, refused, uncapped, finished. A state with no design is a bug waiting for its moment.
- Arm the panel's Clear unfinished and Clear tasks with a second tap, and say so on the label: Sure? Tap again. Clear done and Clear finished act at once, since nothing unfinished is lost. Arm a task's delete when the task has steps - the first tap turns the × into Sure? Tap again and hides the +, the second tap removes the branch; a task with no steps and a step's own delete act at once.
- Put a row's second action in its own button beside the row, never inside the row's own tap.
- Read tasks, counts and percent from the list data. Never hard-code a task's text or a count.
- Check both modes, at 1280 x 800 and at 390, before calling a design done.

## Don't

- Don't hard-code a hex. Use a token, or the theme role it maps to in the code.
- Don't mark a state by colour alone, and don't hide a control behind hover: on touch screens the delete mark is always there.
- Don't move Clear unfinished and Clear tasks away from the Add field; they sit right above it. Clear done stays in the panel header. Each action shows only while it would change the list.
- Don't add a section, a field, or a feature the person did not ask for. Propose it.
- Don't nest a step under a step, don't give a step a + button, and don't let a state rule from one row leak onto the rows nested under it.
- Don't invent a second accent, or a colour the theme does not define.
- Don't let a sheet grow past the window or a panel scroll sideways.
