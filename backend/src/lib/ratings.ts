// Player ratings: how many strokes better or worse than an average league
// player someone is, adjusted for WHO they played against and HOW HARD each
// round played. Pure functions; routes/stats.ts gathers the rows.
//
// The model is the simplest one that separates the two things a raw average
// mixes up:
//
//     score(player, round) ≈ level(round) + skill(player)
//
// level(round) soaks up the course, the weather and the tees all at once, so
// a 60 on a brutal day can count for more than a 55 on an easy one, and
// beating a strong field counts for more than beating a weak one. It is
// fitted by alternating the two averages until they settle:
//
//   - level(round)   = the round's mean of (score − skill)
//   - skill(player)  = weighted mean of (score − level)
//
// then re-centred each pass so the average player — weighted by how much and
// how recently they've played — sits at 0.
//
// Two choices keep it honest for a small league:
//
//   - RECENCY. Each round's weight halves every HALF_LIFE_DAYS, so the rating
//     follows current form rather than last year's.
//   - SHRINKAGE, on the DISPLAYED rating only. PRIOR_ROUNDS of pretend
//     "exactly average" rounds are mixed into each player's shown number, so
//     one great round moves a newcomer part of the way, not all of it, and a
//     player whose rounds are all old drifts back toward average because
//     nobody knows how they play now.
//
// Shrinkage is deliberately kept OUT of the fit. Inside it, pulling one
// player toward 0 also moves the round levels they set, and with them
// everyone measured in those rounds: a strong group pulled in half a stroke
// dragged the player who only ever played them along too. Applied afterwards
// it touches nobody but the player it's about.
//
// Negative is better, like every other score difference in the app: −3.0
// means three strokes a round better than an average player.

export type Score = {
  roundId: number;
  date: string; // YYYY-MM-DD
  playerId: number;
  score: number; // DNFs are never passed in
};

export const HALF_LIFE_DAYS = 180;
export const PRIOR_ROUNDS = 1;
// Below this many scored rounds a player has a number but no rank, and isn't
// used for a round's "vs expected" — too little to expect anything from.
export const MIN_ROUNDS = 3;
// Ranked only if they've played within this long. Someone who left two years
// ago has drifted back toward average and would otherwise sit mid-table.
export const ACTIVE_DAYS = 365;

const MAX_ITER = 1000;
const TOLERANCE = 1e-6;

const dayNumber = (d: string) => Date.parse(String(d).slice(0, 10) + "T00:00:00Z") / 86_400_000;
const round1 = (n: number) => Math.round(n * 10) / 10;

export type Fit = {
  // playerId → strokes vs. average, unrounded and NOT shrunk.
  skill: Map<number, number>;
  // playerId → shrunk toward 0 by PRIOR_ROUNDS: the number to show.
  shown: Map<number, number>;
  rounds: Map<number, number>; // playerId → scored rounds counted
  level: Map<number, number>; // roundId → the round's fitted level
  last: Map<number, string>; // playerId → date of their latest scored round
};

