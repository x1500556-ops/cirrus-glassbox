// Glassbox — guided setup and health checks.
// This module prints only when runSetup() / runDoctor() is called. Importing it
// has no side effects, so the MCP server and CLI can reuse its helpers safely.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import readline from 'node:readline/promises';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const BIN_PATH = path.join(PROJECT_ROOT, 'bin', 'glassbox.js');
const NODE_PATH = process.execPath;
const require = createRequire(import.meta.url);

const OPTIONAL_TOOLS = ['file', 'strings', 'nm', 'objdump', 'readelf', 'otool'];
const MIN_NODE_MAJOR = 20;

// runDoctor({ json: true }) writes JSON itself. The CLI checks this marker so it
// does not print the same object a second time.
export const DOCTOR_PRINTS_JSON = true;

function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

// ---------- terminal helpers ----------

function makeStyle(stream = process.stdout) {
  const enabled = Boolean(stream.isTTY) && !('NO_COLOR' in process.env);
  const wrap = (code) => (text) => (enabled ? `\x1b[${code}m${text}\x1b[0m` : String(text));
  return {
    enabled,
    bold: wrap('1'),
    dim: wrap('2'),
    red: wrap('31'),
    green: wrap('32'),
    yellow: wrap('33'),
    blue: wrap('34'),
    magenta: wrap('35'),
    cyan: wrap('36'),
    gray: wrap('90'),
  };
}

function symbol(ok, style) {
  return ok ? style.green('✓') : style.yellow('•');
}

// ---------- filesystem helpers ----------

export function getGlassboxHome() {
  return process.env.GLASSBOX_HOME || path.join(os.homedir(), '.glassbox');
}

function getConfigFile() {
  return path.join(getGlassboxHome(), 'config.json');
}

function getHistoryFile() {
  return path.join(getGlassboxHome(), 'setup-history.jsonl');
}

function readJsonFile(file) {
  try {
    return { exists: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { exists: false, value: null };
    return { exists: true, value: null, error: err.message };
  }
}

async function writeFileAtomic(file, content, mode = 0o600) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.glassbox-tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, content, { encoding: 'utf8', mode });
  await fsp.rename(tmp, file);
  try {
    await fsp.chmod(file, mode);
  } catch {
    /* chmod is not meaningful on every platform */
  }
}

function backupFile(file, stamp) {
  const backup = `${file}.glassbox-backup-${stamp}`;
  fs.copyFileSync(file, backup);
  return backup;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function commandExists(command) {
  const pathVar = process.env.PATH || '';
  const dirs = pathVar.split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
}

async function toolVersion(command, args = ['--version']) {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    return String(stdout || stderr).trim().split('\n')[0].slice(0, 120);
  } catch {
    return null;
  }
}

// ---------- MCP client discovery ----------

function mcpServerEntry() {
  return { command: NODE_PATH, args: [BIN_PATH, 'mcp'] };
}

function clientConfigPath(id) {
  const home = os.homedir();
  if (id === 'claude_desktop') {
    if (process.platform === 'darwin') {
      return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    }
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
      return path.join(appData, 'Claude', 'claude_desktop_config.json');
    }
    return path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
  }
  if (id === 'cursor') return path.join(home, '.cursor', 'mcp.json');
  if (id === 'codex') return path.join(home, '.codex', 'config.toml');
  return null;
}

function sameEntry(a, entry) {
  return Boolean(
    a && typeof a === 'object' &&
    a.command === entry.command &&
    Array.isArray(a.args) &&
    a.args.length === entry.args.length &&
    a.args.every((arg, i) => arg === entry.args[i]),
  );
}

function codexSection(entry) {
  return [
    '[mcp_servers.glassbox]',
    `command = ${JSON.stringify(entry.command)}`,
    `args = [${entry.args.map((a) => JSON.stringify(a)).join(', ')}]`,
    '',
  ].join('\n');
}

function findCodexSection(text) {
  const lines = text.split(/\r?\n/);
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*\[/.test(lines[i])) {
      if (start >= 0) {
        end = i;
        break;
      }
      if (lines[i].trim() === '[mcp_servers.glassbox]') start = i;
    }
  }
  return start >= 0 ? { start, end } : null;
}

function codexStatus(file, entry) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { registered: false, matches: false };
  }
  const found = findCodexSection(text);
  if (!found) return { registered: false, matches: false };
  const body = text.split(/\r?\n/).slice(found.start + 1, found.end).join('\n');
  const cmdMatch = body.match(/^\s*command\s*=\s*"((?:[^"\\]|\\.)*)"/m);
  const argsMatch = body.match(/^\s*args\s*=\s*\[([^\]]*)\]/m);
  if (!cmdMatch || !argsMatch) return { registered: true, matches: false };
  let command;
  let args;
  try {
    command = JSON.parse(`"${cmdMatch[1]}"`);
    args = JSON.parse(`[${argsMatch[1]}]`);
  } catch {
    return { registered: true, matches: false };
  }
  return { registered: true, matches: sameEntry({ command, args }, entry) };
}

