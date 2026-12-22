# Glassbox

**A local app reverse-engineering workbench for your terminal and your AI agents.**

Ask a plain-English question such as *"How does search work in this app?"* Glassbox inspects the app, gathers evidence, writes a clear report, and gives you a clean-room plan to build something similar in your own project. It works on JavaScript/TypeScript apps, Electron apps and `.asar` archives, and native binaries when the right tools are available. Everything stays on your machine.

Glassbox has two front doors:

- **Terminal CLI** — `glassbox investigate …`, `glassbox cases …`, `glassbox doctor`.
- **MCP server** — connect it to Claude Desktop, Claude Code, Cursor, Codex, or any MCP client, and ask the same questions in natural language.

---

## Quick start

Requirements: **Node.js 20 or newer** on Linux, macOS, or Windows. Optional tools such as `nm`, `objdump`, `readelf`, and `otool` improve native-binary analysis, and Playwright Chromium enables live browser probes and screenshots.

From a checkout of this folder:

```sh
cd glassbox
./setup.sh
```

`setup.sh` checks Node and the runtime packages, asks before installing anything, then hands over to the guided setup. It is safe to run from any directory and with spaces in paths.

Prefer to do it by hand?

```sh
npm ci --omit=dev
npm run setup
```

On Windows, run `npm ci --omit=dev` and then `node bin\glassbox.js setup` (automatic PATH shim and POSIX shell script are not used there).

The guided setup:

1. Checks what is available (read-only) and prints it.
2. Shows each change it can make and asks **`(y/N)` before every change** (default: no).
3. Offers: create `~/.glassbox`, download Playwright Chromium, add a `glassbox` command to `~/.local/bin`, and register Glassbox with any MCP client it detects. When Chromium is present, setup starts it once to verify that it works.
4. Backs up MCP client configs before editing them and keeps all other entries.
5. Saves a log of the run to `~/.glassbox/setup-history.jsonl`.

Useful flags:

| Flag | Meaning |
| --- | --- |
| `--dry-run` | Print what setup would do. Ask nothing and change nothing. |
| `--yes` | Accept the default changes (still respects the `--no-*` flags). |
| `--no-browser` | Do not offer the Chromium download. Static analysis still works. |
| `--no-path` | Do not create the `~/.local/bin/glassbox` command. |
| `--no-mcp` | Do not register any MCP client. |

Example non-interactive run (skips the big browser download):

```sh
./setup.sh --yes --no-browser
```

Open a new terminal after setup if `~/.local/bin` was just added to your `PATH`.

### Rerun setup and see what happened

```sh
glassbox setup            # rerun; already-done steps are reported, not repeated
glassbox doctor           # read-only status: tools, browser, MCP registration, history
glassbox doctor --json    # same, machine-readable
node bin/glassbox.js setup   # if ~/.local/bin is not on PATH yet
```

Setup history is a JSON Lines file, newest last:

```
~/.glassbox/setup-history.jsonl
```

Each line records the time, duration, version, platform, the read-only checks, and every action with a decision: `applied`, `skipped`, `already-present`, `declined`, `failed`, or `planned` (dry-run only). Dry runs are not written to the history file.

If `~/.local/bin` is not on your `PATH`, add it in your shell profile. For example:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

---

## Using the CLI

```text
glassbox investigate <target> "<question>" [options]
glassbox probe <url> "<question>" [options]
glassbox cases list [--json]
glassbox cases show <id> [--markdown|--json]
glassbox cases open <id>
glassbox doctor [--json]
glassbox setup [flags]
glassbox mcp
glassbox mcp-config
```

### Examples

**A JavaScript or Electron project**

```sh
glassbox investigate ./my-app "How does search work in this app?"
glassbox investigate ~/code/notes-app "How are notes saved and synced?"
```

**An Electron `.asar` archive or an installed app folder**

```sh
glassbox investigate ./MyApp.app "How do notifications work?"
glassbox investigate ./resources/app.asar "How does the app check for updates?"
glassbox investigate ./dist "How does file upload work?"
```