// Fit on every score dated on or before `asOf`; rounds after it are ignored.
export function fitRatings(scores: Score[], asOf: string): Fit {
  const now = dayNumber(asOf);
  const used = scores.filter((s) => dayNumber(s.date) <= now);

  const byRound = new Map<number, Score[]>();
  const byPlayer = new Map<number, Score[]>();
  const weight = new Map<number, number>();
  for (const s of used) {
    (byRound.get(s.roundId) ?? byRound.set(s.roundId, []).get(s.roundId)!).push(s);
    (byPlayer.get(s.playerId) ?? byPlayer.set(s.playerId, []).get(s.playerId)!).push(s);
    if (!weight.has(s.roundId)) {
      weight.set(s.roundId, 0.5 ** ((now - dayNumber(s.date)) / HALF_LIFE_DAYS));
    }
  }

  // Each player's total weight: how much, and how recently, they've played.
  const total = new Map<number, number>();
  for (const [p, ss] of byPlayer) {
    total.set(p, ss.reduce((a, s) => a + weight.get(s.roundId)!, 0));
  }
  const totalAll = [...total.values()].reduce((a, b) => a + b, 0);

  const skill = new Map<number, number>([...byPlayer.keys()].map((p) => [p, 0]));
  const level = new Map<number, number>();

  for (let iter = 0; iter < MAX_ITER; iter++) {
    for (const [r, ss] of byRound) {
      level.set(r, ss.reduce((a, s) => a + s.score - skill.get(s.playerId)!, 0) / ss.length);
    }
    const next = new Map<number, number>();
    for (const [p, ss] of byPlayer) {
      let num = 0;
      for (const s of ss) num += weight.get(s.roundId)! * (s.score - level.get(s.roundId)!);
      next.set(p, num / total.get(p)!);
    }
    // Skill and level only ever appear as a sum, so the pair is pinned down
    // up to a constant. Pin it: the weighted-average player is 0.
    let centre = 0;
    for (const [p, v] of next) centre += v * total.get(p)!;
    centre /= totalAll || 1;
    let moved = 0;
    for (const [p, v] of next) {
      moved = Math.max(moved, Math.abs(v - centre - skill.get(p)!));
      skill.set(p, v - centre);
    }
    if (moved < TOLERANCE) break;
  }
  // Level absorbs the last re-centring, so score ≈ level + skill still holds.
  for (const [r, ss] of byRound) {
    level.set(r, ss.reduce((a, s) => a + s.score - skill.get(s.playerId)!, 0) / ss.length);
  }

  const shown = new Map(
    [...skill].map(([p, v]) => [p, (v * total.get(p)!) / (total.get(p)! + PRIOR_ROUNDS)])
  );

  const rounds = new Map([...byPlayer].map(([p, ss]) => [p, ss.length]));
  const last = new Map(
    [...byPlayer].map(([p, ss]) => [p, ss.map((s) => s.date).sort().at(-1)!])
  );
  return { skill, shown, rounds, level, last };
}

export type Rating = {
  playerId: number;
  rating: number; // strokes vs. average, one decimal; negative = better
  rounds: number;
  rank: number | null; // among ranked players, 1 = best; null below MIN_ROUNDS
};

// Everyone's current rating. Ranked: at least MIN_ROUNDS scored rounds and a
// round within ACTIVE_DAYS, ties sharing the better place.
export function currentRatings(scores: Score[], asOf: string): Rating[] {
  const fit = fitRatings(scores, asOf);
  const out: Rating[] = [...fit.shown].map(([playerId, s]) => ({
    playerId,
    rating: round1(s),
    rounds: fit.rounds.get(playerId)!,
    rank: null,
  }));
  const now = dayNumber(asOf);
  const ranked = out.filter(
    (r) =>
      r.rounds >= MIN_ROUNDS &&
      now - dayNumber(fit.last.get(r.playerId)!) <= ACTIVE_DAYS
  );
  for (const r of ranked) {
    r.rank = 1 + ranked.filter((o) => o.rating < r.rating).length;
  }
  return out.sort((a, b) => a.rating - b.rating || a.playerId - b.playerId);
}

export type Performance = {
  playerId: number;
  rating: number; // going in, one decimal (the shown, shrunk number)
  // Today's score against what their rating predicted for this round, one
  // decimal. Negative = better than expected.
  vsExpected: number;
};

// How each player did against their rating GOING IN — fitted only on rounds
// dated before this one, so the round can't explain itself. The round's level
// comes from the round: the mean of (score − rating) over the rated players
// in it. So "vs expected" is relative to the field on the day, and the
// numbers sum to about zero: somebody beating expectations means somebody
// else fell short of them.
//
// Null with fewer than three rated players — two can only mirror each other.
export function roundPerformances(
  roundId: number,
  roundDate: string,
  roundScores: { playerId: number; score: number }[],
  allScores: Score[]
): Performance[] | null {
  const before = allScores.filter(
    (s) => s.roundId !== roundId && dayNumber(s.date) < dayNumber(roundDate)
  );
  const fit = fitRatings(before, roundDate);
  const rated = roundScores.filter((s) => (fit.rounds.get(s.playerId) ?? 0) >= MIN_ROUNDS);
  if (rated.length < 3) return null;
  const level =
    rated.reduce((a, s) => a + s.score - fit.skill.get(s.playerId)!, 0) / rated.length;
  return rated
    .map((s) => ({
      playerId: s.playerId,
      rating: round1(fit.shown.get(s.playerId)!),
      vsExpected: round1(s.score - level - fit.skill.get(s.playerId)!),
    }))
    .sort((a, b) => a.vsExpected - b.vsExpected || a.playerId - b.playerId);
}
