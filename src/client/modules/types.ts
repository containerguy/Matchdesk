import type React from "react";
import type { MainEventParticipation, User } from "../types/core";

export type ModuleMenuSection = "mitmachen" | "games";

/** Was GET /api/modules je aktivem Modul liefert. */
export type RuntimeModuleInfo = {
  id: string;
  version: string;
  name: string;
  clientUrl: string | null;
  adminPage: boolean;
  /** Eigener Profilbereich (`#login/m-<id>`), falls das Modul einen hat. */
  profile?: { label: string; order: number } | null;
  /** Zeigt `Notice` oben auf der Startseite. */
  startNotice?: boolean;
  /** Zeigt `EventNotice` in jeder Event-Karte unter „Events". */
  eventNotice?: boolean;
  /** Zeigt `GameNotice` bei jeder Runde und in `host.GameNotices` anderer Module. */
  gameNotice?: boolean;
  permissions: string[];
  menu: Array<{
    path: string;
    label: string;
    icon: string | null;
    order: number;
    /** Sammelseite: `mitmachen` (Standard) oder `games` (Hauptmenüpunkt „Spiele“). Ältere Kerne lassen das Feld weg. */
    section?: ModuleMenuSection;
    description?: string | null;
  }>;
  i18n: { de: Record<string, string>; en: Record<string, string> };
};

/**
 * Schnittstelle des Kerns für den Client-Teil eines Moduls (`client.mjs`).
 *
 * `client.mjs` exportiert als default eine Funktion `(host) => ModuleClientDefinition`.
 * React kommt vom Kern (`host.React`), damit es nur eine React-Instanz gibt.
 */
export type ModuleClientHost = {
  id: string;
  version: string;
  matchdeskApi: number;
  React: typeof React;
  locale: string;
  /** Übersetzung aus i18n/<locale>.json des Moduls, mit {platzhalter}. */
  t: (key: string, vars?: Record<string, string | number>) => string;
  /** fetch auf /api/m/<id><path> mit Anmeldung und CSRF; wirft bei Fehlern. */
  api: <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
  /** Hört auf `ctx.realtime.broadcast(event, data)` des eigenen Server-Teils. */
  onRealtime: (event: string, handler: (data: unknown) => void) => () => void;
  /**
   * Hinweiszeilen anderer Module zu einem Spiel (Manifest `gameNotice`), z. B. „5 von 8 besitzen es“.
   * Zum Einbetten in die eigene Oberfläche, etwa bei Spiel-Abstimmungen. Fehlt bei Kernen bis 0.24.
   */
  GameNotices?: React.ComponentType<ModuleGameNoticesProps>;
};

/** Props von `host.GameNotices`. */
export type ModuleGameNoticesProps = {
  gameTitle: string;
  /** Event, auf das sich die Angabe bezieht (z. B. nur dessen Teilnehmer zählen); null = alle. */
  mainEventId?: string | null;
};

export type ModulePageProps = {
  /** Menüpfad aus dem Manifest ("" = Startseite). */
  path: string;
  /** Rest des Hashes hinter #mitmachen/<id>/<path>/ bzw. #games/<id>/<path>/ */
  subPath: string;
  user: User;
  permissions: string[];
};

export type ModuleAdminProps = {
  user: User;
  settings: Record<string, unknown>;
  reloadSettings: () => void;
};

export type ModuleProfileProps = { user: User };

export type ModuleNoticeProps = { user: User };

export type ModuleEventNoticeProps = {
  user: User;
  mainEventId: string;
  myParticipation: MainEventParticipation | null;
  permissions: string[];
};

export type ModuleGameNoticeProps = {
  user: User;
  gameTitle: string;
  mainEventId: string | null;
  /** Runde, wenn die Zeile in einer Runde steht; sonst null (z. B. in einer Abstimmung). */
  gameEventId: string | null;
  /** „Dabei“ in der Runde (null außerhalb von Runden). Ändert sich die Zahl, rendert der Slot neu. */
  joinedCount: number | null;
  permissions: string[];
};

/** Kiosk-Tafel eines Moduls, wie GET /api/kiosk/events sie unter `modules` liefert. */
export type KioskModulePanel = {
  id: string;
  version: string;
  name: string;
  clientUrl: string | null;
  i18n: { de: Record<string, string>; en: Record<string, string> };
  /** Was das Modul über ctx.kiosk.provide geliefert hat. */
  data: unknown;
};

/**
 * Props der Kiosk-Tafel (Manifest `kiosk`). Der Kiosk läuft ohne Anmeldung: `host.api` hat dort
 * keine Sitzung, alle Daten kommen über `data` (alle 30 Sekunden neu).
 */
export type ModuleKioskProps = {
  data: unknown;
  /** Gewähltes Event des Kiosks, sonst null (alle laufenden Events). */
  mainEvent: { id: string; name: string } | null;
};

export type ModuleClientDefinition = {
  Page?: React.ComponentType<ModulePageProps>;
  Admin?: React.ComponentType<ModuleAdminProps>;
  /** Bereich im Profil (Manifest `profile`). */
  Profile?: React.ComponentType<ModuleProfileProps>;
  /** Hinweis auf der Startseite (Manifest `startNotice`); rendert `null`, wenn nichts zu sagen ist. */
  Notice?: React.ComponentType<ModuleNoticeProps>;
  /** Hinweiszeile in einer Event-Karte (Manifest `eventNotice`); rendert `null`, wenn nichts zu sagen ist. */
  EventNotice?: React.ComponentType<ModuleEventNoticeProps>;
  /** Hinweiszeile zu einem Spiel (Manifest `gameNotice`); rendert `null`, wenn nichts zu sagen ist. */
  GameNotice?: React.ComponentType<ModuleGameNoticeProps>;
  /** Tafel im Kiosk (Manifest `kiosk`); rendert `null`, wenn nichts zu zeigen ist. */
  Kiosk?: React.ComponentType<ModuleKioskProps>;
};

export type ModuleClientFactory = (host: ModuleClientHost) => ModuleClientDefinition;
