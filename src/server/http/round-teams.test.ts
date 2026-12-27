import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CSRF_HEADER } from "../auth/csrf";

vi.mock("../push/push-service", async () => {
  const actual = await vi.importActual<typeof import("../push/push-service")>("../push/push-service");
  return { ...actual, sendPushToEventParticipants: vi.fn(async () => undefined) };
});

import { createMatchdeskApp } from "../app";
import { bootstrapAdmin } from "../db/bootstrap-admin";
import { sendPushToEventParticipants } from "../push/push-service";
import { skillGameKey } from "./round-team-routes";

type StartedApp = Awaited<ReturnType<typeof createMatchdeskApp>>;
type Agent = ReturnType<typeof request.agent>;

let started: StartedApp | undefined;
let databasePath: string;

async function login(agent: Agent, username: string) {
  await agent.post("/api/auth/request-code").send({ username }).expect(202);
  const response = await agent
    .post("/api/auth/verify-code")
    .send({ username, code: "123456", deviceName: "test" })
    .expect(200);
  return response.body.user as { id: string; username: string };
}

async function csrf(agent: Agent) {
  return (await agent.get("/api/auth/csrf").expect(200)).body.token as string;
}

async function createUser(admin: Agent, username: string, role = "user") {
  const token = await csrf(admin);
  await admin
    .post("/api/admin/users")
    .set(CSRF_HEADER, token)
    .send({ username, email: `${username}@example.test`, role })
    .expect(201);
  const agent = request.agent(started!.app);
  const user = await login(agent, username);
  return { agent, user };
}

async function join(agent: Agent, roundId: string) {
  await agent
    .post(`/api/events/${roundId}/participation`)
    .set(CSRF_HEADER, await csrf(agent))
    .send({ status: "joined" })
    .expect(200);
}

