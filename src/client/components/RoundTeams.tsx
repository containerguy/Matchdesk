import React, { useCallback, useEffect, useState } from "react";
import { requestJson } from "../api/request";
import { getErrorMessage } from "../errors/errors";
import { useI18n } from "../i18n/I18nContext";
import { useEventsChanged } from "../realtime/use-events-changed";
import type { RoundTeamPlayer, RoundTeams as RoundTeamsData } from "../types/core";

const MAX_WISHES = 2;
const MAX_TEAMS = 16;
const SKILLS = [1, 2, 3, 4, 5];

function acceptsReason(reason: string | null) {
  return reason === null || reason.startsWith("round_teams") || reason === "participation_updated";
}

interface RoundTeamsProps {
  roundId: string;
  isActive: boolean;
}

/**
 * Teams einer Runde im Bereich „Details & Server“: alle sehen die ausgelosten Teams, Mitspieler
 * wählen Wunschpartner, Orgas setzen Spielstärken, losen aus, verschieben und lösen Teams auf.
 */
export function RoundTeams({ roundId, isActive }: RoundTeamsProps) {
  const { t, locale } = useI18n();
  const [data, setData] = useState<RoundTeamsData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [teamCount, setTeamCount] = useState(2);
  const [useSkill, setUseSkill] = useState(true);
  const [wishDraft, setWishDraft] = useState<string[] | null>(null);

  const load = useCallback(async () => {
    const response = await requestJson<{ roundTeams: RoundTeamsData }>(`/api/events/${roundId}/teams`);
    setData(response.roundTeams);
    if (response.roundTeams.teams) {
      setTeamCount(response.roundTeams.teams.teamCount);
      setUseSkill(response.roundTeams.teams.useSkill);
    }
  }, [roundId]);

  useEffect(() => {
    load().catch((caught) => setError(getErrorMessage(caught, locale)));
  }, [load, locale]);

  useEventsChanged(() => {
    load().catch(() => undefined);
  }, acceptsReason);

  async function send(path: string, method: string, body?: unknown) {
    setBusy(true);
    setError("");
    try {
      const response = await requestJson<{ roundTeams: RoundTeamsData } | undefined>(`/api/events/${roundId}/teams${path}`, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      if (response?.roundTeams) {
        setData(response.roundTeams);
      } else {
        await load();
      }
      return true;
    } catch (caught) {
      setError(getErrorMessage(caught, locale));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return error ? (
      <p className="error" role="alert">
        {error}
      </p>
    ) : null;
  }

  const drawn = data.teams;
  const playerCount = data.players.length;
  const maxTeams = Math.min(MAX_TEAMS, Math.max(2, playerCount));
  const teamOptions = Array.from({ length: maxTeams - 1 }, (_, index) => index + 2);
  const others = data.players.filter((player) => !isSelf(player, data));
  const wishes = wishDraft ?? data.myWishes;
  const showSkill = data.canRateSkills;

  function memberLabel(player: RoundTeamPlayer) {
    return showSkill && player.skill ? `${player.name} (${player.skill})` : player.name;
  }

  function moveSelect(player: RoundTeamPlayer, current: number | null) {
    if (!data?.canManage || !drawn || !isActive) {
      return null;
    }
    return (
      <select
        aria-label={t("teams.moveAria", { name: player.name })}
        value={current ?? ""}
        disabled={busy}
        onChange={(change) => {
          void send("/members", "PATCH", { userId: player.userId, teamIndex: Number(change.target.value) });
        }}
      >
        {current === null ? <option value="">{t("teams.noTeam")}</option> : null}
        {drawn.teams.map((team) => (
          <option key={team.index} value={team.index}>
            {t("teams.teamN", { n: team.index + 1 })}
          </option>
        ))}
      </select>
    );
  }

  return (
    <section className="round-teams" aria-label={t("teams.aria")}>
      <h4 className="event-conn-label">{t("teams.title")}</h4>

      {drawn ? (
        <>
          <ol className="round-teams-grid">
            {drawn.teams.map((team) => {
              const mine = team.members.some((member) => isSelf(member, data));
              return (
                <li key={team.index} className={`round-team${mine ? " round-team--mine" : ""}`}>
                  <p className="round-team-name">
                    <strong>{t("teams.teamN", { n: team.index + 1 })}</strong>
                    {mine ? <span className="badge badge--ok">{t("teams.yours")}</span> : null}
                    {showSkill && typeof team.skillSum === "number" && drawn.useSkill ? (
                      <span className="muted">{t("teams.skillSum", { sum: team.skillSum })}</span>
                    ) : null}
                  </p>
                  <ul className="round-team-members">
                    {team.members.map((member) => (
                      <li key={member.userId}>
                        <span>{memberLabel(member)}</span>
                        {moveSelect(member, team.index)}
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ol>
          {drawn.unassigned.length > 0 ? (
            <div className="round-team-unassigned">
              <p className="muted">{t("teams.unassigned")}</p>
              <ul className="round-team-members">
                {drawn.unassigned.map((player) => (
                  <li key={player.userId}>
                    <span>{memberLabel(player)}</span>
                    {moveSelect(player, null)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="muted round-teams-meta">
            {drawn.drawnByUsername
              ? t("teams.drawnBy", { name: drawn.drawnByUsername, time: new Date(drawn.drawnAt).toLocaleTimeString(locale === "en" ? "en-US" : "de-DE", { hour: "2-digit", minute: "2-digit" }) })
              : null}
          </p>
        </>
      ) : (
        <p className="muted">{playerCount < 2 ? t("teams.tooFew") : t("teams.notDrawn")}</p>
      )}

      {isActive && data.isJoined && others.length > 0 ? (
        <fieldset className="round-teams-wishes">
          <legend>{t("teams.wishes.legend", { n: MAX_WISHES })}</legend>
          <p className="muted">{t("teams.wishes.hint")}</p>
          <div className="round-teams-checks">
            {others.map((player) => {
              const checked = wishes.includes(player.userId);
              return (
                <label key={player.userId} className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy || (!checked && wishes.length >= MAX_WISHES)}
                    onChange={() =>
                      setWishDraft(checked ? wishes.filter((id) => id !== player.userId) : [...wishes, player.userId])
                    }
                  />
                  {player.name}
                </label>
              );
            })}
          </div>
          {wishDraft ? (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={async () => {
                if (await send("/wishes", "PUT", { partnerUserIds: wishDraft })) {
                  setWishDraft(null);
                }
              }}
            >
              {t("teams.wishes.save")}
            </button>
          ) : null}
        </fieldset>
      ) : null}

      {data.canManage && isActive && playerCount >= 2 ? (
        <div className="round-teams-manage">
          {useSkill && data.canRateSkills ? (
            <details className="round-teams-skills">
              <summary>{t("teams.skills.summary")}</summary>
              <p className="muted">{t("teams.skills.hint")}</p>
              <ul className="round-team-members">
                {data.players.map((player) => (
                  <li key={player.userId}>
                    <span>{player.name}</span>
                    <select
                      aria-label={t("teams.skills.aria", { name: player.name })}
                      value={player.skill ?? ""}
                      disabled={busy}
                      onChange={(change) => {
                        const value = change.target.value;
                        void send("/skills", "PUT", { userId: player.userId, skill: value === "" ? null : Number(value) });
                      }}
                    >
                      <option value="">{t("teams.skills.none")}</option>
                      {SKILLS.map((skill) => (
                        <option key={skill} value={skill}>
                          {skill}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <div className="field-action-row">
            <label>
              {t("teams.count")}
              <select value={teamCount} disabled={busy} onChange={(change) => setTeamCount(Number(change.target.value))}>
                {teamOptions.map((count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ))}
              </select>
            </label>
            <label className="checkbox-label">
              <input type="checkbox" checked={useSkill} disabled={busy} onChange={() => setUseSkill(!useSkill)} />
              {t("teams.useSkill")}
            </label>
          </div>
          <div className="field-action-row">
            <button
              type="button"
              disabled={busy || teamCount > playerCount}
              onClick={() => void send("/draw", "POST", { teamCount, useSkill })}
            >
              {drawn ? t("teams.redraw") : t("teams.draw")}
            </button>
            {drawn ? (
              <button type="button" className="secondary" disabled={busy} onClick={() => void send("", "DELETE")}>
                {t("teams.clear")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function isSelf(player: RoundTeamPlayer, data: RoundTeamsData) {
  return data.selfUserId === player.userId;
}
