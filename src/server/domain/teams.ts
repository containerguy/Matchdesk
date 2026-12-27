import { randomInt } from "node:crypto";

/**
 * Teams fair auslosen (reine Logik, ohne Datenbank).
 *
 * Regeln:
 * - Teams unterscheiden sich um höchstens einen Spieler.
 * - Gegenseitige Wunschpartner (A wünscht B und B wünscht A) bleiben zusammen, solange ihre Gruppe
 *   in ein Team passt. Einseitige Wünsche zählen nicht, damit sich niemand an einen starken Spieler
 *   „anhängen“ kann.
 * - Mit Spielstärke (1–5, ohne Angabe 3) werden die Stärkesummen der Teams möglichst angeglichen.
 * - Unter gleich guten Aufteilungen entscheidet der Zufall (kryptografischer Zufall, siehe `cryptoRandom`).
 */

export const DEFAULT_SKILL = 3;
export const MIN_SKILL = 1;
export const MAX_SKILL = 5;
export const MAX_TEAMS = 16;
export const MAX_WISHES = 2;
const DRAW_BUDGET_MS = 250;

export type DrawPlayer = { id: string; skill?: number | null };
export type DrawWish = { userId: string; partnerUserId: string };

export type DrawResult = {
  /** Spieler-IDs je Team, Index = Teamnummer - 1. */
  teams: string[][];
  /** Stärkesumme je Team. */
  skillSums: number[];
  /** Erfüllte gegenseitige Wunschpaare. */
  wishesKept: number;
  /** Gegenseitige Wunschpaare insgesamt. */
  wishesTotal: number;
};

/** Zufallszahl in [0, max). */
export type RandomInt = (max: number) => number;

export const cryptoRandom: RandomInt = (max) => (max <= 1 ? 0 : randomInt(max));

function shuffle<T>(items: T[], random: RandomInt): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = random(index + 1);
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

function clampSkill(skill: number | null | undefined) {
  if (typeof skill !== "number" || !Number.isFinite(skill)) {
    return DEFAULT_SKILL;
  }
  return Math.min(MAX_SKILL, Math.max(MIN_SKILL, Math.round(skill)));
}

/** Gegenseitige Wunschpaare unter den Spielern, jedes Paar einmal (kleinere ID zuerst). */
export function mutualWishPairs(playerIds: string[], wishes: DrawWish[]): Array<[string, string]> {
  const present = new Set(playerIds);
  const wished = new Set(
    wishes
      .filter((wish) => wish.userId !== wish.partnerUserId && present.has(wish.userId) && present.has(wish.partnerUserId))
      .map((wish) => `${wish.userId}\u0000${wish.partnerUserId}`)
  );
  const pairs: Array<[string, string]> = [];
  for (const key of wished) {
    const [a, b] = key.split("\u0000");
    if (a < b && wished.has(`${b}\u0000${a}`)) {
      pairs.push([a, b]);
    }
  }
  return pairs;
}

/** Gruppen aus gegenseitigen Wünschen (Zusammenhangskomponenten), zu große Gruppen zerteilt. */
function buildGroups(playerIds: string[], pairs: Array<[string, string]>, maxGroupSize: number, random: RandomInt) {
  const parent = new Map(playerIds.map((id) => [id, id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) {
      root = parent.get(root)!;
    }
    parent.set(id, root);
    return root;
  };
  for (const [a, b] of pairs) {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) {
      parent.set(rootA, rootB);
    }
  }
  const byRoot = new Map<string, string[]>();
  for (const id of playerIds) {
    const root = find(id);
    byRoot.set(root, [...(byRoot.get(root) ?? []), id]);
  }
  const groups: string[][] = [];
  for (const members of byRoot.values()) {
    if (members.length <= maxGroupSize) {
      groups.push(members);
      continue;
    }
    const shuffled = shuffle(members, random);
    for (let start = 0; start < shuffled.length; start += maxGroupSize) {
      groups.push(shuffled.slice(start, start + maxGroupSize));
    }
  }
  return groups;
}

