import { and, eq, isNull } from "drizzle-orm";
import type { DatabaseContext } from "../db/client";
import { gameInterest, gameInterestAlerts, users } from "../db/schema";
import { normalizeGameTitle } from "./gameservers/normalize-title";

/** Ab so vielen „Ich hätte Lust“ je Spiel und Event bekommen die Orgas einmal einen Hinweis. */
export const GAME_INTEREST_ALERT_AT = 3;

export type GameInterest = { count: number; mine: boolean; names: string[] };

/** Schlüssel des Kreises: Event-ID oder "" für „ohne Event“. */
export function interestScopeKey(mainEventId: string | null) {
  return mainEventId ?? "";
}

/** „Ich hätte Lust“ je normalisiertem Titel im Event (ohne gelöschte Benutzer), Namen alphabetisch. */
export function listGameInterest(context: DatabaseContext, mainEventId: string | null, viewerId: string) {
  const rows = context.db
    .select({
      titleNorm: gameInterest.titleNorm,
      userId: gameInterest.userId,
      username: users.username,
      displayName: users.displayName
    })
    .from(gameInterest)
    .innerJoin(users, eq(users.id, gameInterest.userId))
    .where(and(eq(gameInterest.scopeKey, interestScopeKey(mainEventId)), isNull(users.deletedAt)))
    .all();
  const result = new Map<string, GameInterest>();
  for (const row of rows) {
    const entry = result.get(row.titleNorm) ?? { count: 0, mine: false, names: [] };
    entry.count += 1;
    if (row.userId === viewerId) entry.mine = true;
    entry.names.push(row.displayName?.trim() || row.username);
    result.set(row.titleNorm, entry);
  }
  for (const entry of result.values()) entry.names.sort((a, b) => a.localeCompare(b, "de"));
  return result;
}

/**
 * Setzt oder entfernt „Ich hätte Lust“. Gibt die neue Anzahl zurück und ob jetzt (erstmals für
 * dieses Spiel und Event) die Schwelle für den Hinweis an die Orgas erreicht ist.
 */
export function setGameInterest(
  context: DatabaseContext,
  input: { userId: string; mainEventId: string | null; title: string; interested: boolean }
) {
  const titleNorm = normalizeGameTitle(input.title);
  const scopeKey = interestScopeKey(input.mainEventId);
  const now = new Date().toISOString();
  return context.sqlite.transaction(() => {
    if (input.interested) {
      context.db
        .insert(gameInterest)
        .values({ scopeKey, mainEventId: input.mainEventId, titleNorm, title: input.title.trim(), userId: input.userId, createdAt: now })
        .onConflictDoNothing()
        .run();
    } else {
      context.db
        .delete(gameInterest)
        .where(and(eq(gameInterest.scopeKey, scopeKey), eq(gameInterest.titleNorm, titleNorm), eq(gameInterest.userId, input.userId)))
        .run();
    }
    const count = listGameInterest(context, input.mainEventId, input.userId).get(titleNorm)?.count ?? 0;
    let alert = false;
    if (input.interested && count >= GAME_INTEREST_ALERT_AT) {
      const inserted = context.db
        .insert(gameInterestAlerts)
        .values({ scopeKey, mainEventId: input.mainEventId, titleNorm, notifiedAt: now })
        .onConflictDoNothing()
        .run();
      alert = inserted.changes > 0;
    }
    return { titleNorm, count, alert };
  })();
}
