import { and, eq, inArray } from "drizzle-orm";
import type { Request, Response, Router } from "express";
import { z } from "zod";
import { requireUser } from "../auth/current-user";
import { tryWriteAuditLog } from "../audit-log";
import type { DatabaseContext } from "../db/client";
import {
  gameEvents,
  participations,
  playerSkills,
  roundTeamDraws,
  roundTeamMembers,
  roundTeamWishes,
  users
} from "../db/schema";
import { can } from "../domain/permissions";
import { DEFAULT_SKILL, MAX_SKILL, MAX_TEAMS, MAX_WISHES, MIN_SKILL, drawTeams } from "../domain/teams";
import { canManageEvent, type UserRole } from "../domain/users";
import type { PushPayload } from "../push/push-service";
import { broadcastEventsChanged } from "../realtime/event-bus";

type Round = typeof gameEvents.$inferSelect;
type Viewer = { id: string; role: UserRole };

export type RoundTeamHelpers = {
  isHiddenRound: (viewer: Viewer, round: Round) => boolean;
  pushToRound: (round: Round, payload: PushPayload) => void;
};

const drawSchema = z.object({
  teamCount: z.number().int().min(2).max(MAX_TEAMS),
  useSkill: z.boolean().optional()
});

const wishesSchema = z.object({
  partnerUserIds: z.array(z.string().min(1).max(64)).max(MAX_WISHES)
});

const skillSchema = z.object({
  userId: z.string().min(1).max(64),
  skill: z.number().int().min(MIN_SKILL).max(MAX_SKILL).nullable()
});

const moveSchema = z.object({
  userId: z.string().min(1).max(64),
  teamIndex: z.number().int().min(0).max(MAX_TEAMS - 1)
});

/**
 * Spielstärken gelten je Spiel über alle Events hinweg. Darum lesen und setzen sie nur Orgas der Runde,
 * die ihr Recht global haben (`rounds.manage` oder `rounds.create`), nicht wer es nur für ein Event hat.
 */
function canRateSkills(context: DatabaseContext, viewer: Viewer, round: Round) {
  return (
    canManageEvent(context, viewer, round) &&
    (can(context, viewer, "rounds.manage") || can(context, viewer, "rounds.create"))
  );
}

/** Schlüssel für Spielstärken: Unicode-fest (NFKC, Kleinschreibung, nur Buchstaben und Ziffern). */
export function skillGameKey(title: string) {
  const key = title
    .normalize("NFKC")
    .toLocaleLowerCase("de")
    .replace(/[^\p{L}\p{N}]/gu, "");
  return key || title.trim().toLocaleLowerCase("de");
}

function nowIso() {
  return new Date().toISOString();
}

function isActive(round: Round) {
  return round.status !== "archived" && round.status !== "cancelled";
}

/** Angemeldete Spieler der Runde (nur nicht gelöschte Benutzer), in Anmelde-Reihenfolge. */
function joinedPlayers(context: DatabaseContext, roundId: string) {
  return context.db
    .select({ userId: users.id, username: users.username, displayName: users.displayName, deletedAt: users.deletedAt })
    .from(participations)
    .innerJoin(users, eq(participations.userId, users.id))
    .where(and(eq(participations.eventId, roundId), eq(participations.status, "joined")))
    .orderBy(participations.createdAt)
    .all()
    .filter((row) => !row.deletedAt)
    .map((row) => ({ userId: row.userId, name: row.displayName?.trim() || row.username }));
}

function skillsFor(context: DatabaseContext, round: Round, userIds: string[]) {
  if (userIds.length === 0) {
    return new Map<string, number>();
  }
  const rows = context.db
    .select({ userId: playerSkills.userId, skill: playerSkills.skill })
    .from(playerSkills)
    .where(and(eq(playerSkills.gameTitleNorm, skillGameKey(round.gameTitle)), inArray(playerSkills.userId, userIds)))
    .all();
  return new Map(rows.map((row) => [row.userId, row.skill]));
}

/**
 * Teams einer Runde für den Betrachter. Spielstärken und Stärkesummen sehen nur Orgas der Runde.
 * Wer sich nach der Auslosung abmeldet, fällt aus seinem Team; wer neu dazukommt, steht unter „ohne Team“.
 */
