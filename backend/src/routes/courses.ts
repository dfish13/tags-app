import { Router } from "express";
import { eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { rounds, calendarEvents } from "../db/schema.js";

// Course names are free text (see README "Courses"), so the same course can
// drift into several spellings — "Oak Ridge", "WEDNESDAY Oak Ridge @5" — and
// every per-course stat then splits it into separate courses. This is the
// cleanup: rename one spelling to another everywhere it appears, which is
// also how two spellings are merged into one.
//
// Exact-match on purpose. The typeahead's normalised key already treats case
// and spacing as one name; what needs a human is the drift that key can't
// see, and a rename that matched loosely could swallow a different course.

const COURSE_MAX = 100; // same limit as the calendar's course field

export const coursesAdminRouter = Router();

coursesAdminRouter.post("/rename", async (req, res) => {
  const from = typeof req.body?.from === "string" ? req.body.from : null;
  const to = typeof req.body?.to === "string" ? req.body.to.trim() : "";
  if (from === null || !from.trim()) {
    return res.status(400).json({ error: "Which course name to rename is required" });
  }
  if (!to) return res.status(400).json({ error: "A new course name is required" });
  if (to.length > COURSE_MAX) {
    return res.status(400).json({ error: `Course names are at most ${COURSE_MAX} characters` });
  }
  if (to === from) {
    return res.status(400).json({ error: "That is already the course's name" });
  }

  // Rounds and calendar entries together. A started calendar entry mirrors its
  // round's course (see PATCH /admin/rounds/:id), and an unstarted one is a
  // future round at the same course — both should follow the rename.
  const result = await db.transaction(async (tx) => {
    const r = await tx
      .update(rounds)
      .set({ course: to })
      .where(eq(rounds.course, from))
      .returning({ id: rounds.id });
    const c = await tx
      .update(calendarEvents)
      .set({ course: to, updatedAt: sql`now()` })
      .where(eq(calendarEvents.course, from))
      .returning({ id: calendarEvents.id });
    return { rounds: r.length, calendar: c.length };
  });
  if (result.rounds === 0 && result.calendar === 0) {
    return res.status(404).json({ error: "No round or calendar date uses that course name" });
  }
  res.json(result);
});
