import { eq } from "drizzle-orm";
import { Router } from "express";
import { currentMainEventIdOf, requireUser } from "../auth/current-user";
import type { DatabaseContext } from "../db/client";
import { mainEvents, users } from "../db/schema";
import { buildGamesOverview, mergeGameContributions } from "../domain/games-overview";
import type { ModuleManager } from "../modules/manager";
import { hiddenMainEventIds } from "./main-event-routes";

/**
 * Seite „Spiele“: was sich gemeinsam spielen lässt (Spielkatalog, Gameserver, bisherige Runden).
 *
 * `GET /api/games/overview?mainEventId=<id>|none` – ohne Parameter gilt das aktuelle Event des
 * Benutzers. Private Events, die der Benutzer nicht sehen darf, gibt es hier nicht (404), und
 * ihre Runden zählen nirgends mit. Module ergänzen Besitz und weitere Spiele (ctx.games.provide).
 */
export function createGamesRouter(context: DatabaseContext, modules?: Pick<ModuleManager, "gameContributions">) {
  const router = Router();

  router.get("/overview", async (request, response) => {
    const user = requireUser(context, request);
    if (!user) {
      response.status(401).json({ error: "nicht_angemeldet" });
      return;
    }

    const hidden = hiddenMainEventIds(context, user);
    const requested = typeof request.query.mainEventId === "string" ? request.query.mainEventId : undefined;
    let scopeMainEventId: string | null;

    if (requested === undefined) {
      const row = context.db.select({ currentMainEventId: users.currentMainEventId }).from(users).where(eq(users.id, user.id)).get();
      const current = row ? currentMainEventIdOf(context, row) : null;
      scopeMainEventId = current && !hidden.has(current) ? current : null;
    } else if (requested === "none" || requested === "") {
      scopeMainEventId = null;
    } else {
      const event = context.db.select({ id: mainEvents.id }).from(mainEvents).where(eq(mainEvents.id, requested)).get();
      if (!event || hidden.has(event.id)) {
        response.status(404).json({ error: "hauptevent_nicht_gefunden" });
        return;
      }
      scopeMainEventId = event.id;
    }

    const core = buildGamesOverview(context, { scopeMainEventId, hiddenMainEventIds: hidden });
    const contributions = modules
      ? await modules.gameContributions({
          mainEventId: scopeMainEventId,
          viewer: { id: user.id, role: user.role },
          knownTitles: core.map((game) => game.title),
          locale: user.locale ?? "de"
        })
      : [];
    response.json({ mainEventId: scopeMainEventId, games: mergeGameContributions(core, contributions) });
  });

  return router;
}
