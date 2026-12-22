import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getMcpConfigText } from '../src/setup.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'glassbox.js');
// Keep detection deterministic: no real claude / codex CLI from the user's PATH.
const SAFE_PATH = [path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter);

function makeHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbox-setup-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function makeEnv(home) {
  const env = {
    ...process.env,
    HOME: home,
    GLASSBOX_HOME: path.join(home, '.glassbox'),
    NO_COLOR: '1',
    PATH: SAFE_PATH,
  };
  delete env.FORCE_COLOR;
  delete env.GLASSBOX_MCP_CLIENTS;
  return env;
}

function runCli(home, args, { input } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    env: makeEnv(home),
    encoding: 'utf8',
    input,
    timeout: 60000,
  });
}

function failMessage(res) {
  return `exit=${res.status} signal=${res.signal}\n--- stdout ---\n${res.stdout}\n--- stderr ---\n${res.stderr}`;
}

function writeFakeClientConfigs(home) {
  const claudeDir = path.join(home, '.config', 'Claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  const claudeConfig = path.join(claudeDir, 'claude_desktop_config.json');
  fs.writeFileSync(claudeConfig, JSON.stringify({
    theme: 'dark',
    mcpServers: {
      existing: { command: 'node', args: ['/opt/other-server.js'] },
    },
  }, null, 2));

  const cursorDir = path.join(home, '.cursor');
  fs.mkdirSync(cursorDir, { recursive: true });
  const cursorConfig = path.join(cursorDir, 'mcp.json');
  fs.writeFileSync(cursorConfig, JSON.stringify({
    mcpServers: {
      'other-tool': { command: 'npx', args: ['-y', 'other-mcp'] },
    },
  }, null, 2));

  const codexDir = path.join(home, '.codex');
  fs.mkdirSync(codexDir, { recursive: true });
  const codexConfig = path.join(codexDir, 'config.toml');
  fs.writeFileSync(codexConfig, [
    'model = "gpt-5"',
    '',
    '[mcp_servers.other]',
    'command = "other-bin"',
    'args = ["serve"]',
    '',
  ].join('\n'));

  return { claudeConfig, cursorConfig, codexConfig };
}

test('getMcpConfigText returns a valid stdio MCP config for this checkout', () => {
  const parsed = JSON.parse(getMcpConfigText());
  assert.equal(parsed.mcpServers.glassbox.command, process.execPath);
  assert.deepEqual(parsed.mcpServers.glassbox.args, [path.join(ROOT, 'bin', 'glassbox.js'), 'mcp']);
});

test('dry-run asks nothing and changes nothing', (t) => {
  const home = makeHome(t);
  const { claudeConfig, cursorConfig, codexConfig } = writeFakeClientConfigs(home);
  const before = {
    claude: fs.readFileSync(claudeConfig, 'utf8'),
    cursor: fs.readFileSync(cursorConfig, 'utf8'),
    codex: fs.readFileSync(codexConfig, 'utf8'),
  };
  const res = runCli(home, ['setup', '--dry-run', '--yes']);
  assert.equal(res.status, 0, failMessage(res));
  assert.match(res.stdout, /Dry run/i);
  assert.equal(fs.existsSync(path.join(home, '.glassbox')), false, 'dry-run must not create the data folder');
  assert.equal(fs.existsSync(path.join(home, '.local')), false, 'dry-run must not create ~/.local/bin');
  assert.equal(fs.readFileSync(claudeConfig, 'utf8'), before.claude);
  assert.equal(fs.readFileSync(cursorConfig, 'utf8'), before.cursor);
  assert.equal(fs.readFileSync(codexConfig, 'utf8'), before.codex);
  assert.deepEqual(fs.readdirSync(path.dirname(claudeConfig)).sort(), ['claude_desktop_config.json']);
  assert.match(res.stdout, /would apply/i);
});

test('setup registers MCP clients with backups, is idempotent, logs history, and doctor reports it', (t) => {
  const home = makeHome(t);
  const { claudeConfig, cursorConfig, codexConfig } = writeFakeClientConfigs(home);
  const originalClaude = fs.readFileSync(claudeConfig, 'utf8');

  const first = runCli(home, ['setup', '--yes', '--no-browser', '--no-path']);
  assert.equal(first.status, 0, failMessage(first));
  assert.match(first.stdout, /Setup finished/i);

  const gb = path.join(home, '.glassbox');
  const config = JSON.parse(fs.readFileSync(path.join(gb, 'config.json'), 'utf8'));
  assert.equal(config.version, 1);
  assert.equal(config.browser.enabled, false, 'noBrowser should be reflected in a newly created config');

  const entry = { command: process.execPath, args: [CLI, 'mcp'] };

  // Claude Desktop: glassbox added, unrelated server and keys preserved, backup kept.
  const claude = JSON.parse(fs.readFileSync(claudeConfig, 'utf8'));
  assert.deepEqual(claude.mcpServers.existing, { command: 'node', args: ['/opt/other-server.js'] });
  assert.deepEqual(claude.mcpServers.glassbox, entry);
  assert.equal(claude.theme, 'dark');
  const claudeBackups = fs.readdirSync(path.dirname(claudeConfig)).filter((f) => f.includes('.glassbox-backup-'));
  assert.equal(claudeBackups.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(claudeConfig), claudeBackups[0]), 'utf8'), originalClaude);

  // Cursor: other tool + glassbox.
  const cursor = JSON.parse(fs.readFileSync(cursorConfig, 'utf8'));
  assert.deepEqual(cursor.mcpServers['other-tool'], { command: 'npx', args: ['-y', 'other-mcp'] });
  assert.deepEqual(cursor.mcpServers.glassbox, entry);
  assert.equal(fs.readdirSync(path.dirname(cursorConfig)).filter((f) => f.includes('.glassbox-backup-')).length, 1);

  // Codex TOML: old config untouched, new section appended, backup kept.
  const codex = fs.readFileSync(codexConfig, 'utf8');
  assert.match(codex, /model = "gpt-5"/);
  assert.match(codex, /\[mcp_servers\.other\]\ncommand = "other-bin"/);
  assert.match(codex, /\[mcp_servers\.glassbox\]\ncommand = /);
  assert.ok(codex.includes(JSON.stringify(CLI)));
  assert.equal(fs.readdirSync(path.dirname(codexConfig)).filter((f) => f.includes('.glassbox-backup-')).length, 1);

  // PATH shim was skipped.
  assert.equal(fs.existsSync(path.join(home, '.local', 'bin', 'glassbox')), false);

  // History appended once.
  const historyFile = path.join(gb, 'setup-history.jsonl');
  const lines = fs.readFileSync(historyFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].ok, true);
  assert.equal(lines[0].durationMs >= 0, true);
  const byId = Object.fromEntries(lines[0].actions.map((a) => [a.id, a]));
  assert.equal(byId['data-dir'].decision, 'applied');
  assert.equal(byId['mcp-claude_desktop'].decision, 'applied');
  assert.equal(byId['mcp-cursor'].decision, 'applied');
  assert.equal(byId['mcp-codex'].decision, 'applied');
  assert.equal(byId['browser'].decision, 'skipped');
  assert.equal(byId['path-shim'].decision, 'skipped');
  assert.equal(lines[0].actions.some((a) => a.decision === 'failed'), false, JSON.stringify(lines[0].actions));

  // Second run: no config edits, no extra backups, history logs already-present.
  const snapshot = {
    claude: fs.readFileSync(claudeConfig, 'utf8'),
    cursor: fs.readFileSync(cursorConfig, 'utf8'),
    codex: fs.readFileSync(codexConfig, 'utf8'),
  };
  const second = runCli(home, ['setup', '--yes', '--no-browser', '--no-path']);
  assert.equal(second.status, 0, failMessage(second));
  assert.equal(fs.readFileSync(claudeConfig, 'utf8'), snapshot.claude);
  assert.equal(fs.readFileSync(cursorConfig, 'utf8'), snapshot.cursor);
  assert.equal(fs.readFileSync(codexConfig, 'utf8'), snapshot.codex);
  assert.equal(fs.readdirSync(path.dirname(claudeConfig)).filter((f) => f.includes('.glassbox-backup-')).length, 1);
  assert.equal(fs.readdirSync(path.dirname(cursorConfig)).filter((f) => f.includes('.glassbox-backup-')).length, 1);
  assert.equal(fs.readdirSync(path.dirname(codexConfig)).filter((f) => f.includes('.glassbox-backup-')).length, 1);
  const allRuns = fs.readFileSync(historyFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(allRuns.length, 2);
  const secondById = Object.fromEntries(allRuns[1].actions.map((a) => [a.id, a]));
  for (const id of ['data-dir', 'mcp-claude_desktop', 'mcp-cursor', 'mcp-codex']) {
    assert.equal(secondById[id].decision, 'already-present', `${id} should be already-present on rerun`);
  }

  // Doctor JSON is read-only and reports the saved state.
  const jsonRun = runCli(home, ['doctor', '--json']);
  assert.equal(jsonRun.status, 0, failMessage(jsonRun));
  const doctor = JSON.parse(jsonRun.stdout);
  assert.equal(doctor.version, JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
  assert.equal(doctor.setup.totalRuns, 2);
  assert.equal(doctor.setup.lastRunOk, true);
  assert.equal(doctor.dataDir.configValid, true);
  assert.equal(doctor.casesCount, 0);
  const clients = Object.fromEntries(doctor.mcp.clients.map((c) => [c.id, c]));
  assert.equal(clients.claude_desktop.matches, true);
  assert.equal(clients.cursor.matches, true);
  assert.equal(clients.codex.matches, true);
  assert.deepEqual(clients.claude_desktop.matches, true);
  assert.equal(clients.claude_desktop.detected, true);

  // Doctor human output.
  const humanRun = runCli(home, ['doctor']);
  assert.equal(humanRun.status, 0, failMessage(humanRun));
  assert.match(humanRun.stdout, /Glassbox doctor/i);
  assert.match(humanRun.stdout, /Recent setup runs/i);
  assert.match(humanRun.stdout, /Claude Desktop/i);

  // Doctor did not add a setup run.
  assert.equal(fs.readFileSync(historyFile, 'utf8').trim().split('\n').length, 2);
});

