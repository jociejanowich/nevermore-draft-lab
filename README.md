# Nevermore Draft Lab

A Baltimore Ravens draft command center: live draft board, personal target lists, player
comparisons, team needs, a draft news wire, and a mock draft generator. Multi-user, with
data that updates automatically from ESPN's public NFL feeds.

**Live site: https://nevermore-draft-lab.onrender.com** (works in any browser on phone, tablet
or computer; tap **Sign in / Join** to make a free account).

## Features

| Page | What it does |
|---|---|
| **Live Board** | Every pick as it happens, plus the Ravens' projected pick ("if the season ended today"), all 7 of their picks and 5 candidates for each |
| **Big Board** | 680 prospects across all 7 rounds, ranked by the source you choose, with each source's rank shown side by side |
| **My Rankings** | Build your own boards (e.g. "My Top 50") from scratch, from a source's top N, or by pasting any list |
| **My Targets** | Your personal shortlist, in **your** order (see below) |
| **Compare** | Up to 4 players side by side |
| **Needs & News** | Ravens positional needs ranked from biggest to smallest, grouped as **Top need / High / Moderate / Low** with a 0-100 need score and the top available prospects for the biggest needs; plus Ravens and draft news |
| **Mock Lab** | 1-7 round mock drafts; Ravens picks can be automatic, from your targets, or made by you |

### My Targets: your order, not the experts'

Star (☆) a player anywhere in the app to add him to My Targets. Your list is ranked by how much
**you** like each player: if your favorite is the 80th-ranked prospect, make him your #1. Each row
shows your number in large type and his overall rank underneath.

- **Move a player:** type a number in his rank box, tap **⤒** to make him your #1, use **↑ ↓**,
  or drag **⋮⋮** (computer).
- **Sort by:** **My order** (default, the only view you can rearrange), **Overall rank** or
  **Tier**. The other views never change your saved order, and the app remembers your choice.
- **Tiers and notes:** tag each player Must Have / Target / Value / Sleeper and add scouting notes.
- **Where your order is used:** the "top realistic target" box and the Mock Lab's
  **From my targets list** mode take your highest-ranked available player first.
- Saved to your account, so it's the same on every phone and computer you sign in on.

## Run it

Requires Node 22.13+. Run `npm install` once.

```bash
npm install
npm start            # http://localhost:4127
```

## Where the data comes from

| Data | Source |
|---|---|
| Live picks, draft status, official order | ESPN draft feed |
| Standings, schedules ("if the season ended today" order) | ESPN |
| Rosters (team needs), news | ESPN |
| Prospect rankings | **DraftTek** (655), **CBS Sports** (200), **ESPN** (100), **Ourlads** (64). Pick one from the RANKINGS menu |
| Scouting reports, headshots | ESPN |

Analysts who don't publish open data (Mel Kiper, PFF, The Athletic…) can be added by pasting
their list into **My Rankings → Import a list**. Every account can build its own boards
(e.g. "My Top 50"), and choosing one re-ranks the Big Board, pick candidates and mock drafts.

## How data is retrieved and stored

```
 ESPN · DraftTek · CBS · Ourlads           (public websites/feeds)
            │  server fetches on a timer
            ▼
   Nevermore server (Render) ──► feed cache (throwaway, refills itself)
            │        ▲
            │        └──── accounts · targets · rankings · mocks · needs ──► Turso database
            ▼  pushes "something changed" instantly
   every open browser (phones, laptops)
```

- **Retrieval:** browsers never talk to ESPN or the ranking sites. The server fetches
  everything on its own schedule (table below), checks what changed, and pushes an update to
  every open page over Server-Sent Events, so screens refresh without anyone tapping reload.
- **Feed data** (picks, standings, rankings, rosters, news) is kept in a throwaway cache file on
  the server. It can be rebuilt any time from the sources, so losing it is harmless.
- **User data** (accounts, hashed passwords, sign-in sessions, targets, custom rankings, saved
  mocks, needs priorities) is stored in **Turso**, a hosted SQLite database, so it survives
  restarts, sleeps and redeploys. Passwords are never stored in readable form (scrypt hashes).
- **On the free plan** the server sleeps after ~15 minutes with no visitors. While asleep it
  fetches nothing. The first visit wakes it (up to ~60 s); it then refetches everything within
  about a minute, so what you see is always current once it's awake.

## What updates automatically

