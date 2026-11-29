# OrbitalGuard Web

React, TypeScript, Vite, and Three.js client for the OrbitalGuard API.

## Development

```bash
npm ci
npm run dev
```

The app expects the API at `http://127.0.0.1:8000` by default. Override it in `.env.local`:

```dotenv
VITE_API_URL=http://127.0.0.1:8000
```

## Build and lint

```bash
npm run lint
npm run build
```
