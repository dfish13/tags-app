import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { closeDb } from "../db/client.js";
import {
  api,
  addPlayer,
  openRound,
  resetDb,
  startTestServer,
  stopTestServer,
} from "../test/helpers.js";

// Integration tests for GET /api/stats/round/:id. The arithmetic is unit-tested
// in lib/roundStats.test.ts; these pin down what the route gathers: which
// rounds count as the same course, and that #1's history is cut at this round.

before(async () => {
  await startTestServer();
});
after(async () => {
  await stopTestServer();
  await closeDb();
});
beforeEach(async () => {
  await resetDb();
});

type Play = { playerId: number; tagNumber: number; score: number | null };

async function playRound(date: string, course: string, players: Play[]) {
  const res = await api("POST", "/api/admin/rounds/complete", {
    admin: true,
    body: {
      date,
      course,
      players: players.map((p) => ({ ...p, acePool: false, ctp: false })),
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as { id: number };
}

async function roundStats(id: number) {
  const res = await api("GET", `/api/stats/round/${id}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return res.body as any;
}

async function fourPlayers() {
  return Promise.all([
    addPlayer("Ada Vance", 1),
    addPlayer("Bea Marlowe", 2),
    addPlayer("Cal Rhodes", 3),
    addPlayer("Dot Iverson", 4),
  ]);
}

test("compares against the course's other rounds, whatever their spelling", async () => {
  const ps = await fourPlayers();
  // Scores keep each player's finish, so the tags never move and every round
  // takes the same four incoming tags.
  const usual = [50, 55, 60, 65];
  const play = (date: string, course: string, bump: number) =>
    playRound(
      date,
      course,
      ps.map((p, i) => ({ playerId: p.id, tagNumber: i + 1, score: usual[i] + bump }))
    );

  await play("2026-05-01", "Marrow Hill", 0);
  await play("2026-05-08", "marrow  hill", 0);
  await play("2026-05-15", "Marrow-Hill", 0);
  await play("2026-05-22", "Sable Woods", 9); // another course: ignored
  const hard = await play("2026-05-29", "Marrow Hill", 3);

  const s = await roundStats(hard.id);
  assert.equal(s.difficulty.otherRounds, 3);
  assert.equal(s.difficulty.strokesVsUsual, 3);
  assert.deepEqual(s.difficulty.rank, { position: 1, of: 4 });
  assert.equal(s.field.winningScore, 53);
  assert.equal(s.tags.seedHold, 1);
});

test("tells the tag story and #1's run", async () => {
  const [ada, bea, cal] = await fourPlayers();

  // Round 1: Bea takes #1 from Ada.
  await playRound("2026-06-01", "Marrow Hill", [
    { playerId: ada.id, tagNumber: 1, score: 55 },
    { playerId: bea.id, tagNumber: 2, score: 50 },
    { playerId: cal.id, tagNumber: 3, score: 60 },
  ]);
  // Round 2: Bea keeps it; Cal jumps from #3 to #2 past Ada.
  const r2 = await playRound("2026-06-08", "Marrow Hill", [
    { playerId: bea.id, tagNumber: 1, score: 50 },
    { playerId: ada.id, tagNumber: 2, score: 58 },
    { playerId: cal.id, tagNumber: 3, score: 54 },
  ]);

  const s = await roundStats(r2.id);
  assert.deepEqual(s.topTag, {
    holder: { playerId: bea.id, name: "Bea Marlowe" },
    from: { playerId: bea.id, name: "Bea Marlowe" },
    changedHands: false,
    streak: 2,
  });
  assert.deepEqual(
    s.tags.climbers.map((m: { name: string; moved: number }) => [m.name, m.moved]),
    [["Cal Rhodes", 1]]
  );
  assert.equal(s.tags.upset.winner.name, "Cal Rhodes");
  assert.equal(s.tags.upset.loser.name, "Ada Vance");
  assert.equal(s.tags.upset.strokes, 4);
  // Two other rounds at the course is not enough history for a verdict.
  assert.equal(s.difficulty.strokesVsUsual, null);
});

test("a round with no course still gets its tag story", async () => {
  const [ada, bea] = await fourPlayers();
  const res = await api("POST", "/api/admin/rounds/complete", {
    admin: true,
    body: {
      date: "2026-06-01",
      players: [
        { playerId: ada.id, tagNumber: 1, score: 55, acePool: false, ctp: false },
        { playerId: bea.id, tagNumber: 2, score: 50, acePool: false, ctp: false },
      ],
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const s = await roundStats((res.body as { id: number }).id);
  assert.equal(s.difficulty, null);
  assert.equal(s.topTag.changedHands, true);
});

test("an unfinalized or missing round is a 404", async () => {
  const live = await openRound();
  assert.equal((await api("GET", `/api/stats/round/${live.id}`)).status, 404);
  assert.equal((await api("GET", "/api/stats/round/999")).status, 404);
  assert.equal((await api("GET", "/api/stats/round/abc")).status, 404);
});

test("ratings: the player page ranks regulars, the round report compares to them", async () => {
  const ps = await fourPlayers();
  const usual = [50, 55, 60, 65];
  for (let i = 0; i < 4; i++) {
    await playRound(
      `2026-05-0${i + 1}`,
      "Marrow Hill",
      ps.map((p, j) => ({ playerId: p.id, tagNumber: j + 1, score: usual[j] }))
    );
  }
  // Dot (usually last by 5) shoots Cal's usual number: the best day relative
  // to expectations. Everyone else is on their number.
  const day = await playRound(
    "2026-05-08",
    "Marrow Hill",
    ps.map((p, j) => ({ playerId: p.id, tagNumber: j + 1, score: j === 3 ? 60 : usual[j] }))
  );

  const s = await roundStats(day.id);
  assert.equal(s.performances.length, 4);
  assert.equal(s.performances[0].name, "Dot Iverson");
  assert.ok(s.performances[0].vsExpected < -3, JSON.stringify(s.performances));

  const res = await api("GET", `/api/stats/player/${ps[0].id}`);
  const rating = (res.body as { rating: { rating: number; rank: number; of: number; rounds: number } }).rating;
  assert.equal(rating.rank, 1);
  assert.equal(rating.of, 4);
  assert.equal(rating.rounds, 5);
  // About 6 strokes better than the average of these four, shown pulled in
  // by the one pretend average round against their five real ones.
  assert.ok(rating.rating < -4 && rating.rating > -6.5, JSON.stringify(rating));
});
