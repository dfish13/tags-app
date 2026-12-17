# 🥏 Tags League

A mobile-first web app for running a disc golf **tags league** — tracking players, tag numbers, rounds, and standings over time.

In a tags league, each player carries a numbered tag. After each round, tags are
redistributed by score: the lowest score takes the lowest tag. This app runs that
workflow and keeps a persistent record of who holds which tag, plus a history of
past rounds.

## Features

- **League Home** — public, no login. Current tag standings and round history.
- **Play** — run a round: register players, enter scores, preview results, and finalize.
- **Admin** — manage the roster (add/edit/remove players and their tags). Admin-gated.
- **New players mid-round** — an admin adding someone who isn't on the roster yet can create them and add them to the round in one step, after being shown every roster player who might already be them.
- **Finalize** — computes tag assignments, snapshots them, and updates standings.
- **Export/import** — run a round with no admin present, then hand it to an admin to review and finalize.
- **Round report** — every finalized round has its own page (`#/results/<id>`), linked from Home's round history and from each player's round-by-round table. It shows how hard the course played compared with its other rounds there, the winning margin, what happened to tag #1, whether the tags held seed, the biggest climb, drop and upset, and who beat their rating by the most.
- **Player ratings** — strokes better or worse than an average league player, adjusted for who you played and how hard each round played, weighted toward recent form. Shown on each player's page with their place in the league.
- **Calendar** — public list of upcoming rounds (date, time, course, notes). Admins add and edit dates right on the page, and **start the day's round from its entry**; once it's live, everyone gets a Join button there.
- **Site banner** — one optional announcement above every page (course closed, tournament sign-up), with an optional link and show-from/until dates. Admin-set.
- **Live rounds** — an admin opens a round; players at the course check themselves in and enter their own scores from their own phones. Optionally gated by a four-letter join code (`REQUIRE_ROUND_CODE`).

## Architecture

```
Browser (index.html — single-file HTML/CSS/JS, no build step)
      │  same-origin /api/*
      ▼
Express + TypeScript API (Docker)  ──►  PostgreSQL (Docker)
      ▲
      │  Cloudflare Tunnel + Access (email allowlist gates /api/admin/*)
```

