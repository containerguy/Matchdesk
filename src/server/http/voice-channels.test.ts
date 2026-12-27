import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CSRF_HEADER } from "../auth/csrf";
import { patch, post, startPizzaTestEnv, type PizzaTestEnv } from "./pizza-test-helpers";

let env: PizzaTestEnv;
const secret = "kiosk-voice-secret-ok";

beforeEach(async () => {
  env = await startPizzaTestEnv();
}, 30_000);

afterEach(async () => {
  await env.close();
});

async function runningEvent(name: string, voiceUrl?: string) {
  const id = (await post(env.admin, "/api/main-events", { name, voiceUrl }).expect(201)).body.mainEvent.id as string;
  await post(env.admin, `/api/main-events/${id}/start`).expect(200);
  return id;
}

function round(gameTitle: string, mainEventId: string | null, voiceUrl?: string) {
  return post(env.admin, "/api/events", {
    gameTitle,
    startMode: "scheduled",
    startsAt: new Date(Date.now() + 3_600_000).toISOString(),
    minPlayers: 2,
    maxPlayers: 8,
    mainEventId,
    voiceUrl
  });
}

type Round = { id: string; gameTitle: string; voiceUrl: string | null; voiceChannel: unknown; voiceKind?: unknown };

async function rounds(actor = env.guest) {
  return (await actor.agent.get("/api/events").expect(200)).body.events as Round[];
}

describe("Sprachkanal je Runde", () => {
  it("übernimmt die Vorgabe des Events und lässt die Runde sie überschreiben", async () => {
    const lan = await runningEvent("LAN", "https://discord.gg/lan");
    const quake = (await round("Quake", lan).expect(201)).body.event as Round;
    const cs = (await round("CS", lan, "ts3server://ts.example.org?channel=CS").expect(201)).body.event as Round;
    await round("Schach", null).expect(201);

    const list = await rounds();
    const byTitle = (title: string) => list.find((entry) => entry.gameTitle === title)!;
    expect(byTitle("Quake")).toMatchObject({
      voiceUrl: null,
      voiceChannel: { url: "https://discord.gg/lan", kind: "discord", inherited: true }
    });
    expect(byTitle("CS").voiceChannel).toEqual({
      url: "ts3server://ts.example.org?channel=CS",
      kind: "teamspeak",
      inherited: false
    });
    expect(byTitle("Schach").voiceChannel).toBeNull();

    // Neue Vorgabe am Event wirkt auf Runden ohne eigenen Link.
    await patch(env.admin, `/api/main-events/${lan}`, { voiceUrl: "mumble://m.example.org/LAN" }).expect(200);
    const after = await rounds();
    expect(after.find((entry) => entry.id === quake.id)!.voiceChannel).toMatchObject({ kind: "mumble", inherited: true });
    expect(after.find((entry) => entry.id === cs.id)!.voiceChannel).toMatchObject({ kind: "teamspeak" });

    // Eigener Link an der Runde, dann wieder entfernen.
    await patch(env.admin, `/api/events/${quake.id}`, { voiceUrl: "https://discord.gg/quake" }).expect(200);
    expect((await rounds()).find((entry) => entry.id === quake.id)!.voiceChannel).toMatchObject({
      url: "https://discord.gg/quake",
      inherited: false
    });
    await patch(env.admin, `/api/events/${quake.id}`, { voiceUrl: null }).expect(200);
    expect((await rounds()).find((entry) => entry.id === quake.id)!.voiceChannel).toMatchObject({ inherited: true });

    // Vorgabe am Event entfernen.
    await patch(env.admin, `/api/main-events/${lan}`, { voiceUrl: "" }).expect(200);
    expect((await rounds()).find((entry) => entry.id === quake.id)!.voiceChannel).toBeNull();
  });

  it("lehnt unsichere Links mit eigenem Fehlercode ab", async () => {
    const lan = await runningEvent("LAN");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "http://discord.gg/x", "discord.gg/x"]) {
      const response = await round("Quake", lan, bad).expect(400);
      expect(response.body.error).toBe("ungueltiger_sprachkanal");
      expect((await post(env.admin, "/api/main-events", { name: "X", voiceUrl: bad }).expect(400)).body.error).toBe(
        "ungueltiger_sprachkanal"
      );
    }
    const quake = (await round("Quake", lan).expect(201)).body.event as Round;
    expect((await patch(env.admin, `/api/events/${quake.id}`, { voiceUrl: "javascript:x" }).expect(400)).body.error).toBe(
      "ungueltiger_sprachkanal"
    );
    expect((await patch(env.admin, `/api/main-events/${lan}`, { voiceUrl: "vbscript:x" }).expect(400)).body.error).toBe(
      "ungueltiger_sprachkanal"
    );
  });

  it("lässt nur Rundenverwalter den Link ändern", async () => {
    const lan = await runningEvent("LAN");
    const quake = (await round("Quake", lan).expect(201)).body.event as Round;
    await patch(env.guest, `/api/events/${quake.id}`, { voiceUrl: "https://discord.gg/x" }).expect(403);
    await patch(env.guest, `/api/main-events/${lan}`, { voiceUrl: "https://discord.gg/x" }).expect(403);
  });

  it("zeigt im Kiosk nur das Programm, nie den Link", async () => {
    await env.admin.agent
      .put("/api/admin/settings")
      .set(CSRF_HEADER, env.admin.csrf)
      .send({ kioskStreamEnabled: true, kioskStreamPath: "stream", kioskStreamSecret: secret })
      .expect(200);
    const lan = await runningEvent("LAN", "https://discord.gg/geheim");
    await round("Quake", lan).expect(201);
    await round("CS", lan, "ts3server://ts.example.org?password=geheim").expect(201);

    const response = await env.admin.agent.get(`/api/kiosk/events?id=${secret}`).expect(200);
    expect(JSON.stringify(response.body)).not.toContain("geheim");
    const kinds = Object.fromEntries(
      (response.body.events as Round[]).map((entry) => [entry.gameTitle, entry.voiceKind])
    );
    expect(kinds).toEqual({ Quake: "discord", CS: "teamspeak" });
  });

  it("schreibt keine Links ins Audit-Protokoll", async () => {
    const lan = await runningEvent("LAN", "ts3server://ts.example.org?password=geheim1");
    const quake = (await round("Quake", lan, "mumble://u:geheim2@m.example.org").expect(201)).body.event as Round;
    await patch(env.admin, `/api/events/${quake.id}`, { voiceUrl: "https://discord.gg/geheim3" }).expect(200);
    await patch(env.admin, `/api/main-events/${lan}`, { voiceUrl: "https://discord.gg/geheim4" }).expect(200);

    const audit = await env.admin.agent.get("/api/admin/audit-log").expect(200);
    const text = JSON.stringify(audit.body);
    expect(text).not.toContain("geheim");
    expect(text).toContain("[discord]");
  });
});
