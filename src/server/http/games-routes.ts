import { and, eq, isNull } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { currentMainEventIdOf, requireUser } from "../auth/current-user";
import { requireCsrf } from "../auth/csrf";
import { enforceApiTokenWriteAccess } from "../auth/matchdesk-auth";
import type { DatabaseContext } from "../db/client";
import { mainEvents, users } from "../db/schema";
import { listGameInterest, setGameInterest } from "../domain/game-interest";
import { buildGamesOverview, mergeGameContributions } from "../domain/games-overview";
import { withMainEventLabel } from "../domain/main-events";
import { can } from "../domain/permissions";
import type { ModuleManager } from "../modules/manager";
import { sendPushToUserIds } from "../push/push-service";
import { canSeeMainEvent, hiddenMainEventIds } from "./main-event-routes";

const interestSchema = z.object({
  title: z.string().trim().min(1).max(160),
  mainEventId: z.string().min(1).max(64).nullable(),
  interested: z.boolean()
});

/**
 * Seite „Spiele“: was sich gemeinsam spielen lässt (Spielkatalog, Gameserver, bisherige Runden).
 *
 * `GET /api/games/overview?mainEventId=<id>|none` – ohne Parameter gilt das aktuelle Event des
 * Benutzers. Private Events, die der Benutzer nicht sehen darf, gibt es hier nicht (404), und
 * ihre Runden zählen nirgends mit. Module ergänzen Besitz und weitere Spiele (ctx.games.provide).
 *
 * `PUT /api/games/interest` – „Ich hätte Lust“ je Spiel und Event setzen oder entfernen.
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
    const interest = listGameInterest(context, scopeMainEventId, user.id);
    const games = mergeGameContributions(core, contributions).map((game) => ({
      ...game,
      interest: interest.get(game.titleNorm) ?? { count: 0, mine: false, names: [] }
    }));
    response.json({ mainEventId: scopeMainEventId, games });
  });

  router.put("/interest", async (request, response) => {
    const user = requireUser(context, request);
    if (!user) {
      response.status(401).json({ error: "nicht_angemeldet" });
      return;
    }
    if (!enforceApiTokenWriteAccess(request, response) || !requireCsrf(context, request, response)) {
      return;
    }
    const parsed = interestSchema.safeParse(request.body);
    if (!parsed.success || !parsed.data.title.replace(/[^a-z0-9]/gi, "")) {
      response.status(400).json({ error: "ungueltige_eingabe" });
      return;
    }
    const { title, mainEventId, interested } = parsed.data;
    let eventName: string | null = null;
    if (mainEventId) {
      const event = context.db.select().from(mainEvents).where(eq(mainEvents.id, mainEventId)).get();
      if (!event || !canSeeMainEvent(context, user, event)) {
        response.status(404).json({ error: "hauptevent_nicht_gefunden" });
        return;
      }
      if (event.status === "ended") {
        response.status(409).json({ error: "hauptevent_beendet" });
        return;
      }
      eventName = event.name;
    }

    const result = setGameInterest(context, { userId: user.id, mainEventId, title, interested });

    if (result.alert) {
      // Einmal je Spiel und Event: alle, die hier Runden anlegen dürfen (und das Event sehen), außer
      // der Person, die gerade geklickt hat.
      const event = mainEventId ? context.db.select().from(mainEvents).where(eq(mainEvents.id, mainEventId)).get() : null;
      const organizers = context.db
        .select()
        .from(users)
        .where(and(eq(users.notificationsEnabled, true), isNull(users.deletedAt)))
        .all()
        .filter((target) => target.id !== user.id && can(context, target, "rounds.create", { mainEventId }))
        .filter((target) => !event || canSeeMainEvent(context, target, event))
        .map((target) => target.id);
      void sendPushToUserIds(context, organizers, {
        title: withMainEventLabel("Lust auf eine Runde", eventName),
        body: `${result.count} hätten Lust auf ${title}.`,
        url: "/#games"
      }).catch((error) => console.error("[Matchdesk] Push zu „Ich hätte Lust“ fehlgeschlagen", error));
    }

    const current = listGameInterest(context, mainEventId, user.id).get(result.titleNorm);
    response.json({ interest: current ?? { count: 0, mine: false, names: [] } });
  });

  return router;
}