export function serializeRoundTeams(context: DatabaseContext, round: Round, viewer: Viewer) {
  const canManage = canManageEvent(context, viewer, round);
  const canRate = canRateSkills(context, viewer, round);
  const players = joinedPlayers(context, round.id);
  const playerById = new Map(players.map((player) => [player.userId, player]));
  const skills = canRate ? skillsFor(context, round, players.map((player) => player.userId)) : new Map<string, number>();
  const withSkill = (player: { userId: string; name: string }) =>
    canRate ? { ...player, skill: skills.get(player.userId) ?? null } : player;

  const draw = context.db.select().from(roundTeamDraws).where(eq(roundTeamDraws.eventId, round.id)).get();
  let teams = null;
  if (draw) {
    const members = context.db.select().from(roundTeamMembers).where(eq(roundTeamMembers.eventId, round.id)).all();
    const assigned = new Set<string>();
    const lists = Array.from({ length: draw.teamCount }, (_, index) => ({
      index,
      members: [] as Array<ReturnType<typeof withSkill>>
    }));
    for (const member of members) {
      const player = playerById.get(member.userId);
      if (!player || member.teamIndex >= draw.teamCount) {
        continue;
      }
      assigned.add(member.userId);
      lists[member.teamIndex].members.push(withSkill(player));
    }
    const drawnBy = draw.drawnByUserId
      ? context.db.select({ username: users.username }).from(users).where(eq(users.id, draw.drawnByUserId)).get()
      : undefined;
    teams = {
      teamCount: draw.teamCount,
      useSkill: draw.useSkill,
      drawnAt: draw.drawnAt,
      drawnByUsername: drawnBy?.username ?? null,
      teams: lists.map((team) =>
        canRate
          ? {
              ...team,
              skillSum: team.members.reduce(
                (sum, member) => sum + ("skill" in member ? (member.skill ?? DEFAULT_SKILL) : DEFAULT_SKILL),
                0
              )
            }
          : team
      ),
      unassigned: players.filter((player) => !assigned.has(player.userId)).map(withSkill)
    };
  }

  const myWishes = context.db
    .select({ partnerUserId: roundTeamWishes.partnerUserId })
    .from(roundTeamWishes)
    .where(and(eq(roundTeamWishes.eventId, round.id), eq(roundTeamWishes.userId, viewer.id)))
    .all()
    .map((row) => row.partnerUserId)
    .filter((id) => playerById.has(id));

  return {
    roundId: round.id,
    selfUserId: viewer.id,
    canManage,
    canRateSkills: canRate,
    isJoined: playerById.has(viewer.id),
    players: players.map(withSkill),
    myWishes,
    teams
  };
}

