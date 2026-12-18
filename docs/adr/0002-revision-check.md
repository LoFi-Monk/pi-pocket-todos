# ADR 0002: Revision check

Status: accepted, 2026-12-18.

## Context

The panel writes the list with `POST tasks/:conversation`, and Pi writes it with `todo_write`. Both replace the whole list. If the owner edits the list in the panel while Pi holds an older copy, Pi's next write wipes the edit. Nothing in the stored document says which copy a writer read, so neither writer can tell that the list moved.

## Decision

1. **Every write is a compare-and-set on a list revision.** The `x.todos.list` document holds `rev` beside `items`, and each write that changes the list increments `rev` by 1.
2. **The section injects the revision with the list**, so Pi can pass it. The text is a function of the stored document alone: no clock, counter, or random order. The revision moves only when the list does, so the cache rule of ADR 0001, item 7, holds exactly.
3. **The panel reads the same revision from `GET tasks/:conversation`**, which returns `{ items, rev }`.
4. **`todo_write` takes a required `rev`** (a number), and `POST tasks/:conversation` takes `rev` in the body. A `rev` that is not a whole number of 0 or more is a `400`, not a stale write.
5. **A write whose `rev` is not the stored one changes nothing.** The route answers `409`, and the tool returns a result that carries the live list and its revision, with the words "The list changed since you read it; set the whole list again from this one." The panel shows the live list and that message; Pi decides again from the live list.
6. **A write with the current revision commits**, and the writer gets the revision back. A write of the same list changes nothing, not even the revision.
7. **Merge by task id is rejected.** The tool's contract is the whole list, so a merge cannot tell a removed task from a forgotten one. Ids would add state that the model must keep and repeat exactly.
8. **A document stored before this ADR has no `rev`.** It reads as 0 (`stored?.rev ?? 0`), and the document version does not change for an additive field with a fallback.

## Consequences

- A stale writer loses no data. Its write is refused, and it gets the live list so it can set the list again.
- Pi needs one more step when the list moved: its write is refused, and it writes again from the live list.
- The section text changes exactly when the list does, because the revision moves only with the list. So the provider's cache holds while the list is unchanged.
- The route's `409` carries its words and the live revision. An error has no body, so the panel reads the live list with `GET` again.
