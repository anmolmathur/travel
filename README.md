# Wander

A free, open alternative to the paid flight-tracking apps, for anyone who wants to log their travels and see them beautifully. This repository is `travel`; the app calls itself **Wander** and runs at [wander.anmolmathur.com](https://wander.anmolmathur.com).

A self-hosted flight logbook. Every flight you've taken on a 3D globe, lifetime statistics, trips stitched together automatically, a review queue that catches flights you booked but never took, and entry by form, by pasted booking email, by boarding-pass photo or by an AI agent.

It is a single Node.js process with a built-in SQLite database and no npm dependencies, shipped as one Docker image.

## What it does

**Atlas.** A night-side globe (or flat map) with every route drawn as a glowing great-circle arc, weighted by how often you flew it, and small planes moving along the busiest ones. Train, car, bus and ferry legs get their own colour and dash, with a little train, car, bus or boat travelling along them. Visited countries are lit, home base pulses, and upcoming trips are dashed. Click an airport or route for details. **Replay the years** animates your map growing year by year. Below the map: a passport of country stamps in the order you first arrived, records (longest, shortest, furthest from home, north/south/east/west-most), airline cards with logos (defunct carriers are marked), and the full OpenFlights-style numbers.

**Plan.** Future trips. Say where and roughly when, who's going, what matters most (cheapest, fastest, comfort) and which ways you'll travel; Wander asks your AI provider for the best ways to get there, using live web results from your SearXNG when it's set up, your home airport and the airlines you fly most. It shows two to four options with their legs, typical times, distance, a rough price range (an estimate, never a live fare), pros and cons and tips, each checked against real airports (an option with a made-up airport or a broken connection is dropped), with a small map. Every leg links to Google Flights and Skyscanner (or IRCTC and redBus) with the route and dates filled in, to check fares and book there. It also checks your family's saved visas for the destination. Once booked, paste the confirmation and the journeys are logged to the trip; the plan then shows as Booked, and Travelled once the dates have passed. Plans are visible to the signed-in owner only.

**Routes.** One journey at a time: a numbered list (newest first, for whoever is selected) beside a globe that turns and zooms to frame the route, so both ends are clearly in view, then draws the great-circle arc with a plane flying it (ground legs get their own line and vehicle). The flight time, flight number, airline, aircraft, distance and date sit above the list, and dials follow the plane: distance covered, average speed, elapsed time and carbon. Each journey shows its carbon (kg CO₂e per person, with how much a train, bus or ferry saved over flying), and the year's total sits above the list, split by mode. The estimate uses the UK government's DESNZ 2024 conversion factors per passenger-km: flights by haul (domestic, short, long) and cabin, with radiative forcing and 8% added for real routings; trains 0.035, buses 0.027 and ferries 0.019 kg per km; a car 0.166 kg per km shared by everyone in it. Insights uses the same figure. With more than one person in the logbook, each traveller gets a line in their own colour (the colour of their avatar), side by side when you travelled together, with a legend and coloured dots in the list. Pick a year to see it January to December, with a timeline under the globe marking each journey; **▶ Play** flies through the year one journey after another (Space plays or pauses). The list turns page by page, sliding sideways (‹ ›, PageUp/PageDown, or swipe on a phone). Step through with the arrows (or ← → keys), tap a row, or drag the globe to look around.

**Trips.** Flights are grouped into journeys that leave home and end when you land back, with a mini-map and route chain for each. A ⋯ in the chain marks a leg that isn't in the log.

**Journeys (for use on the way).** Your next trains and flights as tickets built for a phone: a countdown, the PNR or booking reference with a Copy button, each person's coach and berth, colour-coded booking status (CNF, RAC, WL), chart and platform, and one-tap links: the official PNR enquiry and NTES pages, SMS "PNR …" to 139 (works without mobile data), live running status, coach position, call 139, and flight status for flights. **📊 Confirmation chance** asks [ConfirmTkt](https://www.confirmtkt.com) for the ticket's chance of confirming (only the PNR is sent, and only when you tap) and shows it on the card with ConfirmTkt's statuses and the time it was checked; it's kept apart from your own status, and asking again within two minutes reuses the last reading. If the reading looks wrong, `docker exec wander node server/cli.js confirmtkt <PNR>` shows what Wander reads from the page and the page's layout, without names. **Update status** records a new status, the chart, the platform and berths in a few taps. When something leaves within a day or is under way, the app opens straight to Journeys.

**Web search in place (SearXNG).** Point Wander at your own [SearXNG](https://docs.searxng.org/) (⚙ AI settings → Web search, or `SEARXNG_URL` in `.env`; on the same Docker network it's usually `http://searxng:8080`, and JSON must be enabled in its `search.formats`). Live running status, Platform, Coach position, Timetable, Flight status and Gate & terminal then show their results inside the app, and **Summarise with AI** reads just those snippets and answers in a sentence, naming its sources. Search words never include a PNR or a name. Without SearXNG these links open Google.

**Train tickets (Indian Railways).** Train legs keep the PNR, train name, class, quota, station codes, arrival time, platform, booking status, chart and a coach/berth/status row for each traveller. Paste the IRCTC booking or chart SMS into the Add form to fill it in; this runs on your device, with no AI and no network. About 100 major stations map to their city's airport for the map; others ask you to pick the city.

**Visas.** Keep every visa in the family's passports, with a status for each one. Tap **📷 Add a visa**, photograph the visa page (the phone camera opens directly), and the AI reads the country, type, class, entries, dates, stay limit, visa and passport numbers into a form you check before saving. The two machine-readable lines at the bottom of a visa carry check digits; when they pass, Wander trusts them over a misread printed date. Each visa card shows the days left (amber within 60 days), entries used against single or double entry, each visit and its length against the stay limit, and for a Schengen visa (one visa for the whole area) the days spent in the area in the last 180. Visits come from your logged flights and ground legs, so trips inside the country or between Schengen members don't count as new entries. Warnings show for a stay over the limit, more trips planned than the visa allows, a trip after it expires, or a passport that expires before the visa or within six months. Upcoming journeys show whether each traveller's saved visa covers that date. Visas are listed newest first, and **⬇ Excel** downloads them all as a spreadsheet (full numbers, real dates) for filling in forms. Numbers stay masked on screen until tapped. The photo is optional, is stored apart from the other data on your server, and opens from the card; visas and photos are also kept on the device for offline use (at an immigration desk) until you sign out. Visas are for the signed-in owner only: public viewers and the agent API token can't see them. Reading a photo sends it to the AI provider you configured; typing the details in needs no AI.

**Offline.** A service worker keeps the app and your latest logbook on the device. On a slow or missing connection it shows the saved copy with an "Offline" note, and tells you when a change couldn't be saved. Signing out clears it. Added to the home screen, Wander refreshes when you pull down from the top, and quietly fetches the latest data when you come back to it after a minute or more.

**Trains, cars, buses and ferries.** Log the ground legs between flights (Milan to Rome by train, a drive to Goa) from the Add form's mode picker, a CSV `Mode` column, or an agent's `mode` field. Each end is the main airport code of its city (Milan: LIN or MXP, Rome: FCO); two airports of one city count as connected. Ground legs join your trips, light up the countries they reach and show on the map, but stay out of the flight figures (flights, airports, airlines, km flown), which get their own "On the ground" card. Distance is the straight line plus 20% unless you enter the road or rail km.

**Insights.** Flights and new airports per year, a month-by-year heatmap, month and weekday patterns, top routes and airports, aircraft families and types, haul bands, domestic vs international and a rough CO₂ estimate.

**Review.** Flags likely errors: codeshares logged twice (TK774 and WY5774), exact duplicates, a route rebooked within four days with no return in between, days whose flights can't form one journey, and planned flights whose date has passed. **Not flown** keeps a flight in the log (struck through) but removes it from every statistic, and can be undone.

**Family.** Every flight records who flew it. Switch the whole app (map, stats, passport, trips) between people or the whole family with the buttons above the stats. Trips have one-click "Who went" buttons, and flights imported from someone else's bookings arrive unassigned and wait in Review until you say whose they were. Manage the list under Logbook → People, or seed it with `WANDER_PEOPLE=me:Anmol,kruti:Kruti`. CSV exports and imports carry a `Travellers` column (`me;kruti`, or `unassigned`).

**Logbook.** Searchable, sortable table with edit, not-flown and delete. OpenFlights CSV import and export; Wander's export adds `Travellers` and `Mode` columns, and puts a ground leg's operator in `Airline`.

### AI features

Bring your own key: open **AI settings** (the ⚙ AI button, owner only) and pick a provider, paste its API key, press **Load models** to choose from the models that key can use, and **Test**. Supported:

- **Google Gemini** (free tier available): key from https://aistudio.google.com/apikey.
- **OpenAI**, or any OpenAI-compatible server (OpenRouter, Groq, a local Ollama) by setting its base URL.
- **Anthropic Claude**: key from https://console.anthropic.com/settings/keys.

"Model" handles Smart add and trip names; "Model for questions" handles Ask, year in review and Where next. The key is stored in the server's database (the `wander-data` volume) and never sent to the browser: the settings screen only shows its last four characters. Only the signed-in owner can see or change these settings; the API token used by agents can't. Alternatively, set `GEMINI_API_KEY` in `.env`; saved settings win over it, and **Use the server's .env settings** goes back to it. With a key from either place, these switch on. All calls go from the server.

- **Smart add**: paste a confirmation email or itinerary, or drop an e-ticket PDF or a boarding-pass or e-ticket screenshot; the AI returns every segment for you to check before saving.
- **Ask your logbook**: questions in plain English ("How many times have I flown to Delhi?", "Which airline did I fly most in 2023?").
- **Year in review**: a short written recap with highlights for any year (cached until that year's flights change).
- **Trip names**: evocative names and one-line summaries for trips.
- **Where next**: destination ideas you haven't visited, reachable from home.

`GEMINI_MODEL` handles extraction and trip names; `GEMINI_MODEL_SMART` handles questions, recaps and ideas. Both default to `gemini-flash-latest`, Google's alias for its current Flash model, which works on the free tier. Pro models need billing enabled on the key's Google project; set `GEMINI_MODEL_SMART` to one (for example `gemini-pro-latest`) if you have it. If the smart model has no quota, Wander uses the fast model instead. Google's free tier also caps each model's requests per day (20 for some Flash models). When a model's daily allowance runs out, Wander moves to the next Flash or Flash-Lite model that still has one and stays there until the first resets; when they're all used up, the error says when they reset. For more than a handful of AI requests a day, turn on billing for the key's Google project.

If an AI feature shows an error, run this on the server. It checks the key, lists the models your key can use and makes two small test calls:

```bash
docker exec wander node --disable-warning=ExperimentalWarning server/cli.js ai-check
```

If a configured model has been retired, Wander switches to the newest available model of the same family (flash or pro) and logs which one it picked (`docker logs wander`).

### Flight lookup (optional)

With an AeroDataBox key from RapidAPI (free tier: 600 units a month), **Look up** on the Add form fills in route, departure time, duration and registration from a flight number and date.

A booking reference (PNR) alone can't be looked up: no public API returns a booking from its PNR. Smart add with the confirmation email is the practical route.

## Run it locally

Needs Node 22.13 or newer.

```bash
npm run dev                        # http://localhost:3000, no password, data in ./data/dev.db
npm run import -- ~/Downloads/openflights-export.csv
npm test
```

## Host it on a server (Hetzner or any Docker host)

### One-click deploy from GitHub (recommended)

Add these repository secrets (Settings → Secrets and variables → Actions):

| Secret | Value |
|---|---|
| `HETZNER_HOST` | Server IP or hostname reachable over SSH from GitHub |
| `HETZNER_USER` | SSH user that can run `docker` (and create `/opt/wander`, or has passwordless sudo) |
| `HETZNER_SSH_KEY` | Private key for that user (the matching public key goes in `~/.ssh/authorized_keys`) |
| `HETZNER_PORT` | Optional, if SSH isn't on 22 |
| `GEMINI_API_KEY` | Optional, turns on the AI features |
| `AERODATABOX_API_KEY` | Optional, turns on flight lookup |

Then run **Actions → Deploy → Run workflow**, or push to `main`. `deploy/remote-deploy.sh` runs on the server over SSH. On the first run it creates `/opt/wander` with a random password and API token. On every run it pulls the new image and recreates only the `wander` container. If `cloudflared` runs in Docker, it also joins Wander to the same network. The log ends with the URL to use for the Cloudflare tunnel route (`http://wander:3000` for a containerised `cloudflared`, `http://localhost:3040` otherwise). Read the generated password on the server with `grep WANDER_PASSWORD /opt/wander/.env`.

### Manual setup

1. **DNS.** Add an `A` record for `wander.anmolmathur.com` pointing at the server's IPv4 (and `AAAA` for IPv6). If the domain is on Cloudflare, either leave it DNS-only and let Caddy/certbot issue the certificate, or proxy it and use a Cloudflare origin certificate.
2. **Image access.** The GitHub Action publishes `ghcr.io/anmolmathur/travel`. While the repo is private, log the server in once with a personal access token that has `read:packages`:
   `echo <token> | docker login ghcr.io -u anmolmathur --password-stdin`
3. **Start it.** Copy `deploy/setup-server.sh` to the server and run it. It creates `/opt/wander` with a compose file and a `.env` containing a random password and API token, then starts the container on `127.0.0.1:3040`.
4. **Add your keys.** Edit `/opt/wander/.env` and set `GEMINI_API_KEY` (and optionally `AERODATABOX_API_KEY`), then `docker compose up -d`.
5. **Publish it.** Point your reverse proxy at `127.0.0.1:3040` using the matching file in `deploy/` (Caddy, nginx or Traefik). With Cloudflare Tunnel, add a public hostname `wander.anmolmathur.com → http://localhost:3040`.
6. **Load your history.** Sign in and use Logbook → Import CSV, or on the server:
   `docker compose exec wander node server/cli.js import /data/openflights.csv` (copy the file into the volume first with `docker cp`).
7. **Automatic updates with Watchtower (optional).** The container carries the label `com.centurylinklabs.watchtower.enable=true`. If the server already runs [Watchtower](https://containrrr.dev/watchtower/) with `WATCHTOWER_LABEL_ENABLE=true`, it pulls each new image on its own schedule (for example nightly) and recreates the container, keeping its volume and networks. The image must be pullable without logging in (make the `travel` package public on GitHub), or Watchtower needs the registry login mounted.
8. **Automatic deploys on every push (optional).** Add repository secrets `HETZNER_HOST`, `HETZNER_USER` and `HETZNER_SSH_KEY` (and `HETZNER_PORT` if not 22). Every push to `main` then runs the tests, builds a multi-arch image and restarts the container on the server.

Back up the database with `docker compose exec wander node server/cli.js export > wander-backup.csv`, or copy `/data/wander.db` from the `wander-data` volume.

## Let Claude (or any agent) keep the log

Wander serves a [Model Context Protocol](https://modelcontextprotocol.io) endpoint at `/mcp`, authenticated with `WANDER_API_TOKEN`. Tools: `list_flights`, `list_people`, `set_travellers`, `replace_airport`, `add_flight`, `add_flights`, `update_flight`, `mark_not_flown`, `restore_flight`, `delete_flight`, `get_stats`, `review_queue`, `lookup_flight`.

Claude Code:

```bash
claude mcp add --transport http wander https://wander.anmolmathur.com/mcp \
  --header "Authorization: Bearer $WANDER_API_TOKEN"
```

Clients that can't send headers (such as a claude.ai custom connector) can use `https://wander.anmolmathur.com/mcp/<WANDER_API_TOKEN>`. Treat that URL like a password.

Then just say "Add IndiGo 6E 2114 Mumbai to Delhi on 12 October, seat 14A" or "Mark my 9 October Kolkata flight as not flown".

### REST API

Send `Authorization: Bearer <WANDER_API_TOKEN>`, or sign in for a session cookie.

| Method | Path | |
|---|---|---|
| GET | `/api/flights` | All flights |
| POST | `/api/flights` | Add one (`date`, `from`, `to` required; IATA codes) |
| PUT / PATCH / DELETE | `/api/flights/:id` | Replace, change fields (e.g. `{"status":"cancelled"}`), delete |
| POST | `/api/import` | OpenFlights CSV as the request body |
| GET | `/api/export.csv` | OpenFlights-compatible export |
| GET | `/api/stats?year=` · `/api/trips` · `/api/review` | Summaries |
| GET | `/api/lookup?flight=&date=` | AeroDataBox lookup |
| POST | `/api/ai/extract` · `/api/ai/ask` · `/api/ai/story` · `/api/ai/trips` · `/api/ai/next` | Gemini features |
| GET / POST · PUT / DELETE | `/api/plans` · `/api/plans/:id` | Trip plans (owner session only). `POST /api/plans/:id/advise` starts route suggestions (`202 {job}`; poll `GET /api/plans/advise/:job`); `POST /api/plans/:id/bookings` logs journeys to the plan |
| GET / POST | `/api/visas` | Visas with their status; add one (`country`, `validUntil` required; optional `photo` data URL). Owner session only |
| PUT / DELETE | `/api/visas/:id` | Change (`"photo": null` removes the photo) or delete. GET `/api/visas/:id/photo` returns the photo |
| GET | `/api/visas/export.xlsx` | Every visa as an Excel sheet, newest first, with full numbers and real dates. Owner session only |
| POST | `/api/visas/read` | `{ "image": dataURL }` → fields read from a visa photo, not saved |

## Configuration

See `.env.example`. `WANDER_PASSWORD` is required on any public server; without it the app is open to anyone who can reach it. `PUBLIC_READ=true` lets anyone with the link view (not edit).

## Data and credits

Airports from [OurAirports](https://ourairports.com/data/) (public domain). Airline and aircraft codes from [OpenFlights](https://openflights.org/data.php) (ODbL). Country shapes from Natural Earth via [world-atlas](https://github.com/topojson/world-atlas). Map drawing with [D3](https://d3js.org) and [topojson-client](https://github.com/topojson/topojson-client) (ISC, vendored in `public/vendor`). Airline logos load from pics.avs.io and flags from flagcdn.com at view time.

## Ideas for later

Email forwarding address that files bookings automatically; boarding-pass barcode (IATA BCBP) and Apple Wallet pass import; nightly status checks that mark cancelled flights; a shareable year-in-review image; public profile pages with per-flight privacy; family logs where a shared trip appears on everyone's map; aircraft registration history ("you flew VT-ISK three times").
