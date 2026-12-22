# Cirrus — your private cloud computer

Cirrus is a personal cloud desktop that runs entirely in a web browser. It gives you a full graphical workspace — files, an editor, a terminal, photos, music, settings and optional apps — while every byte stays on your own server. It is a small, self-hostable alternative to Dropbox or Google Drive with a desktop interface instead of a folder list.

- **Private by design:** one self-hosted account, files on your disk, no telemetry, no third-party services, no CDN assets.
- **Fast:** a plain JavaScript front end served as static files, a small Express 5 API, and built-in SQLite (`node:sqlite`).
- **Complete:** window manager, dock, launcher, global search, drag-and-drop uploads, trash with restore, media playback, a virtual terminal that works on your cloud files, and an App Center.
- **Self-hosted:** runs with `npm start` or Docker Compose; persistent data lives in a single directory / volume.

## Quick start

Requirements: **Node.js 24 or newer** (uses the built-in `node:sqlite` module).

```bash
cd cloud-os
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000). On first visit Cirrus asks you to create the owner account. Choose a username and a password of at least 8 characters; that account protects the whole cloud. A second setup attempt is refused.

Useful scripts:

| Command | Purpose |
| --- | --- |
| `npm start` | Run the server on `PORT` (default `3000`). |
| `npm run dev` | Restart automatically when server files change. |
| `npm test` | Run the API test suite against a temporary data directory. |

## Run with Docker

Docker Engine with the Compose plugin is the only prerequisite. Docker is the recommended way to keep Cirrus running on a server.

```bash
cd cloud-os
docker compose up -d --build
docker compose logs -f cirrus
```

Open `http://<server-address>:3000` and create your account. Changes to source files require `docker compose up -d --build` again. Stop with `docker compose down` (named volume data is kept).

Without Compose:

```bash
docker build -t cirrus-cloud-os:local .
docker run -d --name cirrus -p 3000:3000 -v cirrus-data:/data --restart unless-stopped cirrus-cloud-os:local
```

The image runs as the unprivileged `node` user, Compose drops all Linux capabilities and enables `no-new-privileges`, data lives in `/data`, and the container has a health check on `/api/health`.

## Configuration

Copy `.env.example` to `.env` and edit it, or export the variables before starting.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Host port (Compose) or listen port (`npm start`). Inside the container the app always listens on 3000. |
| `HOST` | `0.0.0.0` | Listen address. Set `127.0.0.1` to accept local connections only. |
| `DATA_DIR` | `./data` | Directory holding `files/`, `trash/`, `tmp/` and `cirrus.db`. Fixed to `/data` in Docker. |
| `MAX_UPLOAD_MB` | `512` | Maximum size of one uploaded file. Enforced while streaming. |
| `SESSION_DAYS` | `30` | Lifetime of a sign-in. |
| `COOKIE_SECURE` | `0` | Set to `1` when the site is served over HTTPS. Marks the cookie `Secure`. |
| `TRUST_PROXY` | `0` | Set to `1` only behind a trusted reverse proxy, so Express and the login limiter can read `X-Forwarded-*` headers. |

## First-run setup and accounts

- The browser shows a setup card until the first account exists. `POST /api/setup` creates the owner, seeds starter folders and files, and signs you in.
- The starter layout is `/Desktop`, `/Documents`, `/Pictures`, `/Music`, `/Projects`, `/Downloads`, with a welcome note, a reading list, a tiny JavaScript file and an SVG artwork.
- Cirrus is intentionally single-tenant: after setup, the setup endpoint returns `409`. There is no email recovery, so keep backups and store the password safely. You can change the password in **Settings**.
- Sessions live in SQLite. Changing the password signs out every other session; signing out deletes the current session.

## Data, backups and updates

Everything persistent is inside `DATA_DIR` (or the `cirrus-data` Docker volume):

```
data/
  cirrus.db        SQLite: account, sessions, preferences, app installs, stars, trash index
  files/           your cloud files, one-to-one with the paths you see in the UI
  trash/           deleted payloads until restored or purged
  tmp/             in-flight atomic uploads/writes (safe to ignore)
```

- **Back up:** stop the container (or the Node process), then copy the whole data directory. With the Compose setup the volume is named `cirrus-data`:
  ```bash
  docker compose stop cirrus
  docker run --rm -v cirrus-data:/data:ro -v "$PWD":/backup alpine \
    tar czf /backup/cirrus-backup-$(date +%F).tgz -C /data .
  docker compose start cirrus
  ```
- **Restore:** stop Cirrus, replace the volume contents with the archive, start Cirrus again.
- **Upgrade:** `git pull`, then `docker compose up -d --build`. The SQLite schema is created with `CREATE TABLE IF NOT EXISTS`; take a backup first on major upgrades.
- Backing up only `files/` preserves documents but loses the account and metadata; copy the whole directory for a complete backup.

## Putting Cirrus behind HTTPS

Cirrus speaks plain HTTP. For access from outside your home network, terminate TLS with a reverse proxy (Caddy, nginx, Traefik, etc.) and forward to port 3000.

1. Set `COOKIE_SECURE=1` so the session cookie is only sent over HTTPS.
2. Set `TRUST_PROXY=1` **only** when the proxy overwrites `X-Forwarded-For` / `X-Forwarded-Proto` and cannot be bypassed directly.
3. Make sure your proxy allows uploads at least as large as `MAX_UPLOAD_MB`.
4. Forward WebSocket upgrades if your proxy needs it (Cirrus currently uses plain HTTP, so this is optional).

Example Caddyfile:

