import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CSRF_HEADER } from "../auth/csrf";
import { post, startPizzaTestEnv, type PizzaTestEnv } from "./pizza-test-helpers";

let env: PizzaTestEnv;

beforeEach(async () => {
  env = await startPizzaTestEnv();
}, 30_000);

afterEach(async () => {
  await env.close();
});

type Game = {
  title: string;
  titleNorm: string;
  inCatalog: boolean;
  server: { id: string; host: string; port: number; connectScheme: string } | null;
  rounds: { total: number; inScope: number; active: number; lastPlayedAt: string | null };
};

async function updateSettings(values: Record<string, unknown>) {
  const current = await env.admin.agent.get("/api/admin/settings").expect(200);
  await env.admin.agent
    .put("/api/admin/settings")
    .set(CSRF_HEADER, env.admin.csrf)
    .send({ ...current.body.settings, ...values })
    .expect(200);
}

async function overview(actor = env.guest, query = "") {
  const response = await actor.agent.get(`/api/games/overview${query}`).expect(200);
  return response.body as { mainEventId: string | null; games: Game[] };
}

function round(gameTitle: string, mainEventId: string | null, startsAt = new Date(Date.now() + 3_600_000)) {
  return post(env.admin, "/api/events", {
    gameTitle,
    startMode: "scheduled",
    startsAt: startsAt.toISOString(),
    minPlayers: 2,
    maxPlayers: 8,
    mainEventId
  }).expect(201);
}

async function mainEvent(name: string, visibility: "public" | "private" = "public") {
  const id = (await post(env.admin, "/api/main-events", { name, visibility }).expect(201)).body.mainEvent.id as string;
  await post(env.admin, `/api/main-events/${id}/start`).expect(200);
  return id;
}