function replaceCodexSection(text, entry) {
  const sectionLines = codexSection(entry).split('\n');
  const lines = text ? text.split(/\r?\n/) : [];
  const found = findCodexSection(text);
  if (found) {
    const before = lines.slice(0, found.start);
    const after = lines.slice(found.end);
    const merged = [...before, ...sectionLines];
    while (merged.length && merged[merged.length - 1] === '') merged.pop();
    if (after.length) merged.push('');
    return `${[...merged, ...after].join('\n')}\n`;
  }
  const base = text.length === 0 ? '' : `${text}${text.endsWith('\n') ? '' : '\n'}`;
  return `${base}${base.length > 0 ? '\n' : ''}${codexSection(entry)}`;
}

async function claudeCodeStatus(entry) {
  const claude = commandExists('claude');
  if (!claude) return { detected: false, registered: false, matches: false };
  try {
    const { stdout } = await execFileAsync(claude, ['mcp', 'get', 'glassbox'], {
      timeout: 4000,
      maxBuffer: 512 * 1024,
    });
    const text = String(stdout || '');
    const registered = /glassbox/i.test(text);
    const matches = registered && text.includes(BIN_PATH) && text.includes('mcp');
    return { detected: true, claudePath: claude, registered, matches };
  } catch {
    return { detected: true, claudePath: claude, registered: false, matches: false };
  }
}

async function collectClients(entry, { checkClaudeCode = true } = {}) {
  const clients = [];

  // Claude Desktop
  {
    const configPath = clientConfigPath('claude_desktop');
    const appCandidates = process.platform === 'darwin'
      ? ['/Applications/Claude.app', path.join(os.homedir(), 'Applications', 'Claude.app')]
      : [];
    const detected = fs.existsSync(configPath) || fs.existsSync(path.dirname(configPath)) ||
      appCandidates.some((p) => fs.existsSync(p));
    const json = readJsonFile(configPath);
    const current = json.value && typeof json.value === 'object' ? json.value.mcpServers?.glassbox : null;
    clients.push({
      id: 'claude_desktop',
      name: 'Claude Desktop',
      how: 'json',
      detected,
      configPath,
      exists: json.exists,
      corrupt: Boolean(json.error),
      registered: Boolean(current),
      matches: sameEntry(current, entry),
      current: current || null,
      label: 'MCP server entry in claude_desktop_config.json',
    });
  }

  // Cursor
  {
    const configPath = clientConfigPath('cursor');
    const appCandidates = process.platform === 'darwin'
      ? ['/Applications/Cursor.app', path.join(os.homedir(), 'Applications', 'Cursor.app')]
      : [];
    const detected = fs.existsSync(configPath) || fs.existsSync(path.dirname(configPath)) ||
      appCandidates.some((p) => fs.existsSync(p));
    const json = readJsonFile(configPath);
    const current = json.value && typeof json.value === 'object' ? json.value.mcpServers?.glassbox : null;
    clients.push({
      id: 'cursor',
      name: 'Cursor',
      how: 'json',
      detected,
      configPath,
      exists: json.exists,
      corrupt: Boolean(json.error),
      registered: Boolean(current),
      matches: sameEntry(current, entry),
      current: current || null,
      label: 'MCP server entry in mcp.json',
    });
  }

  // Codex
  {
    const configPath = clientConfigPath('codex');
    const codexBin = commandExists('codex');
    const detected = fs.existsSync(configPath) || fs.existsSync(path.dirname(configPath)) || Boolean(codexBin);
    const status = codexStatus(configPath, entry);
    clients.push({
      id: 'codex',
      name: 'Codex',
      how: 'toml',
      detected,
      configPath,
      exists: fs.existsSync(configPath),
      corrupt: false,
      registered: status.registered,
      matches: status.matches,
      label: '[mcp_servers.glassbox] in config.toml',
    });
  }

  // Claude Code
  {
    const status = checkClaudeCode ? await claudeCodeStatus(entry) : { detected: Boolean(commandExists('claude')), registered: false, matches: false };
    clients.push({
      id: 'claude_code',
      name: 'Claude Code',
      how: 'cli',
      detected: Boolean(status.detected),
      configPath: null,
      exists: Boolean(status.detected),
      corrupt: false,
      registered: Boolean(status.registered),
      matches: Boolean(status.matches),
      claudePath: status.claudePath || null,
      label: 'User-scope MCP server "glassbox" (claude mcp add)',
    });
  }

  return clients;
}

// ---------- checks ----------

