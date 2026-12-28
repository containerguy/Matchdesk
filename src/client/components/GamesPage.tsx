import { useEffect, useMemo, useState } from "react";
import { requestJson } from "../api/request";
import { buildConnectAction } from "../gameservers/connect-link";
import { useServerStatus } from "../gameservers/use-server-status";
import { useI18n } from "../i18n/I18nContext";
import { ModuleMenuEntryPage, type ModuleMenuEntry } from "../modules/runtime";
import { NAV_ICONS } from "../navigation/icons";
import { hasPermissionAnywhere } from "../permissions";
import type { ServerStatus, User } from "../types/core";

/** Ein Spiel aus `GET /api/games/overview` (Spielkatalog, Gameserver, bisherige Runden). */
export type GameOverviewEntry = {
  title: string;
  titleNorm: string;
  inCatalog: boolean;
  server: { id: string; displayTitle: string; host: string; port: number; connectScheme: ServerStatus["connectScheme"] } | null;
  rounds: { total: number; inScope: number; active: number; lastPlayedAt: string | null };
  /** Besitz laut Modul „Spielt gerade“ (Steam-Bibliothek, Agent); null = unbekannt. */
  ownership: { ownerCount: number; circleSize: number | null; owners: string[] | null; steamAppId: string | null } | null;
  /** „Ich hätte Lust“ im gewählten Event. */
  interest: GameInterest;
};

export type GameInterest = { count: number; mine: boolean; names: string[] };

type Filter = "all" | "owned" | "server" | "catalog" | "played";
const FILTERS: Filter[] = ["all", "owned", "server", "catalog", "played"];
/** So viele Namen stehen auf der Karte, der Rest als „+n“. */
const OWNER_NAMES_SHOWN = 4;

/** Mindestens die Hälfte der Leute mit bekannter Bibliothek hat das Spiel. */
function ownedByMany(game: GameOverviewEntry) {
  const own = game.ownership;
  return Boolean(own && own.circleSize && own.ownerCount * 2 >= own.circleSize);
}

/** Link, der die Rundenübersicht mit vorausgefülltem Spiel öffnet (siehe `EventBoard` `createTitle`). */
export function createRoundHref(title: string) {
  return `#events/neu/${encodeURIComponent(title)}`;
}

function matchesFilter(game: GameOverviewEntry, filter: Filter) {
  switch (filter) {
    case "owned":
      return ownedByMany(game);
    case "server":
      return game.server !== null;
    case "catalog":
      return game.inCatalog;
    case "played":
      return game.rounds.total > 0;
    default:
      return true;
  }
}

type ServerState = "off" | "on" | "sleep" | "starting" | "error" | "loading";

function serverState(status: ServerStatus | undefined): ServerState {
  if (!status) return "loading";
  if (status.error) return "error";
  if (status.appState === "Sleeping" || status.appState === "PreparingForSleep") return "sleep";
  if (status.running) return "on";
  if (["Starting", "Restarting", "PreStart", "Configuring", "Installing", "Updating"].includes(status.appState)) return "starting";
  return "off";
}

function GameServerLine({ server, status }: { server: NonNullable<GameOverviewEntry["server"]>; status: ServerStatus | undefined }) {
  const { t } = useI18n();
  const state = serverState(status);
  const label = t(state === "loading" ? "events.server.status.loading" : `events.server.status.${state}`);
  // Verbinden nur, wenn man wirklich drauf kann (läuft oder wacht beim Verbinden auf).
  const connect = status && (state === "on" || state === "sleep") ? buildConnectAction(status) : null;
  return (
    <div className="games-pc-server">
      <span className="games-pc-server__state">
        <span className={`server-dot server-dot--${state === "loading" ? "off" : state}`} aria-hidden="true" />
        {label}
        {status && status.players !== null && state === "on"
          ? ` · ${t("events.server.players", { players: status.players, max: status.maxPlayers ?? "–" })}`
          : ""}
      </span>
      {connect ? (
        <span className="games-pc-server__connect">
          {connect.kind === "link" ? (
            <a className="button-link" href={connect.href}>
              {t("events.server.connect")}
            </a>
          ) : null}
          <code className="server-endpoint">{connect.text}</code>
        </span>
      ) : (
        <code className="server-endpoint muted">{`${server.host}:${server.port}`}</code>
      )}
    </div>
  );
}

