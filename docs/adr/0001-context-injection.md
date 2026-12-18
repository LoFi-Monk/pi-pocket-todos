# ADR 0001: Context injection

Status: accepted, 2026-12-17.

## Context

Pi keeps the task list only through `todo_write`: the tool replaces the whole list, there is no read tool, and the panel writes the same document. So Pi knows the list only if a prompt section tells it. Pi Pocket renders a section before each request, and the section can read the session's document through `input.conversationId` and `input.read.snapshot(Doc, input.conversationId, context)`.

## Decision

1. The dynamic section injects **the whole task list plus the instructions on every request**, read from the session's `x.todos.list` document with `input.conversationId` and `input.read.snapshot`. The agent never reads the document itself.
2. With an **empty list**, the section still gives the whole guide: the `GUIDE` constant in `todos.ts`, which includes the 3+ steps rule, then the revision line. Decision 3 covers the list case. (Amended 2026-12-18 after the milestone review, by the CTO's ruling: the code is right, so this text follows it. The old text quoted a shortened line and said "exactly", which the code never did. Amended again 2026-12-18 after card 16's review: the guide includes the 3+ steps rule.)
3. With a **list**, the section gives the instructions and the full list, with `[ ]` for pending, `[>]` for active, and `[x]` for done.
4. The injected text includes the 3+ steps rule.
5. The instructions say: mark the task you are on active; mark it done as soon as it is finished; work the list in order; test before any fence. They do **not** say "keep one active": an agent could leave one active only to satisfy the wording.
6. The **gate** after the final answer is held off for pass 1: R9 in `SPEC.md` stays open, and card 7 stays in the backlog.
7. The section returns the **same text while the list is unchanged**, so the provider can use its cache.

## Consequences

- A list the owner edits in the panel reaches Pi on the next request, and Pi needs no extra tool.
- The text is a function of the list alone: no clock, no counter, no randomness, or the cache rule of item 7 breaks.
- Pi cannot lose the list from its context while the list has tasks, even after compaction.
- A wrong or stale list in the document is what Pi follows, so the panel and the tool must write it correctly.