function launchErrorText(err) {
  const raw = String((err && err.message) || err || 'unknown launch error');
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const useful = lines.find((line) => /error while loading shared libraries|cannot open shared object|Host system is missing|missing dependencies|Executable doesn't exist|ENOENT/i.test(line));
  return (useful || lines[0] || 'unknown launch error').slice(0, 300);
}

async function canLaunchChromium() {
  let browser = null;
  try {
    // eslint-disable-next-line global-require
    const { chromium } = require('playwright');
    browser = await chromium.launch({
      headless: true,
      timeout: 15000,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: launchErrorText(err) };
  } finally {
    if (browser) {
      try { await browser.close(); } catch { /* already gone */ }
    }
  }
}

async function checkPlaywright() {
  const info = {
    packageInstalled: false,
    version: null,
    browserInstalled: false,
    launchOk: null,
    launchError: null,
    executablePath: null,
    error: null,
  };
  try {
    info.version = require('playwright/package.json').version;
    info.packageInstalled = true;
  } catch (err) {
    info.error = err.message;
    return info;
  }
  try {
    // eslint-disable-next-line global-require
    const { chromium } = require('playwright');
    const executablePath = chromium.executablePath();
    info.executablePath = executablePath || null;
    info.browserInstalled = Boolean(executablePath && fs.existsSync(executablePath));
  } catch (err) {
    info.error = err.message;
    return info;
  }
  if (info.browserInstalled) {
    const launch = await canLaunchChromium();
    info.launchOk = launch.ok;
    info.launchError = launch.error;
  }
  return info;
}

function checkPathShim() {
  const shimPath = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'glassbox.cmd' : 'glassbox');
  const binDir = path.dirname(shimPath);
  const pathParts = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  let current = null;
  let exists = false;
  if (process.platform !== 'win32') {
    try {
      current = fs.readFileSync(shimPath, 'utf8');
      exists = true;
    } catch {
      exists = false;
    }
  }
  return {
    supported: process.platform !== 'win32',
    shimPath,
    binDir,
    exists,
    current,
    binDirOnPath: pathParts.some((p) => path.resolve(p) === path.resolve(binDir)),
  };
}

function shimContent() {
  return `#!/bin/sh\n# Generated by glassbox setup. Re-run \`glassbox setup\` to update.\nexec ${shellQuote(NODE_PATH)} ${shellQuote(BIN_PATH)} "$@"\n`;
}

function countCases(dataDir) {
  const casesDir = path.join(dataDir, 'cases');
  try {
    const index = JSON.parse(fs.readFileSync(path.join(casesDir, 'index.json'), 'utf8'));
    if (Array.isArray(index)) return index.length;
  } catch {
    /* fall back to counting directories */
  }
  try {
    return fs.readdirSync(casesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).length;
  } catch {
    return 0;
  }
}

function readSetupHistory() {
  const file = getHistoryFile();
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const runs = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      runs.push(JSON.parse(line));
    } catch {
      /* ignore a torn or hand-edited line */
    }
  }
  return runs;
}

async function collectChecks({ checkClaudeCode = true } = {}) {
  const entry = mcpServerEntry();
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const npmBin = commandExists(process.platform === 'win32' ? 'npm.cmd' : 'npm') || commandExists('npm');
  const npmVersion = npmBin ? await toolVersion(npmBin, ['--version']) : null;
  const tools = {};
  for (const tool of OPTIONAL_TOOLS) {
    const bin = commandExists(tool);
    tools[tool] = { available: Boolean(bin), path: bin || null, version: null };
  }
  // Only ask --version for the tools whose syntax is uniform across platforms.
  for (const tool of ['file', 'strings', 'nm', 'objdump', 'readelf']) {
    if (tools[tool].available) {
      tools[tool].version = await toolVersion(tools[tool].path, ['--version']);
    }
  }

  const dataDir = getGlassboxHome();
  const configFile = getConfigFile();
  const cfg = readJsonFile(configFile);
  const playwright = await checkPlaywright();
  const clients = await collectClients(entry, { checkClaudeCode });
  const shim = checkPathShim();

  return {
    version: readVersion(),
    node: { ok: nodeMajor >= MIN_NODE_MAJOR, version: process.versions.node, required: `>=${MIN_NODE_MAJOR}` },
    npm: { ok: Boolean(npmBin), version: npmVersion, path: npmBin || null },
    os: { platform: process.platform, arch: process.arch, release: os.release() },
    tools,
    playwright,
    dataDir: {
      path: dataDir,
      exists: fs.existsSync(dataDir),
      configFile,
      configExists: cfg.exists,
      configValid: Boolean(cfg.value) && !cfg.error,
      configError: cfg.error || null,
    },
    clients,
    entry,
    shim,
    casesCount: countCases(dataDir),
  };
}

// ---------- status helpers ----------

export async function getSetupStatus() {
  // Snapshot for MCP tools and mcp-config. Does not call the Claude Code CLI;
  // that check lives in runDoctor/runSetup. Launching Chromium once when it is
  // installed lets us report missing system libraries honestly.
  const entry = mcpServerEntry();
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const tools = {};
  for (const tool of OPTIONAL_TOOLS) {
    const bin = commandExists(tool);
    tools[tool] = { available: Boolean(bin), path: bin || null };
  }
  const playwright = await checkPlaywright();
  const dataDir = getGlassboxHome();
  const cfg = readJsonFile(getConfigFile());
  const clients = [];
  for (const id of ['claude_desktop', 'cursor', 'codex']) {
    const configPath = clientConfigPath(id);
    const detected = fs.existsSync(configPath) || fs.existsSync(path.dirname(configPath));
    let registered = false;
    let matches = false;
    if (id === 'codex') {
      const s = codexStatus(configPath, entry);
      registered = s.registered;
      matches = s.matches;
    } else {
      const json = readJsonFile(configPath);
      const current = json.value && typeof json.value === 'object' ? json.value.mcpServers?.glassbox : null;
      registered = Boolean(current);
      matches = sameEntry(current, entry);
    }
    clients.push({ id, detected, configPath, registered, matches });
  }
  const claudePath = commandExists('claude');
  if (claudePath) {
    clients.push({ id: 'claude_code', detected: true, configPath: null, registered: null, matches: null });
  }
  const shim = checkPathShim();
  const history = readSetupHistory();
  return {
    version: readVersion(),
    dataDir,
    platform: process.platform,
    arch: process.arch,
    node: { ok: nodeMajor >= MIN_NODE_MAJOR, version: process.versions.node },
    browser: playwright,
    tools,
    mcp: { entry, clients },
    shim: { ...shim, current: undefined },
    setup: {
      historyFile: getHistoryFile(),
      totalRuns: history.length,
      lastRun: history.length ? history[history.length - 1] : null,
    },
    casesCount: countCases(dataDir),
    configPresent: cfg.exists && !cfg.error,
  };
}

