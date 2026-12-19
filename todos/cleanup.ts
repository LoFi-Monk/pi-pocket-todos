/**
 * The stale-list sweep: an owner-only route that retires the Tasks document of every visible session whose list
 * nobody touched for longer than that session's own cleanup setting. The browser module calls it when it loads and
 * once an hour, because a module-level timer has no supported way to commit documents: only a request does.
 */
import type { ConversationId } from "@earendil-works/pi-durable";

import type { Web } from "../_pocket.d.ts";
import { Tasks } from "./core.ts";
import { SettingsDoc, settingsOf } from "./settings.ts";

/** One day in milliseconds: the cleanup setting counts days. */
const DAY = 24 * 60 * 60 * 1000;

/**
 * Whether a list is old enough to retire: it is older than the limit, so a list exactly at the limit is not stale.
 * `0` means never. A document with no `touchedAt` reads as epoch 0, so a list stored before the stamp is old.
 */
export function isStale(touchedAt: number | undefined, cleanDays: number, now: number): boolean {
    return cleanDays > 0 && now - (touchedAt ?? 0) > cleanDays * DAY;
}

/**
 * The sweep route, `POST cleanup`: it takes no session id from the body - it reads the sessions this person can see
 * now - and each session's own setting decides its list. One retirement is one commit for one document, then an
 * event, so an open panel drops the list at once and the overview re-reads.
 */
export function registerCleanupRoute(web: Web) {
    web.route(
        "POST",
        "cleanup",
        async (request) => {
            const now = Date.now();
            let retired = 0;

            for (const session of request.sessions()) {
                // Archive keeps a session's task state for unarchiving (ADR 0004), and the overview hides it
                // anyway, so the sweep leaves it alone.
                if (session.archived) {
                    continue;
                }

                const conversation = session.id as unknown as ConversationId;
                const stored = await request.snapshot(Tasks, conversation, request.context);

                // No document, or an empty list: nothing to retire, and an empty list is already gone from the
                // overview.
                if (stored === undefined || stored.items.length === 0) {
                    continue;
                }

                const settings = settingsOf(await request.snapshot(SettingsDoc, conversation, request.context));

                if (!isStale(stored.touchedAt, settings.cleanDays, now)) {
                    continue;
                }

                // The document is retired in its own commit, so a failure in one session leaves the others as
                // they are.
                await request.commit(async (tx) => tx.retireDoc(Tasks, conversation));
                web.send("todos", { conversation, retired: true });
                retired += 1;
            }

            return { retired };
        },
        { access: "owner" },
    );
}