describe("GET /api/games/overview", () => {
  it("verlangt eine Anmeldung", async () => {
    const supertest = (await import("supertest")).default;
    await supertest(env.started.app).get("/api/games/overview").expect(401);
  });

  it("führt Katalog, Gameserver und Runden über den Titel zusammen", async () => {
    await updateSettings({
      gameCatalog: ["Counter-Strike 2", "Minecraft Bedrock", "Factorio"],
      ampIntegrationEnabled: true,
      ampBaseUrl: "https://amp-ctl.example.test"
    });
    await post(env.admin, "/api/integrations/amp/bindings", {
      displayTitle: "minecraft bedrock",
      ampInstanceId: "11111111-2222-3333-4444-555555555555",
      ampInstanceName: "Bedrock01",
      host: "mc.lan.example",
      port: 19132,
      connectScheme: "bedrock"
    }).expect(201);
    // Runde mit anderer Schreibweise, eine abgesagte, eine vergangene und ein Spiel nur aus Runden
    await round("counter-strike 2", null);
    const cancelled = (await round("Counter-Strike 2", null)).body.event.id as string;
    await post(env.admin, `/api/events/${cancelled}/cancel`).expect(200);
    await round("Quake III", null, new Date(Date.now() - 3_600_000));

    const { mainEventId, games } = await overview();
    expect(mainEventId).toBeNull();
    expect(games.map((game) => game.title)).toEqual(["Counter-Strike 2", "Factorio", "Minecraft Bedrock", "Quake III"]);

    const byTitle = (title: string) => games.find((game) => game.title === title)!;
    expect(byTitle("Counter-Strike 2")).toMatchObject({
      inCatalog: true,
      server: null,
      rounds: { total: 1, inScope: 1, active: 1, lastPlayedAt: null }
    });
    // Schreibweise aus dem Katalog gewinnt gegen die der Bindung
    expect(byTitle("Minecraft Bedrock")).toMatchObject({
      inCatalog: true,
      server: { host: "mc.lan.example", port: 19132, connectScheme: "bedrock" }
    });
    expect(byTitle("Minecraft Bedrock").server).not.toHaveProperty("ampInstanceId");
    expect(byTitle("Quake III")).toMatchObject({ inCatalog: false, rounds: { total: 1 } });
    expect(byTitle("Quake III").rounds.lastPlayedAt).not.toBeNull();
  });

  it("zeigt Gameserver nicht, wenn die AMP-Anbindung aus ist", async () => {
    await updateSettings({ ampIntegrationEnabled: true, ampBaseUrl: "https://amp-ctl.example.test" });
    await post(env.admin, "/api/integrations/amp/bindings", {
      displayTitle: "Factorio",
      ampInstanceId: "11111111-2222-3333-4444-555555555556",
      ampInstanceName: "Factorio01",
      host: "factorio.lan.example",
      port: 34197,
      connectScheme: "factorio"
    }).expect(201);
    expect((await overview()).games.map((game) => game.title)).toEqual(["Factorio"]);
    await updateSettings({ ampIntegrationEnabled: false });
    expect((await overview()).games).toEqual([]);
  });

  it("zählt Runden je Event und verbirgt private Events", async () => {
    const lan = await mainEvent("LAN");
    const secret = await mainEvent("Geheim", "private");
    await round("Quake", lan);
    await round("Quake", null);
    await round("Geheimspiel", secret);

    const scoped = await overview(env.guest, `?mainEventId=${lan}`);
    expect(scoped.mainEventId).toBe(lan);
    expect(scoped.games).toEqual([
      expect.objectContaining({ title: "Quake", rounds: expect.objectContaining({ total: 2, inScope: 1, active: 1 }) })
    ]);

    // Gast ist nicht eingeladen: privates Event unbekannt, seine Runden zählen nicht
    await env.guest.agent.get(`/api/games/overview?mainEventId=${secret}`).expect(404);
    expect((await overview(env.guest, "?mainEventId=none")).games.map((game) => game.title)).toEqual(["Quake"]);
    // Admin sieht es
    expect((await overview(env.admin, `?mainEventId=${secret}`)).games.map((game) => game.title)).toEqual([
      "Geheimspiel",
      "Quake"
    ]);
  });

  it("nimmt ohne Parameter das aktuelle Event des Benutzers", async () => {
    const lan = await mainEvent("LAN");
    expect((await overview()).mainEventId).toBeNull();
    await env.guest.agent
      .put("/api/main-events/current")
      .set(CSRF_HEADER, env.guest.csrf)
      .send({ mainEventId: lan })
      .expect(200);
    expect((await overview()).mainEventId).toBe(lan);
  });

  describe("„Ich hätte Lust“", () => {
    function put(actor: typeof env.guest, body: Record<string, unknown>) {
      return actor.agent.put("/api/games/interest").set(CSRF_HEADER, actor.csrf).send(body);
    }

    it("setzt und entfernt Lust je Event und zeigt sie in der Übersicht", async () => {
      await updateSettings({ gameCatalog: ["Quake"] });
      const lan = await mainEvent("LAN");
      const first = await put(env.guest, { title: "quake", mainEventId: lan, interested: true }).expect(200);
      expect(first.body.interest).toEqual({ count: 1, mine: true, names: ["gast"] });
      // doppelt setzen zählt nicht doppelt
      await put(env.guest, { title: "Quake", mainEventId: lan, interested: true }).expect(200);
      await put(env.organizer, { title: "Quake", mainEventId: lan, interested: true }).expect(200);

      const scoped = await overview(env.manager, `?mainEventId=${lan}`);
      expect(scoped.games[0]).toMatchObject({ title: "Quake", interest: { count: 2, mine: false, names: ["gast", "orga"] } });
      // Ohne Event ist es ein eigener Kreis
      expect((await overview(env.guest, "?mainEventId=none")).games[0]).toMatchObject({ interest: { count: 0, mine: false } });

      const removed = await put(env.guest, { title: "Quake", mainEventId: lan, interested: false }).expect(200);
      expect(removed.body.interest).toEqual({ count: 1, mine: false, names: ["orga"] });
    });

    it("prüft Anmeldung, CSRF, Eingaben und Sichtbarkeit des Events", async () => {
      const supertest = (await import("supertest")).default;
      await supertest(env.started.app).put("/api/games/interest").send({ title: "Quake", mainEventId: null, interested: true }).expect(401);
      await env.guest.agent.put("/api/games/interest").send({ title: "Quake", mainEventId: null, interested: true }).expect(403);
      await put(env.guest, { title: "", mainEventId: null, interested: true }).expect(400);
      await put(env.guest, { title: "!!!", mainEventId: null, interested: true }).expect(400);
      await put(env.guest, { title: "x".repeat(161), mainEventId: null, interested: true }).expect(400);
      const secret = await mainEvent("Geheim", "private");
      await put(env.guest, { title: "Quake", mainEventId: secret, interested: true }).expect(404);
      await put(env.guest, { title: "Quake", mainEventId: "gibt-es-nicht", interested: true }).expect(404);
      const ended = await mainEvent("Vorbei");
      await post(env.admin, `/api/main-events/${ended}/end`).expect(200);
      await put(env.guest, { title: "Quake", mainEventId: ended, interested: true }).expect(409);
    });

    it("weist die Orgas einmal hin, sobald drei Lust haben", async () => {
      const { setGameInterest } = await import("../domain/game-interest");
      const { createDb } = await import("../db/client");
      const lan = await mainEvent("LAN");
      const context = createDb(env.databasePath);
      const ids = [env.guest.id, env.organizer.id, env.manager.id, env.admin.id];
      const results = ids.map((userId) => setGameInterest(context, { userId, mainEventId: lan, title: "Quake", interested: true }));
      expect(results.map((result) => result.alert)).toEqual([false, false, true, false]);
      // Zurücknehmen und erneut setzen löst keinen zweiten Hinweis aus
      setGameInterest(context, { userId: env.manager.id, mainEventId: lan, title: "Quake", interested: false });
      expect(setGameInterest(context, { userId: env.manager.id, mainEventId: lan, title: "Quake", interested: true }).alert).toBe(false);
      context.sqlite.close();
    });
  });
});
