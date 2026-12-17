import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { closeDb } from "../db/client.js";
import {
  api,
  addPlayer,
  resetDb,
  startTestServer,
  stopTestServer,
} from "../test/helpers.js";
import { isoDaysFromToday } from "../lib/validate.js";

// POST /api/admin/courses/rename — merging drifted course spellings.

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

async function round(date: string, course: string, playerId: number, tag: number) {
  const res = await api("POST", "/api/admin/rounds/complete", {
    admin: true,
    body: {
      date,
      course,
      players: [{ playerId, tagNumber: tag, score: 50, acePool: false, ctp: false }],
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return (res.body as { id: number }).id;
}

const rename = (from: unknown, to: unknown, admin = true) =>
  api("POST", "/api/admin/courses/rename", { admin, body: { from, to } });

async function coursesById() {
  const res = await api("GET", "/api/rounds");
  return new Map((res.body as { id: number; course: string | null }[]).map((r) => [r.id, r.course]));
}

test("renames every round and calendar date with exactly that name", async () => {
  const p = await addPlayer("Ada Vance", 1);
  const a = await round("2026-05-01", "WEDNESDAY Marrow Hill @5", p.id, 1);
  const b = await round("2026-05-08", "WEDNESDAY Marrow Hill @5", p.id, 1);
  const keep = await round("2026-05-15", "WEDNESDAY Marrow Hill @4", p.id, 1);
  const cal = await api("POST", "/api/admin/calendar", {
    admin: true,
    body: { date: isoDaysFromToday(7), course: "WEDNESDAY Marrow Hill @5" },
  });
  assert.equal(cal.status, 201, JSON.stringify(cal.body));

  const res = await rename("WEDNESDAY Marrow Hill @5", "  Marrow Hill ");
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { rounds: 2, calendar: 1 });

  const courses = await coursesById();
  assert.equal(courses.get(a), "Marrow Hill");
  assert.equal(courses.get(b), "Marrow Hill");
  // Exact match only: the @4 spelling is a separate rename.
  assert.equal(courses.get(keep), "WEDNESDAY Marrow Hill @4");

  const upcoming = await api("GET", "/api/calendar");
  const events = upcoming.body as { course: string | null }[];
  assert.ok(events.some((e) => e.course === "Marrow Hill"), JSON.stringify(events));
});

test("rejects bad input and unknown names", async () => {
  const p = await addPlayer("Ada Vance", 1);
  await round("2026-05-01", "Marrow Hill", p.id, 1);

  assert.equal((await rename("", "Marrow Hill")).status, 400);
  assert.equal((await rename("Marrow Hill", "   ")).status, 400);
  assert.equal((await rename("Marrow Hill", "Marrow Hill")).status, 400);
  assert.equal((await rename("Marrow Hill", "x".repeat(101))).status, 400);
  assert.equal((await rename("Nowhere", "Marrow Hill")).status, 404);
});

test("is admin-only", async () => {
  const p = await addPlayer("Ada Vance", 1);
  await round("2026-05-01", "Marrow Hill", p.id, 1);
  const res = await rename("Marrow Hill", "Somewhere", false);
  assert.notEqual(res.status, 200);
  assert.equal((await coursesById()).values().next().value, "Marrow Hill");
});
