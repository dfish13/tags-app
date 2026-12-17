import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  fitRatings,
  currentRatings,
  roundPerformances,
  type Score,
} from "./ratings.js";

// Pure tests for the rating model. No database.

// Build scores from rows of [date, { playerId: score }], one round per row.
function league(rows: [string, Record<number, number>][]): Score[] {
  return rows.flatMap(([date, scores], i) =>
    Object.entries(scores).map(([p, score]) => ({
      roundId: i + 1,
      date,
      playerId: Number(p),
      score,
    }))
  );
}

const weeks = (n: number) => {
  const d = new Date(Date.UTC(2026, 0, 5 + 7 * n));
  return d.toISOString().slice(0, 10);
};

describe("fitRatings", () => {
  test("separates player skill from how hard the round played", () => {
    // P1 is always 4 better than P2, who is always 4 better than P3. Round
    // levels swing wildly; the ratings shouldn't.
    const rows: [string, Record<number, number>][] = [];
    const swing = [0, 8, -3, 5, 1, 10, -2, 4];
    swing.forEach((d, i) => rows.push([weeks(i), { 1: 50 + d, 2: 54 + d, 3: 58 + d }]));
    const fit = fitRatings(league(rows), weeks(8));
    const s = (p: number) => fit.skill.get(p)!;
    assert.ok(Math.abs(s(2) - s(1) - 4) < 1e-3, `gap ${s(2) - s(1)}`);
    assert.ok(Math.abs(s(3) - s(2) - 4) < 1e-3, `gap ${s(3) - s(2)}`);
    assert.ok(Math.abs(s(2)) < 1e-3, "the middle player is the average");
  });

  test("credits beating a strong field over beating a weak one", () => {
    // Strong regulars S (11–13) shoot 48, weak regulars W (21–23) shoot 58,
    // and they play together every week, which ties the two groups together.
    // P1 and P2 both shoot 52 every time — the same raw average — but P1 does
    // it in rounds with the strong group (4 behind them) and P2 in rounds with
    // the weak group on a day they shot 56 (only 4 ahead). P1 is 6 behind
    // the weak group's level; P2 only 4.
    const rows: [string, Record<number, number>][] = [];
    for (let i = 0; i < 12; i++) {
      rows.push([weeks(i), { 11: 48, 12: 48, 13: 48, 21: 58, 22: 58, 23: 58 }]);
      rows.push([weeks(i), { 1: 52, 11: 48, 12: 48, 13: 48 }]);
      rows.push([weeks(i), { 2: 52, 21: 56, 22: 56, 23: 56 }]);
    }
    const fit = fitRatings(league(rows), weeks(12));
    const gap = fit.skill.get(2)! - fit.skill.get(1)!;
    assert.ok(Math.abs(gap - 2) < 1e-3, `P1 should be 2 better, got ${gap}`);
  });

  test("recent rounds count more than old ones", () => {
    // P1 was bad a year ago and good lately; P2 the reverse.
    const rows: [string, Record<number, number>][] = [];
    for (let i = 0; i < 6; i++) rows.push([weeks(i), { 1: 60, 2: 50, 3: 55 }]);
    for (let i = 52; i < 58; i++) rows.push([weeks(i), { 1: 50, 2: 60, 3: 55 }]);
    const fit = fitRatings(league(rows), weeks(58));
    assert.ok(fit.skill.get(1)! < fit.skill.get(2)!);
  });

  test("ignores rounds after asOf", () => {
    const sc = league([
      [weeks(0), { 1: 50, 2: 55 }],
      [weeks(5), { 1: 70, 2: 55 }],
    ]);
    const fit = fitRatings(sc, weeks(1));
    assert.equal(fit.rounds.get(1), 1);
  });

  test("a single great round only moves a newcomer part way", () => {
    const rows: [string, Record<number, number>][] = [];
    for (let i = 0; i < 8; i++) rows.push([weeks(i), { 1: 50, 2: 55, 3: 60 }]);
    rows.push([weeks(8), { 1: 50, 2: 55, 3: 60, 4: 45 }]);
    const fit = fitRatings(league(rows), weeks(8));
    // The fit itself takes the round at face value: 10 under the middle
    // player. The shown number is pulled halfway back (1 real round, 1
    // pretend average one).
    assert.ok(Math.abs(fit.skill.get(4)! - fit.skill.get(2)! + 10) < 1e-3);
    assert.ok(Math.abs(fit.shown.get(4)! - fit.skill.get(4)! / 2) < 1e-3);
    // A regular's shown number barely moves.
    const s1 = fit.skill.get(1)!, d1 = fit.shown.get(1)!;
    assert.ok(Math.abs(d1 / s1) > 0.85, `${d1} / ${s1}`);
  });

  test("shrinking one player doesn't move anyone else", () => {
    // The flaw this design avoids: a strong group's shrink leaking onto the
    // player who only played them. Exact data, so the fit is exact.
    const rows: [string, Record<number, number>][] = [];
    for (let i = 0; i < 12; i++) {
      rows.push([weeks(i), { 11: 48, 12: 48, 21: 58, 22: 58 }]);
      rows.push([weeks(i), { 1: 52, 11: 48, 12: 48 }]);
    }
    const fit = fitRatings(league(rows), weeks(12));
    const vsStrong = fit.skill.get(1)! - fit.skill.get(11)!;
    assert.ok(Math.abs(vsStrong - 4) < 1e-3, `${vsStrong}`);
  });
});

