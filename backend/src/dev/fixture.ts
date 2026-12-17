import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, inArray, sql } from "drizzle-orm";
import { createApp } from "../app.js";
import { db, closeDb } from "../db/client.js";
import { replayTagHolders } from "../lib/tagHolders.js";
import {
  admins,
  players,
  roundEntries,
  rounds,
  tagAdjustments,
  calendarEvents,
  siteBanner,
  tagHolders,
  tags,
} from "../db/schema.js";
import { DEV_ADMIN_EMAIL, DEV_JOIN_CODE, assertLocalDatabase } from "./config.js";

// Loads the local test dataset. Wipes the dev database and rebuilds it the same
// way every time, so a test run always starts from a known board.
//
// Built by driving the app's own HTTP routes rather than inserting rows: tag
// redistribution, tag_holders, and the live-round check-in path all have real
// logic behind them, and a fixture that bypassed it would drift out of sync
// with the app and quietly stop resembling production data.
//
// EVERY NAME BELOW IS INVENTED. No real league member, and no real course, goes
// in this file — it is committed to a public repo.

const ROSTER = [
  "Alma Bright",
  "Bo Fenwick",
  "Cal Ives",
  "Dara Wren",
  "Ez Marlow",
  "Finn Ockley",
  "Greta Pyle",
  "Hollis Vane",
  "Ines Quarrie",
  "Jory Tamsin",
  "Kit Ableman",
  "Lux Verrall",
  "Mika Doren",
  "Zora Quill",
];