Glassbox detects an `.asar` archive directly, and also resolves macOS `.app` bundles and Windows app folders that contain `resources/app.asar`. Archives are read in place and never unpacked as a whole.

**A native binary**

```sh
glassbox investigate /usr/bin/some-tool "How does it find configuration files?"
glassbox investigate ./mytool "How does search work in this binary?"
```

Native binaries are inspected statically: strings with file offsets, symbols when `nm` is present, and disassembly excerpts when `objdump` or `otool` is present. Glassbox **never executes** a native target.

**A running web app (live behavior probe and screenshots)**

```sh
glassbox investigate --url http://localhost:5173 "How does search work?"
glassbox probe http://localhost:3000 "How does login work?" --query "demo@example.com"
```

When a URL is given, Glassbox opens it in local headless Chromium (Playwright). If it finds a search-like control (an input, searchbox, or button matching the feature words), it types a harmless test query, submits it, waits briefly, and records:

- screenshots before and after (saved under the case's `evidence/` folder),
- the control it found (tag, type, placeholder, label, selector),
- network requests with method, URL, status, and resource type,
- visible result text and console errors.

It does not fill password fields and does not click login, logout, pay, checkout, or delete-style buttons. If no matching control is found, it still saves the initial page, title, and network clues, and says so in the report.

**Both at once**

```sh
glassbox investigate ./electron-app "How does search work?" --url http://localhost:5173
```

Static analysis explains the code path; the URL probe shows what happens at runtime. Passing both gives the strongest evidence and confidence.

**Electron launch (explicit opt-in, best effort)**

```sh
glassbox investigate ./my-electron-app "How does search work?" --launch
```

`--launch` asks Playwright to start the Electron app itself. It needs Electron installed in the target, a working display, and a compatible Playwright setup. If it cannot launch, the investigation continues from static evidence and records a limitation.

### Options

| Option | Meaning |
| --- | --- |
| `--url <url>` | Probe a running web app; can be combined with a `target`. |
| `--depth quick\|standard\|deep` | How many files and bytes to scan. Default: `standard`. |
| `--query <text>` | Safe test text typed into the discovered control during a browser probe. |
| `--no-browser` | Never launch a browser, even if a URL is given. |
| `--launch` | Best-effort Electron launch (explicit opt-in). |
| `--json` | Print the full case JSON to stdout and nothing else. |

Human output shows progress on stderr, then the summary, flow, evidence references, limits, and the paths of the generated files.

### Reading saved cases

Each investigation is stored as an organized case folder:

```
~/.glassbox/
├── config.json
├── setup-history.jsonl
└── cases/
    ├── index.json
    └── 2026-12-22-142530-search-how-does-search-work-a1b2/
        ├── case.json        # complete structured result
        ├── report.md        # plain-English report
        ├── report.html      # readable report with screenshots; open in any browser
        ├── recreation.md    # clean-room build plan and starter code
        └── evidence/        # screenshots (PNG) and other evidence files
```

Set `GLASSBOX_HOME` to use a different data folder (useful for tests or separate projects).

```sh
glassbox cases list
glassbox cases show 2026-12-22-142530-search-how-does-search-work-a1b2 --markdown
glassbox cases open 2026-12-22-142530-search-how-does-search-work-a1b2
```

What is in a report:

- **Summary** — a plain-English answer built from the strongest evidence.
- **How it works** — ordered flow steps, each tied to evidence IDs (`E1`, `E2`, …).
- **Evidence** — code excerpts with source and line, strings with binary offsets, symbols, IPC channel links across Electron processes, API calls, disassembly excerpts, screenshots, DOM clues, and network requests. Each item says why it matters.
- **Runtime observations** — what the live probe actually did and saw, or why it did not run.
- **Confidence and limits** — `high`, `medium`, or `low`, with reasons and an explicit list of what was not checked.
- **Recreation guide** — architecture, step-by-step implementation, starter code in JavaScript, and a checklist for building a similar feature in your own project.

---

## Connecting AI agents with MCP

Glassbox runs a local **Model Context Protocol** server over stdio: `glassbox mcp`. No port is opened and nothing is sent to a Glassbox service.

### Register automatically

`glassbox setup` detects these clients and offers to register Glassbox with each one:

| Client | How it is registered |
| --- | --- |
| Claude Desktop | Adds `mcpServers.glassbox` to `claude_desktop_config.json` (Linux: `~/.config/Claude/…`, macOS: `~/Library/Application Support/Claude/…`, Windows: `%APPDATA%\Claude\…`). Backup kept. |
| Cursor | Adds `mcpServers.glassbox` to `~/.cursor/mcp.json`. Backup kept. |
| Codex | Adds `[mcp_servers.glassbox]` to `~/.codex/config.toml`. Backup kept. |
| Claude Code | Runs `claude mcp add --scope user glassbox -- <node> <path>/bin/glassbox.js mcp`. |

Existing entries and settings are preserved. If the Glassbox entry already points at the current checkout, setup does nothing.

### Manual configuration

Print a ready-to-paste config:

```sh
glassbox mcp-config
```

It looks like this (absolute paths for your machine):

```json
{
  "mcpServers": {
    "glassbox": {
      "command": "/usr/local/bin/node",
      "args": ["/absolute/path/to/glassbox/bin/glassbox.js", "mcp"]
    }
  }
}
```

For Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.glassbox]
command = "/usr/local/bin/node"
args = ["/absolute/path/to/glassbox/bin/glassbox.js", "mcp"]
```

Restart the client after adding or changing the server.

### MCP tools

| Tool | What it does |
| --- | --- |
| `list_capabilities` | Reports what this install can do (static inspection, native helpers, browser probe, MCP registration, setup history) and saved case count. Read-only. Call it first. |
| `investigate_feature` | Runs a new investigation. Arguments: `target` (local path), `url` (running web app), `question` (required), optional `depth`, `query`, `launch`. Returns the case ID, summary, flow, evidence references, screenshots, limits, and file paths. |
| `list_investigations` | Lists saved cases newest first; optional `limit`, `target`, `feature` filters. Use it before repeating an investigation. |
| `get_investigation` | Returns a saved report by `caseId`. `format: "markdown"` (default) or `"json"` for full data. |
| `get_recreation_guide` | Returns the clean-room build plan for a case. |
| `get_evidence` | Returns one evidence item by `caseId` and `evidenceId`. Screenshot evidence includes the PNG as an image content block unless `includeImage: false`. |

MCP resources are also available for clients that prefer them:

- `glassbox://cases/{id}/report` — Markdown report
- `glassbox://cases/{id}/recreation` — recreation guide
- `glassbox://cases/{id}/evidence/{evidenceId}` — one evidence item (images as base64 blobs)

