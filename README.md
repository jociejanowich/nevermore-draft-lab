# Nevermore Draft Lab

A Baltimore Ravens draft command center: live draft board, personal target lists, player
comparisons, team needs, a draft news wire, and a mock draft generator. Multi-user, with
data that updates automatically from ESPN's public NFL feeds.

## Run it

Requires Node 22.13+ (uses the built-in `node:sqlite`; no `npm install` needed).

```bash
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

## What updates automatically

| Feed | Source | Refresh |
|---|---|---|
| Draft order + picks | ESPN draft feed | every 15s while the draft is live, 10 min otherwise |
| "If the season ended today" order | ESPN standings + all 32 schedules (strength-of-schedule tiebreaks, playoff teams 19-32, tied teams rotate by round) | standings 10 min, schedules 6h |
| Prospect big board (650+, all 7 rounds) | DraftTek consensus big board, merged with ESPN ranks, scouting reports and headshots | 6h |
| Roster scan (all 32 teams) | ESPN rosters → depth/age/injury need scores | 12h |
| News | Ravens team news + league-wide draft stories | 5 min |

The server pushes changes to every open browser over Server-Sent Events (pick alerts,
news alerts); the board re-renders without a refresh.

## Sharing it (hosting)

The app has to run on a server for other people to open it. It ships with a `Dockerfile`, so any
host that runs containers works. Mount a persistent volume at `/data` so accounts survive restarts.
Cookies are marked `Secure` automatically behind an HTTPS proxy, and sign-in is rate-limited.

## Users

- Accounts are username + password (scrypt-hashed), with a 30-day session cookie.
- Each user has their own **targets list** (order, tier, notes) and **saved mocks**.
- The **first account created is the admin** and can edit the Ravens needs priorities,
  which everyone sees.

## Config (env vars)

`PORT` · `DB_PATH` (default `data/nevermore.db`). The draft class is always the upcoming
real one (picked from today's date); no player shows as drafted until ESPN marks the draft live.

## Layout

```
server/index.js   HTTP server, auth, REST API, SSE
server/sync.js    ESPN polling scheduler + change detection
server/espn.js    ESPN feed clients / normalizers
server/needs.js   Ravens needs model (curated priorities + roster scan)
server/mock.js    Deterministic mock draft engine
public/           SPA (vanilla JS), styles, logo
```

Unofficial fan project; not affiliated with the Baltimore Ravens or the NFL. Data © ESPN.
