# Nevermore Draft Lab

A Baltimore Ravens draft command center: live draft board, personal target lists, player
comparisons, team needs, a draft news wire, and a mock draft generator. Multi-user, with
data that updates automatically from ESPN's public NFL feeds.

## Run it

Requires Node 22.13+ (uses the built-in `node:sqlite`; no `npm install` needed).

```bash
npm start            # http://localhost:4127
```

**Watch the live board in action** by replaying the completed 2026 draft (one pick every 6s,
separate throwaway database):

```bash
npm run replay       # http://localhost:4128
```

## What updates automatically

| Feed | Source | Refresh |
|---|---|---|
| Draft order + picks | ESPN draft feed | every 15s while the draft is live, 10 min otherwise |
| Projected order | team records (until ESPN publishes the official order with trades) | with the draft feed |
| Prospect big board | ESPN prospect rankings, grades, scouting reports | 6h |
| Roster scan (all 32 teams) | ESPN rosters → depth/age/injury need scores | 12h |
| News | Ravens team news + league-wide draft stories | 5 min |

The server pushes changes to every open browser over Server-Sent Events (pick alerts,
news alerts); the board re-renders without a refresh.

## Users

- Accounts are username + password (scrypt-hashed), with a 30-day session cookie.
- Each user has their own **targets list** (order, tier, notes) and **saved mocks**.
- The **first account created is the admin** and can edit the Ravens needs priorities,
  which everyone sees.

## Config (env vars)

`PORT` · `DB_PATH` (default `data/nevermore.db`) · `DRAFT_SEASON` (force a draft year) ·
`REPLAY_SEASON` / `REPLAY_INTERVAL` (replay a finished draft).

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