type Candidate = { teams: string[][]; spread: number; wishesKept: number };

function evaluate(teams: string[][], skillOf: Map<string, number>, pairs: Array<[string, string]>) {
  const teamOf = new Map<string, number>();
  teams.forEach((members, index) => members.forEach((id) => teamOf.set(id, index)));
  const sums = teams.map((members) => members.reduce((sum, id) => sum + skillOf.get(id)!, 0));
  const spread = Math.max(...sums) - Math.min(...sums);
  const wishesKept = pairs.filter(([a, b]) => teamOf.get(a) === teamOf.get(b)).length;
  return { sums, spread, wishesKept };
}

function better(a: Candidate, b: Candidate) {
  if (a.wishesKept !== b.wishesKept) {
    return a.wishesKept > b.wishesKept;
  }
  return a.spread < b.spread;
}

/** Ein Versuch: Gruppen gierig auf das schwächste Team mit Platz verteilen, danach Tauschen. */
function attempt(
  groups: string[][],
  capacities: number[],
  skillOf: Map<string, number>,
  pairs: Array<[string, string]>,
  random: RandomInt
): Candidate {
  const teamCount = capacities.length;
  const teams: string[][] = Array.from({ length: teamCount }, () => []);
  const sums = new Array<number>(teamCount).fill(0);
  const groupSkill = (group: string[]) => group.reduce((sum, id) => sum + skillOf.get(id)!, 0);

  // Zufällige Reihenfolge, dann stabil nach Größe und Stärke absteigend: große/starke Gruppen zuerst.
  const ordered = shuffle(groups, random).sort((a, b) => b.length - a.length || groupSkill(b) - groupSkill(a));
  const queue = [...ordered];
  while (queue.length > 0) {
    const group = queue.shift()!;
    const fitting = teams
      .map((members, index) => ({ index, free: capacities[index] - members.length, sum: sums[index] }))
      .filter((team) => team.free >= group.length);
    if (fitting.length === 0) {
      // Passt nirgends mehr am Stück: in Einzelspieler zerlegen.
      queue.unshift(...group.map((id) => [id]));
      continue;
    }
    const lowest = Math.min(...fitting.map((team) => team.sum));
    const choices = fitting.filter((team) => team.sum === lowest);
    const target = choices[random(choices.length)].index;
    teams[target].push(...group);
    sums[target] += groupSkill(group);
  }

  // Tauschen: zwischen stärkstem und schwächstem Team je einen Spieler tauschen, solange das die
  // Summe der quadrierten Teamstärken senkt (streng fallend, endet also sicher). Nur Spieler ohne
  // Wunschpartner im eigenen Team werden getauscht, damit kein erfüllter Wunsch verloren geht.
  // Aufwand je Schritt: Größe des stärksten mal Größe des schwächsten Teams.
  const partnersOf = new Map<string, string[]>();
  for (const [a, b] of pairs) {
    partnersOf.set(a, [...(partnersOf.get(a) ?? []), b]);
    partnersOf.set(b, [...(partnersOf.get(b) ?? []), a]);
  }
  const teamOf = new Map<string, number>();
  teams.forEach((members, index) => members.forEach((id) => teamOf.set(id, index)));
  const swappable = (id: string) => !(partnersOf.get(id) ?? []).some((partner) => teamOf.get(partner) === teamOf.get(id));
  const maxSteps = 4 * teams.reduce((sum, members) => sum + members.length, 0);
  for (let step = 0; step < maxSteps; step += 1) {
    let high = 0;
    let low = 0;
    for (let index = 1; index < teamCount; index += 1) {
      if (sums[index] > sums[high]) high = index;
      if (sums[index] < sums[low]) low = index;
    }
    const gap = sums[high] - sums[low];
    if (gap <= 0) {
      break;
    }
    // Bester Tausch: Stärkeunterschied d mit 0 < d < gap, möglichst nah an gap / 2.
    let bestI = -1;
    let bestJ = -1;
    let bestScore = Infinity;
    for (let i = 0; i < teams[high].length; i += 1) {
      const a = teams[high][i];
      if (!swappable(a)) continue;
      for (let j = 0; j < teams[low].length; j += 1) {
        const b = teams[low][j];
        const delta = skillOf.get(a)! - skillOf.get(b)!;
        if (delta <= 0 || delta >= gap || !swappable(b)) continue;
        const score = Math.abs(gap - 2 * delta);
        if (score < bestScore) {
          bestScore = score;
          bestI = i;
          bestJ = j;
        }
      }
    }
    if (bestI < 0) {
      break;
    }
    const a = teams[high][bestI];
    const b = teams[low][bestJ];
    const delta = skillOf.get(a)! - skillOf.get(b)!;
    teams[high][bestI] = b;
    teams[low][bestJ] = a;
    teamOf.set(a, low);
    teamOf.set(b, high);
    sums[high] -= delta;
    sums[low] += delta;
  }

  const current = evaluate(teams, skillOf, pairs);
  return { teams: teams.map((members) => [...members]), spread: current.spread, wishesKept: current.wishesKept };
}

