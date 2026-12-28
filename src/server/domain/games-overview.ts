import { isNull } from "drizzle-orm";
import type { DatabaseContext } from "../db/client";
import { gameEvents } from "../db/schema";
import { readSettings } from "../settings";
import { listBindings, type GameServerBinding } from "./gameservers/bindings";
import { isServerOffered } from "./gameservers/event-servers";
import { normalizeGameTitle } from "./gameservers/normalize-title";
import type { ModuleGamesContribution } from "../modules/manager";

/** Gameserver einer Kachel: nur, was zum Anzeigen und Verbinden nötig ist (wie `GET …/amp/bindings`). */
export type GameOverviewServer = Pick<GameServerBinding, "id" | "displayTitle" | "host" | "port" | "connectScheme">;

export type GameOverviewEntry = {
  title: string;
  titleNorm: string;
  /** Steht im Spielkatalog des Admins. */
  inCatalog: boolean;
  /** Aktive Gameserver-Bindung, die das Event anbietet (ohne Event: jede aktive). */
  server: GameOverviewServer | null;
  rounds: {
    /** Sichtbare, nicht abgesagte Runden über alle Events. */
    total: number;
    /** Davon im gewählten Event (ohne Event: Runden ohne Event). */
    inScope: number;
    /** Offene, volle oder laufende Runden im gewählten Event. */
    active: number;
    /** Start der letzten begonnenen Runde (ISO), über alle Events. */
    lastPlayedAt: string | null;
  };
  /**
   * Besitz laut Modulen (z. B. „Spielt gerade“: Steam-Bibliothek und Agent), null = unbekannt.
   * `owners` nur, wenn das Modul Namen zeigen darf. `circleSize`: Personen mit bekanntem Besitz.
   */
  ownership: { ownerCount: number; circleSize: number | null; owners: string[] | null; steamAppId: string | null } | null;
};

type RoundRow = Pick<typeof gameEvents.$inferSelect, "gameTitle" | "mainEventId" | "status" | "startsAt">;

type Draft = Omit<GameOverviewEntry, "title"> & { title: string; titleRank: number };

/** Rangfolge für die Schreibweise des Titels: Katalog vor Server vor Runde. */
const TITLE_RANK = { catalog: 0, server: 1, round: 2, module: 3 } as const;

const ACTIVE_STATUSES = new Set(["open", "ready", "running"]);

/**
 * Spiele, die sich gemeinsam spielen lassen: Spielkatalog, Gameserver und bisherige Runden,
 * zusammengeführt über den normalisierten Titel (`normalizeGameTitle`).
 *
 * `scopeMainEventId` ist das Event, für das Server-Angebot und `inScope`/`active` gelten
 * (null = Runden ohne Event, alle Server). `hiddenMainEventIds` sind Events, deren Runden der
 * Betrachter nicht sehen darf; sie zählen nirgends mit.
 */
export function buildGamesOverview(
  context: DatabaseContext,
  options: { scopeMainEventId: string | null; hiddenMainEventIds: Set<string>; now?: Date }
): GameOverviewEntry[] {
  const settings = readSettings(context);
  const now = (options.now ?? new Date()).getTime();
  const drafts = new Map<string, Draft>();

  function entryFor(title: string, rank: number) {
    const trimmed = title.trim();
    const norm = normalizeGameTitle(trimmed);
    if (!norm) return null;
    let draft = drafts.get(norm);
    if (!draft) {
      draft = {
        title: trimmed,
        titleRank: rank,
        titleNorm: norm,
        inCatalog: false,
        server: null,
        rounds: { total: 0, inScope: 0, active: 0, lastPlayedAt: null },
        ownership: null
      };
      drafts.set(norm, draft);
    } else if (rank < draft.titleRank) {
      draft.title = trimmed;
      draft.titleRank = rank;
    }
    return draft;
  }

  for (const title of settings.gameCatalog) {
    const draft = entryFor(title, TITLE_RANK.catalog);
    if (draft) draft.inCatalog = true;
  }

  if (settings.ampIntegrationEnabled) {
    for (const binding of listBindings(context, { enabledOnly: true })) {
      if (options.scopeMainEventId && !isServerOffered(context, options.scopeMainEventId, binding.id)) continue;
      const draft = entryFor(binding.displayTitle, TITLE_RANK.server);
      if (draft && !draft.server) {
        draft.server = {
          id: binding.id,
          displayTitle: binding.displayTitle,
          host: binding.host,
          port: binding.port,
          connectScheme: binding.connectScheme
        };
      }
    }
  }

  const rounds: RoundRow[] = context.db
    .select({
      gameTitle: gameEvents.gameTitle,
      mainEventId: gameEvents.mainEventId,
      status: gameEvents.status,
      startsAt: gameEvents.startsAt
    })
    .from(gameEvents)
    .where(isNull(gameEvents.deletedAt))
    .all();

  for (const round of rounds) {
    if (round.status === "cancelled") continue;
    if (round.mainEventId && options.hiddenMainEventIds.has(round.mainEventId)) continue;
    const draft = entryFor(round.gameTitle, TITLE_RANK.round);
    if (!draft) continue;
    draft.rounds.total += 1;
    const inScope = (round.mainEventId ?? null) === options.scopeMainEventId;
    if (inScope) {
      draft.rounds.inScope += 1;
      if (ACTIVE_STATUSES.has(round.status)) draft.rounds.active += 1;
    }
    const started = Date.parse(round.startsAt);
    if (Number.isFinite(started) && started <= now) {
      const iso = new Date(started).toISOString();
      if (!draft.rounds.lastPlayedAt || iso > draft.rounds.lastPlayedAt) draft.rounds.lastPlayedAt = iso;
    }
  }

  return Array.from(drafts.values())
    .map(({ titleRank: _rank, ...entry }) => entry)
    .sort((a, b) => a.title.localeCompare(b.title, "de", { sensitivity: "base" }));
}

/**
 * Ergänzt die Übersicht um Beiträge der Module (ctx.games.provide): Besitz je Spiel und Spiele,
 * die der Kern noch nicht kennt (das Modul entscheidet, ab wie vielen Besitzern es sie meldet).
 * Mehrere Module zum selben Spiel: der Beitrag mit den meisten Besitzern gilt.
 */
export function mergeGameContributions(games: GameOverviewEntry[], contributions: ModuleGamesContribution[]) {
  const byNorm = new Map(games.map((game) => [game.titleNorm, game]));
  for (const contribution of contributions) {
    for (const item of contribution.games) {
      const norm = normalizeGameTitle(item.title);
      if (!norm) continue;
      let game = byNorm.get(norm);
      if (!game) {
        if (item.ownerCount <= 0) continue;
        game = {
          title: item.title.trim(),
          titleNorm: norm,
          inCatalog: false,
          server: null,
          rounds: { total: 0, inScope: 0, active: 0, lastPlayedAt: null },
          ownership: null
        };
        byNorm.set(norm, game);
      }
      if (game.ownership && game.ownership.ownerCount >= item.ownerCount) continue;
      game.ownership = {
        ownerCount: item.ownerCount,
        circleSize: contribution.circleSize ?? null,
        owners: item.owners ?? null,
        steamAppId: item.steamAppId ?? null
      };
    }
  }
  return [...byNorm.values()].sort((a, b) => a.title.localeCompare(b.title, "de", { sensitivity: "base" }));
}
