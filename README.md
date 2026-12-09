# eco-gaming-import-validator

A strict TypeScript CSV validation service for game operations imports covering players, sessions, events, and maps. Validation is non-mutating: it returns normalized accepted rows and bounded row-level diagnostics without importing data into a database.

## Run and validate

Requires Node.js 22 or newer.

```powershell
npm ci
npm run lint
npm run check
npm test
npm run build
npm start
```

The service listens on `127.0.0.1:4173` by default. Override with `PORT` and `HOST`.

## HTTP API

- `GET /health` — service health.
- `GET /schemas` — required/optional columns and import limits.
- `POST /validate/players`
- `POST /validate/sessions`
- `POST /validate/events`
- `POST /validate/maps`

Send `text/csv` directly or `application/json` with a `{ "csv": "..." }` property. A valid file returns HTTP 200; row-level validation issues return HTTP 422 with `totalRows`, `acceptedRows`, `totalErrors`, errors and accepted normalized records. Malformed CSV or headers return HTTP 400.

### CSV schemas

- **players:** `player_id,display_name,region`; optional `joined_at`.
- **sessions:** `session_id,player_id,map_id,started_at,status`; optional `ended_at`.
- **events:** `event_id,session_id,player_id,event_type,occurred_at`; optional numeric `score`.
- **maps:** `map_id,map_name,mode,max_players` (`max_players` is 1–256).

Fields support quoted CSV strings and escaped quotes. Requests are capped at 1 MiB and 5,000 data rows; diagnostics return at most 100 row summaries to keep responses bounded. See [architecture](docs/architecture.md) and the [project site](docs/index.html).