export function drawTeams(input: {
  players: DrawPlayer[];
  teamCount: number;
  wishes?: DrawWish[];
  /** Spielstärke berücksichtigen; sonst zählt jeder Spieler gleich. */
  useSkill?: boolean;
  random?: RandomInt;
  attempts?: number;
}): DrawResult {
  const random = input.random ?? cryptoRandom;
  const ids = Array.from(new Set(input.players.map((player) => player.id)));
  const teamCount = Math.trunc(input.teamCount);
  if (!Number.isFinite(teamCount) || teamCount < 2 || teamCount > MAX_TEAMS) {
    throw new RangeError("teamanzahl_ungueltig");
  }
  if (ids.length < teamCount) {
    throw new RangeError("zu_wenige_spieler");
  }

  const skillOf = new Map<string, number>();
  for (const player of input.players) {
    skillOf.set(player.id, input.useSkill ? clampSkill(player.skill) : DEFAULT_SKILL);
  }

  // Teamgrößen: so gleich wie möglich; welche Teams einen Spieler mehr bekommen, ist Zufall.
  const base = Math.floor(ids.length / teamCount);
  const extra = ids.length % teamCount;
  const bigger = new Set(shuffle(Array.from({ length: teamCount }, (_, index) => index), random).slice(0, extra));
  const capacities = Array.from({ length: teamCount }, (_, index) => base + (bigger.has(index) ? 1 : 0));

  const pairs = mutualWishPairs(ids, input.wishes ?? []);
  // Eine Wunschgruppe darf so groß werden wie das größte Team.
  const groups = buildGroups(ids, pairs, extra > 0 ? base + 1 : base, random);

  const attempts = Math.max(1, input.attempts ?? 60);
  let best: Candidate | null = null;
  let ties = 0;
  // Zeitbudget: Die Auslosung läuft synchron im Request; nach DRAW_BUDGET_MS zählt der beste Versuch bisher.
  const deadline = Date.now() + DRAW_BUDGET_MS;
  for (let round = 0; round < attempts && (round === 0 || Date.now() < deadline); round += 1) {
    const candidate = attempt(groups, capacities, skillOf, pairs, random);
    if (!best || better(candidate, best)) {
      best = candidate;
      ties = 1;
    } else if (!better(best, candidate)) {
      // Gleich gut: per Reservoir-Auswahl zufällig einen der gleichwertigen Versuche behalten.
      ties += 1;
      if (random(ties) === 0) {
        best = candidate;
      }
    }
  }

  const teams = best!.teams.map((members) => shuffle(members, random));
  return {
    teams,
    skillSums: teams.map((members) => members.reduce((sum, id) => sum + skillOf.get(id)!, 0)),
    wishesKept: best!.wishesKept,
    wishesTotal: pairs.length
  };
}