export function getMcpConfigText() {
  return `${JSON.stringify({ mcpServers: { glassbox: mcpServerEntry() } }, null, 2)}\n`;
}

export function printMcpConfig() {
  process.stdout.write(getMcpConfigText());
}

// ---------- setup ----------

function buildActions(checks, opts, stamp) {
  const actions = [];
  const { playwright, clients, dataDir, shim, entry } = checks;
  const home = getGlassboxHome();

  // 1. Data directory + config.json
  if (dataDir.exists && dataDir.configValid) {
    actions.push({
      id: 'data-dir',
      title: 'Data folder',
      detail: `${home} is ready.`,
      already: true,
    });
  } else {
    actions.push({
      id: 'data-dir',
      title: dataDir.exists ? 'Write Glassbox config' : 'Create data folder',
      detail: dataDir.exists
        ? `${dataDir.configFile} is missing or unreadable. A backup will be kept if it exists.`
        : `Create ${home} for config, cases, and setup history.`,
      apply: async () => {
        await fsp.mkdir(home, { recursive: true });
        if (dataDir.configExists && fs.existsSync(dataDir.configFile)) {
          backupFile(dataDir.configFile, stamp);
        }
        const config = {
          version: 1,
          createdAt: new Date().toISOString(),
          browser: { enabled: !opts.noBrowser },
        };
        await writeFileAtomic(dataDir.configFile, `${JSON.stringify(config, null, 2)}\n`, 0o600);
        return `Created ${dataDir.configFile}.`;
      },
    });
  }

  // 2. Browser (Playwright Chromium)
  if (opts.noBrowser) {
    actions.push({
      id: 'browser',
      title: 'Runtime probe browser',
      detail: 'Skipped (--no-browser). Static inspection still works.',
      skipped: true,
    });
  } else if (!playwright.packageInstalled) {
    actions.push({
      id: 'browser',
      title: 'Runtime probe browser',
      detail: 'The "playwright" package is not installed. Run "npm ci --omit=dev" in the Glassbox folder, then rerun setup.',
      skipped: true,
    });
  } else if (playwright.browserInstalled && playwright.launchOk !== false) {
    actions.push({
      id: 'browser',
      title: 'Runtime probe browser',
      detail: `Playwright Chromium is already installed and starts correctly (${playwright.version || 'unknown version'}).`,
      already: true,
    });
  } else {
    const installChromium = async () => {
      const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      const code = await new Promise((resolve) => {
        const child = spawn(npx, ['--no-install', 'playwright', 'install', 'chromium'], {
          cwd: PROJECT_ROOT,
          stdio: ['ignore', 'inherit', 'inherit'],
          env: process.env,
        });
        child.on('error', () => resolve(-1));
        child.on('close', (c) => resolve(c ?? -1));
      });
      if (code !== 0) {
        throw new Error(`"npx playwright install chromium" exited with code ${code}. Check your network connection, then rerun setup.`);
      }
      const launch = await canLaunchChromium();
      if (!launch.ok) {
        throw new Error(`Chromium downloaded but could not start: ${launch.error}. On Linux, missing system libraries are installed with "npx playwright install-deps chromium" (it uses sudo). Rerun glassbox setup after that.`);
      }
      return 'Chromium installed and launched in headless mode.';
    };
    const broken = playwright.browserInstalled && playwright.launchOk === false;
    actions.push({
      id: 'browser',
      title: broken ? 'Reinstall Playwright Chromium' : 'Install Playwright Chromium',
      detail: broken
        ? `Chromium is downloaded but fails to start: ${playwright.launchError}. On Linux the likely fix is \"npx playwright install-deps chromium\" (it uses sudo, so setup does not run it). Setup can reinstall the browser and test it again.`
        : 'Download the local headless browser that Glassbox uses for behavior probes and screenshots (about 170 MB). It only visits URLs you pass in.',
      apply: installChromium,
    });
  }

  // 3. PATH shim
  if (opts.noPath) {
    actions.push({
      id: 'path-shim',
      title: 'glassbox command',
      detail: 'Skipped (--no-path).',
      skipped: true,
    });
  } else if (!shim.supported) {
    actions.push({
      id: 'path-shim',
      title: 'glassbox command',
      detail: 'Automatic PATH setup is not available on Windows. Use "npm link" in the Glassbox folder, or call "node bin\\glassbox.js".',
      skipped: true,
    });
  } else {
    const wanted = shimContent();
    if (shim.exists && shim.current === wanted) {
      actions.push({
        id: 'path-shim',
        title: 'glassbox command',
        detail: `${shim.shimPath} already points at this checkout.`,
        already: true,
        warning: shim.binDirOnPath ? null : `${shim.binDir} is not on your PATH. Add it to use the "glassbox" command from any terminal.`,
      });
    } else {
      actions.push({
        id: 'path-shim',
        title: shim.exists ? 'Update glassbox command' : 'Add glassbox command',
        detail: `${shim.exists ? 'Update' : 'Create'} ${shim.shimPath} so you can run "glassbox" from any terminal.`,
        apply: async () => {
          await fsp.mkdir(shim.binDir, { recursive: true });
          await writeFileAtomic(shim.shimPath, wanted, 0o755);
          return `Wrote ${shim.shimPath}.${shim.binDirOnPath ? '' : ` Note: ${shim.binDir} is not on your PATH yet. Add it to your shell profile.`}`;
        },
      });
    }
  }

  // 4. MCP clients
  if (opts.noMcp) {
    actions.push({
      id: 'mcp',
      title: 'MCP clients',
      detail: 'Skipped (--no-mcp). Print the config with "glassbox mcp-config".',
      skipped: true,
    });
  } else {
    const detected = clients.filter((c) => c.detected);
    if (detected.length === 0) {
      actions.push({
        id: 'mcp',
        title: 'MCP clients',
        detail: 'No supported MCP client was detected. Print a copy-paste config with "glassbox mcp-config".',
        skipped: true,
      });
    }
    for (const client of detected) {
      if (client.matches) {
        actions.push({
          id: `mcp-${client.id}`,
          title: `${client.name} MCP`,
          detail: 'Glassbox is already registered with the current path.',
          already: true,
        });
        continue;
      }
      actions.push({
        id: `mcp-${client.id}`,
        title: `${client.registered ? 'Update' : 'Register'} ${client.name} MCP`,
        detail: client.how === 'cli'
            ? `${client.registered ? 'Update' : 'Add'} the user-scope MCP server "glassbox" with: claude mcp add`
            : `${client.registered ? 'Update the existing glassbox entry' : 'Add a glassbox entry'} in ${client.configPath} (a timestamped backup is made first).`,
        apply: async () => {
          if (client.how === 'json') {
            const file = client.configPath;
            let config = {};
            if (fs.existsSync(file)) {
              const raw = fs.readFileSync(file, 'utf8');
              if (raw.trim()) {
                try {
                  config = JSON.parse(raw);
                } catch (err) {
                  throw new Error(`Refusing to overwrite invalid JSON in ${file}: ${err.message}`);
                }
                if (!config || typeof config !== 'object' || Array.isArray(config)) {
                  throw new Error(`Refusing to overwrite ${file}: its top level is not a JSON object.`);
                }
              }
              backupFile(file, stamp);
            }
            if (!config.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers)) {
              config.mcpServers = {};
            }
            config.mcpServers.glassbox = entry;
            await writeFileAtomic(file, `${JSON.stringify(config, null, 2)}\n`, 0o600);
            return `Registered glassbox in ${file}${fs.existsSync(`${file}.glassbox-backup-${stamp}`) ? ` (backup: ${path.basename(file)}.glassbox-backup-${stamp})` : ''}.`;
          }
          if (client.how === 'toml') {
            const file = client.configPath;
            let text = '';
            if (fs.existsSync(file)) {
              text = fs.readFileSync(file, 'utf8');
              backupFile(file, stamp);
            }
            const next = replaceCodexSection(text, entry);
            await fsp.mkdir(path.dirname(file), { recursive: true });
            await fsp.writeFile(file, next, 'utf8');
            return `Wrote [mcp_servers.glassbox] in ${file}${fs.existsSync(`${file}.glassbox-backup-${stamp}`) ? ` (backup: ${path.basename(file)}.glassbox-backup-${stamp})` : ''}.`;
          }
          if (client.how === 'cli') {
            const claude = client.claudePath || commandExists('claude');
            if (!claude) throw new Error('The "claude" command was not found on PATH.');
            const run = (args) => execFileAsync(claude, args, { timeout: 20000, maxBuffer: 1024 * 1024 });
            if (client.registered) {
              try {
                await run(['mcp', 'remove', '--scope', 'user', 'glassbox']);
              } catch {
                /* removing is best-effort; add below reports the real error */
              }
            }
            await run(['mcp', 'add', '--scope', 'user', 'glassbox', NODE_PATH, BIN_PATH, 'mcp']);
            return 'Registered glassbox at user scope with the Claude Code CLI. Restart Claude Code to pick it up.';
          }
          throw new Error(`Unsupported MCP client type: ${client.how}`);
        },
      });
    }
  }

  return actions;
}

