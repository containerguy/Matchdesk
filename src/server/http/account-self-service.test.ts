import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CSRF_HEADER } from "../auth/csrf";
import { bootstrapAdmin } from "../db/bootstrap-admin";
import { createDb } from "../db/client";
import { runDueAccountDeletions } from "../domain/auth/account-deletion";
import { createMatchdeskApp } from "../app";

type StartedApp = Awaited<ReturnType<typeof createMatchdeskApp>>;
type Agent = ReturnType<typeof request.agent>;

let started: StartedApp | undefined;
let databasePath: string;

async function login(agent: Agent, username: string) {
  await agent.post("/api/auth/request-code").send({ username }).expect(202);
  await agent.post("/api/auth/verify-code").send({ username, code: "123456", deviceName: "test" }).expect(200);
}

async function csrf(agent: Agent) {
  const response = await agent.get("/api/auth/csrf").expect(200);
  return response.body.token as string;
}

async function createUser(admin: Agent, username: string, role: "user" | "admin" = "user") {
  const response = await admin
    .post("/api/admin/users")
    .set(CSRF_HEADER, await csrf(admin))
    .send({ username, email: `${username}@example.test`, role })
    .expect(201);
  return response.body.user.id as string;
}

/** Simuliert die Tabellen eines (Dritt-)Moduls mit Benutzerbezug und reiner Unterzeile. */
function seedModuleData(userId: string, otherUserId: string) {
  const context = createDb();
  context.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS testmod_orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      helper_user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
      access_token_hash TEXT,
      note TEXT
    );
    CREATE TABLE IF NOT EXISTS testmod_order_lines (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES testmod_orders (id) ON DELETE CASCADE,
      label TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS testmod_log (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
      text TEXT
    );
  `);
  context.sqlite
    .prepare("INSERT INTO testmod_orders (id, user_id, helper_user_id, access_token_hash, note) VALUES (?, ?, ?, ?, ?)")
    .run("o1", userId, otherUserId, "geheim", "Salami");
  context.sqlite
    .prepare("INSERT INTO testmod_orders (id, user_id, helper_user_id, access_token_hash, note) VALUES (?, ?, ?, ?, ?)")
    .run("o2", otherUserId, userId, null, "Fremde Bestellung");
  context.sqlite.prepare("INSERT INTO testmod_order_lines (id, order_id, label) VALUES (?, ?, ?)").run("l1", "o1", "extra Käse");
  context.sqlite.prepare("INSERT INTO testmod_order_lines (id, order_id, label) VALUES (?, ?, ?)").run("l2", "o2", "fremde Zeile");
  context.sqlite.prepare("INSERT INTO testmod_log (id, user_id, text) VALUES (?, ?, ?)").run("g1", userId, "bestellt");
  context.sqlite.close();
}

function query<T>(sql: string, ...params: unknown[]) {
  const context = createDb();
  try {
    return context.sqlite.prepare(sql).all(...params) as T[];
  } finally {
    context.sqlite.close();
  }
}

async function scheduleDeletion(agent: Agent) {
  await agent.post("/api/auth/account/delete/request").set(CSRF_HEADER, await csrf(agent)).send({}).expect(202);
  return agent
    .post("/api/auth/account/delete/confirm")
    .set(CSRF_HEADER, await csrf(agent))
    .send({ code: "123456" })
    .expect(200);
}

describe("account self-service: export and deletion", () => {
  beforeEach(async () => {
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

  it("exports own core and module data without secrets or other people's data", async () => {
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    const userId = await createUser(admin, "spieler");
    const otherId = await createUser(admin, "andere");
    seedModuleData(userId, otherId);

    const player = request.agent(started!.app);
    await login(player, "spieler");

    const anonymous = await request(started!.app).get("/api/auth/account/export");
    expect(anonymous.status).toBe(401);

    const response = await player.get("/api/auth/account/export").expect(200);
    expect(response.headers["content-disposition"]).toMatch(/attachment; filename="matchdesk-meine-daten-\d{4}-\d{2}-\d{2}\.json"/);
    expect(response.headers["cache-control"]).toBe("no-store");
    const data = JSON.parse(response.text);
    expect(data.format).toBe("matchdesk-account-export");
    expect(data.account).toMatchObject({ id: userId, username: "spieler", email: "spieler@example.test" });

    // Eigene Bestellung (user_id) und die, bei der man Helfer ist (helper_user_id).
    const orders = data.tables.testmod_orders as Array<Record<string, unknown>>;
    expect(orders.map((row) => row.id).sort()).toEqual(["o1", "o2"]);
    const own = orders.find((row) => row.id === "o1")!;
    expect(own).not.toHaveProperty("access_token_hash");
    expect(own.helper_user_id).toBe("andere-person");
    const foreign = orders.find((row) => row.id === "o2")!;
    expect(foreign.user_id).toBe("andere-person");
    // Unterzeilen nur der eigenen Bestellung.
    expect((data.tables.testmod_order_lines as Array<{ id: string }>).map((row) => row.id)).toEqual(["l1"]);
    expect(data.tables.sessions.length).toBeGreaterThan(0);
    expect(JSON.stringify(data)).not.toMatch(/token_hash|device_key_hash|code_hash/);
  });

  it("locks the account after a confirmed code and lets the user cancel", async () => {
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    await createUser(admin, "spieler");

    const player = request.agent(started!.app);
    const playerOtherDevice = request.agent(started!.app);
    await login(player, "spieler");
    await login(playerOtherDevice, "spieler");

    await player.post("/api/auth/account/delete/request").set(CSRF_HEADER, await csrf(player)).send({}).expect(202);
    const wrong = await player
      .post("/api/auth/account/delete/confirm")
      .set(CSRF_HEADER, await csrf(player))
      .send({ code: "000000" });
    expect(wrong.status).toBe(401);
    // Ohne CSRF-Token keine Bestätigung.
    await player.post("/api/auth/account/delete/confirm").send({ code: "123456" }).expect(403);

    const confirmed = await player
      .post("/api/auth/account/delete/confirm")
      .set(CSRF_HEADER, await csrf(player))
      .send({ code: "123456" })
      .expect(200);
    const scheduledAt = Date.parse(confirmed.body.user.deletionScheduledAt);
    expect(scheduledAt - Date.now()).toBeGreaterThan(6.9 * 24 * 3600 * 1000);

    // Code ist verbraucht.
    await player.post("/api/auth/account/delete/confirm").set(CSRF_HEADER, await csrf(player)).send({ code: "123456" }).expect(423);

    // Andere Geräte abgemeldet, alles außer Profil/Export/Abbrechen gesperrt.
    await playerOtherDevice.get("/api/auth/me").expect(401);
    await player.get("/api/auth/me").expect(200);
    const blocked = await player.get("/api/events");
    expect(blocked.status).toBe(423);
    expect(blocked.body.error).toBe("konto_loeschung_geplant");
    await player.get("/api/auth/account/export").expect(200);

    // Neu anmelden geht in der Frist.
    const again = request.agent(started!.app);
    await login(again, "spieler");
    expect((await again.get("/api/auth/me").expect(200)).body.user.deletionScheduledAt).toBeTruthy();

    const cancelled = await again
      .post("/api/auth/account/delete/cancel")
      .set(CSRF_HEADER, await csrf(again))
      .send({})
      .expect(200);
    expect(cancelled.body.user.deletionScheduledAt).toBeNull();
    await again.get("/api/events").expect(200);
  });

  it("purges all personal data (core and modules) once the grace period is over", async () => {
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    const userId = await createUser(admin, "spieler");
    const otherId = await createUser(admin, "andere");
    seedModuleData(userId, otherId);

    const player = request.agent(started!.app);
    await login(player, "spieler");
    await scheduleDeletion(player);

    // Vor Ablauf passiert nichts.
    const context = createDb();
    try {
      expect(runDueAccountDeletions(context)).toBe(0);
      expect(runDueAccountDeletions(context, new Date(Date.now() + 8 * 24 * 3600 * 1000))).toBe(1);
    } finally {
      context.sqlite.close();
    }

    const [user] = query<Record<string, unknown>>("SELECT * FROM users WHERE id = ?", userId);
    expect(user.deleted_at).toBeTruthy();
    expect(user.username).not.toBe("spieler");
    expect(user.email).not.toContain("spieler");
    expect(user.display_name).toBeNull();

    expect(query("SELECT id FROM testmod_orders WHERE user_id = ?", userId)).toEqual([]);
    expect(query("SELECT id FROM testmod_order_lines WHERE id = 'l1'")).toEqual([]);
    expect(query<{ helper_user_id: string | null }>("SELECT helper_user_id FROM testmod_orders WHERE id = 'o2'")).toEqual([
      { helper_user_id: null }
    ]);
    expect(query<{ user_id: string | null }>("SELECT user_id FROM testmod_log WHERE id = 'g1'")).toEqual([{ user_id: null }]);
    expect(query("SELECT id FROM sessions WHERE user_id = ?", userId)).toEqual([]);
    expect(query("SELECT id FROM devices WHERE user_id = ?", userId)).toEqual([]);
    expect(query("SELECT id FROM login_challenges WHERE username = 'spieler' OR email = 'spieler@example.test'")).toEqual([]);

    const leaks = query<{ summary: string }>(
      "SELECT summary FROM audit_logs WHERE summary LIKE '%spieler%' OR metadata LIKE '%spieler%' OR actor_username = 'spieler'"
    );
    expect(leaks).toEqual([]);
    // Name eines anderen Benutzers bleibt unverändert.
    expect(query("SELECT id FROM audit_logs WHERE summary LIKE '%andere%'").length).toBeGreaterThan(0);

    await request(started!.app).post("/api/auth/request-code").send({ username: "spieler" }).expect(202);
    await request(started!.app)
      .post("/api/auth/verify-code")
      .send({ username: "spieler", code: "123456" })
      .expect(401);
  });

  it("does not let the only admin delete their account", async () => {
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    const response = await admin.post("/api/auth/account/delete/request").set(CSRF_HEADER, await csrf(admin)).send({});
    expect(response.status).toBe(409);
    expect(response.body.error).toBe("letzter_admin");

    await createUser(admin, "zweitadmin", "admin");
    await scheduleDeletion(admin);
  });

  it("admin deletion also removes module data and no longer logs the email", async () => {
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    const userId = await createUser(admin, "spieler");
    const otherId = await createUser(admin, "andere");
    seedModuleData(userId, otherId);

    await admin.delete(`/api/admin/users/${userId}`).set(CSRF_HEADER, await csrf(admin)).expect(204);
    expect(query("SELECT id FROM testmod_orders WHERE user_id = ?", userId)).toEqual([]);
    expect(query("SELECT id FROM audit_logs WHERE metadata LIKE '%spieler@example.test%'")).toEqual([]);
  });

  it("blocks locked accounts also with mixed-case or doubled-slash paths", async () => {
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    await createUser(admin, "spieler");
    const player = request.agent(started!.app);
    await login(player, "spieler");
    await scheduleDeletion(player);
    expect((await player.get("/API/events")).status).toBe(423);
    expect((await player.get("/Api/main-events")).status).toBe(423);
    expect((await player.get("//api/events")).status).not.toBe(200);
  });

  it("burns the deletion code after five wrong attempts", async () => {
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    await createUser(admin, "spieler");
    const player = request.agent(started!.app);
    await login(player, "spieler");
    await player.post("/api/auth/account/delete/request").set(CSRF_HEADER, await csrf(player)).send({}).expect(202);
    // IP auf die Allowlist: das IP-Rate-Limit greift dann nicht, die Sperre am Code trotzdem.
    const context = createDb();
    context.sqlite
      .prepare("INSERT INTO rate_limit_allowlist (id, ip_or_cidr, note, created_at, updated_at) VALUES ('a', '127.0.0.1', 't', 'x', 'x')")
      .run();
    context.sqlite.close();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await player.post("/api/auth/account/delete/confirm").set(CSRF_HEADER, await csrf(player)).send({ code: "000000" });
    }
    const late = await player.post("/api/auth/account/delete/confirm").set(CSRF_HEADER, await csrf(player)).send({ code: "123456" });
    expect(late.status).not.toBe(200);
    expect((await player.get("/api/auth/me")).body.user.deletionScheduledAt).toBeNull();
  });

  it("keeps other people's names in the audit log and drops renamed names of the deleted user", async () => {
    const admin = request.agent(started!.app);
    await login(admin, "hauptadmin");
    const userId = await createUser(admin, "max");
    await createUser(admin, "maxpower");
    await admin
      .patch(`/api/admin/users/${userId}`)
      .set(CSRF_HEADER, await csrf(admin))
      .send({ username: "maxi", displayName: "Max Alt" })
      .expect(200);
    await admin.delete(`/api/admin/users/${userId}`).set(CSRF_HEADER, await csrf(admin)).expect(204);
    const all = query<{ summary: string; metadata: string | null }>("SELECT summary, metadata FROM audit_logs");
    const text = JSON.stringify(all);
    expect(text).toContain("maxpower");
    expect(text).not.toMatch(/\bmax\b|\bmaxi\b|Max Alt|max@example/);
  });
});