export function registerRoundTeamRoutes(router: Router, context: DatabaseContext, helpers: RoundTeamHelpers) {
  /** Runde laden und Sichtbarkeit prüfen; schreibt bei Fehlern die Antwort und liefert undefined. */
  function loadRound(request: Request, response: Response) {
    const actor = requireUser(context, request);
    if (!actor) {
      response.status(401).json({ error: "nicht_angemeldet" });
      return undefined;
    }
    const roundId = String(request.params.id);
    const round = context.db.select().from(gameEvents).where(eq(gameEvents.id, roundId)).get();
    if (!round || round.deletedAt || helpers.isHiddenRound(actor, round)) {
      response.status(404).json({ error: "event_nicht_gefunden" });
      return undefined;
    }
    return { actor, round };
  }

  router.get("/:id/teams", (request, response) => {
    const loaded = loadRound(request, response);
    if (!loaded) {
      return;
    }
    response.json({ roundTeams: serializeRoundTeams(context, loaded.round, loaded.actor) });
  });

  router.post("/:id/teams/draw", (request, response) => {
    const loaded = loadRound(request, response);
    if (!loaded) {
      return;
    }
    const { actor, round } = loaded;
    if (!canManageEvent(context, actor, round)) {
      response.status(403).json({ error: "verboten" });
      return;
    }
    if (!isActive(round)) {
      response.status(409).json({ error: "event_abgeschlossen" });
      return;
    }
    const parsed = drawSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "ungueltige_teams" });
      return;
    }
    const players = joinedPlayers(context, round.id);
    if (players.length < parsed.data.teamCount) {
      response.status(409).json({ error: "zu_wenige_spieler" });
      return;
    }
    const useSkill = parsed.data.useSkill ?? true;
    const ids = players.map((player) => player.userId);
    const skills = skillsFor(context, round, ids);
    const wishes = context.db
      .select({ userId: roundTeamWishes.userId, partnerUserId: roundTeamWishes.partnerUserId })
      .from(roundTeamWishes)
      .where(eq(roundTeamWishes.eventId, round.id))
      .all();
    const result = drawTeams({
      players: ids.map((id) => ({ id, skill: skills.get(id) ?? null })),
      teamCount: parsed.data.teamCount,
      wishes,
      useSkill
    });

    const timestamp = nowIso();
    context.sqlite.transaction(() => {
      context.db.delete(roundTeamDraws).where(eq(roundTeamDraws.eventId, round.id)).run();
      context.db
        .insert(roundTeamDraws)
        .values({ eventId: round.id, teamCount: parsed.data.teamCount, useSkill, drawnByUserId: actor.id, drawnAt: timestamp })
        .run();
      const rows = result.teams.flatMap((members, teamIndex) =>
        members.map((userId) => ({ eventId: round.id, userId, teamIndex }))
      );
      if (rows.length > 0) {
        context.db.insert(roundTeamMembers).values(rows).run();
      }
    })();

    tryWriteAuditLog(context, {
      actor,
      action: "round.teams_draw",
      entityType: "event",
      entityId: round.id,
      summary: `${actor.username} hat für ${round.gameTitle} ${parsed.data.teamCount} Teams ausgelost.`,
      metadata: {
        teamCount: parsed.data.teamCount,
        players: ids.length,
        useSkill,
        wishesKept: result.wishesKept,
        wishesTotal: result.wishesTotal
      }
    });
    broadcastEventsChanged("round_teams_drawn");
    helpers.pushToRound(round, {
      title: "Teams ausgelost",
      body: `${round.gameTitle}: ${parsed.data.teamCount} Teams stehen fest.`,
      url: "/#events",
      vibrate: [120, 60, 120]
    });
    response.json({ roundTeams: serializeRoundTeams(context, round, actor) });
  });

  router.delete("/:id/teams", (request, response) => {
    const loaded = loadRound(request, response);
    if (!loaded) {
      return;
    }
    const { actor, round } = loaded;
    if (!canManageEvent(context, actor, round)) {
      response.status(403).json({ error: "verboten" });
      return;
    }
    if (!isActive(round)) {
      response.status(409).json({ error: "event_abgeschlossen" });
      return;
    }
    const removed = context.db.delete(roundTeamDraws).where(eq(roundTeamDraws.eventId, round.id)).run();
    if (removed.changes > 0) {
      tryWriteAuditLog(context, {
        actor,
        action: "round.teams_clear",
        entityType: "event",
        entityId: round.id,
        summary: `${actor.username} hat die Teams von ${round.gameTitle} aufgelöst.`
      });
      broadcastEventsChanged("round_teams_cleared");
    }
    response.status(204).send();
  });

  router.patch("/:id/teams/members", (request, response) => {
    const loaded = loadRound(request, response);
    if (!loaded) {
      return;
    }
    const { actor, round } = loaded;
    if (!canManageEvent(context, actor, round)) {
      response.status(403).json({ error: "verboten" });
      return;
    }
    if (!isActive(round)) {
      response.status(409).json({ error: "event_abgeschlossen" });
      return;
    }
    const parsed = moveSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "ungueltige_teams" });
      return;
    }
    const draw = context.db.select().from(roundTeamDraws).where(eq(roundTeamDraws.eventId, round.id)).get();
    if (!draw) {
      response.status(409).json({ error: "teams_nicht_ausgelost" });
      return;
    }
    if (parsed.data.teamIndex >= draw.teamCount) {
      response.status(400).json({ error: "ungueltige_teams" });
      return;
    }
    const player = joinedPlayers(context, round.id).find((entry) => entry.userId === parsed.data.userId);
    if (!player) {
      response.status(400).json({ error: "spieler_nicht_dabei" });
      return;
    }
    context.db
      .insert(roundTeamMembers)
      .values({ eventId: round.id, userId: player.userId, teamIndex: parsed.data.teamIndex })
      .onConflictDoUpdate({
        target: [roundTeamMembers.eventId, roundTeamMembers.userId],
        set: { teamIndex: parsed.data.teamIndex }
      })
      .run();
    tryWriteAuditLog(context, {
      actor,
      action: "round.teams_move",
      entityType: "event",
      entityId: round.id,
      summary: `${actor.username} hat ${player.name} in ${round.gameTitle} in Team ${parsed.data.teamIndex + 1} gesetzt.`,
      metadata: { userId: player.userId, teamIndex: parsed.data.teamIndex }
    });
    broadcastEventsChanged("round_teams_changed");
    response.json({ roundTeams: serializeRoundTeams(context, round, actor) });
  });

  router.put("/:id/teams/wishes", (request, response) => {
    const loaded = loadRound(request, response);
    if (!loaded) {
      return;
    }
    const { actor, round } = loaded;
    if (!isActive(round)) {
      response.status(409).json({ error: "event_abgeschlossen" });
      return;
    }
    const parsed = wishesSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "ungueltige_wunschpartner" });
      return;
    }
    const joined = new Set(joinedPlayers(context, round.id).map((player) => player.userId));
    if (!joined.has(actor.id)) {
      response.status(409).json({ error: "nicht_dabei" });
      return;
    }
    const partners = Array.from(new Set(parsed.data.partnerUserIds));
    if (partners.some((id) => id === actor.id || !joined.has(id))) {
      response.status(400).json({ error: "ungueltige_wunschpartner" });
      return;
    }
    const timestamp = nowIso();
    context.sqlite.transaction(() => {
      context.db
        .delete(roundTeamWishes)
        .where(and(eq(roundTeamWishes.eventId, round.id), eq(roundTeamWishes.userId, actor.id)))
        .run();
      if (partners.length > 0) {
        context.db
          .insert(roundTeamWishes)
          .values(partners.map((partnerUserId) => ({ eventId: round.id, userId: actor.id, partnerUserId, createdAt: timestamp })))
          .run();
      }
    })();
    response.json({ roundTeams: serializeRoundTeams(context, round, actor) });
  });

  router.put("/:id/teams/skills", (request, response) => {
    const loaded = loadRound(request, response);
    if (!loaded) {
      return;
    }
    const { actor, round } = loaded;
    if (!canRateSkills(context, actor, round)) {
      response.status(403).json({ error: "verboten" });
      return;
    }
    if (!isActive(round)) {
      response.status(409).json({ error: "event_abgeschlossen" });
      return;
    }
    const parsed = skillSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "ungueltige_spielstaerke" });
      return;
    }
    // Bewertet werden nur Spieler, die in dieser Runde angemeldet sind.
    const player = joinedPlayers(context, round.id).find((entry) => entry.userId === parsed.data.userId);
    if (!player) {
      response.status(400).json({ error: "spieler_nicht_dabei" });
      return;
    }
    const gameTitleNorm = skillGameKey(round.gameTitle);
    if (parsed.data.skill === null) {
      context.db
        .delete(playerSkills)
        .where(and(eq(playerSkills.userId, player.userId), eq(playerSkills.gameTitleNorm, gameTitleNorm)))
        .run();
    } else {
      const timestamp = nowIso();
      context.db
        .insert(playerSkills)
        .values({ userId: player.userId, gameTitleNorm, skill: parsed.data.skill, updatedByUserId: actor.id, updatedAt: timestamp })
        .onConflictDoUpdate({
          target: [playerSkills.userId, playerSkills.gameTitleNorm],
          set: { skill: parsed.data.skill, updatedByUserId: actor.id, updatedAt: timestamp }
        })
        .run();
    }
    tryWriteAuditLog(context, {
      actor,
      action: "player.skill_set",
      entityType: "user",
      entityId: player.userId,
      summary: `${actor.username} hat die Spielstärke von ${player.name} für ${round.gameTitle} gesetzt.`,
      metadata: { gameTitle: round.gameTitle, skill: parsed.data.skill }
    });
    response.json({ roundTeams: serializeRoundTeams(context, round, actor) });
  });
}
