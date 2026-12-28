/* @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { EventBoard } from "./EventBoard";
import { createRoundHref, GamesPage, type GameOverviewEntry } from "./GamesPage";
import { I18nProvider } from "../i18n/I18nContext";
import { requestJson } from "../api/request";
import type { ServerStatus, User } from "../types/core";

vi.mock("../api/request", () => ({ requestJson: vi.fn() }));
vi.mock("../lib/BrandingContext", () => ({ useBrandIconSrc: () => "/icon.svg" }));
vi.mock("../lib/useCompactTouchShell", () => ({ useCompactTouchShell: () => false }));
vi.mock("../modules/runtime", () => ({
  ModuleGameNotices: () => null,
  ModuleMenuEntryPage: ({ info }: { info: { id: string } }) => <div data-testid="module-page">{info.id}</div>
}));

const requestMock = vi.mocked(requestJson);

class StubEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_url: string, _init?: unknown) {}
  close() {}
  addEventListener(_type: string, _listener: () => void) {}
}
(globalThis as unknown as { EventSource: typeof StubEventSource }).EventSource = StubEventSource;

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

function makeUser(role: "user" | "manager"): User {
  return {
    id: `u-${role}`,
    phoneNumber: "+491700000000",
    username: role,
    displayName: null,
    email: `${role}@example.test`,
    role,
    notificationsEnabled: false,
    locale: "de",
    deletedAt: null
  } as unknown as User;
}

const games: GameOverviewEntry[] = [
  {
    title: "Counter-Strike 2",
    titleNorm: "counterstrike2",
    inCatalog: true,
    server: null,
    rounds: { total: 3, inScope: 1, active: 1, lastPlayedAt: "2026-12-20T18:00:00.000Z" },
    ownership: { ownerCount: 6, circleSize: 8, owners: ["Anna", "Ben", "Cara", "Dora", "Emil", "Fritz"], steamAppId: "730" },
    interest: { count: 2, mine: false, names: ["Anna", "Ben"] }
  },
  {
    title: "Minecraft Bedrock",
    titleNorm: "minecraftbedrock",
    inCatalog: true,
    server: { id: "b-mc", displayTitle: "Minecraft Bedrock", host: "mc.lan.example", port: 19132, connectScheme: "bedrock" },
    rounds: { total: 0, inScope: 0, active: 0, lastPlayedAt: null },
    ownership: null,
    interest: { count: 0, mine: false, names: [] }
  },
  {
    title: "Quake III",
    titleNorm: "quakeiii",
    inCatalog: false,
    server: null,
    rounds: { total: 1, inScope: 0, active: 0, lastPlayedAt: "2026-11-02T18:00:00.000Z" },
    ownership: { ownerCount: 1, circleSize: 8, owners: null, steamAppId: null },
    interest: { count: 0, mine: false, names: [] }
  }
];

const bedrockStatus = {
  bindingId: "b-mc",
  ampInstanceId: "i",
  ampInstanceName: "Bedrock01",
  instanceRunning: true,
  running: true,
  appState: "Ready",
  game: "Minecraft",
  players: 2,
  maxPlayers: 10,
  host: "mc.lan.example",
  connectIp: null,
  port: 19132,
  connectScheme: "bedrock",
  error: null
} as unknown as ServerStatus;

const puts: Array<Record<string, unknown>> = [];

function installRequests() {
  puts.length = 0;
  requestMock.mockImplementation(async (url: string, options?: RequestInit) => {
    if (url === "/api/games/interest" && options?.method === "PUT") {
      const body = JSON.parse(String(options.body)) as Record<string, unknown>;
      puts.push(body);
      return { interest: { count: 3, mine: true, names: ["Anna", "Ben", "Manager"] } };
    }
    if (url === "/api/games/overview") return { mainEventId: "lan", games };
    if (url.startsWith("/api/integrations/amp/status")) return { servers: [bedrockStatus] };
    if (url === "/api/events") return { events: [] };
    if (url === "/api/main-events") return { mainEvents: [] };
    if (url === "/api/integrations/amp/bindings") return { bindings: [] };
    throw new Error(`unexpected ${url}`);
  });
}

async function render(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(<I18nProvider locale="de">{element}</I18nProvider>);
    await flush();
  });
  return {
    container,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
        await flush();
      });
      container.remove();
    }
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("Seite „Spiele“", () => {
  it("zeigt Browserspiele und PC-Spiele mit Server, Runden und Filter", async () => {
    installRequests();
    const arena = {
      slug: "arena",
      info: {} as never,
      entry: { path: "", label: "Spiele", description: "Herausfordern", icon: null, order: 10, section: "games" }
    };
    const quiz = { slug: "quiz", info: {} as never, entry: { path: "", label: "Quiz", icon: null, order: 20, section: "games" } };
    const rendered = await render(
      <GamesPage entries={[arena as never, quiz as never]} currentUser={makeUser("manager")} locale="de" ampIntegrationEnabled />
    );
    const text = rendered.container.textContent ?? "";
    expect(text).toContain("Direkt hier spielen");
    expect(text).toContain("Zusammen am PC spielen");
    expect(rendered.container.querySelector('a.games-tile[href="#games/arena"]')).toBeTruthy();

    const cards = Array.from(rendered.container.querySelectorAll(".games-pc-card"));
    // Meistbesessene zuerst
    expect(cards.map((card) => card.querySelector("strong")?.textContent)).toEqual([
      "Counter-Strike 2",
      "Quake III",
      "Minecraft Bedrock"
    ]);
    expect(cards[0]!.textContent).toContain("1 offene Runde");
    expect(cards[0]!.textContent).toContain("6 von 8 haben es");
    expect(cards[0]!.textContent).toContain("Anna, Ben, Cara, Dora und 2 weitere");
    expect(cards[1]!.textContent).toContain("1 von 8 haben es");
    expect(cards[1]!.textContent).toContain("Zuletzt gespielt am");
    // Server läuft: Verbinden-Link aus der Bindung
    expect(cards[2]!.textContent).toContain("Server läuft");
    expect(cards[2]!.querySelector('a[href^="minecraft://"]')).toBeTruthy();
    // Orga darf Runden anlegen
    expect(cards[1]!.querySelector(`a[href="${createRoundHref("Quake III")}"]`)).toBeTruthy();

    const ownedFilter = Array.from(rendered.container.querySelectorAll(".games-filter button")).find(
      (button) => button.textContent === "Viele haben es"
    ) as HTMLButtonElement;
    await act(async () => {
      ownedFilter.click();
      await flush();
    });
    expect(Array.from(rendered.container.querySelectorAll(".games-pc-card__head strong")).map((el) => el.textContent)).toEqual([
      "Counter-Strike 2"
    ]);

    const serverFilter = Array.from(rendered.container.querySelectorAll(".games-filter button")).find(
      (button) => button.textContent === "Mit Server"
    ) as HTMLButtonElement;
    await act(async () => {
      serverFilter.click();
      await flush();
    });
    expect(Array.from(rendered.container.querySelectorAll(".games-pc-card__head strong")).map((el) => el.textContent)).toEqual([
      "Minecraft Bedrock"
    ]);
    await rendered.cleanup();
  });

  it("bettet ein einzelnes Spiele-Modul direkt oben ein", async () => {
    installRequests();
    const arena = { slug: "arena", info: { id: "arena" }, entry: { path: "", label: "Spiele", icon: null, order: 10, section: "games" } };
    const rendered = await render(<GamesPage entries={[arena as never]} currentUser={makeUser("user")} locale="de" ampIntegrationEnabled />);
    expect(rendered.container.querySelector('[data-testid="module-page"]')?.textContent).toBe("arena");
    expect(rendered.container.textContent).not.toContain("Direkt hier spielen");
    expect(rendered.container.textContent).toContain("Zusammen am PC spielen");
    await rendered.cleanup();
  });

  it("setzt „Ich hätte Lust“ im Event der Übersicht", async () => {
    installRequests();
    const rendered = await render(<GamesPage entries={[]} currentUser={makeUser("user")} locale="de" ampIntegrationEnabled={false} />);
    const card = rendered.container.querySelectorAll(".games-pc-card")[0]!;
    expect(card.textContent).toContain("2 hätten Lust");
    const toggle = card.querySelector(".games-interest-toggle") as HTMLButtonElement;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      toggle.click();
      await flush();
    });
    expect(puts).toEqual([{ title: "Counter-Strike 2", mainEventId: "lan", interested: true }]);
    expect(card.textContent).toContain("3 hätten Lust");
    expect((card.querySelector(".games-interest-toggle") as HTMLButtonElement).getAttribute("aria-pressed")).toBe("true");
    await rendered.cleanup();
  });

  it("zeigt Teilnehmern ohne Recht keinen Knopf „Runde anlegen“ und ohne Spiele-Modul keinen oberen Bereich", async () => {
    installRequests();
    const rendered = await render(<GamesPage entries={[]} currentUser={makeUser("user")} locale="de" ampIntegrationEnabled={false} />);
    const text = rendered.container.textContent ?? "";
    expect(text).not.toContain("Direkt hier spielen");
    expect(text).toContain("Gemeinsam spielen");
    expect(text).not.toContain("Runde anlegen");
    // AMP aus: kein Statusabruf
    expect(requestMock.mock.calls.some(([url]) => String(url).includes("/api/integrations/amp/"))).toBe(false);
    await rendered.cleanup();
  });

  it("öffnet in der Rundenübersicht das Formular mit dem Spiel aus dem Link", async () => {
    installRequests();
    window.history.replaceState(null, "", createRoundHref("Quake III"));
    const rendered = await render(
      <EventBoard currentUser={makeUser("manager")} mode="manager" gameCatalog={["Counter-Strike 2"]} createTitle="Quake III" />
    );
    const input = rendered.container.querySelector("form.event-form input[aria-label='Spieltitel']") as HTMLInputElement;
    expect(input?.value).toBe("Quake III");
    expect(window.location.hash).toBe("#events");
    await rendered.cleanup();
  });
});