| Feed | Source | Refresh (while the server is awake) |
|---|---|---|
| Draft order + picks | ESPN draft feed | every 15 s while the draft is live · every 1 min in April/May of draft year · every 10 min otherwise |
| "If the season ended today" order | ESPN standings + all 32 schedules (strength-of-schedule tiebreaks, playoff teams 19-32, tied teams rotate by round) | standings 10 min, schedules 6 h |
| Prospect rankings (680, all 7 rounds) | DraftTek, CBS Sports, ESPN, Ourlads, merged by name | 6 h |
| Roster scan (all 32 teams) | ESPN rosters → depth/age/injury need scores | 12 h |
| News | Ravens team news + league-wide draft stories | 5 min |

### Through the season

| When | What happens |
|---|---|
| **Regular season (now → early Jan)** | After every game the standings change, so the Ravens' projected pick (the big gold number), all 7 of their picks and the candidate lists move on their own. Rankings sources update weekly-ish; the app picks that up within 6 h. |
| **Playoffs (Jan → Feb)** | Playoff teams drop to picks 19-32 as they're eliminated. Non-playoff order (1-18) is final once the regular season ends. |
| **Offseason (Feb → Apr)** | Once ESPN publishes the official order (trades and compensatory picks included), the app switches to it automatically: "If the season ended today" becomes "Official draft position" and the board shows OFFICIAL ORDER. If only some rounds are published at first, those use the official order and the rest stay projected until they're out. Free agency and trades show up in the roster scan, so team needs shift. Big boards keep updating through the combine and pro days. |
| **Draft week (late Apr)** | Draft feed checks every minute; when ESPN marks the draft live it switches to every 15 s. Each pick appears on everyone's board within seconds, drafted players drop out of targets, candidates and mocks, and a pick alert pops up. Before that moment nobody is ever shown as drafted. |
| **After the draft** | From May 1 the app tracks the next year's class. The class is chosen from the date when the server starts, which on the free plan happens every time it wakes up (or on any redeploy). |

The server pushes changes to every open browser over Server-Sent Events (pick alerts,
news alerts); the board re-renders without a refresh.

## Sharing it for free (Render + Turso)

The app needs to run on a server for family to open it from a text message. This setup costs $0:
**Render** runs the app and **Turso** stores accounts, targets, rankings and mocks (Render's free
servers erase their disk every time they sleep, so user data can't live there).

**1. Turso (database)**
1. Sign up at [turso.tech](https://turso.tech) (free plan).
2. Create a database (any name, e.g. `nevermore`).
3. Copy its **database URL** (starts with `libsql://`) and create an **auth token**. Keep both handy.

**2. Render (the website)**
1. Sign up at [render.com](https://render.com) with your GitHub account (free plan).
2. **New → Blueprint**, pick the `nevermore-draft-lab` repo. Render reads `render.yaml`.
3. When asked, paste `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, then **Apply**.
4. After the first deploy (a few minutes) you get a link (this project's is
   https://nevermore-draft-lab.onrender.com). **Open it and create your account first**; the
   first account is the admin.
5. Text that link to family. It works in any browser on any phone, tablet or computer.

Free-plan notes: after ~15 minutes with no visitors the site sleeps, and the next visit takes
30-60 seconds to wake. Live data refills on its own within a minute of waking. Pushing to `main`
redeploys automatically.

Running locally without Turso still works: data goes to `data/nevermore.db`.

## Users

- Accounts are username + password (scrypt-hashed), with a 30-day session cookie.
- Each user has their own **targets list** (their own order, tiers, notes), **custom rankings** and **saved mocks**.
- The **first account created is the admin** and can edit the Ravens needs priorities,
  which everyone sees.

## Config (env vars)

`PORT` · `DB_PATH` (default `data/nevermore.db`) · `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` (store user data in Turso instead). The draft class is always the upcoming
real one (picked from today's date); no player shows as drafted until ESPN marks the draft live.

## Layout

```
server/index.js   HTTP server, auth, REST API, SSE
server/sync.js    ESPN polling scheduler + change detection
server/espn.js    ESPN feed clients / normalizers
server/order.js   "If the season ended today" draft order + tiebreaks
server/bigboard.js, server/sources.js   DraftTek / CBS / Ourlads rankings + merge
server/db.js      Turso (user data) + local feed cache
server/needs.js   Ravens needs model (curated priorities + roster scan)
server/mock.js    Deterministic mock draft engine
public/           SPA (vanilla JS), styles, logo
```

Unofficial fan project; not affiliated with the Baltimore Ravens or the NFL. Data © ESPN, DraftTek, CBS Sports and Ourlads.
