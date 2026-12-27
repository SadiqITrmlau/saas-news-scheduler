# SaaS News Scheduler

A local dashboard for SaaS and software news. The application checks public RSS feeds every two hours, retains articles published within the previous 24 hours, and links to the original articles.

## Start

Requires Node.js 24 or newer and npm.

1. Run `npm install` to restore dependencies.
2. Run `npm run db:init` to initialize the local database.
3. Run `npm run build` to build the dashboard.
4. Run `npm start` and open http://127.0.0.1:3000.

The application runs a collection on startup if the current two-hour UTC slot has not already been processed. It checks for the next slot once per minute. Press Ctrl+C to stop the dashboard.

On Windows, the per-user scheduled task `SaaSNewsScheduler-<username>` can run collection and delivery while the dashboard is closed. The task requires the user to be signed in and the laptop to be awake. Use `scripts/install-task.ps1` to register it and `scripts/remove-task.ps1` to remove it. A running dashboard handles the task through its local API.

The database lives in `data/news-db`. It uses embedded PostgreSQL through PGlite and needs no separate database service. Only one application process should open that directory at a time. Stop the app before running `npm run db:init`.

## Development

Run `npm run dev` for the backend and `npm run dev:web` in another terminal for the Vite dashboard. The Vite server proxies API requests to port 3000. Run `npm run typecheck`, `npm test` and `npm run build` to verify changes.

## Behavior

- Sources include SaaStr, InfoQ, TechCrunch Enterprise, AWS News, GitHub Changelog, The Verge and The New Stack. Publisher access restrictions can prevent individual articles from being included.
- Publication times must include a timezone. Articles outside the rolling 24-hour window or dated in the future are excluded.
- URLs are normalized and related coverage is grouped into stories.
- Public article pages are checked for a successful HTML response. Publication metadata is taken from the page where available, otherwise the feed timestamp is retained and labelled.
- Atom entries use their published timestamp, never their updated timestamp.
- Run records include per-source fetched, eligible, verified, saved and rejection counts.
- The dashboard keeps the latest nonempty briefing while its articles remain within 24 hours.
- Summaries use the configured AI provider or labelled local extracts.
- A failed feed does not stop other sources. Run history records success, partial failure or failure.
- Manual collection is available through the dashboard. Overlapping collections are rejected.

## API

With the app stopped, run `npm run news:collect` for a one-off live collection. Run `npm run news:reverify` to recheck recent feed-only dates. Both commands use the same local database as the app.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/briefings/latest | Latest run and selected articles |
| GET | /api/articles | Recent stored articles |
| GET | /api/runs | Run history |
| POST | /api/runs | Collect now |
| GET | /api/sources | List configured feeds |
| GET | /api/scheduler/status | Next UTC slot and running status |

## Intelligence processing

Collection groups related coverage into stories using title terms, event types and a 48-hour window. It ranks stories using topical fit, freshness, event specificity and detail. Ranking components are stored in `stories.ranking_details`. Related article URLs remain available.

The default summary is a local extract. To enable generated summaries, set `OPENAI_API_KEY` in the app's environment and optionally set `OPENAI_MODEL` (default `gpt-4.1-mini`). Public titles and feed excerpts are sent to the OpenAI Responses API. API usage may incur charges. Each collection makes at most 20 model requests. Provider failures fall back to labelled extracts.

The initial four stored stories have one-time Codex summaries, labelled `codex`. New stories use the configured provider or local extracts.

Run `npm run news:process` with the application stopped to process existing records or generate summaries after configuring the provider. The dashboard labels generated summaries and local extracts.

## Limitations

Story matching uses heuristics and can miss differently worded coverage. Feed publishers may delay or change feeds. The laptop cannot collect while asleep. Source and schedule editing are future work. PostgreSQL server deployment would require replacing the PGlite adapter and adding a shared job lock.

## Two-hour digest and email

The dashboard stores a top-five digest for each two-hour UTC slot. Fewer than five are shown when fewer qualify. Stories can recur across slots while still within 24 hours.

Open **Delivery settings** in the dashboard to enter the SMTP sender, host, port, username and password. Save and use **Send test email** to verify the provider. The recipient is configurable there. Settings are stored locally in `data/email-settings.json` as plain text. Keep this file private. Environment variables listed in `.env.example` can also supply settings.

Email selects stories with generated summaries and direct links. Configure `OPENAI_API_KEY` in `.env` for automatic AI summaries. Without a provider, new stories use local extracts in the dashboard and are excluded from email. No email is sent when no AI-summarized stories qualify. Failed deliveries are recorded and retried on subsequent scheduler ticks, up to three attempts.