### Example agent prompts

- "Use Glassbox's `list_capabilities`, then investigate how search works in `/srv/apps/notes`."
- "This app is running at `http://localhost:3000`. Use Glassbox to find out how login and sessions work. Show the screenshots it captured."
- "Investigate `./release/app.asar` and explain how auto-update works in plain English. Include the evidence."
- "List my earlier Glassbox investigations about uploads and give me the recreation guide for the newest one."
- "Recreate the search feature from case `2026-…` in my new Express + React project. Follow the recreation guide."

The MCP server returns tool errors as normal MCP error results. A bad path or missing case never stops the server.

---

## What each target type can do

| Target | Static evidence | Live behavior | Notes |
| --- | --- | --- | --- |
| JavaScript/TypeScript app or bundle | Source/bundle excerpts, function names, UI labels, handlers, API endpoints, storage calls | With `--url` (dev server or built app) | Skips `node_modules`, `.git`, caches. Bounded by depth. Minified bundles give weaker context. |
| Electron app | Renderer, preload, and main-process matches; linked IPC channels; BrowserWindow and security settings; `package.json` metadata | With `--url` for the renderer; `--launch` for best-effort Electron launch | Links `ipcRenderer.invoke/send` with `ipcMain.handle/on` and `contextBridge` on matching channel names. |
| Electron `.asar` | Same as Electron, read directly from the archive | With `--url` for a running instance | Resolved from an `.app` bundle or a `resources/app.asar` folder. Never unpacked as a whole. |
| Native binary (ELF, Mach-O, PE) | Printable strings with offsets, symbols, imports where tools exist, disassembly excerpts of matching symbols | Not executed | Static only. Without symbols (stripped binary) evidence is weaker and confidence is lower. |
| Running web app (`--url`) | None unless a `target` is also given | Screenshots, controls, network requests, visible results, console errors | Requires Playwright Chromium. The page is visited directly by the local browser. |

