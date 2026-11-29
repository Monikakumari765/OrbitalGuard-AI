# OrbitalGuard

Full-stack orbital monitoring built with React, Three.js, FastAPI, SGP4, and SciPy. The app plots satellite positions, screens current proximity, and computes cached 24-hour geometric close-approach candidates.

## Preview

- **Web app:** [orbital-guard-ai.vercel.app](https://orbital-guard-ai.vercel.app/)
- **API docs:** `/docs` on the configured API deployment
- **Health:** `/` on the configured API deployment

## Capabilities

- Interactive 3D Earth with up to 1,000 catalog objects.
- Searchable, paginated catalog with source, TLE age, altitude, and speed.
- SGP4 propagation and `cKDTree` current-position screening.
- Background 24-hour screening, sampled every 60 seconds, with local minimum refinement for broad-phase candidates.
- NOAA planetary K-index context.
- JWT account and persistent satellite watchlists.
- Compact source states distinguish live, cached, and synthetic positions.

The future screen reports geometric miss distance and time of closest approach. It does not estimate collision probability: that requires orbit uncertainty and a validated encounter model. The app is for research and visualization, not flight operations.

## Architecture

```text
React + TypeScript + Three.js
          │ REST + WebSocket
          ▼
FastAPI ─ SGP4 ─ cKDTree ─ bounded TCA refinement
          │ SQLAlchemy
          ▼
SQLite (local) / PostgreSQL (deployment)
```

## Run locally

### Backend

```bash
cd backend
python3 -m venv venv
source venv/bin/activate
python -m pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

The API uses local SQLite by default. It starts with a small synthetic catalog and replaces it when the CelesTrak active feed is available. The source indicator remains visible in the app.

### Frontend

In a second terminal:

```bash
cd frontend
npm ci
npm run dev
```

Open the Vite URL shown in the terminal. Set `VITE_API_URL` in `frontend/.env.local` to point at a non-local API; the telemetry WebSocket URL is derived from it.

## Checks

```bash
cd backend
python -m pip install -r requirements-dev.txt
PYTHONPATH=. pytest -q
cd ../frontend
npm ci
npm run lint
npm run build
```

GitHub Actions runs the backend checks and frontend lint/build on pushes and pull requests.

## Deployment

The repository includes a Dockerfile and Render Blueprint for the API. Create a PostgreSQL database with your hosting provider, then set `DATABASE_URL` and `CORS_ORIGINS` for the API service. The Blueprint generates `JWT_SECRET`; keep it private and stable across restarts.

Deploy the `frontend` directory to Vercel and set `VITE_API_URL` to the API origin. Set `CORS_ORIGINS` on the API to the exact deployed frontend origin, then redeploy both services. Vercel route rewrites are configured in `frontend/vercel.json`.

### Backend environment

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Deployment | PostgreSQL connection string; SQLite is the local default. |
| `JWT_SECRET` | Production | Secret used to sign access tokens. |
| `CORS_ORIGINS` | Deployment | Comma-separated frontend origins. |
| `ACCESS_TOKEN_MINUTES` | No | Access-token lifetime; defaults to 60 minutes. |
| `PORT` | Platform | HTTP port; defaults to 8000 locally. |

## API

| Route | Purpose |
| --- | --- |
| `GET /` | Health check |
| `GET /api/telemetry` | Current propagated positions and proximity pairs |
| `WS /ws/telemetry` | Streaming current telemetry |
| `GET /api/screening` | Cached 24-hour geometric screen; starts a refresh when needed |
| `POST /api/auth/register`, `POST /api/auth/login` | Account access |
| `/api/watchlist/{user_id}` | Authenticated watchlist operations |
| `GET /docs` | OpenAPI documentation |

## Data and limits

CelesTrak TLEs are refreshed every two hours and NOAA Kp data every five minutes. If a fresh feed is unavailable, the API retains its cached catalog or uses its small synthetic startup catalog; source and TLE age are shown in the UI. TLE-based propagation uncertainty grows over time. The forward screen is a candidate finder, not a validated collision forecast.
