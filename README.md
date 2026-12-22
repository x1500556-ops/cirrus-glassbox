# Cirrus + Glassbox

Two local-first JavaScript projects live in this workspace. They are independent and can be used separately.

**Published:** [Project page](https://cirrus-glassbox-w454xn.freebuff.site) · [Source on GitHub](https://github.com/x1500556-ops/cirrus-glassbox)

The project page is a static showcase built from `site/` and deployed with Sites (`freebuff-site.json`). It does not host the live Cirrus server: Sites does not run Node servers or keep a persistent disk. Self-host Cirrus with the steps below.

| Project | Folder | What it is |
| --- | --- | --- |
| **Cirrus** | [`cloud-os/`](cloud-os/) | A private, self-hostable personal cloud computer that runs in a browser. |
| **Glassbox** | [`glassbox/`](glassbox/) | A local app reverse-engineering workbench for the terminal and MCP agents. |

## 1. Cirrus — your private cloud computer

Cirrus is a full desktop operating system experience in the browser: window manager, dock, launcher, global search, files, editor, virtual terminal, photos, music, PDF/video viewers, App Center, Calculator, Paint, Settings and Trash. Files and app installs live on your own server. There is no CDN, no telemetry and no third-party service.

**Run locally** (Node.js 24 or newer):

```bash
cd cloud-os
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000). The first visit asks you to create the owner account; after that you can sign in from any browser that can reach the server.

**Run with Docker** (Docker Engine with Compose):

```bash
cd cloud-os
docker compose up -d --build
```

Data stays in the `cirrus-data` volume. Put it behind HTTPS for access outside your network and read [`cloud-os/README.md`](cloud-os/README.md) for backups, environment variables, the security model and the API.

Highlights:

- scrypt passwords, HttpOnly cookie sessions, CSRF tokens, login rate limiting, strict CSP and path confinement
- streamed uploads with a byte limit, atomic writes, download Range requests for audio/video
- trash with restore and conflict-safe names, recursive search, recent files, stars and storage stats
- installable optional apps (Calculator, Paint) stored with the account
- responsive phone/tablet layout; windows become full-screen sheets

> Docker is not installed in the build environment, so `docker build` / `docker compose up` were not run. The image uses `node:24-alpine`, a non-root user and built-in `node:sqlite`; validate the Compose file on your server.

## 2. Glassbox — local app reverse engineering

Glassbox answers questions like *"How does search work in this app?"* with a plain-English flow, evidence (code, IPC links, native strings/symbols/disassembly, screenshots, network requests), confidence, limits, and a clean-room guide to build a similar feature.

**Guided install** (checks what is available and asks before changing anything):

```bash
cd glassbox
./setup.sh
```

It offers to create `~/.glassbox`, install Playwright Chromium for screenshots, add a `glassbox` command to `~/.local/bin`, and register the MCP server with detected clients (Claude Desktop, Claude Code, Cursor, Codex). Existing client configs are backed up first. Rerun setup any time; see `glassbox doctor` and `~/.glassbox/setup-history.jsonl` for what happened.

**Terminal examples:**

```bash
cd glassbox
node bin/glassbox.js investigate ../cloud-os "How does search work in this app?"
node bin/glassbox.js probe http://localhost:3000 "How does search work?" --query notes
node bin/glassbox.js investigate ./some-app/resources/app.asar "How do notifications work?"
node bin/glassbox.js investigate ./some-binary "How does it find configuration files?"
node bin/glassbox.js cases list
node bin/glassbox.js cases open <case-id>
```

**MCP:** `node bin/glassbox.js mcp` starts a local stdio server with `investigate_feature`, `list_investigations`, `get_investigation`, `get_recreation_guide`, `get_evidence`, and `list_capabilities`. `node bin/glassbox.js mcp-config` prints a ready-to-paste client entry. See [`glassbox/README.md`](glassbox/README.md) for client setup, prompts, target support and safety notes.

Highlights:

- JS/TS source and bundles, Electron renderer/preload/main IPC linking, `.asar` archives read in place
- native ELF/Mach-O/PE binaries inspected statically (never executed): strings with offsets, symbols, disassembly excerpts when `nm` / `objdump` / `otool` exist
- headless Chromium behavior probe for running pages with before/after screenshots, control discovery, network observations and a harmless test query
- organized case folders under `~/.glassbox/cases/<case-id>/` with `case.json`, `report.md`, self-contained `report.html`, `recreation.md` and `evidence/`
- honest confidence and limitations; missing browser or native tools degrade cleanly

> The Linux build VM lacked Chromium's system libraries. The screenshot probe was verified with a local library bundle; on a normal Linux machine run `npx playwright install-deps chromium` once (setup and doctor print this hint when needed). macOS/Windows-specific paths, Electron `--launch`, and real third-party MCP clients were not exercised here.

## Checks run

- `cd cloud-os && npm test` — 14/14 API tests pass.
- Cirrus live check with headless Chromium: first-run setup, desktop load, opening App Center, and reload session persistence with no console errors or failed requests.
- `cd glassbox && npm test` — 19/19 tests pass (including a real Chromium probe and the MCP stdio test when Chromium can launch here).
- Real Glassbox probe against a local search page: two PNG screenshots, `GET /api/search?q=report → 200`, high confidence, report + recreation guide written.
- Glassbox static analysis of `cloud-os`: links `public/js/api.js` → `GET /api/files/search` → `server/app.js` at high confidence.

## Layout

```
cloud-os/          Cirrus backend, browser desktop, Docker files, tests, README
glassbox/          Glassbox CLI, analysis engine, MCP server, setup, tests, README
site/              Static project page (HTML/CSS/JS, screenshots, worker)
freebuff-site.json Sites deploy manifest for the project page
LICENSE            MIT
```
