import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  courseKey,
  courseDifficulty,
  fieldStats,
  tagStory,
  topTag,
  type CourseRound,
  type RoundEntry,
} from "./roundStats.js";

// Pure tests for the round-stats arithmetic. No database.

const entry = (
  playerId: number,
  incoming: number,
  assigned: number,
  score: number | null
): RoundEntry => ({ playerId, name: `P${playerId}`, incoming, assigned, score });

// A course round from a { playerId: score } map.
const cr = (id: number, scores: Record<number, number>): CourseRound => ({
  id,
  scores: Object.entries(scores).map(([p, s]) => ({ playerId: Number(p), score: s })),
});

describe("courseKey", () => {
  test("matches the typeahead's normalisation", () => {
    assert.equal(courseKey("Oak  Ridge"), courseKey("oak ridge"));
    assert.equal(courseKey("Café-Park"), "cafe park");
    assert.equal(courseKey(null), "");
  });
});

describe("courseDifficulty", () => {
  // Four regulars, three earlier rounds where each shoots their own number.
  const history = [
    cr(1, { 1: 50, 2: 55, 3: 60, 4: 65 }),
    cr(2, { 1: 50, 2: 55, 3: 60, 4: 65 }),
    cr(3, { 1: 50, 2: 55, 3: 60, 4: 65 }),
  ];

  test("compares players with themselves, not the raw field average", () => {
    // Everyone shoots 2 over their own usual number.
    const today = cr(9, { 1: 52, 2: 57, 3: 62, 4: 67 });
    const d = courseDifficulty(9, [...history, today]);
    assert.equal(d.strokesVsUsual, 2);
    assert.equal(d.comparablePlayers, 4);
    assert.equal(d.otherRounds, 3);
    assert.equal(d.winningScore, 52);
    assert.equal(d.usualWinningScore, 50);
  });

  test("a newcomer moves the raw average but not the verdict", () => {
    // The regulars at their usual scores, plus a newcomer with no history:
    // the raw average rises, but the day played normal.
    const today = cr(9, { 1: 50, 2: 55, 3: 60, 4: 65, 5: 80 });
    const d = courseDifficulty(9, [...history, today]);
    assert.equal(d.strokesVsUsual, 0);
    assert.equal(d.comparablePlayers, 4);
    assert.equal(d.fieldAverage, 62);
  });

  test("uses the median, so one blow-up doesn't decide it", () => {
    const today = cr(9, { 1: 50, 2: 55, 3: 61, 4: 90 });
    assert.equal(courseDifficulty(9, [...history, today]).strokesVsUsual, 0.5);
  });

  test("withholds a verdict without enough history", () => {
    const today = cr(9, { 1: 52, 2: 57, 3: 62, 4: 67 });
    // Two other rounds only.
    const few = courseDifficulty(9, [...history.slice(0, 2), today]);
    assert.equal(few.strokesVsUsual, null);
    assert.equal(few.rank, null);
    // Three players with history only.
    const thin = courseDifficulty(9, [...history, cr(9, { 1: 52, 2: 57, 3: 62, 8: 70 })]);
    assert.equal(thin.strokesVsUsual, null);
    assert.equal(thin.comparablePlayers, 0);
  });

  test("ranks the round among the course's rounds, hardest first", () => {
    const rounds = [
      ...history,
      cr(8, { 1: 55, 2: 60, 3: 65, 4: 70 }), // +5ish
      cr(9, { 1: 47, 2: 52, 3: 57, 4: 62 }), // -3ish
    ];
    assert.deepEqual(courseDifficulty(8, rounds).rank, { position: 1, of: 5 });
    assert.deepEqual(courseDifficulty(9, rounds).rank, { position: 5, of: 5 });
  });
});

describe("fieldStats", () => {
  test("margin, spread and DNFs", () => {
    const f = fieldStats([
      entry(1, 1, 1, 50),
      entry(2, 2, 2, 50),
      entry(3, 3, 3, 56),
      entry(4, 4, 4, null),
    ]);
    assert.deepEqual(f, {
      players: 4,
      scorers: 3,
      dnfs: 1,
      average: 52,
      winningScore: 50,
      winningMargin: 0, // tied win
      spread: 6,
    });
  });
});

describe("tagStory", () => {
  test("climbers, fallers, churn and kept", () => {
    // P3 brought #3 and won #1; P1 dropped from #1 to #3; P2 kept #2.
    const s = tagStory([entry(1, 1, 3, 55), entry(2, 2, 2, 52), entry(3, 3, 1, 50)]);
    assert.deepEqual(s.climbers.map((m) => [m.playerId, m.moved]), [[3, 2]]);
    assert.deepEqual(s.fallers.map((m) => [m.playerId, m.moved]), [[1, -2]]);
    assert.equal(s.kept, 1);
    assert.equal(s.churn, 4);
    assert.equal(s.seedHold, -1); // finished exactly upside down
  });

  test("seed held perfectly: no movers, no upset", () => {
    const s = tagStory([entry(1, 1, 1, 50), entry(2, 5, 5, 52), entry(3, 9, 9, 54)]);
    assert.equal(s.seedHold, 1);
    assert.deepEqual(s.climbers, []);
    assert.deepEqual(s.fallers, []);
    assert.equal(s.upset, null);
  });

  test("the upset is the widest tag gap where the higher tag won", () => {
    const s = tagStory([
      entry(1, 1, 2, 52),
      entry(2, 4, 4, 58),
      entry(3, 10, 1, 50), // #10 beat #1 by 2
      entry(4, 20, 10, 55), // #20 beat #4 — a gap of 16, wider than 9
    ]);
    assert.equal(s.upset!.winner.playerId, 4);
    assert.equal(s.upset!.loser.playerId, 2);
    assert.equal(s.upset!.strokes, 3);
  });

  test("a tie is not an upset, and DNFs aren't beaten", () => {
    const s = tagStory([
      entry(1, 1, 1, 50),
      entry(2, 7, 7, 50), // tied #1 — the lower tag keeps its place
      entry(3, 3, 9, null),
    ]);
    assert.equal(s.upset, null);
  });

  test("seedHold is null below three players", () => {
    assert.equal(tagStory([entry(1, 1, 2, 55), entry(2, 2, 1, 50)]).seedHold, null);
  });
});

describe("topTag", () => {
  test("reports who took #1 from whom, and the run of wins", () => {
    const e = [entry(1, 1, 2, 52), entry(2, 2, 1, 50)];
    assert.deepEqual(topTag(e, [1, 2, 2]), {
      holder: { playerId: 2, name: "P2" },
      from: { playerId: 1, name: "P1" },
      changedHands: true,
      streak: 2,
    });
  });

  test("null when #1 wasn't in play", () => {
    assert.equal(topTag([entry(1, 5, 6, 52), entry(2, 6, 5, 50)], []), null);
  });
});