describe("Teams auslosen", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    databasePath = path.join(os.tmpdir(), `matchdesk-test-${randomUUID()}.sqlite`);
    process.env.MATCHDESK_DB_PATH = databasePath;
    process.env.MATCHDESK_ADMIN_PHONE = "+491701234567";
    process.env.MATCHDESK_ADMIN_USERNAME = "hauptadmin";
    process.env.MATCHDESK_ADMIN_EMAIL = "hauptadmin@example.test";
    process.env.MATCHDESK_MAIL_MODE = "console";
    process.env.MATCHDESK_DEV_LOGIN_CODE = "123456";
    delete process.env.MATCHDESK_STORAGE_BACKEND;
    delete process.env.MATCHDESK_VAPID_PUBLIC_KEY;
    delete process.env.MATCHDESK_VAPID_PRIVATE_KEY;
    await bootstrapAdmin();
    started = await createMatchdeskApp();
  }, 30_000);

  afterEach(async () => {
    await started?.close();
    started = undefined;
    for (const suffix of ["", "-wal", "-shm"]) {
      fs.rmSync(`${databasePath}${suffix}`, { force: true });
    }
  });

  async function setup(playerCount = 4) {
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    const manager = await createUser(admin, "orga", "manager");
    const round = await manager.agent
      .post("/api/events")
      .set(CSRF_HEADER, await csrf(manager.agent))
      .send({ gameTitle: "Counter-Strike 2", startMode: "now", minPlayers: 2, maxPlayers: 10 })
      .expect(201);
    const roundId = round.body.event.id as string;
    const players = [];
    for (let index = 1; index <= playerCount; index += 1) {
      const player = await createUser(admin, `spieler${index}`);
      await join(player.agent, roundId);
      players.push(player);
    }
    return { admin, manager, roundId, players };
  }

  it("lost gleich große Teams aus, zeigt sie allen und benachrichtigt die Mitspieler", async () => {
    const { manager, roundId, players } = await setup(5);
    const drawn = await manager.agent
      .post(`/api/events/${roundId}/teams/draw`)
      .set(CSRF_HEADER, await csrf(manager.agent))
      .send({ teamCount: 2 })
      .expect(200);
    const teams = drawn.body.roundTeams.teams.teams as Array<{ members: unknown[]; skillSum: number }>;
    expect(teams.map((team) => team.members.length).sort()).toEqual([2, 3]);
    expect(typeof teams[0].skillSum).toBe("number");
    expect(sendPushToEventParticipants).toHaveBeenCalledWith(
      expect.anything(),
      roundId,
      expect.objectContaining({ title: "Teams ausgelost" })
    );

    const seen = await players[0].agent.get(`/api/events/${roundId}/teams`).expect(200);
    const playerView = seen.body.roundTeams;
    expect(playerView.canManage).toBe(false);
    expect(playerView.teams.teams.flatMap((team: { members: unknown[] }) => team.members)).toHaveLength(5);
    // Spielstärken und Summen sehen nur Orgas.
    expect(JSON.stringify(playerView)).not.toContain("skill");
  });

  it("erlaubt nur Orgas das Auslosen, Verschieben und Bewerten", async () => {
    const { roundId, players } = await setup(4);
    const agent = players[0].agent;
    const token = await csrf(agent);
    await agent.post(`/api/events/${roundId}/teams/draw`).set(CSRF_HEADER, token).send({ teamCount: 2 }).expect(403);
    await agent
      .put(`/api/events/${roundId}/teams/skills`)
      .set(CSRF_HEADER, token)
      .send({ userId: players[1].user.id, skill: 5 })
      .expect(403);
    await agent
      .patch(`/api/events/${roundId}/teams/members`)
      .set(CSRF_HEADER, token)
      .send({ userId: players[1].user.id, teamIndex: 0 })
      .expect(403);
    await agent.delete(`/api/events/${roundId}/teams`).set(CSRF_HEADER, token).expect(403);
  });

  it("berücksichtigt Spielstärke je Spiel und gleicht die Summen aus", async () => {
    const { manager, roundId, players } = await setup(4);
    const token = await csrf(manager.agent);
    for (const [index, skill] of [5, 5, 1, 1].entries()) {
      await manager.agent
        .put(`/api/events/${roundId}/teams/skills`)
        .set(CSRF_HEADER, token)
        .send({ userId: players[index].user.id, skill })
        .expect(200);
    }
    const drawn = await manager.agent
      .post(`/api/events/${roundId}/teams/draw`)
      .set(CSRF_HEADER, token)
      .send({ teamCount: 2, useSkill: true })
      .expect(200);
    const sums = drawn.body.roundTeams.teams.teams.map((team: { skillSum: number }) => team.skillSum);
    expect(sums).toEqual([6, 6]);

    // Nicht angemeldete Spieler darf der Orga nicht bewerten.
    await manager.agent
      .put(`/api/events/${roundId}/teams/skills`)
      .set(CSRF_HEADER, token)
      .send({ userId: manager.user.id, skill: 3 })
      .expect(400);
    await manager.agent
      .put(`/api/events/${roundId}/teams/skills`)
      .set(CSRF_HEADER, token)
      .send({ userId: players[0].user.id, skill: 9 })
      .expect(400);
  });

  it("hält gegenseitige Wunschpartner zusammen und prüft die Wünsche", async () => {
    const { manager, roundId, players } = await setup(6);
    const [a, b, c] = players;
    await a.agent
      .put(`/api/events/${roundId}/teams/wishes`)
      .set(CSRF_HEADER, await csrf(a.agent))
      .send({ partnerUserIds: [b.user.id] })
      .expect(200);
    const mine = await b.agent
      .put(`/api/events/${roundId}/teams/wishes`)
      .set(CSRF_HEADER, await csrf(b.agent))
      .send({ partnerUserIds: [a.user.id] })
      .expect(200);
    expect(mine.body.roundTeams.myWishes).toEqual([a.user.id]);

    const cToken = await csrf(c.agent);
    await c.agent
      .put(`/api/events/${roundId}/teams/wishes`)
      .set(CSRF_HEADER, cToken)
      .send({ partnerUserIds: [c.user.id] })
      .expect(400);
    await c.agent
      .put(`/api/events/${roundId}/teams/wishes`)
      .set(CSRF_HEADER, cToken)
      .send({ partnerUserIds: [manager.user.id] })
      .expect(400);
    await c.agent
      .put(`/api/events/${roundId}/teams/wishes`)
      .set(CSRF_HEADER, cToken)
      .send({ partnerUserIds: [a.user.id, b.user.id, players[3].user.id] })
      .expect(400);

    const token = await csrf(manager.agent);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const drawn = await manager.agent
        .post(`/api/events/${roundId}/teams/draw`)
        .set(CSRF_HEADER, token)
        .send({ teamCount: 3 })
        .expect(200);
      const teams = drawn.body.roundTeams.teams.teams as Array<{ members: Array<{ userId: string }> }>;
      const teamOf = (id: string) => teams.findIndex((team) => team.members.some((member) => member.userId === id));
      expect(teamOf(a.user.id)).toBe(teamOf(b.user.id));
    }
  });

  it("zeigt Nachzügler ohne Team, lässt den Orga verschieben und Teams auflösen", async () => {
    const { admin, manager, roundId } = await setup(4);
    const token = await csrf(manager.agent);
    await manager.agent.post(`/api/events/${roundId}/teams/draw`).set(CSRF_HEADER, token).send({ teamCount: 2 }).expect(200);

    const late = await createUser(admin, "spaet");
    await join(late.agent, roundId);
    const view = await manager.agent.get(`/api/events/${roundId}/teams`).expect(200);
    expect(view.body.roundTeams.teams.unassigned.map((player: { userId: string }) => player.userId)).toEqual([late.user.id]);

    await manager.agent
      .patch(`/api/events/${roundId}/teams/members`)
      .set(CSRF_HEADER, token)
      .send({ userId: late.user.id, teamIndex: 2 })
      .expect(400);
    const moved = await manager.agent
      .patch(`/api/events/${roundId}/teams/members`)
      .set(CSRF_HEADER, token)
      .send({ userId: late.user.id, teamIndex: 1 })
      .expect(200);
    expect(moved.body.roundTeams.teams.unassigned).toEqual([]);

    await manager.agent.delete(`/api/events/${roundId}/teams`).set(CSRF_HEADER, token).expect(204);
    const cleared = await manager.agent.get(`/api/events/${roundId}/teams`).expect(200);
    expect(cleared.body.roundTeams.teams).toBeNull();
  });

  it("setzt Absager beim Wiederkommen auf „ohne Team“", async () => {
    const { manager, roundId, players } = await setup(4);
    const token = await csrf(manager.agent);
    await manager.agent.post(`/api/events/${roundId}/teams/draw`).set(CSRF_HEADER, token).send({ teamCount: 2 }).expect(200);
    const [a] = players;
    const aToken = await csrf(a.agent);
    await a.agent.post(`/api/events/${roundId}/participation`).set(CSRF_HEADER, aToken).send({ status: "declined" }).expect(200);
    await a.agent.post(`/api/events/${roundId}/participation`).set(CSRF_HEADER, aToken).send({ status: "joined" }).expect(200);
    const view = await manager.agent.get(`/api/events/${roundId}/teams`).expect(200);
    expect(view.body.roundTeams.teams.unassigned.map((player: { userId: string }) => player.userId)).toEqual([a.user.id]);
    const list = await a.agent.get("/api/events").expect(200);
    const round = list.body.events.find((event: { id: string }) => event.id === roundId);
    expect(round).toMatchObject({ teamsDrawn: true, myTeam: null });
  });

  it("zeigt Spielstärken nicht Orgas, die ihr Recht nur für ein Event haben", async () => {
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    const adminToken = await csrf(admin);
    const mainEvent = await admin
      .post("/api/main-events")
      .set(CSRF_HEADER, adminToken)
      .send({ name: "LAN", plannedStartAt: "2026-12-27T16:00:00.000Z" })
      .expect(201);
    const mainEventId = mainEvent.body.mainEvent.id as string;
    await admin.post(`/api/main-events/${mainEventId}/start`).set(CSRF_HEADER, adminToken).expect(200);

    const scoped = await createUser(admin, "eventorga");
    await admin
      .post(`/api/admin/users/${scoped.user.id}/grants`)
      .set(CSRF_HEADER, adminToken)
      .send({ roleKey: "manager", mainEventId })
      .expect(201);
    const scopedToken = await csrf(scoped.agent);
    const round = await scoped.agent
      .post("/api/events")
      .set(CSRF_HEADER, scopedToken)
      .send({ gameTitle: "Counter-Strike 2", startMode: "now", minPlayers: 2, maxPlayers: 10, mainEventId })
      .expect(201);
    const roundId = round.body.event.id as string;
    const player = await createUser(admin, "spielerx");
    await join(player.agent, roundId);
    await join(admin, roundId);

    const view = await scoped.agent.get(`/api/events/${roundId}/teams`).expect(200);
    expect(view.body.roundTeams.canManage).toBe(true);
    expect(view.body.roundTeams.canRateSkills).toBe(false);
    expect(JSON.stringify(view.body.roundTeams.players)).not.toContain("skill");
    await scoped.agent
      .put(`/api/events/${roundId}/teams/skills`)
      .set(CSRF_HEADER, scopedToken)
      .send({ userId: player.user.id, skill: 5 })
      .expect(403);
    // Auslosen darf der Event-Orga trotzdem.
    await scoped.agent.post(`/api/events/${roundId}/teams/draw`).set(CSRF_HEADER, scopedToken).send({ teamCount: 2 }).expect(200);
  });

  it("verlangt genug Spieler und eine offene Runde", async () => {
    const { manager, roundId } = await setup(2);
    const token = await csrf(manager.agent);
    const tooMany = await manager.agent
      .post(`/api/events/${roundId}/teams/draw`)
      .set(CSRF_HEADER, token)
      .send({ teamCount: 3 })
      .expect(409);
    expect(tooMany.body.error).toBe("zu_wenige_spieler");
    await manager.agent.post(`/api/events/${roundId}/teams/draw`).set(CSRF_HEADER, token).send({ teamCount: 1 }).expect(400);

    await manager.agent.post(`/api/events/${roundId}/cancel`).set(CSRF_HEADER, token).expect(200);
    await manager.agent.post(`/api/events/${roundId}/teams/draw`).set(CSRF_HEADER, token).send({ teamCount: 2 }).expect(409);
  });

  it("liefert 404 für unbekannte Runden und 401 ohne Anmeldung", async () => {
    const anonymous = request.agent(started!.app);
    await anonymous.get(`/api/events/${randomUUID()}/teams`).expect(401);
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    await admin.get(`/api/events/${randomUUID()}/teams`).expect(404);
  });
});

describe("skillGameKey", () => {
  it("trennt Spiele mit Umlauten und nicht-lateinischen Titeln", () => {
    expect(skillGameKey("Counter-Strike 2")).toBe(skillGameKey("counter strike 2"));
    expect(skillGameKey("Über")).not.toBe(skillGameKey("Uber"));
    expect(skillGameKey("Тетрис")).not.toBe(skillGameKey("大乱闘"));
    expect(skillGameKey("Тетрис")).not.toBe("");
  });
});