function OwnershipLine({ ownership }: { ownership: NonNullable<GameOverviewEntry["ownership"]> }) {
  const { t } = useI18n();
  const count =
    ownership.circleSize && ownership.circleSize >= ownership.ownerCount
      ? t("main.games.owners.ofCircle", { n: ownership.ownerCount, total: ownership.circleSize })
      : ownership.ownerCount === 1
        ? t("main.games.owners.one")
        : t("main.games.owners.count", { n: ownership.ownerCount });
  const names = ownership.owners ?? [];
  const shown = names.slice(0, OWNER_NAMES_SHOWN).join(", ");
  const rest = names.length - OWNER_NAMES_SHOWN;
  return (
    <p className="games-pc-owners" title={names.length > OWNER_NAMES_SHOWN ? names.join(", ") : undefined}>
      <strong>{count}</strong>
      {shown ? <span className="muted">{` · ${shown}${rest > 0 ? ` ${t("main.games.owners.more", { n: rest })}` : ""}`}</span> : null}
    </p>
  );
}

function InterestLine({ interest }: { interest: GameInterest }) {
  const { t } = useI18n();
  if (interest.count === 0) return null;
  const shown = interest.names.slice(0, OWNER_NAMES_SHOWN).join(", ");
  const rest = interest.names.length - OWNER_NAMES_SHOWN;
  return (
    <p className="games-pc-interest" title={rest > 0 ? interest.names.join(", ") : undefined}>
      <strong>{interest.count === 1 ? t("main.games.interest.one") : t("main.games.interest.count", { n: interest.count })}</strong>
      {shown ? <span className="muted">{` · ${shown}${rest > 0 ? ` ${t("main.games.owners.more", { n: rest })}` : ""}`}</span> : null}
    </p>
  );
}

function GameCard({
  game,
  status,
  canCreateRound,
  interestBusy,
  onToggleInterest
}: {
  game: GameOverviewEntry;
  status: ServerStatus | undefined;
  canCreateRound: boolean;
  interestBusy: boolean;
  onToggleInterest: () => void;
}) {
  const { t, locale } = useI18n();
  const lastPlayed = game.rounds.lastPlayedAt
    ? new Date(game.rounds.lastPlayedAt).toLocaleDateString(locale === "en" ? "en-GB" : "de-DE", {
        day: "numeric",
        month: "short",
        year: "numeric"
      })
    : null;
  return (
    <li className="games-pc-card">
      <div className="games-pc-card__head">
        <strong>{game.title}</strong>
        {game.inCatalog ? <span className="games-pc-badge">{t("main.games.badge.catalog")}</span> : null}
      </div>
      <p className="muted games-pc-card__rounds">
        {game.rounds.active > 0
          ? game.rounds.active === 1
            ? t("main.games.rounds.activeOne")
            : t("main.games.rounds.active", { n: game.rounds.active })
          : lastPlayed
            ? t("main.games.rounds.lastPlayed", { date: lastPlayed })
            : t("main.games.rounds.never")}
      </p>
      {game.ownership ? <OwnershipLine ownership={game.ownership} /> : null}
      {game.server ? <GameServerLine server={game.server} status={status} /> : null}
      <InterestLine interest={game.interest} />
      <div className="games-pc-card__actions">
        <button
          type="button"
          className={`secondary games-interest-toggle${game.interest.mine ? " mode-active" : ""}`}
          aria-pressed={game.interest.mine}
          disabled={interestBusy}
          onClick={onToggleInterest}
        >
          {game.interest.mine ? t("main.games.interest.mine") : t("main.games.interest.add")}
        </button>
        {game.rounds.active > 0 ? (
          <a className="button-link secondary" href="#events">
            {t("main.games.action.toRounds")}
          </a>
        ) : null}
        {canCreateRound ? (
          <a className="button-link secondary" href={createRoundHref(game.title)}>
            {t("main.games.action.createRound")}
          </a>
        ) : null}
      </div>
    </li>
  );
}