describe("currentRatings", () => {
  test("ranks only established, active players; best first", () => {
    const rows: [string, Record<number, number>][] = [];
    for (let i = 0; i < 4; i++) rows.push([weeks(i), { 1: 50, 2: 55, 3: 60 }]);
    rows.push([weeks(4), { 1: 50, 2: 55, 3: 60, 4: 40 }]); // P4: one round
    const r = currentRatings(league(rows), weeks(4));
    const by = new Map(r.map((x) => [x.playerId, x]));
    assert.equal(by.get(1)!.rank, 1);
    assert.equal(by.get(2)!.rank, 2);
    assert.equal(by.get(3)!.rank, 3);
    assert.equal(by.get(4)!.rank, null); // too few rounds, however good
    assert.ok(by.get(1)!.rating < 0 && by.get(3)!.rating > 0);
  });

  test("drops players who haven't played in a year from the ranking", () => {
    const rows: [string, Record<number, number>][] = [];
    for (let i = 0; i < 4; i++) rows.push([weeks(i), { 1: 50, 2: 55, 3: 60 }]);
    for (let i = 60; i < 64; i++) rows.push([weeks(i), { 2: 55, 3: 60 }]);
    const r = currentRatings(league(rows), weeks(64));
    assert.equal(r.find((x) => x.playerId === 1)!.rank, null);
    assert.equal(r.find((x) => x.playerId === 2)!.rank, 1);
  });

});

describe("roundPerformances", () => {
  const rows: [string, Record<number, number>][] = [];
  // A season of history, as a real league has. With only a handful of rounds
  // the shrinkage visibly squeezes the ratings together (see ratings.ts), and
  // that squeeze would read as the best player "beating expectations".
  for (let i = 0; i < 25; i++) rows.push([weeks(i), { 1: 50, 2: 55, 3: 60, 4: 65 }]);
  const history = league(rows);

  test("measures each player against their rating going in", () => {
    // Everyone 3 over on a hard day, except P3 who shot their usual number.
    const today = [
      { playerId: 1, score: 53 },
      { playerId: 2, score: 58 },
      { playerId: 3, score: 60 },
      { playerId: 4, score: 68 },
    ];
    const p = roundPerformances(99, weeks(25), today, history)!;
    assert.equal(p[0].playerId, 3); // the best day, relative to the field
    assert.ok(p[0].vsExpected < -1.5);
    // Relative to the day, so they sum to about zero.
    const sum = p.reduce((a, x) => a + x.vsExpected, 0);
    assert.ok(Math.abs(sum) < 0.2, `sum ${sum}`);
  });

  test("doesn't use the round itself or anything after it", () => {
    const later = league([[weeks(30), { 1: 90, 2: 40, 3: 60, 4: 65 }]]).map((s) => ({
      ...s,
      roundId: 500,
    }));
    const today = [
      { playerId: 1, score: 50 },
      { playerId: 2, score: 55 },
      { playerId: 3, score: 60 },
      { playerId: 4, score: 65 },
    ];
    const p = roundPerformances(99, weeks(25), today, [...history, ...later])!;
    // Usual scores read as about expected — within the shrinkage squeeze.
    for (const x of p) assert.ok(Math.abs(x.vsExpected) <= 0.5, JSON.stringify(x));
  });

  test("null with fewer than three established players", () => {
    const today = [
      { playerId: 1, score: 50 },
      { playerId: 2, score: 55 },
      { playerId: 7, score: 52 },
    ];
    const short = history.filter((s) => s.playerId <= 2);
    assert.equal(roundPerformances(99, weeks(25), today, short), null);
  });
});