- **Frontend**: one self-contained `index.html`. Hash-routed views (`#/`, `#/round`, `#/admin`). No framework, no build.
- **Backend**: Express + TypeScript, [Drizzle ORM](https://orm.drizzle.team/) over PostgreSQL. Runs in Docker via `docker-compose`.
Access comes in **three tiers**, not two:

| Tier | Routes | Who |
|---|---|---|
| Public read | `GET /api/*` except `/api/admin/*` | anyone |
| Live round | `/api/rounds/:id/*` writes | anyone, while that round is open — plus its join code if `REQUIRE_ROUND_CODE` is on |
| Admin | `/api/admin/*` | Cloudflare Access email allowlist, re-checked against the `admins` table |

The middle tier is what lets players score a live round with no admin present.
It is a **write** tier without an identity, so it is deliberately narrow: it
reaches only the entries of one round, and only while that round is open. The
join code is an extra lock on that tier, not what defines it — see
[Live rounds](#live-rounds).

### Data model (8 tables)

| Table | Purpose |
|---|---|
| `players` | League roster |
| `tags` | The pool of tag numbers (1–300) |
| `tag_holders` | Who currently holds each tag — **derived**, see below |
| `tag_adjustments` | Tags assigned by hand rather than won in a round |
| `rounds` | Each sanctioned round |
| `round_entries` | One row per player per round (incoming tag, score, assigned tag) |
| `admins` | Email allowlist for write access |
| `calendar_events` | Planned rounds and other dates on the public calendar |
| `site_banner` | The one site-wide announcement — a single row, or none |

### Standings are replayed, not written

`tag_holders` is a cache. It is rebuilt from scratch — by `replayTagHolders()`
in `backend/src/lib/tagHolders.ts` — after every write that could change it, and
nothing else is allowed to write it.

The inputs are an ordered log: finalized rounds sorted by the **date the round
was played**, plus `tag_adjustments` for tags handed out by an admin rather than
won. Each event is applied with the same rules the app has always used, so the
result is what you'd have gotten by entering everything in chronological order.

That means:

- **Rounds can be entered in any order.** Backfilling last season's rounds today
  no longer overwrites current standings.
- **Deleting a finalized round undoes it.** The tags it moved fall back to what
  the rounds before it say — which can move players who weren't in that round.
- **Correcting a finalized round's date moves it in the log**, and so can change
  who holds what.

Adjustments are dated, not permanent overrides. `PATCH /api/admin/players/:id/tag`
records one dated **today**: it beats every round played up to now, and loses to
the next round the player enters — an override that outranked all future rounds
would freeze their tag forever. Tags issued when a player is **created** are
dated at the beginning of time instead, because that is a starting point rather
than a correction: any round they go on to play should decide their tag, whether
it's played next week or backfilled from last March.

`npm run tags:replay -- --dry-run` prints what a rebuild would change without
writing anything.

## The round view

There is only ever **one round in progress**, and it is either on this phone or
on the server — `state.mode` is `none`, `local` or `live`, and entering a live
round stashes any local one and restores it on the way out. The round view shows
whichever you're in, and the drawer entry names it: *Start a round*, *This
round*, or *Live round*.

`none` is the state the app starts in. Before it existed, an empty local round
stood in for "no round", so opening the round view silently started one and both
ways into a round lived on different pages — joining on Home, starting under the
round view. With a real empty state the view can ask the question instead: join
a live round with a code, or start one on this phone. Home still advertises that
a live round is happening, but its **Join** button goes to the code box rather
than hosting one.

That code box is also its own route, `#/join`. It has to be: once a local round
is in progress the round view *is* that round, so without a separate route there
is nowhere for Home's Join button to go. On `#/join` the "start a round on this
phone" half is hidden — you already have one — and the card says the local round
is kept and comes back when you leave the live one.

### Two steps, not three

A round is a wizard with two steps, each its own route: `#/round/setup` (who's
playing, and with which tags) and `#/round/scores`. There is no tab strip — you
go forward with the button that ends the setup step and back with the link at
the top of the scores step. The step is in the hash so Back walks the wizard
instead of leaving the round, and a reload lands where you were.

There used to be a third step, Results, listing the same players again with the
tags they'd won. Now the tag is a **column on the row you type the score into**,
so the consequence of a score shows up where you enter it — and the round has as
many steps as a live one actually has states on the server (`open`, then
`scoring`; `finalized` is a readout, not a step you work in).

The scores list has two orders, because it does two jobs:

- **A–Z** while entering. Entering scores is a lookup — you have a name in front
  of you and need its row — and it is the only order safe to type into, since a
  name doesn't move when a score lands.
- **Tag order** for reading the result out at the end: worst score first,
  counting down to whoever takes tag #1. A finalized round is locked to this
  order, because nothing is left to type.

A player with no score yet shows a dashed `—` instead of a tag. They do get one
(the highest, as the hint under the list says), but printing a confident number
beside an empty field answers a question nobody has asked yet.

## Live rounds

Normally one person runs a round on one phone. A live round instead puts the
round on the server and lets everyone write to it, so a group can spread out
and still be entering scores into the same round.

**Running one** (Admin view, signed in):

1. **Open a live round** — pick the date and course. It appears on every
   player's Home as a live round they can tap into.
2. **Share the join link** for anyone not standing there, or just tell them to
   open the site. Players check themselves in — picking their name from the
   roster autofills the tag they currently hold — and enter their own scores as
   they play.
3. **Close check-in** once everyone is in. Scores keep saving; nobody new can
   join. This is a separate step from finalizing because a late check-in
   changes the tag pool, and therefore what everyone else can win.
4. **Finalize** from the scores step, as usual. Tags are redistributed and the
   round stops accepting player writes.

**Close to players** shuts the round to check-ins and score edits without
finalizing it; **Open to players** reopens it. Both are on the same Admin card.
A round also closes itself on the code's expiry (12 hours by default, set per
round with `expiresInHours`) — an open round is meant to last an afternoon, not
sit writable for a week.

### Join codes

Whether a player has to type a code is one environment variable,
`REQUIRE_ROUND_CODE` (see `.env.example`). It is **off** by default: a round is
open for one afternoon, the URL isn't advertised, and an admin can close it at
any moment, so the code bought less than the four letters cost everyone at the
tee. With it off, anyone who reaches the site while a round is live can check
in and edit that round's scores, including other players'. It still authorizes
nothing beyond that one round's entries.

Set `REQUIRE_ROUND_CODE=true` and restart to put the gate back. Nothing else
changes — a round mints, rotates, revokes and expires a code either way, so the
flip is one line in both directions. With the gate on:

- The Admin card shows the code large, because it gets read aloud on a first
  tee. Letters only, and no `O I L` — digits and those glyphs are what people
  mishear or have to spell out.
- **Share join link** hands over `…/#/join/ABCD`, and a player who opens it
  with no round of their own on the phone goes straight in without typing
  anything. The code rides in the URL fragment, so it never reaches a server
  log. (The link works with the gate off too; the code is simply ignored.)
- The code is never in any API response a non-admin can read, and never in a
  URL — it travels in an `X-Round-Code` header, so it stays out of server logs
  and `Referer`. An admin who reloads mid-round reads it back from
  `GET /api/admin/rounds/:id/code`.
- Wrong codes are counted per client IP and blocked after 10 in 15 minutes.

### Saving scores

Scores go through an **outbox** rather than straight to the network, so a write
that fails isn't lost. The row reads *not saved*, and the queue retries with
backoff as soon as the connection is back — including across a reload, since it
is stored alongside the round. Re-editing a row replaces what's queued for it
rather than stacking another write behind it, so the server only ever receives
the latest value.

**A write is never faked.** Nothing reads as saved until the server confirms it,
and the service worker never intercepts non-GET requests, so an offline write
cannot be answered from cache. Two cases deliberately do *not* retry:

- **A round refusing the write** — closed to players, or (with the gate on) a
  rejected or expired code. Retrying a bad code would spend the shared per-IP
  failure budget and lock the whole group out, so the queue stops and sends the
  player back to the join card instead.
- **A round that has moved on** — finalized, or the entry deleted. Replaying
  can't fix that, so the write is dropped and the next poll reconciles the row.

Leaving a live round is non-destructive — the round and its entries stay on the
server, and rejoining picks it back up. Anything still queued is discarded along
with the round, so an unsent score never follows you into a different one.

## Adding a player who isn't on the roster

Only roster players can be put in a round, which used to mean stopping
mid-setup, going to the Admin view, adding them, and coming back. Now typing a
name with no exact roster match opens a resolver in place.

It lists **every roster player who might already be them**, each with the
current tag and why it was suggested — *near-identical name*, *same surname*,
*shares a name*. Picking one corrects the spelling to the roster's and fills in
their current tag. Below that, and **only for a signed-in admin**, is the option
to create the player: it adds them to the league roster with the tag number in
the form and puts them in the round in one action.

Matching is deliberately loose. Player names have **no uniqueness constraint**,
so wrongly concluding someone is new creates a second entry and permanently
splits their tag history — while a wrong suggestion costs one glance. It
normalises case, accents and punctuation (`Renee` = `Renée`, `OBrien` =
`O'Brien`), handles two letters typed in the wrong order (`Doe` for `Ode`),
reversed order (`Doe, Jane`), initials (`J Doe`), short forms (`Chris` →
`Christopher`) and a table of nicknames no string metric can connect (`Mike` →
`Michael`, `Bob` → `Robert`).

That normalisation also applies to the *exact* match, so typing `Renee Doe`
now resolves to an existing `Renée Doe` rather than silently creating a
duplicate.

Non-admins see the same candidate list — useful on its own for finding the
right spelling — but are told to ask an admin rather than offered the create
option. `POST /api/admin/players` is Access-gated regardless.

The hint under the name field says which of those two you are looking at, so a
signed-in admin isn't told to go to the Admin view for something they can do
right there.

## Bringing a tag the app thinks someone else has

Standings only know about finalized rounds and hand-made adjustments, so they go
stale the moment a tag changes hands outside a sanctioned round — someone quits
and passes their tag on, or a casual round redistributes tags nobody entered.
Turning up holding a tag the app has against another player is therefore
routine, not an error. **The physical tag in someone's hand is the truth**, so
both paths say whose tag the record thinks it is, and then let it through.

They differ in *when* the old holder loses it:

- **Checking in an existing roster player** writes nothing to `tag_holders`.
  Finalizing redistributes this round's pool, and that is what takes the tag off
  the old holder — they end up with **no tag**, because a displaced holder's real
  tag is genuinely unknowable. Deliberate: check-in is a **join-code** write, and
  that tier reaches one round's entries and nothing else. Letting it edit
  `tag_holders` would let anyone holding the code rewrite league standings.
- **Creating a new roster player** has to record a tag for them, so it takes it
  immediately, and the response names who was `displaced` so the app can say so.
  That is an **admin** write, and it matches what `PATCH /api/admin/players/:id/tag`
  has always done. It needs `takeTag: true`, which the app sends only after the
  admin has been shown the holder's name and agreed — so a mistyped number in the
  Admin view's roster form still bounces with a plain `409`. One edge: because
  the new player's tag is recorded at the beginning of time, taking a tag whose
  current holder **won it in a round** won't stick until the new player plays a
  round of their own — the round outranks it. Use `PATCH .../tag` afterwards if
  it needs to move now.

The `409` carries a structured `heldBy` alongside the message, which is what
lets the check-in flow offer "reissue it anyway" instead of dead-ending an admin
at a first tee — the case this whole path exists for, since a new player is
almost always issued a **recycled** number.

## Calendar and site banner

Both are **public to read and admin-only to write**, on the same tiers as
everything else: `GET /api/calendar` and `GET /api/banner` are open, and the
writes live under `/api/admin/calendar` and `/api/admin/banner`.

**The calendar is not the rounds table.** A row in `rounds` is a live,
writable thing with a tag pool and a join code; a date three weeks out is
neither. A calendar entry is the announcement, and it drops off the upcoming
list once its date passes. Only the date is required; time, course, title and
notes are optional, URLs in notes become links, and a **Tags round** flag
(on by default) marks whether the entry moves tags at all — a work day or a
tournament with its own format doesn't. Admins edit it **on the Calendar page
itself** — the add form and per-row Edit links appear there while signed in —
and Home shows the next unstarted tags round as a one-row card.

### Starting a round from the calendar

On the day, a signed-in admin gets a **Start** button on the entry.
`POST /api/admin/calendar/:id/start` opens a live round from the entry's date
and course — the same as Admin's *Open round* — links the two through
`calendar_events.round_id`, and the app goes to Admin's live-round card, which
is where the join code, check-in and closing still live. From then on the
entry shows the round's state to everyone: **live** with a Join button, *in
progress* once it's closed to players, *finished* after finalizing.

The link is on the calendar's side on purpose: `rounds`, which standings are
replayed from, doesn't change shape, and a round with no entry — opened from
Admin, run on one phone, imported — stays the ordinary case.

Start is refused when:

- **it's already started** — one round per entry (a unique constraint), so a
  double tap opens one round, not two;
- **it isn't a tags round** — finalizing one would move tags;
- **it isn't the day.** The app only offers Start on the entry's own date by
  the phone's clock; the server, which doesn't know the league's timezone,
  refuses anything more than a day from its UTC date. It matters because a
  join code expires **12 hours after it's minted**, not after the round's start
  time — a round opened the night before would lock players out mid-round.
  Starting early on the day itself has the same edge: start at 7am for a 7pm
  round and the code runs out at 7pm. *Open again* on the live card mints a
  fresh one;
- **another round is still in progress** — the message names it. Admin's live
  card and every phone handle one round at a time.

**Once started, the round owns the date and course.** The date is where the
round sits in the tag history, so editing it on the calendar could silently
move standings: the calendar refuses (`409`) and the edit panel shows both
fields locked. Correct them under Admin → Rounds instead, and the change is
copied back to the entry. Time, title and notes stay the calendar's own.
Deleting the round clears the link — the entry goes back to *not started* and
can be started again; deleting the entry leaves the round alone.

**The banner is one message or none** (`site_banner` is pinned to a single
row by a check constraint). It takes an optional link — an `https://` URL or
an in-app path like `#/calendar`; anything else, `javascript:` included, is
refused, because it lands in an href on every visitor's screen — and optional,
inclusive show-from / show-until dates. Visitors can dismiss it; that sticks
until an admin saves a new version.

**Dates are judged by the browser, not the server.** The server runs on UTC,
which rolls over at 5 or 6pm in the US — it would drop tonight's round from
the calendar, or end "closed through Sunday" on Saturday evening. So the app
asks for calendar dates from the *device's* today (`?from=YYYY-MM-DD`), and
`GET /api/banner` returns the banner whatever its dates and lets the page
decide whether today falls inside them.

## Courses

`rounds.course` is **free text — there is no `courses` table.** Both course
fields (round setup, and the admin's open-a-live-round card) offer a typeahead
whose list is derived from the distinct course names on existing rounds, read
from `GET /api/rounds`, which the app already fetches. Nothing to migrate, and
the list populates itself from history.

Names are deduped on a normalised form with the most recently played spelling
winning, so if `Oak Ridge` and `oak  ridge` both exist in history the typeahead
offers one entry, not two. Typing a course that is *close to* an existing one
raises an inline "did you mean…?" — free text means a typo would otherwise
become a permanent suggestion and split a course's history the same way a
duplicate roster entry splits a player's.

Typing something genuinely new is still fine: the field accepts anything, and
the new name simply joins the list once that round exists.

Drift the typeahead can't catch — "WEDNESDAY Oak Ridge @5" for "Oak Ridge" —
is fixed under **Admin → Courses**, which lists every exact name with its
round count and renames one name to another everywhere it's used (rounds and
calendar dates). Renaming to an existing name is how two are merged. Exact
match only, so a rename can't swallow a different course that merely looks
similar.

If a course ever needs data of its own — holes, par, location, per-course
scoring on the Stats page — that is the point to promote it to a real table
with a foreign key from `rounds`. Until then the derived list carries no schema
cost.

### Round stats

`GET /api/stats/round/:id` (finalized rounds only; the arithmetic is in
`backend/src/lib/roundStats.ts`). "Harder or easier than usual" compares each
player with **themselves**: their score today minus their average in the
course's other rounds, and the round's verdict is the median of those gaps. A
raw field average would mostly measure who showed up. "Other rounds" are
matched on the same normalised course name the typeahead uses, before and
after this one, and there is no verdict until the course has 3 other rounds
and 4 of today's players have played it before.

### Player ratings

`backend/src/lib/ratings.ts`. Every score is modelled as *the round's level +
the player's skill*: the round's level absorbs the course, the conditions and
the tees, so a player is measured against the people they actually played
with, on that day. Fitted on every finalized round, weighted by recency (a
round counts half as much every 180 days), and centred so an average current
player is 0. Negative is better: −3.0 is three strokes a round better than
average.

The shown rating is pulled toward 0 by one pretend average round, so a
newcomer's one great round moves them halfway, not all the way, and someone
whose rounds are all old fades back toward average. That pull is applied after
the fit, not inside it — inside, it leaked onto everyone the player had played
with. Ranked: 3+ scored rounds and a round in the last year.

A round's "vs rating" compares each player with a fit on rounds *before* that
round, against that day's field, so the numbers across one round sum to about
zero.

### Course art

The header can carry a painting of the league's course behind the league name:
one piece picked at random per page load, under a wash of the primary color so
the title stays readable. The bar is taller at the top of the page and shrinks
to its usual height as you scroll, so the art costs no room while reading. An
optional credit line goes in the menu footer.

It is per-deployment, like the header mark, and **gitignored**. The artwork is
the league's own, and often someone else's work, so it never goes in the repo.
A deployment with no `course-art/` folder keeps the plain header.

Drop the images in `course-art/` at the repo root, next to a manifest:

```json
{
  "credit": "Header art: watercolors by A. Painter",
  "pieces": [
    { "src": "hole-1.jpg", "position": "center 40%" }
  ]
}
```

- `src` is a bare filename inside `course-art/`.
- `position` is optional: a CSS `background-position` choosing which part of
  the scene shows. The bar is short and wide, so most of each picture is
  cropped away; aim it at the horizon or the basket.
- Crop to the scene itself. Lettering, borders or white paper end up as stripes
  across the bar. Around 1200px wide is plenty.

Then re-run `scripts/link-public.sh` so the folder is served (see
[Deployment](#deployment)). The manifest is fetched network-first, so adding or
removing a piece shows up on the next load. The images are cached by the
service worker, so **give a changed image a new filename** rather than
overwriting one.

## Running locally

### The test stack (one command)

```bash
scripts/dev.sh up          # then open http://localhost:8123
```

Everything the app needs to be clicked through, on one port, loaded with the
same fake data every time:

| | |
|---|---|
| **App** | http://localhost:8123 — `index.html` served straight off the working tree, no cache. Edit, reload, see it. |
| **API** | the same origin under `/api`, exactly as cloudflared path-routes it in production |
| **Data** | 14 invented players, 3 finalized rounds, and one live round open for check-in |
| **Join code** | not asked for by default. `REQUIRE_ROUND_CODE=true scripts/dev.sh up` exercises the gated flow; the fixture's code is always `TAGS` |
| **Admin** | already signed in; the app's own Sign out / Sign in buttons work |

Other commands:

```bash
scripts/dev.sh reseed   # back to the starting board, server keeps running
scripts/dev.sh status   # what's up
scripts/dev.sh down     # stop the server, destroy the database
scripts/dev.sh up --keep   # restart without reloading the fixture
```

`up` reloads the fixture every time on purpose: a session always starts from a
known board, so anything you hit after ten minutes of clicking is reproducible.

Two things production has that a laptop doesn't, both faked in
`backend/src/dev/server.ts`: the single origin in front of the API and the
static file, and **Cloudflare Access**. The frontend asks
`/cdn-cgi/access/get-identity` who you are and hides every admin control if
nobody answers, so without the stand-in there is no Admin view to test.

That server hands an admin identity to anyone who asks, and the fixture
truncates every table — so `src/dev/` is excluded from the build and can't
reach the image, its database is a container of its own (`tags_dev` on
`127.0.0.1:55434`, separate from both compose and the test suite), and
`assertLocalDatabase()` refuses to run against anything but a loopback `*_dev`
database.

### Backend + database (Docker)

The production-shaped stack, for checking the containers themselves:

```bash
cp .env.example .env      # then edit POSTGRES_PASSWORD to something real
docker compose up -d --build
```

This starts PostgreSQL and the API. On boot the API runs migrations, seeds the
tag pool (1–300) and admin allowlist, then serves on port 3001. The frontend is
a single static file, but the page calls same-origin `/api`, so on their own
ports the two halves don't talk. Use the test stack above for that.

### Backend development (without Docker)

```bash
cd backend
npm install
npm run dev            # tsx watch
npm run db:generate    # generate a migration from schema changes
npm run db:migrate     # apply migrations
npm run db:seed        # seed tags + admin
npm run db:seed:dev    # load the test-stack fixture (dev database only)

npm run typecheck      # no output = clean
npm run test:db        # throwaway Postgres on 127.0.0.1:55433 + migrate + suite
npm run test:db:down   # destroy it
```

Set `DATABASE_URL` in the environment (see `.env.example`).

⚠️ The suite's `resetDb()` truncates **every table in whatever `DATABASE_URL`
points at**. `npm run test:db` aims it at its own throwaway container on an
odd port for that reason — never point the suite at a dev or production
database. Three databases, deliberately kept apart:

| Port | Database | Owned by | Survives? |
|---|---|---|---|
| 5432 | `tags` | `docker compose` — the real one | yes, on a volume |
| 55433 | `tags_test` | `npm run test:db` | destroyed by `test:db:down` |
| 55434 | `tags_dev` | `scripts/dev.sh` | destroyed by `dev.sh down` |

## Running your own league

This app is **single-tenant by design**: one deployment = one league. A league's
tags are physical objects it owns, and its admins, standings, and history are
entirely its own — there's no cross-league data to share. So instead of a
`league` dimension in the data model, each league runs its own copy of the site
and database. The codebase is identical across leagues; only configuration
differs.

To stand up a new league (e.g. "Mile Hi Tags"):

1. **Clone the repo** and copy the env template:
   ```bash
   git clone https://github.com/dfish13/tags-app.git
   cd tags-app
   cp .env.example .env
   ```
2. **Edit `.env`** for your league:
   - `LEAGUE_NAME` — shown in the header and page title (e.g. `Mile Hi Tags`).
   - `POSTGRES_PASSWORD` — a strong, unique password.
   - `ADMIN_EMAILS` — comma-separated admin emails (they get write access).
   - *(Optional)* `REQUIRE_ROUND_CODE=true` — make players type a join code
     before they can write to a live round. Off by default; see
     [Join codes](#join-codes).
   - *(Optional)* `THEME_PRIMARY` / `THEME_ACCENT` / `THEME_SECONDARY` /
     `THEME_BG` / `THEME_FONT` — brand the app with your own colors and font.
     Leave blank to use the default look. Colors are CSS hex; the font is any
     CSS `font-family` (the pressed-button shade is derived from the primary).
     **A dark `THEME_BG` gives you a dark theme** — there's no separate switch.
     The app reads the background's brightness and inverts the rest of the
     surfaces (cards, borders, body text, input fills), deriving each from
     `THEME_BG` so they keep its hue. Open `theme-preview.html` in a browser to
     cycle light and dark presets and copy a working set straight into `.env`.
     Live-round styling stays neon on every theme by design: it signals *state*,
     not brand, so it has to stay recognizable through a rebrand.
3. **Start it:**
   ```bash
   docker compose up -d --build
   ```
   On boot the API migrates, seeds the tag pool (1–300) and admins, and serves
   on port 3001. Serve the frontend alongside it (same origin as the API), from
   a folder of its own rather than the checkout:
   ```bash
   scripts/link-public.sh ~/tags-app-public
   cd ~/tags-app-public && python3 -m http.server 8080 --bind 127.0.0.1
   ```
   **Never point a static server at the checkout.** It publishes every file
   under it, `.env` included. See [Deployment](#deployment).
4. **Put it behind your own domain + auth.** The admin model relies on the API
   being reachable *only* through a trusted proxy that injects the
   `Cf-Access-Authenticated-User-Email` header. The reference setup uses a
   Cloudflare Tunnel + Cloudflare Access (see Deployment below); replicate that
   with your own hostname, tunnel, and Access application scoped to
   `your-host/api/admin/*` with your admin email allowlist. **Do not expose the
   API port directly** — bind it to `127.0.0.1` (as the compose file does) so
   the auth header can't be spoofed.

That's it — same code, your config, your data, your host.

## Deployment

The reference instance runs on a Raspberry Pi behind a Cloudflare Tunnel:

- `boulderdg.com/api/*` → the API container (localhost:3001)
- `boulderdg.com/*` → a static server (localhost:8080) over the public folder
- Cloudflare Access protects `/api/admin/*` with an email allowlist.

**The static server serves an allowlist, never the checkout.** Whatever folder
it runs in is published in full, and the checkout holds `.env` (database
password, admin emails), `.git/` and the backend source. So it runs in a
separate folder that [scripts/link-public.sh](scripts/link-public.sh) fills
with symlinks to the files the browser needs. A file not on that list returns
`404` until someone adds it. Verify with
`curl -o /dev/null -w '%{http_code}'` against `/.env`: anything but a `404`
means the server is publishing the checkout.

**Every hostname that routes to the tunnel needs its own Access application.**
`requireAdmin` trusts the `Cf-Access-Authenticated-User-Email` header and does
not verify the Access JWT, which is safe *only* while Access sits in front of
`/api/admin/*` and overwrites that header. On a hostname with no Access
application, the header is whatever the client sends — so adding a second
hostname (a new domain, or `www`) without an application for it hands out admin
writes to anyone. Prefer a redirect rule over a second tunnel hostname when you
only want an alias. Verify with `curl -o /dev/null -w '%{http_code}'` against
`/api/admin/players`: anything but a `302` means Access is not in front.

**The Access policy must stay scoped to `/api/admin/*`.** The rest of
`/api/rounds/*` is reachable without an Access identity *on purpose* — that is
what lets a player at the course check in and enter a score without being on
the admin allowlist. Those routes are scoped to one open round instead, and
optionally to its join code (see [Live rounds](#live-rounds)). Widening the
Access policy to `/api/*` looks
like a tightening but breaks player check-in entirely.

The API and database containers bind to `127.0.0.1` only — they're reachable
solely through the tunnel, which is what makes the admin auth model safe.

### Deploying a change

The two halves deploy differently, and most changes only need one of them:

- **Backend** — `docker compose up -d --build api`. The container entrypoint is
  `migrate.js && seed.js && index.js`, so **deploying applies migrations
  automatically**. Keep the previous image tagged (e.g.
  `tags-app-api:rollback-<sha>`) so a rollback is one `docker tag` away.
- **Frontend** — the public folder's symlinks point into the checkout, so
  **`git pull` alone ships it**: no rebuild, no restart. The exception is a
  change that adds a new public file: re-run `scripts/link-public.sh` after
  pulling it, or the new file returns `404`.

So check `git diff --stat <deployed-sha> origin/main` first and skip the
rebuild entirely when nothing under `backend/` changed.

**No cache-busting step is needed.** [sw.js](sw.js) serves navigations
network-first, so a new `index.html` is live on the next load and the cache is
only an offline fallback — don't bump `CACHE` reflexively on a frontend deploy.

Worth verifying after any deploy: that the served `index.html` matches the
deployed commit, that the auth split still holds — `/api/rounds/live`
returns `200` while `/api/admin/*` returns `302` to the Access login — and that
`/.env` returns `404`.

## License

MIT — see [LICENSE](LICENSE).
