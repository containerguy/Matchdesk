import { describe, expect, it } from "vitest";
import { drawTeams, mutualWishPairs, type RandomInt } from "./teams";

function seeded(seed: number): RandomInt {
  let state = seed >>> 0;
  return (max) => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return max <= 1 ? 0 : state % max;
  };
}

const ids = (n: number) => Array.from({ length: n }, (_, index) => ({ id: `p${index + 1}` }));

describe("drawTeams", () => {
  it("verteilt alle Spieler genau einmal und Teams unterscheiden sich um höchstens einen", () => {
    for (const [n, k] of [
      [10, 2],
      [11, 3],
      [7, 4],
      [25, 5],
      [3, 3]
    ]) {
      const result = drawTeams({ players: ids(n), teamCount: k, random: seeded(n * 31 + k) });
      const all = result.teams.flat();
      expect(all).toHaveLength(n);
      expect(new Set(all).size).toBe(n);
      const sizes = result.teams.map((team) => team.length);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
      expect(result.teams).toHaveLength(k);
    }
  });

  it("gleicht Spielstärken aus", () => {
    const players = [
      { id: "a", skill: 5 },
      { id: "b", skill: 5 },
      { id: "c", skill: 5 },
      { id: "d", skill: 1 },
      { id: "e", skill: 1 },
      { id: "f", skill: 1 }
    ];
    const result = drawTeams({ players, teamCount: 2, useSkill: true, random: seeded(7) });
    // Drei Fünfen auf zwei Teams à 3: bestenfalls 5+5+1 = 11 gegen 5+1+1 = 7.
    expect(Math.abs(result.skillSums[0] - result.skillSums[1])).toBe(4);
  });

  it("findet bei ausgleichbaren Stärken eine perfekte Aufteilung", () => {
    const players = [5, 4, 3, 3, 2, 1].map((skill, index) => ({ id: `s${index}`, skill }));
    const result = drawTeams({ players, teamCount: 2, useSkill: true, random: seeded(3) });
    expect(result.skillSums[0]).toBe(result.skillSums[1]);
  });

  it("ignoriert Stärke ohne useSkill", () => {
    const players = [
      { id: "a", skill: 5 },
      { id: "b", skill: 1 }
    ];
    const result = drawTeams({ players, teamCount: 2, random: seeded(1) });
    expect(result.skillSums).toEqual([3, 3]);
  });

  it("hält gegenseitige Wunschpartner zusammen, einseitige nicht zwingend", () => {
    const wishes = [
      { userId: "p1", partnerUserId: "p2" },
      { userId: "p2", partnerUserId: "p1" },
      { userId: "p3", partnerUserId: "p4" }
    ];
    for (let seed = 0; seed < 30; seed += 1) {
      const result = drawTeams({ players: ids(8), teamCount: 2, wishes, random: seeded(seed) });
      const teamOf = (id: string) => result.teams.findIndex((team) => team.includes(id));
      expect(teamOf("p1")).toBe(teamOf("p2"));
      expect(result.wishesTotal).toBe(1);
      expect(result.wishesKept).toBe(1);
    }
  });

  it("zerteilt Wunschgruppen, die größer als ein Team sind", () => {
    const chain = ["p1", "p2", "p3", "p4", "p5"];
    const wishes = chain.slice(1).flatMap((id, index) => [
      { userId: chain[index], partnerUserId: id },
      { userId: id, partnerUserId: chain[index] }
    ]);
    const result = drawTeams({ players: ids(6), teamCount: 2, wishes, random: seeded(5) });
    expect(result.teams.map((team) => team.length).sort()).toEqual([3, 3]);
    expect(result.wishesKept).toBeLessThan(result.wishesTotal);
  });

  it("hält eine Wunschgruppe zusammen, die genau ins größere Team passt", () => {
    const wishes = [
      ["p1", "p2"],
      ["p2", "p3"],
      ["p1", "p3"]
    ].flatMap(([a, b]) => [
      { userId: a, partnerUserId: b },
      { userId: b, partnerUserId: a }
    ]);
    for (let seed = 0; seed < 20; seed += 1) {
      const result = drawTeams({ players: ids(5), teamCount: 2, wishes, random: seeded(seed) });
      expect(result.wishesKept).toBe(3);
    }
  });

  it("bleibt auch bei 256 Spielern mit Stärke und Wünschen schnell", () => {
    const players = ids(256).map((player, index) => ({ ...player, skill: (index * 7) % 5 + 1 }));
    const wishes = Array.from({ length: 40 }, (_, index) => [
      { userId: `p${index * 2 + 1}`, partnerUserId: `p${index * 2 + 2}` },
      { userId: `p${index * 2 + 2}`, partnerUserId: `p${index * 2 + 1}` }
    ]).flat();
    for (const teamCount of [2, 4, 16]) {
      const started = Date.now();
      const result = drawTeams({ players, teamCount, wishes, useSkill: true });
      expect(Date.now() - started).toBeLessThan(1000);
      expect(Math.max(...result.skillSums) - Math.min(...result.skillSums)).toBeLessThanOrEqual(4);
    }
  });

  it("lehnt ungültige Teamzahlen ab", () => {
    expect(() => drawTeams({ players: ids(3), teamCount: 1 })).toThrow("teamanzahl_ungueltig");
    expect(() => drawTeams({ players: ids(3), teamCount: 17 })).toThrow("teamanzahl_ungueltig");
    expect(() => drawTeams({ players: ids(3), teamCount: 4 })).toThrow("zu_wenige_spieler");
  });

  it("kommt mit 25 Spielern und 16 Versuchen schnell aus", () => {
    const players = ids(25).map((player, index) => ({ ...player, skill: (index % 5) + 1 }));
    const started = Date.now();
    drawTeams({ players, teamCount: 5, useSkill: true });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("mutualWishPairs", () => {
  it("zählt nur gegenseitige Wünsche unter anwesenden Spielern", () => {
    const pairs = mutualWishPairs(
      ["a", "b", "c"],
      [
        { userId: "a", partnerUserId: "b" },
        { userId: "b", partnerUserId: "a" },
        { userId: "a", partnerUserId: "c" },
        { userId: "c", partnerUserId: "x" },
        { userId: "x", partnerUserId: "c" },
        { userId: "a", partnerUserId: "a" }
      ]
    );
    expect(pairs).toEqual([["a", "b"]]);
  });
});
