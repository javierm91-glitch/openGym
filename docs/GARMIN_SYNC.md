# Garmin Connect sync

Your rides (and runs and hikes) come into openGym from Garmin Connect on their own, with the
same power, heart rate, cadence, elevation and route a `.fit` file picked by hand gives. They
show up on Stats under Rides, and the AI Coach reads them like any other ride.

## How it works

Garmin opened its Connect Developer Program to individuals in October 2026: anyone can make a
**Personal API key** for their own account, free, without applying. The key reads that one
account's data. It is pull only: Garmin does not tell openGym when a ride is saved.

- The key lives on the server, in `.env`, never in the app or the browser.
- The server trades it for a 24-hour access token (`api/garmin.js`) and offers two routes to
  the one profile the key is for: the list of recent activities and one activity's original
  `.fit` file.
- The app asks when it opens, every half hour while it stays open and when it comes back to the
  front (`components/GarminSync.jsx`). New files are read with the same reader as a manual
  import (`lib/ride-file.js`) and merged the same way (`lib/activities.js mergeRideImports`), so
  a ride already here from a file or Health Connect gets the file's data instead of a second copy.
- The first sync reaches back 30 days. Each device remembers which Garmin activities it has read
  (`localStorage` `gym_garmin_v1`), so each file is downloaded once per device.
- Stats → Rides shows when it last synced, with **Sync now**.

## Setup

1. Sign in to Garmin Connect on the web, open the settings, find **Personal API Key** and make a
   key. Copy it straight away: Garmin shows it once. Pick how long it lasts (30 days to a year)
   and put a reminder in your calendar to renew it.
2. Put it in `.env` beside `docker-compose.yml`:

   ```
   GARMIN_API_KEY=paste-the-key-here
   ```

   On an instance with more than one profile, also set `GARMIN_UID` to your profile's id
   (Settings → Account → Account ID). With one profile it is not needed.
3. `docker compose up -d` (the api container reads `.env` when it starts).
4. Open the app. Stats shows a Rides card with "Garmin: syncing…" and then your rides.

When the key expires the app says "Garmin refused the API key": make a new one and repeat steps
2 and 3.

## What it does not do (yet)

- Nothing goes back to Garmin (no workouts or courses to the watch).
- Without the app open somewhere, nothing syncs; the rides arrive the next time it opens.
- Garmin's own numbers that are not in the file (training load, VO2 max, recovery time) are
  not read.

## Unconfirmed

The Personal API's endpoints were taken from Garmin's swagger as quoted by working open-source
clients, not tested against a live key from this repository: `personal.connectapi.garmin.com`,
`POST /personalapitoken-service/personal-api/personal-api-key/token` with
`Authorization: ApiKey <key>`, `GET /activitylist-service/activities/search/activities` and
`GET /download-service/files/activity/{id}` (a zip with the `.fit` inside). `GARMIN_API_BASE`
overrides the host if Garmin moves it.