/** Bereich „Zusammen am PC spielen“: Spiele aus Katalog, Gameservern und Runden mit Filter. */
function PcGames({ currentUser, ampIntegrationEnabled }: { currentUser: User; ampIntegrationEnabled: boolean }) {
  const { t } = useI18n();
  const [games, setGames] = useState<GameOverviewEntry[] | null>(null);
  const [scopeMainEventId, setScopeMainEventId] = useState<string | null>(null);
  const [busyTitle, setBusyTitle] = useState<string | null>(null);
  const [interestError, setInterestError] = useState(false);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const hasServers = Boolean(games?.some((game) => game.server));
  const { byBinding } = useServerStatus(ampIntegrationEnabled && hasServers, currentUser.id);
  const canCreateRound = hasPermissionAnywhere(currentUser, "rounds.create");

  useEffect(() => {
    let cancelled = false;
    setError(false);
    requestJson<{ mainEventId: string | null; games: GameOverviewEntry[] }>("/api/games/overview")
      .then((result) => {
        if (cancelled) return;
        setGames(result.games);
        setScopeMainEventId(result.mainEventId);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser.id, currentUser.currentMainEventId]);

  async function toggleInterest(game: GameOverviewEntry) {
    setBusyTitle(game.titleNorm);
    setInterestError(false);
    try {
      const result = await requestJson<{ interest: GameInterest }>("/api/games/interest", {
        method: "PUT",
        body: JSON.stringify({ title: game.title, mainEventId: scopeMainEventId, interested: !game.interest.mine })
      });
      setGames((current) =>
        (current ?? []).map((entry) => (entry.titleNorm === game.titleNorm ? { ...entry, interest: result.interest } : entry))
      );
    } catch {
      setInterestError(true);
    } finally {
      setBusyTitle(null);
    }
  }

  const available = useMemo(() => FILTERS.filter((entry) => (games ?? []).some((game) => matchesFilter(game, entry))), [games]);
  // Nach neuem Laden (anderes Event) kann der gewählte Filter leer sein; dann gilt wieder „Alle“.
  const activeFilter: Filter = available.includes(filter) ? filter : "all";
  // Meistbesessene zuerst (im gewählten Event), danach alphabetisch wie vom Server geliefert.
  const visible = useMemo(
    () =>
      (games ?? [])
        .filter((game) => matchesFilter(game, activeFilter))
        .map((game, index) => ({ game, index }))
        .sort((a, b) => (b.game.ownership?.ownerCount ?? 0) - (a.game.ownership?.ownerCount ?? 0) || a.index - b.index)
        .map(({ game }) => game),
    [games, activeFilter]
  );

  return (
    <section className="page-card games-section" aria-labelledby="games-pc-title">
      <h2 id="games-pc-title">{t("main.games.pc.title")}</h2>
      <p className="muted">{t("main.games.pc.hint")}</p>
      {error ? <p className="error">{t("main.games.loadError")}</p> : null}
      {interestError ? <p className="error">{t("main.games.interest.error")}</p> : null}
      {games && games.length === 0 ? <p className="empty-state">{t("main.games.pc.empty")}</p> : null}
      {games && games.length > 0 ? (
        <>
          {available.length > 2 ? (
            <div className="games-filter" role="group" aria-label={t("main.games.filter.aria")}>
              {available.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  className={`secondary${activeFilter === entry ? " mode-active" : ""}`}
                  aria-pressed={activeFilter === entry}
                  onClick={() => setFilter(entry)}
                >
                  {t(`main.games.filter.${entry}`)}
                </button>
              ))}
            </div>
          ) : null}
          <ul className="games-pc-grid">
            {visible.map((game) => (
              <GameCard
                key={game.titleNorm}
                game={game}
                status={game.server ? byBinding[game.server.id] : undefined}
                canCreateRound={canCreateRound}
                interestBusy={busyTitle === game.titleNorm}
                onToggleInterest={() => void toggleInterest(game)}
              />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

/**
 * Seite „Spiele“ (`#games`): oben die eingebetteten Spiele der Module (Manifest `section: "games"`),
 * darunter Spiele zum gemeinsamen Spielen am PC. Gibt es genau ein Spiele-Modul (heute „arena“),
 * steht dessen Seite oben direkt auf der Seite, wie vor dem PC-Bereich; mehrere erscheinen als Kacheln.
 */
export function GamesPage({
  entries,
  currentUser,
  locale,
  ampIntegrationEnabled
}: {
  entries: ModuleMenuEntry[];
  currentUser: User;
  locale: string;
  ampIntegrationEnabled: boolean;
}) {
  const { t } = useI18n();
  const single = entries.length === 1 ? entries[0]! : null;
  return (
    <div className="games-page">
      {single ? (
        <ModuleMenuEntryPage info={single.info} entry={single.entry} locale={locale} user={currentUser} subPath="" bare />
      ) : (
        <h1 className="games-page__title">{t("main.route.games.title")}</h1>
      )}
      {entries.length > 1 ? (
        <section className="page-card games-section" aria-labelledby="games-embedded-title">
          <h2 id="games-embedded-title">{t("main.games.embedded.title")}</h2>
          <p className="muted">{t("main.games.embedded.hint")}</p>
          <ul className="games-grid">
            {entries.map(({ entry, slug }) => (
              <li key={slug}>
                <a className="games-tile" href={`#games/${slug}`}>
                  <svg className="games-tile__icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d={entry.icon ?? NAV_ICONS.games} fill="currentColor" />
                  </svg>
                  <strong>{entry.label}</strong>
                  {entry.description ? <span className="muted">{entry.description}</span> : null}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <PcGames currentUser={currentUser} ampIntegrationEnabled={ampIntegrationEnabled} />
    </div>
  );
}