test('setup adds a PATH shim that invokes this checkout and does not duplicate it on rerun', (t) => {
  const home = makeHome(t);
  const res = runCli(home, ['setup', '--yes', '--no-browser', '--no-mcp']);
  assert.equal(res.status, 0, failMessage(res));

  const shim = path.join(home, '.local', 'bin', 'glassbox');
  assert.equal(fs.existsSync(shim), true);
  const content = fs.readFileSync(shim, 'utf8');
  assert.match(content, /^#!\/bin\/sh\n/);
  assert.ok(content.includes(CLI), 'shim should call the absolute CLI path');
  assert.ok(content.includes(process.execPath), 'shim should call the current Node binary');
  assert.ok(!content.includes('$0'), 'shim should not depend on its own location');
  const mode = fs.statSync(shim).mode & 0o777;
  assert.equal(mode & 0o111, 0o111, 'shim should be executable');

  // It actually runs: `glassbox doctor --json` via the shim.
  const viaShim = spawnSync(shim, ['doctor', '--json'], {
    cwd: home,
    env: makeEnv(home),
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(viaShim.status, 0, failMessage(viaShim));
  const parsed = JSON.parse(viaShim.stdout);
  assert.equal(parsed.shim.exists, true);

  const historyFile = path.join(home, '.glassbox', 'setup-history.jsonl');
  const before = fs.readFileSync(historyFile, 'utf8').trim().split('\n').length;
  const again = runCli(home, ['setup', '--yes', '--no-browser', '--no-mcp']);
  assert.equal(again.status, 0, failMessage(again));
  const runs = fs.readFileSync(historyFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(runs.length, before + 1);
  const shimAction = runs[runs.length - 1].actions.find((a) => a.id === 'path-shim');
  assert.equal(shimAction.decision, 'already-present');
});

test('interactive setup asks before changing anything and defaults to no', (t) => {
  const home = makeHome(t);
  const res = runCli(home, ['setup', '--no-browser', '--no-path', '--no-mcp'], { input: 'n\n' });
  assert.equal(res.status, 0, failMessage(res));
  assert.match(res.stdout, /\(y\/N\)/);
  assert.equal(fs.existsSync(path.join(home, '.glassbox')), false, 'declining must not create the data folder');
  assert.match(res.stdout, /declined/i);
});