```
cloud.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3000
}
```

## Using Cirrus

| App | What it does |
| --- | --- |
| **Files** | Browse folders, upload (button or drag-and-drop), create folders, rename, delete, download, star, and open files in the right app. |
| **Editor** | Edit text, Markdown, code and JSON files up to 5 MB; save with `Ctrl/Cmd+S`. |
| **Terminal** | A safe, built-in shell for your cloud files (`ls`, `cd`, `cat`, `mkdir`, `touch`, `cp`, `mv`, `rm`, `echo`, `df`, `tree`, `open`, `help`, …). It talks only to the Cirrus API, never to the server's operating system. |
| **Photos / Music** | Preview images and play audio stored in your cloud, including seeking via HTTP range requests. |
| **Settings** | Change your profile name, wallpaper, accent colour, clock format and password; see storage use. |
| **App Center** | Install or remove optional apps (Calculator, Paint). Core apps stay installed. |
| **Trash** | Restore deleted items (conflicts get a `(restored)` name) or remove them permanently. |

Press `Ctrl/Cmd + K` for global search. Right-click desktop items for quick actions. The interface adapts to phones and tablets, where windows fill the screen.

## Security model

Cirrus is built for personal self-hosting, not multi-tenant hosting. The main protections are:

- **Passwords:** scrypt with a random 16-byte salt and constant-time comparison. Login failures are rate limited per client address and username (10 failures per 10 minutes, then `429` with `Retry-After`).
- **Sessions:** random 256-bit tokens in an `HttpOnly`, `SameSite=Lax` cookie. Only a SHA-256 hash of each token is stored in SQLite. `Secure` is added over HTTPS.
- **CSRF:** every authenticated state-changing request must send the session's `X-CSRF-Token` header.
- **Path confinement:** virtual paths must start with `/`; NUL, control characters, backslashes and `..` segments are rejected before any filesystem call. Symbolic links are refused.
- **Uploads:** streamed to a private temporary directory with a hard byte limit; the final file appears through an atomic rename. No partial file is left behind on overflow.
- **Headers:** strict CSP (`script-src 'self'`, no inline scripts), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, restrictive `Permissions-Policy`, no CORS.
- **Uploaded active content:** inline previews of HTML, SVG, XML and similar files are served with a `sandbox` CSP so they cannot act as the Cirrus origin. Attachments are always downloaded.
- **Errors:** clients receive short messages, never real filesystem paths or stack traces.

Operational notes:

- Put Cirrus behind HTTPS before exposing it to the internet.
- Run regular backups; deleting `cirrus.db` loses all accounts, preferences and trash history.
- Treat server access as full access: anyone with the data directory can read your files.
- There is no built-in public sharing link feature. Use authenticated access only.

## API summary

All endpoints are under `/api` and return JSON unless noted. Errors use `{ "error": "..." }`.

| Area | Endpoints |
| --- | --- |
| Auth | `GET /health`, `GET /status`, `POST /setup`, `POST /login`, `POST /logout`, `GET /me`, `POST /account/password` |
| Files | `GET /files/list`, `GET /files/stat`, `GET /files/read`, `PUT /files/content`, `POST /files/upload`, `GET /files/content` (raw, supports `inline=1` and Range), `POST /files/folder`, `POST /files/move`, `POST /files/copy`, `DELETE /files`, `GET /files/search`, `GET /files/recent`, `POST /files/star`, `GET /storage` |
| Trash | `GET /trash`, `POST /trash/restore`, `DELETE /trash/:id`, `DELETE /trash` |
| Apps | `GET /apps`, `POST /apps/install`, `POST /apps/uninstall` |
| Preferences | `GET /prefs`, `PUT /prefs` |

Uploads are raw request bodies: `POST /api/files/upload?path=/Downloads&name=report.pdf` with the file bytes as the body. The optional `.env.example` documents every setting. See `server/app.js` for the exact status codes and payload shapes.

## Tests

```bash
cd cloud-os
npm test
```

The suite starts real HTTP servers on ephemeral ports with temporary data directories. It covers first-run setup, login rate limiting, CSRF, session invalidation, password changes, path traversal attempts, text writes, raw uploads (including JSON-named files and oversize streamed bodies), downloads with Range requests, inline sandboxing, move/copy/star, trash restore conflicts, search, recent files, storage, apps and preferences. No test writes to your real `data/` directory.

## Project layout

```
cloud-os/
  server/
    index.js        process entry point, graceful shutdown
    app.js          Express app, routes, validation, error handling
    db.js           SQLite schema and transaction helper
    security.js     password hashing, tokens, path and file-kind helpers
    seed.js         starter folders/files and SVG artwork
    constants.js    app IDs and size limits
  public/           browser desktop (HTML, CSS, ES modules) — served as static files
  test/api.test.js  API integration tests (node:test)
  Dockerfile        production image (node:24-alpine, non-root)
  docker-compose.yml
  .env.example
```

## Troubleshooting

- **Port already in use:** change `PORT` (Compose maps `${PORT}:3000`; for `npm start` it sets the listen port directly).
- **Uploads fail with 413:** raise `MAX_UPLOAD_MB` and check your reverse proxy's body-size limit.
- **Signed out immediately behind HTTPS:** you are probably using `COOKIE_SECURE=1` without HTTPS, or your proxy does not forward the right scheme/host. Use HTTPS end to end.
- **Rate limited unexpectedly behind a proxy:** set `TRUST_PROXY=1` so the limiter sees the real client address rather than the proxy's.
- **`node:sqlite` not found:** use Node.js 24 or newer (`node --version`).