// Past rounds, oldest first. `play` is [roster index, score] — a null score is
// a DNF, which the redistribution sends to the back of the tag pool. Scores are
// hand-picked rather than random so the standings look the same on every run.
//
// The list spans about six months on purpose. Home's round history is windowed
// to this month (or the five most recent, whichever is more) behind a month
// picker, and neither the cutoff nor the picker is clickable on a fixture that
// only holds one or two months. The five oldest rounds are spaced 35 days apart
// — more than any month is long, so they always land in five distinct months
// however the calendar falls.
//
// The recent cluster is dated in days, so how many of them count as "this
// month" depends on the day you load the fixture: from the 13th on there are
// five and Home defaults to "This month", earlier in a month there are fewer
// and it defaults to the five most recent. Both are real states of the app.
//
// Four of the rounds are at Marrow Hill, sharing most of their players —
// enough history (three other rounds, four regulars) for round stats to say
// whether the course played harder or easier than usual. One of the four is
// entered as "WEDNESDAY Marrow Hill @5", the kind of drift free-text course
// names pick up: until an admin merges it under Admin → Courses, Marrow Hill
// has three rounds and NO verdicts, and merging it makes them appear. Every
// other course has one round, which is the "too few rounds" state.
const HISTORY = [
  {
    daysAgo: 180,
    course: "Marrow Hill",
    play: [
      [2, 58], [6, 59], [9, 61], [0, 63], [12, 66], [4, 70],
    ] as [number, number | null][],
    acePool: [2, 6, 9],
    ctp: [6],
  },
  {
    daysAgo: 145,
    course: "Sable Woods",
    play: [
      [8, 54], [1, 56], [11, 57], [3, 59], [7, 62], [13, 65], [5, 68],
    ] as [number, number | null][],
    acePool: [8, 1, 11, 3],
    ctp: [11],
  },
  {
    daysAgo: 110,
    course: "Marrow Hill",
    play: [
      [0, 52], [10, 55], [4, 56], [12, 60], [2, 63], [9, null],
    ] as [number, number | null][],
    acePool: [0, 10, 4],
    ctp: [0],
  },
  {
    daysAgo: 75,
    course: "Tamarack Loop",
    play: [
      [5, 51], [3, 53], [13, 54], [6, 58], [1, 61], [8, 62], [11, 67],
    ] as [number, number | null][],
    acePool: [5, 3, 13, 6],
    ctp: [3],
  },
  {
    daysAgo: 40,
    course: "Marrow Hill",
    play: [
      [7, 50], [0, 52], [2, 55], [10, 57], [4, 59], [12, 64], [9, 69],
    ] as [number, number | null][],
    acePool: [7, 0, 2, 10],
    ctp: [7],
  },
  {
    daysAgo: 21,
    course: "Cedar Hollow",
    play: [
      [3, 51], [7, 53], [0, 54], [11, 55], [5, 57],
      [9, 58], [1, 60], [12, 62], [6, 64], [2, 71],
    ] as [number, number | null][],
    acePool: [3, 7, 0, 11, 5],
    ctp: [7],
  },
  {
    daysAgo: 14,
    course: "Ironwood Park",
    play: [
      [0, 49], [5, 52], [3, 52], [8, 54], [13, 56], [7, 56],
      [10, 59], [2, 61], [4, 63], [9, 65], [12, 68], [6, null],
    ] as [number, number | null][],
    acePool: [0, 5, 3, 8, 13, 7, 10],
    ctp: [0],
  },
  {
    daysAgo: 7,
    course: "Quarry Bend",
    play: [
      [5, 50], [0, 50], [13, 53], [3, 55], [10, 57],
      [1, 58], [8, 60], [11, 62], [4, 66],
    ] as [number, number | null][],
    acePool: [5, 0, 13, 3],
    ctp: [13],
  },
  {
    daysAgo: 5,
    course: "Bramble Ridge",
    play: [
      [3, 49], [10, 51], [0, 54], [7, 55], [12, 58], [2, 60], [6, 63],
    ] as [number, number | null][],
    acePool: [3, 10, 0, 7],
    ctp: [10],
  },
  {
    daysAgo: 3,
    course: "Hollowbrook",
    play: [
      [13, 48], [5, 51], [8, 52], [1, 56], [11, 59], [4, 61], [9, 64],
    ] as [number, number | null][],
    acePool: [13, 5, 8, 1],
    ctp: [5],
  },
  {
    daysAgo: 2,
    course: "WEDNESDAY Marrow Hill @5",
    play: [
      [0, 50], [3, 51], [12, 55], [6, 57], [10, 58], [2, 62],
    ] as [number, number | null][],
    acePool: [0, 3, 12],
    ctp: [12],
  },
  {
    daysAgo: 1,
    course: "Pinch Gap",
    play: [
      [7, 47], [0, 50], [5, 53], [13, 54], [8, 56], [11, 60], [4, 65], [9, null],
    ] as [number, number | null][],
    acePool: [7, 0, 5, 13, 8],
    ctp: [0],
  },
];

// The live round: who has signed up, which of them the tag table has actually
// checked in, and which of those already have a score. A deliberate mix at
// both steps — the check-in list paints the field and the waiting queue
// differently, and the score tab styles scored and unscored fields
// differently, and neither shows up without both states on screen at once.
const LIVE_COURSE = "Fox Ridge";
const LIVE_SIGNED_UP = [0, 5, 3, 13, 8, 2, 10];
// The last two of those are still waiting on the person with the cash box.
const LIVE_CHECKED_IN = [0, 5, 3, 13, 8];
const LIVE_SCORES: Record<number, number> = { 0: 52, 5: 54, 3: 57 };

let baseUrl = "";
let server: Server | null = null;

// A function, not `server?.close()` inline: at module scope TypeScript still
// has `server` narrowed to its initial null.
function stopServer() {
  server?.close();
}

type ApiOpts = { body?: unknown; code?: string };