Glassbox is a static-first tool with a friendly live probe. It is not a full decompiler, debugger, memory inspector, or network traffic interceptor. Reports say what the evidence supports and list what was not checked.

### How the explanation is produced

Everything is local and deterministic; no LLM API is called by Glassbox itself.

1. Your question is reduced to a feature key with related keywords (for example, *search* → search, query, find, filter, lookup, results, suggest). Questions about other features use the same approach, with a generic fallback for arbitrary nouns.
2. Matching evidence is collected from source, archives, binaries, and (when available) the live page.
3. Candidates are scored and ranked. Strong signals include UI controls, event handlers, API calls, IPC channel links, and storage access; raw keyword frequency alone is not enough.
4. A flow is assembled from the best evidence and linked to evidence IDs.
5. Confidence reflects the evidence: runtime observation plus code path, or a clear cross-layer chain, is high; several strong static hits is medium; only string matches or weak hints is low.
6. A clean-room recreation guide is written in JavaScript for the stack the evidence suggests.

Because this explanation is rule-based, it is best at features with recognizable names, labels, endpoints, channels, and symbols. When evidence is thin, the report says so instead of guessing.

### Recreation guides

`recreation.md` (and MCP `get_recreation_guide`) is a fresh, clean-room plan: UI, state, handler, backend endpoint or IPC bridge, storage, error handling, and tests, with starter JavaScript code. It describes how to build a similar feature; it does not copy the inspected app's code. Use it as a starting point and adapt names and constraints to your project. You are responsible for respecting the licenses and terms of apps you inspect.

---

## Privacy and safety

- **No telemetry, no Glassbox cloud.** The CLI and MCP server make no outbound calls to Glassbox. Cases, reports, and setup logs stay under `~/.glassbox` (or `GLASSBOX_HOME`).
- **MCP client caveat.** Your AI client may send tool results (including evidence and screenshots) to its own model provider. Glassbox cannot control that. Read your client's privacy settings if evidence is sensitive.
- **Browser probes visit the URL you pass.** `localhost` URLs stay on your machine. A remote URL is fetched by your local Chromium like any browser visit; the page's own network requests happen normally.
- **No native execution.** Native binaries are only read and parsed. Electron `--launch` is opt-in and starts the app with Playwright; only use it on apps you trust.
- **Careful browser probing.** The probe types into search-like fields and may press Enter or click a search-like button. It avoids password fields and does not click login/logout, payment, checkout, or delete-style controls. Network capture stores request metadata (method, URL, status, type), not cookies or response bodies.
- **Local files only.** File reads stay under the target path; symlinks that point outside the target are not followed. The browser probe is only enabled for scripts you run yourself.

---

## Troubleshooting

**`glassbox: command not found`**  
Use `node bin/glassbox.js …`, or add `~/.local/bin` to `PATH` and open a new terminal. Rerun `glassbox setup` to recreate the shim.

