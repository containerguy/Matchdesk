// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { RoundTeams } from "./RoundTeams";
import { I18nProvider } from "../i18n/I18nContext";
import { requestJson } from "../api/request";
import type { RoundTeams as RoundTeamsData } from "../types/core";

vi.mock("../api/request", () => ({ requestJson: vi.fn() }));
const requestMock = vi.mocked(requestJson);

function data(overrides: Partial<RoundTeamsData>): RoundTeamsData {
  return {
    roundId: "r1",
    selfUserId: "u1",
    canManage: false,
    canRateSkills: false,
    isJoined: true,
    players: [
      { userId: "u1", name: "Anna" },
      { userId: "u2", name: "Ben" },
      { userId: "u3", name: "Cem" },
      { userId: "u4", name: "Dana" }
    ],
    myWishes: [],
    teams: null,
    ...overrides
  };
}

async function render(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<I18nProvider locale="de">{element}</I18nProvider>);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return {
    container,
    cleanup: () => {
      act(() => root.unmount());
      container.remove();
    }
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("RoundTeams", () => {
  it("zeigt die Teams, markiert das eigene und bietet Mitspielern keine Orga-Knöpfe", async () => {
    requestMock.mockResolvedValue({
      roundTeams: data({
        teams: {
          teamCount: 2,
          useSkill: true,
          drawnAt: "2026-12-27T20:00:00.000Z",
          drawnByUsername: "orga",
          teams: [
            { index: 0, members: [{ userId: "u1", name: "Anna" }, { userId: "u3", name: "Cem" }] },
            { index: 1, members: [{ userId: "u2", name: "Ben" }, { userId: "u4", name: "Dana" }] }
          ],
          unassigned: []
        }
      })
    });
    const view = await render(<RoundTeams roundId="r1" isActive />);
    const teams = view.container.querySelectorAll(".round-team");
    expect(teams).toHaveLength(2);
    expect(teams[0].className).toContain("round-team--mine");
    expect(teams[0].textContent).toContain("Dein Team");
    expect(view.container.textContent).not.toContain("Teams auslosen");
    expect(view.container.textContent).not.toContain("Neu auslosen");
    // Wunschpartner: alle außer einem selbst.
    const wishBoxes = view.container.querySelectorAll(".round-teams-wishes input[type=checkbox]");
    expect(wishBoxes).toHaveLength(3);
    view.cleanup();
  });

  it("begrenzt Wunschpartner auf zwei und speichert sie", async () => {
    requestMock.mockResolvedValue({ roundTeams: data({}) });
    const view = await render(<RoundTeams roundId="r1" isActive />);
    const boxes = () => Array.from(view.container.querySelectorAll<HTMLInputElement>(".round-teams-wishes input"));
    await act(async () => boxes()[0].click());
    await act(async () => boxes()[1].click());
    expect(boxes()[2].disabled).toBe(true);
    const save = Array.from(view.container.querySelectorAll("button")).find((button) => button.textContent === "Wünsche speichern");
    expect(save).toBeDefined();
    await act(async () => save!.click());
    expect(requestMock).toHaveBeenCalledWith(
      "/api/events/r1/teams/wishes",
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ partnerUserIds: ["u2", "u3"] }) })
    );
    view.cleanup();
  });

  it("lässt Orgas auslosen", async () => {
    requestMock.mockResolvedValue({ roundTeams: data({ canManage: true, isJoined: false }) });
    const view = await render(<RoundTeams roundId="r1" isActive />);
    const draw = Array.from(view.container.querySelectorAll("button")).find((button) => button.textContent === "Teams auslosen");
    expect(draw).toBeDefined();
    expect(view.container.querySelector(".round-teams-wishes")).toBeNull();
    await act(async () => draw!.click());
    expect(requestMock).toHaveBeenCalledWith(
      "/api/events/r1/teams/draw",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ teamCount: 2, useSkill: true }) })
    );
    view.cleanup();
  });
});