export async function runSetup(opts = {}) {
  const options = {
    yes: Boolean(opts.yes),
    dryRun: Boolean(opts.dryRun),
    noBrowser: Boolean(opts.noBrowser),
    noPath: Boolean(opts.noPath),
    noMcp: Boolean(opts.noMcp),
  };
  const style = makeStyle();
  const startedAt = Date.now();
  const checks = await collectChecks({ checkClaudeCode: !options.noMcp });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  console.log('');
  console.log(style.bold(`Glassbox setup ${style.dim(`v${checks.version}`)}`));
  console.log(style.dim('Local app reverse engineering. Everything stays on this machine.'));
  if (options.dryRun) console.log(style.yellow('Dry run: no files will be changed and nothing will be downloaded.'));

  // ----- Checks (read-only) -----
  console.log(`\n${style.bold('1. What is available')}`);
  const nodeLabel = checks.node.ok
    ? style.green(`Node ${checks.node.version}`)
    : style.red(`Node ${checks.node.version} (need ${checks.node.required})`);
  console.log(`  ${symbol(checks.node.ok, style)} ${nodeLabel}  ${style.dim(`${checks.os.platform}/${checks.os.arch}`)}`);
  console.log(`  ${symbol(checks.npm.ok, style)} ${checks.npm.ok ? `npm ${checks.npm.version || ''}`.trim() : 'npm not found'}`);
  const toolBits = OPTIONAL_TOOLS.map((t) => `${t} ${checks.tools[t].available ? style.green('yes') : style.dim('no')}`);
  console.log(`  ${style.dim('Native analysis tools:')} ${toolBits.join(style.dim(' · '))}`);
  const pw = checks.playwright;
  if (pw.browserInstalled && pw.launchOk === false) {
    console.log(`  ${style.yellow('•')} Behavior probe: Chromium is downloaded but cannot start (${pw.launchError})`);
    console.log(`    ${style.yellow('!')} On Linux, missing system libraries are installed with: npx playwright install-deps chromium (uses sudo)`);
  } else if (pw.browserInstalled) {
    console.log(`  ${style.green('✓')} Behavior probe: Playwright Chromium ${pw.version || ''} ready`);
  } else if (pw.packageInstalled) {
    console.log(`  ${style.yellow('•')} Behavior probe: Playwright installed, Chromium browser not downloaded`);
  } else {
    console.log(`  ${style.yellow('•')} Behavior probe: "playwright" package missing (run npm ci --omit=dev)`);
  }
  if (checks.casesCount > 0) {
    console.log(`  ${style.green('✓')} Saved investigations: ${checks.casesCount} in ${checks.dataDir.path}`);
  } else {
    console.log(`  ${style.dim('•')} Saved investigations: none yet (${checks.dataDir.path})`);
  }
  const detectedClients = checks.clients.filter((c) => c.detected);
  if (detectedClients.length) {
    console.log(`  ${style.green('✓')} MCP clients: ${detectedClients.map((c) => `${c.name}${c.matches ? ' (registered)' : c.registered ? ' (needs update)' : ''}`).join(', ')}`);
  } else {
    console.log(`  ${style.dim('•')} MCP clients: none detected (you can still print a config with "glassbox mcp-config")`);
  }
  if (!checks.node.ok) {
    console.log(style.red(`\nNode ${checks.node.required} is required. Install a newer Node.js, then rerun setup.`));
    process.exitCode = 1;
    return { ok: false, checks, actions: [], error: 'Node version too old' };
  }

  // ----- Plan -----
  const planned = buildActions(checks, options, stamp);
  console.log(`\n${style.bold('2. What setup can do')}`);
  for (const action of planned) {
    if (action.already) console.log(`  ${style.green('✓')} ${action.title}: ${action.detail}`);
    else if (action.skipped) console.log(`  ${style.dim('–')} ${action.title}: ${action.detail}`);
    else console.log(`  ${style.yellow('•')} ${action.title}: ${action.detail}`);
    if (action.warning) console.log(`    ${style.yellow('!')} ${action.warning}`);
  }

  const actionsLog = [];
  const record = (action, decision, detail) => {
    actionsLog.push({ id: action.id, title: action.title, decision, detail: detail || action.detail });
  };

  if (options.dryRun) {
    console.log(`\n${style.bold('3. Result')}`);
    for (const action of planned) {
      if (action.already) {
        record(action, 'already-present', action.detail);
        console.log(`  ${style.green('✓')} ${action.title}: already present`);
      } else if (action.skipped) {
        record(action, 'skipped', action.detail);
        console.log(`  ${style.dim('–')} ${action.title}: skipped`);
      } else {
        record(action, 'planned', action.detail);
        console.log(`  ${style.yellow('•')} ${action.title}: would apply`);
      }
    }
    console.log(style.dim('\nDry run finished. Run "glassbox setup" (or "./setup.sh") to apply.'));
    return { ok: true, dryRun: true, checks, actions: actionsLog };
  }

  // ----- Consent + apply -----
  console.log(`\n${style.bold('3. Changes')}`);
  const pending = planned.filter((a) => !a.already && !a.skipped);
  let rl = null;
  let pipedAnswers = null;
  if (pending.length && !options.yes) {
    if (process.stdin.isTTY) {
      rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    } else {
      // Piped stdin: read answers up front. readline/promises can lose buffered
      // lines when several questions are asked from a non-interactive pipe.
      let raw = '';
      try {
        for await (const chunk of process.stdin) raw += chunk;
      } catch {
        /* treat as no input */
      }
      pipedAnswers = raw.split(/\r?\n/);
    }
  }
  const ask = async (prompt) => {
    if (options.yes) return true;
    const suffix = `${prompt} (y/N) `;
    if (pipedAnswers) {
      process.stdout.write(suffix);
      const answer = (pipedAnswers.shift() || '').trim().toLowerCase();
      process.stdout.write(`${answer}\n`);
      return answer === 'y' || answer === 'yes';
    }
    try {
      const answer = (await rl.question(suffix)).trim().toLowerCase();
      return answer === 'y' || answer === 'yes';
    } catch {
      return false;
    }
  };

  let ok = true;
  let dataDirAvailable = checks.dataDir.exists;
  let dataDirWritable = checks.dataDir.exists;
  try {
    for (const action of planned) {
      if (action.already) {
        record(action, 'already-present', action.detail);
        console.log(`  ${style.green('✓')} ${action.title}: already present`);
        continue;
      }
      if (action.skipped) {
        record(action, 'skipped', action.detail);
        console.log(`  ${style.dim('–')} ${action.title}: skipped`);
        continue;
      }
      const proceed = await ask(`  ${style.yellow('?')} ${action.title} — ${action.detail}`);
      if (!proceed) {
        record(action, 'declined', 'Declined by user.');
        console.log(`  ${style.dim('–')} ${action.title}: declined`);
        if (action.id === 'data-dir') dataDirWritable = false;
        continue;
      }
      try {
        const detail = (await action.apply()) || 'Applied.';
        record(action, 'applied', detail);
        console.log(`  ${style.green('✓')} ${action.title}: ${detail}`);
        if (action.id === 'data-dir') {
          dataDirAvailable = true;
          dataDirWritable = true;
        }
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        record(action, 'failed', message);
        if (action.id === 'data-dir') ok = false;
        console.log(`  ${style.red('✗')} ${action.title}: ${message}`);
      }
    }
  } finally {
    if (rl) rl.close();
  }

  const finishedAt = new Date();
  const report = {
    timestamp: finishedAt.toISOString(),
    durationMs: Date.now() - startedAt,
    version: checks.version,
    platform: `${checks.os.platform}/${checks.os.arch}`,
    node: process.versions.node,
    dryRun: false,
    ok,
    checks: {
      node: checks.node.ok,
      npm: checks.npm.ok,
      tools: Object.fromEntries(OPTIONAL_TOOLS.map((t) => [t, checks.tools[t].available])),
      browserBefore: checks.playwright.browserInstalled,
      browserLaunchOkBefore: checks.playwright.launchOk,
      detectedClients: checks.clients.filter((c) => c.detected).map((c) => c.id),
    },
    actions: actionsLog,
  };

  if (dataDirAvailable) {
    try {
      await fsp.mkdir(path.dirname(getHistoryFile()), { recursive: true });
      await fsp.appendFile(getHistoryFile(), `${JSON.stringify(report)}\n`, 'utf8');
    } catch (err) {
      console.log(`  ${style.yellow('!')} Could not write setup history: ${err.message}`);
    }
  }

  console.log(`\n${style.bold('4. Result')}`);
  const applied = actionsLog.filter((a) => a.decision === 'applied').length;
  const declined = actionsLog.filter((a) => a.decision === 'declined').length;
  const failed = actionsLog.filter((a) => a.decision === 'failed').length;
  if (ok) {
    console.log(`  ${style.green('✓')} Setup finished: ${applied} change${applied === 1 ? '' : 's'} applied${declined ? `, ${declined} declined` : ''}${failed ? `, ${failed} optional step${failed === 1 ? '' : 's'} failed` : ''}.`);
  } else {
    console.log(`  ${style.red('✗')} Setup could not finish. Fix the data folder problem above, then rerun setup.`);
  }
  if (!dataDirWritable && !options.noBrowser) {
    console.log(`  ${style.yellow('!')} The data folder is not ready, so setup history could not be saved.`);
  }
  console.log(style.dim(`  Setup history: ${getHistoryFile()}`));

  console.log(`\n${style.bold('Next steps')}`);
  if (checks.shim.exists || actionsLog.some((a) => a.id === 'path-shim' && a.decision === 'applied')) {
    console.log('  • Open a new terminal, then run: glassbox doctor');
    console.log('  • Try: glassbox investigate ./path/to/app "How does search work in this app?"');
  } else {
    console.log('  • Run: node bin/glassbox.js doctor');
    console.log('  • Try: node bin/glassbox.js investigate ./path/to/app "How does search work in this app?"');
  }
  console.log('  • For a running web app: glassbox investigate --url http://localhost:3000 "How does search work?"');
  console.log('  • Restart your MCP client after registering Glassbox. Ask it to call list_capabilities first.');
  if (failed) console.log(style.yellow('  ! One optional step failed. See the log above or run "glassbox doctor".'));

  if (!ok) process.exitCode = 1;
  return { ok, exitCode: ok ? 0 : 1, checks, actions: actionsLog, historyFile: dataDirAvailable ? getHistoryFile() : null };
}