**Chromium download failed or the browser will not launch**  
Run `npx playwright install chromium` in the Glassbox folder (or rerun `glassbox setup`). Setup and `glassbox doctor` start Chromium once to check that it really works, so they can catch missing Linux system libraries even after the download succeeds. If the error mentions shared libraries, run the command Glassbox prints: `npx playwright install-deps chromium` (it uses `sudo`). Then rerun setup or doctor. Without a working browser, static investigation and saved cases still work, and URL probes record a limitation instead of failing.

**MCP tools do not appear in my client**  
Restart the client after registration. Check `glassbox doctor` for the client's registration state and config path. Make sure the paths in the config point at this checkout and at a Node binary that exists. Run `glassbox mcp-config` to compare.

**MCP client config already has a broken glassbox entry**  
Setup refuses to overwrite invalid JSON or a non-object config. Fix or move the file, then rerun `glassbox setup`. Backups from earlier edits end in `.glassbox-backup-<timestamp>`.

**Native evidence is mostly strings**  
Stripped binaries lack symbols, and some machines lack `nm`, `objdump`, or `otool`. `glassbox doctor` shows which tools were found. On macOS, `otool` is used when present; on Linux, binutils tools; on Windows, built-in string scanning is the reliable fallback.

**The explanation is vague or confidence is low**  
Try a more specific question that matches labels or function names ("How does the search box filter notes?"), add `--url` for a live probe, use `--depth deep` for large projects, or point at the built app or `.asar` if source is split.

**A scan reached its size or file limit**  
Use `--depth deep`, or point Glassbox at a smaller target folder. Limitations are listed in the report.

**Windows notes**  
Use `npm ci --omit=dev` then `node bin\glassbox.js setup`. The automatic PATH shim and `setup.sh` are POSIX-only; use `npm link` or the printed `mcp-config` JSON. Native disassembly tool support depends on what is installed. Windows-specific paths are implemented but were not executed in the Linux test environment used to build this version.

---

## Uninstall / clean up

Glassbox is a local folder plus data under `~/.glassbox`. To remove it:

1. Delete any `mcpServers.glassbox` entry from Claude Desktop / Cursor configs, remove `[mcp_servers.glassbox]` from `~/.codex/config.toml` (or run `claude mcp remove --scope user glassbox` for Claude Code).
2. Remove the command shim: `rm ~/.local/bin/glassbox`.
3. Remove data and history: `rm -rf ~/.glassbox` (this deletes all saved investigations).
4. Delete the project folder.

Backups from setup remain next to client configs as `*.glassbox-backup-*`; delete them when you no longer need them.

---

## Project layout

```
glassbox/
├── bin/glassbox.js        # CLI entry
├── setup.sh               # guided install launcher (checks Node + packages, asks)
├── src/
│   ├── cli.js             # argument parsing and terminal output
│   ├── engine.js          # investigation orchestrator + case persistence API
│   ├── features.js        # question → feature keywords / synonyms
│   ├── targets.js         # target type detection
│   ├── inspect-js.js      # JS/TS/Electron/ASAR static inspection
│   ├── inspect-native.js  # ELF/Mach-O/PE static inspection
│   ├── behavior.js        # Playwright live probe
│   ├── report.js          # Markdown/HTML reports + recreation guide
│   ├── cases.js           # case folders, index, lookup
│   ├── setup.js           # guided setup, doctor, status helpers
│   └── mcp.js             # MCP stdio server
├── test/                  # node:test suites and fixtures
└── README.md
```

## Development

```sh
npm ci --omit=dev
npm test
```

Tests use temporary `HOME` and `GLASSBOX_HOME` folders and fake MCP client configs, so they never touch your real setup or client files. Browser-probe tests run when Playwright Chromium is available and check graceful degradation otherwise.

**Status:** Glassbox is an early-stage local tool (`0.1.0`). Static inspection, case reports, CLI, guided setup, and the MCP server are tested on Linux with Node 24. Chromium-dependent behavior, macOS/Windows-specific paths (such as `otool`, Claude Desktop's macOS config location, and Claude Code CLI registration), and real third-party MCP clients depend on the machine and were not all exercised in this environment. Treat confidence levels and limitations in each report as part of the result.
