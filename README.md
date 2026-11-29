# OrbitalGuard

### A full-stack orbital-awareness platform for exploring satellite motion and screening close approaches

OrbitalGuard turns public orbital data into an interactive, inspectable space-domain picture. It combines a React and Three.js mission dashboard with a FastAPI service that ingests Two-Line Elements (TLEs), propagates satellite states with SGP4, screens nearby objects, and computes candidate future approaches.

**The engineering focus:** real data when available, an explicit fallback when it is not, bounded computation over a large catalog, and clear limits on what the results mean.

| | |
| --- | --- |
| **Live application** | [orbital-guard-ai.vercel.app](https://orbital-guard-ai.vercel.app/) |
| **API documentation** | Open `/docs` on the deployed API |
| **Health check** | Open `/` on the deployed API |
| **Stack** | React · TypeScript · Three.js · FastAPI · SGP4 · SciPy · SQLAlchemy |

> The public dashboard is a limited preview. Sign in to access the full catalog, live telemetry, and screening lab. Data is for research and visualization, not flight operations.

---

## The product in one minute

Orbital operations data is difficult to reason about when it is scattered across feeds, orbital tables, and analysis scripts. OrbitalGuard brings the core workflow into one interface:

1. **See the environment.** Rotate a 3D Earth and inspect a sample of the tracked objects.
2. **Explore the catalog.** Search and page through up to 1,000 objects, with orbit family, altitude, speed, TLE age, and source information.
3. **Screen for proximity.** Review current-position proximity and a separate, forward-looking 24-hour geometric screen.
4. **Personalize tracking.** Create an account and save objects to a private watchlist.

### A recruiter-friendly walkthrough

> “OrbitalGuard is a space-domain-awareness dashboard backed by a data-ingestion and orbital-screening service. It fetches CelesTrak TLEs and NOAA Kp values, propagates up to 1,000 objects, and serves current positions over REST and WebSocket. A spatial index keeps current-position screening efficient; a separate time-window pipeline finds and refines future close-approach candidates. The UI makes source freshness visible and labels geometric candidates honestly because TLE covariance is not modeled, so the app does not present collision probabilities.”

---

## Product surfaces

| Surface | What it does | Access |
| --- | --- | --- |
| **Mission Control** | 3D Earth, current object snapshot, space-weather context, and a small catalog preview | Public preview; full telemetry after sign-in |
| **Object Catalog** | Searchable, paginated catalog with orbit and data-quality context | Sign-in required |
| **Screening Lab** | 24-hour future geometric close-approach candidates | Sign-in required |
| **Watchlist** | Account profile and saved satellite objects | Sign-in required for saved objects |

The anonymous preview is deliberately capped at 12 objects. The authenticated catalog can contain up to 1,000 objects. The backend enforces this boundary; hiding a page in the frontend alone would not protect the full telemetry APIs.

---

## Architecture

```mermaid
flowchart LR
    subgraph Client[Browser · React + TypeScript]
        UI[Mission Control · Catalog · Screening Lab · Watchlist]
        Globe[Three.js Earth and object markers]
        Auth[JWT sign-in and account flows]
        UI --- Globe
        UI --- Auth
    end

    subgraph API[FastAPI service]
        Routes[REST API and authenticated WebSocket]
        Ingest[Background feed refresh]
        Cache[In-memory TLE, Kp, and result caches]
        Current[SGP4 current-state propagation]
        Spatial[cKDTree current-position screen]
        Future[24-hour sampled screen and bounded TCA refinement]
        Routes --> Cache
        Ingest --> Cache
        Cache --> Current --> Spatial
        Cache --> Future
    end

    subgraph Sources[External data sources]
        CelesTrak[CelesTrak active TLE feed]
        NOAA[NOAA planetary K-index]
        Fallback[Bundled representative TLEs and neutral Kp fallback]
    end

    DB[(SQLite locally · PostgreSQL in deployment)]
    UI -->|REST + WebSocket| Routes
    Routes -->|SQLAlchemy · accounts, watchlists, persisted catalog| DB
    CelesTrak --> Ingest
    NOAA --> Ingest
    Fallback -. feed unavailable .-> Cache
```

### Request and data flow

```mermaid
sequenceDiagram
    actor Visitor
    participant UI as React dashboard
    participant API as FastAPI
    participant Cache as TLE / Kp cache
    participant Solver as SGP4 + screening
    participant DB as SQL database

    Visitor->>UI: Open Mission Control
    UI->>API: GET /api/preview/telemetry
    API->>Cache: Read current catalog and Kp
    Cache-->>API: Cached feed or bundled fallback
    API->>Solver: Propagate snapshot
    Solver-->>API: Current object states
    API-->>UI: At most 12 preview objects

    Visitor->>UI: Sign in
    UI->>API: POST /api/auth/login or /register
    API->>DB: Verify account / persist password hash
    API-->>UI: Short-lived JWT
    UI->>API: GET /api/telemetry + Bearer token
    API->>Solver: Propagate full catalog and screen
    Solver-->>UI: Full authenticated snapshot
    UI->>API: GET /api/screening + Bearer token
    API-->>UI: Cached screen, refreshed in background when stale
```

### Component responsibilities

| Component | Responsibility |
| --- | --- |
| `frontend/src/App.tsx` | Navigation, auth state, API requests, catalog, screening, and watchlist views |
| `frontend/src/components/EarthGlobe.tsx` | Three.js scene, satellite markers, orbit trails, and telemetry connection |
| `backend/app/main.py` | FastAPI routes, JWT auth, feed lifecycle, telemetry cache, and API orchestration |
| `backend/app/physics/tle_fetcher.py` | CelesTrak and NOAA ingestion, parsing, source metadata, and fallback state |
| `backend/app/physics/propagator.py` | SGP4 propagation at the current epoch and spatial-index proximity query |
| `backend/app/physics/conjunction_screen.py` | Sampled future screening and local time-of-closest-approach refinement |
| `backend/app/models.py` | SQLAlchemy account, satellite, watchlist, and alert models |
| `backend/app/database.py` | SQLite/PostgreSQL engine configuration and sessions |

---

## Orbital screening: what the numbers mean

OrbitalGuard intentionally separates two different calculations:

### Current-position screen

The service propagates the catalog to one epoch, builds a SciPy `cKDTree` over the resulting positions, and identifies pairs inside the configured distance threshold. This is a **snapshot of current separation**. It is not a prediction that two objects will collide.

The UI’s current proximity bands are `HIGH` at 1 km or closer, `MODERATE` at 10 km or closer, and `LOW` for remaining pairs inside the 50 km screen. They are distance labels, not probabilities or operational risk scores.

### Future close-approach screen

The screening lab propagates the catalog across a 24-hour horizon at 60-second samples. A conservative broad-phase search finds pairs worth examining; bounded minimization refines candidate time of closest approach (TCA), and only pairs within the 50 km threshold are returned.

The response includes miss distance, TCA, relative speed, sample interval, and the explicit `GEOMETRIC_SCREENING_ONLY` assessment. The system does **not** calculate collision probability: that requires orbit uncertainty/covariance and a validated encounter-probability method, which are outside this project’s current model.

### Data freshness and fallback behavior

- CelesTrak active catalog: refreshes every two hours; up to 1,000 unique entries are retained, with key objects prioritized.
- NOAA planetary K-index: refreshes every five minutes.
- The backend serves cached data while feeds are unavailable and starts with bundled representative TLEs plus a neutral Kp value, so startup does not depend on an external feed responding.
- The interface identifies live, cached, synthetic, or unavailable data and exposes TLE age. A fallback is labeled as a fallback rather than presented as live data.

---

## Authentication and data access

- Visitors can request only the bounded preview through `GET /api/preview/telemetry`.
- Full telemetry, the screening lab, and the telemetry WebSocket require a valid JWT.
- Watchlist routes require a JWT and verify that the requested user ID matches the authenticated account.
- Passwords are stored as PBKDF2 hashes; plaintext passwords are not stored.
- The WebSocket client sends its JWT in its first JSON message after connecting.

Account data is stored in the configured database. Locally, the default is `backend/orbitalguard.db` (SQLite). In deployment, configure `DATABASE_URL` to a PostgreSQL connection string. Keep `JWT_SECRET` stable and private; rotating it invalidates existing tokens.

---

## API overview

| Method / path | Access | Purpose |
| --- | --- | --- |
| `GET /` | Public | Health check |
| `GET /api/preview/telemetry` | Public | Limited 12-object preview snapshot |
| `POST /api/auth/register` | Public | Create account and issue JWT |
| `POST /api/auth/login` | Public | Verify credentials and issue JWT |
| `GET /api/telemetry` | JWT | Full current telemetry; accepts optional Kp scenario parameters |
| `WS /ws/telemetry` | JWT handshake | Stream full current telemetry |
| `GET /api/screening` | JWT | Read cached 24-hour geometric screening result |
| `GET /api/watchlist/{user_id}` | JWT, owner only | Read an account’s saved objects |
| `POST /api/watchlist/{user_id}/{norad_id}` | JWT, owner only | Add or update a saved object |
| `DELETE /api/watchlist/{user_id}/{norad_id}` | JWT, owner only | Remove a saved object |
| `GET /docs` | Public | Interactive OpenAPI docs |

For authenticated HTTP requests, send `Authorization: Bearer <token>`.

---

## Tech stack

| Layer | Technology | Why it is here |
| --- | --- | --- |
| UI | React 19, TypeScript, Vite | Component-driven interface with typed API state and a fast development/build loop |
| 3D | Three.js | Interactive Earth, satellite markers, trails, and spatial context |
| API | FastAPI, Pydantic | Async-capable Python API, request validation, and generated OpenAPI docs |
| Orbit mechanics | `sgp4` | Propagate TLE records into time-stamped position and velocity states |
| Spatial computation | NumPy, SciPy `cKDTree`, `minimize_scalar` | Efficient current-position broad phase and bounded TCA refinement |
| Persistence | SQLAlchemy, SQLite/PostgreSQL | Portable relational storage for users, watchlists, and catalog records |
| Auth | PyJWT, Passlib | Signed access tokens and password hashing |
| CI | GitHub Actions | Backend test suite plus frontend lint and production build |
| Hosting | Render API, Vercel frontend | Containerized API and static frontend deployment |

---

## Run locally

Requirements: Python 3.12+, Node.js 22+, and npm.

### 1. Start the backend

```bash
cd backend
python3 -m venv venv
source venv/bin/activate        # macOS / Linux
# On Windows PowerShell: .\venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

The API uses SQLite by default and creates its tables on startup. Visit `http://127.0.0.1:8000/docs` for the API explorer.

### 2. Start the frontend in a second terminal

```bash
cd frontend
npm ci
npm run dev
```

Open the local Vite URL printed in the terminal. The default API address is `http://127.0.0.1:8000`. To use a different backend, create `frontend/.env.local`:

```dotenv
VITE_API_URL=http://127.0.0.1:8000
```

Vite environment variables are embedded into the browser bundle; never put secrets in `VITE_*` variables.

---

## Configuration

### Backend

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | In deployment | `sqlite:///./orbitalguard.db` | SQLAlchemy database URL. Use PostgreSQL for hosted persistence. |
| `JWT_SECRET` | In production | Local development fallback | Secret used to sign tokens. Set a strong value in the hosting dashboard; do not commit it. |
| `CORS_ORIGINS` | In deployment | `*` | Comma-separated allowed frontend origins, e.g. `https://your-app.vercel.app`. |
| `ACCESS_TOKEN_MINUTES` | No | `60` | JWT lifetime in minutes. |
| `PORT` | Hosting platform | `8000` | Port the API binds to. |

### Frontend

| Variable | Default | Description |
| --- | --- | --- |
| `VITE_API_URL` | `http://127.0.0.1:8000` | Public origin of the API. The WebSocket origin is derived from it. |

---

## Deploy

The repository includes `backend/Dockerfile`, `render.yaml`, and Vercel SPA rewrites in `frontend/vercel.json`.

1. Push the repository to GitHub.
2. Create the API service from the Render Blueprint. The API service is configured for Render’s free web-service plan.
3. Provide `DATABASE_URL`, `CORS_ORIGINS`, and the generated `JWT_SECRET` in the Render dashboard. The Blueprint does not create a database; use a PostgreSQL provider and choose its internal connection string when it shares a private network with the API.
4. Deploy `frontend/` as the Vercel project root and set `VITE_API_URL` to the API’s public HTTPS origin.
5. Set `CORS_ORIGINS` to the exact deployed frontend origin, then redeploy the API and frontend.

Free hosting tiers have limits. For example, free web services may sleep while idle, and some free database plans are temporary or have storage limits. Review your provider’s current terms before relying on hosted account data long term.

---

## Engineering decisions

- **Bound external work.** Feed requests use timeouts, and a 2.5-second telemetry cache prevents frequent clients from repeating an expensive propagation on every request. The 24-hour screen is reused for up to 30 minutes before a background refresh.
- **Keep readiness independent of feeds.** The service can boot with representative bundled elements while background ingestion retries external sources.
- **Use separate algorithms for separate questions.** A spatial index answers “which objects are close now?”; time-window propagation answers “which pairs approach within the future horizon?”
- **Expose uncertainty honestly.** The interface distinguishes a geometric candidate from a probability estimate and does not imply operational collision-risk precision.
- **Protect the full data surface at the API.** Authenticated routes enforce the preview/full-data boundary, including the WebSocket stream.
- **Keep the visualization responsive.** Three.js is lazy-loaded and split from the main application bundle.

---

## Development checks

```bash
cd backend
python -m pip install -r requirements-dev.txt
PYTHONPATH=. pytest -q

cd ../frontend
npm ci
npm run lint
npm run build
```

GitHub Actions runs the backend tests and frontend lint/build for pushes and pull requests.

---

## Repository layout

```text
.
├── backend/
│   ├── app/
│   │   ├── ai/                 # Risk classification helpers
│   │   ├── physics/            # TLE ingestion, SGP4, and close-approach screen
│   │   ├── database.py         # Engine and DB sessions
│   │   ├── main.py             # API, authentication, and service lifecycle
│   │   └── models.py           # SQLAlchemy entities
│   ├── tests/
│   └── Dockerfile              # Located at repository root under backend/
├── frontend/
│   ├── src/
│   │   ├── components/         # Three.js Earth visualization
│   │   ├── App.tsx             # Dashboard and product views
│   │   └── App.css
│   ├── vercel.json             # SPA route fallback
│   └── package.json
├── .github/workflows/ci.yml
├── render.yaml
└── README.md
```

---

## Current scope

OrbitalGuard is a portfolio and research visualization project. TLEs are compact public orbit descriptions, not precision ephemerides; their errors grow with time. The future screen is limited by its propagation horizon, sample interval, source quality, and candidate refinement. It is not validated for maneuver planning, conjunction operations, or safety-critical decisions.

## License

No license file is currently included. Contact the repository owner before reusing this code outside personal review or evaluation.