// ---------- doctor ----------

function formatWhen(iso) {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return String(iso);
  }
}

export async function runDoctor(opts = {}) {
  const style = makeStyle();
  const checks = await collectChecks({ checkClaudeCode: !opts.json });
  const history = readSetupHistory();
  const lastRuns = history.slice(-5).reverse();
  const lastRun = history.length ? history[history.length - 1] : null;

  const status = {
    version: checks.version,
    platform: checks.os,
    node: checks.node,
    npm: checks.npm,
    tools: checks.tools,
    playwright: checks.playwright,
    dataDir: checks.dataDir,
    mcp: {
      entry: checks.entry,
      clients: checks.clients.map(({ id, name, detected, configPath, registered, matches, corrupt, label }) => ({
        id, name, detected, configPath, registered, matches, corrupt, label,
      })),
    },
    shim: { ...checks.shim, current: undefined },
    casesCount: checks.casesCount,
    setup: {
      historyFile: getHistoryFile(),
      totalRuns: history.length,
      lastRunAt: lastRun ? lastRun.timestamp : null,
      lastRunOk: lastRun ? Boolean(lastRun.ok) : null,
      lastRuns,
    },
  };

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
    return status;
  }

  console.log('');
  console.log(style.bold(`Glassbox doctor ${style.dim(`v${checks.version}`)}`));
  console.log(style.dim('Read-only check. Nothing is installed or changed.'));
  console.log(`\n${style.bold('Runtime')}`);
  console.log(`  ${symbol(checks.node.ok, style)} Node ${checks.node.version} ${style.dim(`(need ${checks.node.required})`)}  ${style.dim(`${checks.os.platform}/${checks.os.arch}`)}`);
  console.log(`  ${symbol(checks.npm.ok, style)} npm ${checks.npm.ok ? checks.npm.version || '' : 'not found'}`);
  console.log(`  ${symbol(fs.existsSync(BIN_PATH), style)} CLI entry ${BIN_PATH}`);

  console.log(`\n${style.bold('Investigation capabilities')}`);
  console.log(`  ${style.green('✓')} JavaScript / TypeScript source, bundles, and Electron apps (static)`);
  console.log(`  ${style.green('✓')} Electron .asar archives (read in place, never unpacked)`);
  // String scanning is built into Glassbox, so it works even without the `strings` tool.
  console.log(`  ${style.green('✓')} Native binaries: built-in string scan ${style.dim('(static, never executed)')}`);
  console.log(`  ${symbol(checks.tools.nm.available, style)} Native symbols (nm)${checks.tools.nm.available ? '' : style.dim(' — built-in fallback only')}`);
  console.log(`  ${symbol(checks.tools.objdump.available || checks.tools.otool.available, style)} Native disassembly (objdump / otool)${checks.tools.objdump.available || checks.tools.otool.available ? '' : style.dim(' — unavailable on this machine')}`);
  const pw = checks.playwright;
  if (pw.browserInstalled && pw.launchOk === false) {
    console.log(`  ${style.yellow('•')} Live behavior probe: Chromium is downloaded but cannot start (${pw.launchError}).`);
    console.log(`    ${style.yellow('!')} On Linux, run: npx playwright install-deps chromium (uses sudo), then check again.`);
  } else if (pw.browserInstalled) {
    console.log(`  ${style.green('✓')} Live behavior probe and screenshots (Playwright Chromium ${pw.version || ''})`);
  } else if (pw.packageInstalled) {
    console.log(`  ${style.yellow('•')} Live behavior probe: Chromium not installed. Rerun "glassbox setup" or run "npx playwright install chromium".`);
  } else {
    console.log(`  ${style.yellow('•')} Live behavior probe: "playwright" package missing. Run "npm ci --omit=dev" in ${PROJECT_ROOT}.`);
  }

  console.log(`\n${style.bold('Your data')}`);
  console.log(`  Data folder: ${checks.dataDir.path} ${checks.dataDir.exists ? style.green('(exists)') : style.dim('(not created yet)')}`);
  console.log(`  Config: ${checks.dataDir.configValid ? style.green('valid') : style.yellow(checks.dataDir.configExists ? 'invalid' : 'missing')}`);
  console.log(`  Saved investigations: ${checks.casesCount}`);
  console.log(`  Setup history: ${getHistoryFile()} ${style.dim(`(${history.length} run${history.length === 1 ? '' : 's'})`)}`);

  console.log(`\n${style.bold('MCP registration')}`);
  const detected = checks.clients.filter((c) => c.detected);
  if (!detected.length) {
    console.log(style.dim('  No MCP clients detected. Run "glassbox mcp-config" for a copy-paste config.'));
  }
  for (const c of detected) {
    const state = c.corrupt
      ? style.red('config unreadable')
      : c.matches
        ? style.green('registered with current path')
        : c.registered
          ? style.yellow('registered with a different path — rerun setup')
          : style.yellow('detected, not registered — rerun setup');
    console.log(`  ${symbol(c.matches, style)} ${c.name}: ${state}`);
    if (c.configPath) console.log(`    ${style.dim(c.configPath)}`);
  }
  console.log(`  ${symbol(checks.shim.exists, style)} Command shim: ${checks.shim.supported ? `${checks.shim.shimPath} ${checks.shim.exists ? '' : style.dim('(not created)')}` : style.dim('not used on Windows')}`);
  if (checks.shim.supported && checks.shim.exists && !checks.shim.binDirOnPath) {
    console.log(`    ${style.yellow('!')} ${checks.shim.binDir} is not on PATH`);
  }

  console.log(`\n${style.bold('Recent setup runs')}`);
  if (!lastRuns.length) {
    console.log(style.dim('  No setup runs recorded yet. Run "glassbox setup".'));
  }
  for (const run of lastRuns) {
    const applied = (run.actions || []).filter((a) => a.decision === 'applied').length;
    const declined = (run.actions || []).filter((a) => a.decision === 'declined').length;
    const failed = (run.actions || []).filter((a) => a.decision === 'failed').length;
    const mark = run.ok ? style.green('ok') : style.red('failed');
    console.log(`  ${formatWhen(run.timestamp)}  ${mark}  v${run.version || '?'}  ${style.dim(`${applied} applied, ${declined} declined, ${failed} failed`)}`);
  }

  const browserReady = pw.packageInstalled && pw.browserInstalled && pw.launchOk !== false;
  const healthy = checks.node.ok && checks.dataDir.configValid && browserReady && checks.clients.filter((c) => c.detected).every((c) => c.matches);
  console.log('');
  console.log(healthy ? style.green('Everything looks ready.') : style.yellow('Some parts are not ready yet. Run "glassbox setup" to finish them.'));
  console.log('');
  return status;
}
