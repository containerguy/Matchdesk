import { randomUUID } from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { bootstrapAdmin } from "../src/server/db/bootstrap-admin";
import { createMatchdeskApp } from "../src/server/app";

let server: http.Server;
let closeApp: () => Promise<void>;
let baseUrl: string;
const shotDir = process.env.MATCHDESK_E2E_SHOTS;

test.beforeAll(async () => {
  process.env.MATCHDESK_DB_PATH = path.join(os.tmpdir(), `matchdesk-e2e-voice-${randomUUID()}.sqlite`);
  process.env.MATCHDESK_ADMIN_PHONE = "+491701234567";
  process.env.MATCHDESK_ADMIN_USERNAME = "hauptadmin";
  process.env.MATCHDESK_ADMIN_EMAIL = "hauptadmin@example.test";
  process.env.MATCHDESK_MAIL_MODE = "console";
  process.env.MATCHDESK_DEV_LOGIN_CODE = "123456";
  delete process.env.MATCHDESK_STORAGE_BACKEND;
  await bootstrapAdmin();
  const started = await createMatchdeskApp();
  closeApp = started.close;
  server = started.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to start test server");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeApp();
});

async function login(page: Page, username: string) {
  await page.goto(`${baseUrl}/#login`);
  await page.getByLabel("Username oder E-Mail").fill(username);
  await page.getByRole("button", { name: "Code senden" }).click();
  await page.getByLabel("Einmalcode").fill("123456");
  const deviceName = page.getByLabel("Gerätename");
  if (await deviceName.isVisible()) await deviceName.fill("Browser");
  await page.getByRole("button", { name: "Einloggen" }).click();
  await page.goto(`${baseUrl}/#login/konto`);
  await expect(page.getByRole("region", { name: "Aktuelle Anmeldung" })).toContainText(username);
}

async function api(page: Page, method: string, url: string, body: unknown) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const csrf = (await (await fetch("/api/auth/csrf")).json()).token as string;
      const response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json", "x-matchdesk-csrf": csrf },
        body: JSON.stringify(body)
      });
      return { status: response.status, json: await response.json() };
    },
    { method, url, body }
  );
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 }
]) {
  test(`Sprachkanal: Knopf an der Runde, Vorgabe vom Event (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await login(page, "hauptadmin");
    const created = await api(page, "POST", "/api/main-events", {
      name: `LAN ${viewport.name}`,
      voiceUrl: "https://discord.gg/lanparty"
    });
    expect(created.status).toBe(201);
    const mainEventId = created.json.mainEvent.id as string;
    expect((await api(page, "POST", `/api/main-events/${mainEventId}/start`, {})).status).toBe(200);
    const base = {
      startMode: "scheduled",
      startsAt: new Date(Date.now() + 3_600_000).toISOString(),
      minPlayers: 2,
      maxPlayers: 8,
      mainEventId
    };
    expect((await api(page, "POST", "/api/events", { ...base, gameTitle: `Quake ${viewport.name}` })).status).toBe(201);
    expect(
      (
        await api(page, "POST", "/api/events", {
          ...base,
          gameTitle: `CS ${viewport.name}`,
          voiceUrl: "ts3server://ts.example.org?channel=CS"
        })
      ).status
    ).toBe(201);

    await page.goto(`${baseUrl}/#events`);
    const quakeRow = page.locator(".event-row", { hasText: `Quake ${viewport.name}` });
    const discord = quakeRow.getByRole("link", { name: "Sprachkanal öffnen: Discord" }).first();
    await expect(discord).toBeVisible();
    await expect(discord).toHaveAttribute("href", "https://discord.gg/lanparty");
    await expect(discord).toHaveAttribute("target", "_blank");
    const csRow = page.locator(".event-row", { hasText: `CS ${viewport.name}` });
    await expect(csRow.getByRole("link", { name: "Sprachkanal öffnen: TeamSpeak" }).first()).toHaveAttribute(
      "href",
      "ts3server://ts.example.org?channel=CS"
    );
    if (shotDir) await page.screenshot({ path: path.join(shotDir, `${viewport.name}-runden.png`), fullPage: true });

    // Details: Hinweis auf die Event-Vorgabe und Feld für einen eigenen Kanal.
    await quakeRow.getByRole("button", { name: "Mehr" }).click();
    await quakeRow.getByRole("button", { name: "Details" }).first().click();
    await expect(quakeRow.getByText("Vorgabe des Events", { exact: false }).first()).toBeVisible();
    await quakeRow.getByLabel("Sprachkanal-Link (optional)").fill("javascript:alert(1)");
    await expect(quakeRow.getByRole("button", { name: "Sprachkanal speichern" })).toBeDisabled();
    await quakeRow.getByLabel("Sprachkanal-Link (optional)").fill("mumble://mumble.example.org/Quake");
    if (shotDir) await quakeRow.screenshot({ path: path.join(shotDir, `${viewport.name}-details.png`) });
    await quakeRow.getByRole("button", { name: "Sprachkanal speichern" }).click();
    await expect(page.getByText("Sprachkanal gespeichert.")).toBeVisible();
    await expect(
      page.locator(".event-row", { hasText: `Quake ${viewport.name}` }).getByRole("link", { name: "Sprachkanal öffnen: Mumble" }).first()
    ).toBeVisible();
  });
}