async function api(method: string, path: string, opts: ApiOpts = {}) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    // The fixture always speaks as the dev admin; the server does the same
    // thing for the browser (see dev/server.ts).
    "Cf-Access-Authenticated-User-Email": DEV_ADMIN_EMAIL,
  };
  if (opts.code) headers["X-Round-Code"] = opts.code;

  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (res.status >= 400) {
    throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(body)}`);
  }
  return body;
}

// YYYY-MM-DD in local time. toISOString() would be UTC and can land the round
// on the wrong day for anyone west of Greenwich.
function isoDate(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d.toLocaleDateString("en-CA");
}

// One untracked tags match, the thing the round log cannot explain. Two players
// swap tags between Ironwood Park and Quarry Bend, recorded as a pair of dated
// tag_adjustments rather than a round — which is exactly how a real one enters
// the app, when it enters at all.
//
// It is in the fixture for two reasons. It is the only thing here that
// exercises tag_adjustments and the replay that folds them in with rounds, and
// it is what puts a visible break in a player's tag chain: the player page
// annotates a tag that didn't carry between rounds, and on a fixture whose
// chain is perfect that annotation can never be seen. Roster indices 0 and 3
// both play on either side of the date, so both pages show the break.
const UNTRACKED_SWAP = { afterDaysAgo: 14, onDaysAgo: 10, a: 0, b: 3 };

async function applyUntrackedSwap(playerIds: number[]) {
  const held = await currentTags();
  const a = playerIds[UNTRACKED_SWAP.a];
  const b = playerIds[UNTRACKED_SWAP.b];
  const aTag = held.get(a)!;
  const bTag = held.get(b)!;
  const rows = await db
    .select({ id: tags.id, number: tags.number })
    .from(tags)
    .where(inArray(tags.number, [aTag, bTag]));
  const idOf = new Map(rows.map((t) => [t.number, t.id]));
  const effectiveDate = isoDate(UNTRACKED_SWAP.onDaysAgo);
  const note = "untracked tags match";
  await db.insert(tagAdjustments).values([
    { playerId: a, tagId: idOf.get(bTag)!, effectiveDate, note },
    { playerId: b, tagId: idOf.get(aTag)!, effectiveDate, note },
  ]);
  // tag_holders is derived, so the swap only becomes real once the log is
  // replayed — and it has to be real before the next round reads incoming tags.
  await replayTagHolders(db);
}

// Who holds which tag right now, straight from the app. Each round's incoming
// tags are whatever the previous round left people holding, so this is read
// fresh before every round rather than tracked in here.
async function currentTags(): Promise<Map<number, number>> {
  const rows: { playerId: number; tagNumber: number }[] =
    await api("GET", "/api/standings");
  return new Map(rows.map((r) => [r.playerId, r.tagNumber]));
}

// Calendar dates, in days from today. The -3 one is in the past and must not
// show. Today's is the live round's own entry (LIVE_CALENDAR_INDEX) — the
// fixture starts the round from it. Tomorrow's gets the "Tomorrow" flag, and
// the work day is not a tags round, so it never offers Start.
const LIVE_CALENDAR_INDEX = 1;
const CALENDAR: { inDays: number; body: Record<string, unknown> }[] = [
  { inDays: -3, body: { course: "Marrow Hill", startTime: "10:00" } },
  { inDays: 0, body: { course: LIVE_COURSE, startTime: "17:30" } },
  { inDays: 1, body: { course: "Quarry Bend", startTime: "17:30" } },
  { inDays: 4, body: { title: "Course work day", course: "Kestrel Flats", tagsRound: false, notes: "Clearing brush on 7–9. Gloves provided." } },
  { inDays: 6, body: { course: "Sable Woods", startTime: "10:00", notes: "Ace pool is $2 this week." } },
  { inDays: 13, body: { course: "Cedar Hollow" } },
  {
    inDays: 27,
    body: {
      title: "Fall doubles",
      course: "Ironwood Park",
      startTime: "09:00",
      notes: "Random draw partners. Sign up: https://example.com/doubles",
    },
  },
];

async function main() {
  assertLocalDatabase();

  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;

  // Same wipe the test suite uses: RESTART IDENTITY so ids are identical on
  // every run, CASCADE for the FK web.
  await db.execute(
    sql`truncate table ${admins}, ${players}, ${tags}, ${tagHolders}, ${tagAdjustments}, ${rounds}, ${roundEntries}, ${calendarEvents}, ${siteBanner} restart identity cascade`
  );
  await db
    .insert(tags)
    .values(Array.from({ length: 300 }, (_, i) => ({ number: i + 1 })));
  await db.insert(admins).values({ email: DEV_ADMIN_EMAIL });

  // Roster. Player i starts on tag i+1; the rounds below shuffle that.
  const playerIds: number[] = [];
  for (const [i, name] of ROSTER.entries()) {
    const created = await api("POST", "/api/admin/players", {
      body: { name, tagNumber: i + 1 },
    });
    playerIds.push(created.id);
  }

  // Past rounds, through the one-shot finalize the app itself uses.
  for (const round of HISTORY) {
    const held = await currentTags();
    await api("POST", "/api/admin/rounds/complete", {
      body: {
        date: isoDate(round.daysAgo),
        course: round.course,
        players: round.play.map(([idx, score]) => ({
          playerId: playerIds[idx],
          tagNumber: held.get(playerIds[idx]),
          score,
          acePool: round.acePool.includes(idx),
          ctp: round.ctp.includes(idx),
        })),
      },
    });
    if (round.daysAgo === UNTRACKED_SWAP.afterDaysAgo) {
      await applyUntrackedSwap(playerIds);
    }
  }

  // The calendar first, because the live round is started FROM it — the
  // linked path, so the calendar shows that round as live with a Join button.
  // Through the admin routes like everything else; courses reuse the invented
  // names above so the typeahead has something to match against.
  const calendarIds: number[] = [];
  for (const ev of CALENDAR) {
    const created = await api("POST", "/api/admin/calendar", {
      body: { ...ev.body, date: isoDate(-ev.inDays) },
    });
    calendarIds.push(created.id);
  }

  // The live round: open for check-in, dated today, started from its entry.
  const live = await api("POST", `/api/admin/calendar/${calendarIds[LIVE_CALENDAR_INDEX]}/start`);
  // Overwrite the randomly minted code with the fixed one. Done in SQL because
  // no route will ever let a caller choose a code — and it shouldn't.
  await db
    .update(rounds)
    .set({
      joinCode: DEV_JOIN_CODE,
      codeExpiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000),
    })
    .where(eq(rounds.id, live.id));

  const held = await currentTags();
  const entryOf = new Map<number, number>();
  for (const idx of LIVE_SIGNED_UP) {
    // The player-side half: anyone at the course can do this, and it only
    // holds a place. Scores are refused until the entry is checked in below.
    const entry = await api("POST", `/api/rounds/${live.id}/signup`, {
      code: DEV_JOIN_CODE,
      body: {
        playerId: playerIds[idx],
        tagNumber: held.get(playerIds[idx]),
        acePool: idx % 2 === 0,
      },
    });
    entryOf.set(idx, entry.id);
  }

  // The admin half, in one request — the same thing the check-in list's
  // "Check in all" button sends.
  await api("POST", `/api/admin/rounds/${live.id}/checkin`, {
    body: { entryIds: LIVE_CHECKED_IN.map((idx) => entryOf.get(idx)) },
  });

  for (const [idx, score] of Object.entries(LIVE_SCORES)) {
    await api("PATCH", `/api/rounds/${live.id}/entries/${entryOf.get(Number(idx))}`, {
      code: DEV_JOIN_CODE,
      body: { score },
    });
  }

  await api("PUT", "/api/admin/banner", {
    body: {
      message: "Kestrel Flats is closed this weekend for course work.",
      linkUrl: "#/calendar",
      linkLabel: "See the calendar",
    },
  });

  const waiting = LIVE_SIGNED_UP.length - LIVE_CHECKED_IN.length;
  console.log(
    `fixture loaded: ${ROSTER.length} players, ${HISTORY.length} finalized rounds, ` +
      `1 live round (#${live.id}, ${LIVE_COURSE}) with ${LIVE_CHECKED_IN.length} ` +
      `checked in, ${waiting} waiting, and ${Object.keys(LIVE_SCORES).length} scored`
  );
}

try {
  await main();
} finally {
  stopServer();
  await closeDb();
}
