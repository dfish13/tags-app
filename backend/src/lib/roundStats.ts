// Round-level analytics: how hard the course played compared with the other
// rounds there, and what the round did to the tags.
//
// Pure functions over plain rows, so they can be unit-tested without a
// database. routes/stats.ts does the queries and hands the rows in.

export type RoundEntry = {
  playerId: number;
  name: string;
  incoming: number; // tag number brought in
  assigned: number; // tag number won
  score: number | null; // null = DNF
};

// One finalized round at the same course, reduced to what difficulty needs.
export type CourseRound = {
  id: number;
  scores: { playerId: number; score: number }[]; // DNFs already dropped
};

// Below these the verdict is null rather than a guess. A "harder than usual"
// built on one previous round, or on two players, is noise presented as fact.
export const MIN_OTHER_ROUNDS = 3;
export const MIN_COMPARABLE_PLAYERS = 4;

const round2 = (n: number) => Math.round(n * 100) / 100;

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Course names are free text (see README "Courses"). The same key the
// frontend's normalizeName() builds, so "Oak Ridge" and "oak  ridge" are one
// course here exactly as they are in the typeahead.
export function courseKey(name: string | null): string {
  return String(name ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// ── Difficulty ─────────────────────────────────────────────
//
// Raw field averages mostly measure WHO showed up: a round full of the
// league's best players looks like an easy day. So each player is compared
// with THEMSELVES: today's score minus their average in the course's other
// rounds. The median of those deltas is the round's verdict — positive means
// people scored higher (worse) than they usually do there. Median, not mean,
// so one blow-up round doesn't speak for the whole field.
//
// "Other rounds" means every other finalized round at the course, before AND
// after this one. That gives early rounds a verdict too, at the cost of an old
// round's number drifting a little as new rounds are played.

type Delta = { strokes: number; comparable: number } | null;

function playerAdjustedDelta(targetId: number, course: CourseRound[]): Delta {
  const target = course.find((r) => r.id === targetId);
  if (!target) return null;
  const others = course.filter((r) => r.id !== targetId && r.scores.length);
  if (others.length < MIN_OTHER_ROUNDS) return null;

  const history = new Map<number, number[]>();
  for (const r of others) {
    for (const s of r.scores) {
      const arr = history.get(s.playerId);
      if (arr) arr.push(s.score);
      else history.set(s.playerId, [s.score]);
    }
  }

  const deltas: number[] = [];
  for (const s of target.scores) {
    const past = history.get(s.playerId);
    if (past) deltas.push(s.score - mean(past));
  }
  if (deltas.length < MIN_COMPARABLE_PLAYERS) return null;
  return { strokes: round2(median(deltas)), comparable: deltas.length };
}

export type Difficulty = {
  otherRounds: number;
  comparablePlayers: number;
  // Median strokes vs. each player's own course average; + = harder. Null
  // when there isn't enough history to say.
  strokesVsUsual: number | null;
  // Among the course's rounds that HAVE a verdict, 1 = hardest.
  rank: { position: number; of: number } | null;
  // Raw context, so the verdict can be read beside numbers people recognise.
  winningScore: number | null;
  usualWinningScore: number | null; // median winning score of the other rounds
  fieldAverage: number | null;
  usualFieldAverage: number | null; // mean of the other rounds' field averages
};

export function courseDifficulty(
  targetId: number,
  course: CourseRound[]
): Difficulty {
  const target = course.find((r) => r.id === targetId);
  const others = course.filter((r) => r.id !== targetId && r.scores.length);
  const scoresOf = (r: CourseRound) => r.scores.map((s) => s.score);

  const verdict = playerAdjustedDelta(targetId, course);

  let rank: Difficulty["rank"] = null;
  if (verdict) {
    const all = course
      .map((r) => playerAdjustedDelta(r.id, course))
      .filter((d): d is NonNullable<Delta> => d !== null)
      .map((d) => d.strokes);
    rank = {
      position: 1 + all.filter((s) => s > verdict.strokes).length,
      of: all.length,
    };
  }

  const tScores = target ? scoresOf(target) : [];
  return {
    otherRounds: others.length,
    comparablePlayers: verdict?.comparable ?? 0,
    strokesVsUsual: verdict?.strokes ?? null,
    rank,
    winningScore: tScores.length ? Math.min(...tScores) : null,
    usualWinningScore: others.length
      ? median(others.map((r) => Math.min(...scoresOf(r))))
      : null,
    fieldAverage: tScores.length ? round2(mean(tScores)) : null,
    usualFieldAverage: others.length
      ? round2(mean(others.map((r) => mean(scoresOf(r)))))
      : null,
  };
}

// ── Field ──────────────────────────────────────────────────

export type Field = {
  players: number;
  scorers: number;
  dnfs: number;
  average: number | null;
  winningScore: number | null;
  // Strokes between first and second place; 0 when the win was a tie.
  winningMargin: number | null;
  spread: number | null; // best to worst score
};

export function fieldStats(entries: RoundEntry[]): Field {
  const scores = entries
    .map((e) => e.score)
    .filter((s): s is number => s !== null)
    .sort((a, b) => a - b);
  return {
    players: entries.length,
    scorers: scores.length,
    dnfs: entries.length - scores.length,
    average: scores.length ? round2(mean(scores)) : null,
    winningScore: scores.length ? scores[0] : null,
    winningMargin: scores.length >= 2 ? scores[1] - scores[0] : null,
    spread: scores.length >= 2 ? scores[scores.length - 1] - scores[0] : null,
  };
}

// ── The tag story ──────────────────────────────────────────

export type Mover = {
  playerId: number;
  name: string;
  incoming: number;
  assigned: number;
  // Places gained in tag number: brought #12, won #4 → +8.
  moved: number;
};

export type TagStory = {
  // Everyone tied for the biggest gain / loss. Empty when nobody moved that way.
  climbers: Mover[];
  fallers: Mover[];
  kept: number; // players who left with the tag they brought
  churn: number; // total tag numbers moved, summed over every player
  // Spearman rank correlation of incoming tag vs. finish. 1 = the tags held
  // seed exactly, 0 = no relation, negative = the field finished upside down.
  // Null below three players, where it can only be ±1.
  seedHold: number | null;
  // The widest gap in incoming tags where the higher tag outscored the lower.
  // Strictly outscored — on a tie the lower tag keeps its place, so that is
  // not an upset. DNFs are left out: not finishing isn't being beaten.
  upset: { winner: Mover; loser: Mover; strokes: number } | null;
};

export function tagStory(entries: RoundEntry[]): TagStory {
  const movers: Mover[] = entries.map((e) => ({
    playerId: e.playerId,
    name: e.name,
    incoming: e.incoming,
    assigned: e.assigned,
    moved: e.incoming - e.assigned,
  }));
  const byId = new Map(movers.map((m) => [m.playerId, m]));

  const best = Math.max(0, ...movers.map((m) => m.moved));
  const worst = Math.min(0, ...movers.map((m) => m.moved));
  const byName = (a: Mover, b: Mover) => a.name.localeCompare(b.name);

  // Tags are unique on both sides of a round, so ranking by tag number has no
  // ties and Spearman's shortcut formula is exact.
  let seedHold: number | null = null;
  const n = entries.length;
  if (n >= 3) {
    const rankOf = (key: "incoming" | "assigned") => {
      const sorted = [...entries].sort((a, b) => a[key] - b[key]);
      return new Map(sorted.map((e, i) => [e.playerId, i]));
    };
    const inRank = rankOf("incoming");
    const outRank = rankOf("assigned");
    const d2 = entries.reduce(
      (sum, e) => sum + (inRank.get(e.playerId)! - outRank.get(e.playerId)!) ** 2,
      0
    );
    seedHold = round2(1 - (6 * d2) / (n * (n * n - 1)));
  }

  let upset: TagStory["upset"] = null;
  const scored = entries.filter((e) => e.score !== null);
  for (const a of scored) {
    for (const b of scored) {
      if (a.incoming <= b.incoming || a.score! >= b.score!) continue;
      const gap = a.incoming - b.incoming;
      const cur = upset ? upset.winner.incoming - upset.loser.incoming : 0;
      // Widest gap wins; on equal gaps, the one that beat the better tag.
      if (gap > cur || (gap === cur && upset && b.incoming < upset.loser.incoming)) {
        upset = {
          winner: byId.get(a.playerId)!,
          loser: byId.get(b.playerId)!,
          strokes: b.score! - a.score!,
        };
      }
    }
  }

  return {
    climbers: best > 0 ? movers.filter((m) => m.moved === best).sort(byName) : [],
    fallers: worst < 0 ? movers.filter((m) => m.moved === worst).sort(byName) : [],
    kept: movers.filter((m) => m.moved === 0).length,
    churn: movers.reduce((s, m) => s + Math.abs(m.moved), 0),
    seedHold,
    upset,
  };
}

// ── Tag #1 ─────────────────────────────────────────────────

export type TopTag = {
  holder: { playerId: number; name: string };
  from: { playerId: number; name: string };
  changedHands: boolean;
  // Consecutive rounds, ending with this one, in which the holder won #1.
  // Rounds where #1 wasn't in play don't break or extend the run.
  streak: number;
};

// `history` is every finalized round in which #1 was assigned, oldest first,
// up to and including this round, as the player who won it.
export function topTag(
  entries: RoundEntry[],
  history: number[]
): TopTag | null {
  const won = entries.find((e) => e.assigned === 1);
  const brought = entries.find((e) => e.incoming === 1);
  if (!won || !brought) return null;
  let streak = 0;
  for (let i = history.length - 1; i >= 0 && history[i] === won.playerId; i--) {
    streak++;
  }
  return {
    holder: { playerId: won.playerId, name: won.name },
    from: { playerId: brought.playerId, name: brought.name },
    changedHands: won.playerId !== brought.playerId,
    streak: Math.max(streak, 1),
  };
}
