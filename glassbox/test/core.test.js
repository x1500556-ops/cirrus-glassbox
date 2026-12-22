import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import * as asar from '@electron/asar';

import { extractFeature } from '../src/features.js';
import { keywordRegex, keywordPattern } from '../src/util.js';
import { investigate, listCases, getCase, getCasePaths } from '../src/engine.js';
import { startServer } from './fixtures/web-app/live-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const FIXTURES = path.join(HERE, 'fixtures');
const BIN = path.join(ROOT, 'bin', 'glassbox.js');
const WEB_APP = path.join(FIXTURES, 'web-app');
const ELECTRON_APP = path.join(FIXTURES, 'electron-app');
const PLAIN_APP = path.join(FIXTURES, 'plain-app');
const NATIVE_SRC = path.join(FIXTURES, 'native', 'search_tool.c');

async function tempDir(prefix = 'glassbox-test-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd: ROOT,
    env: { ...process.env, NO_COLOR: '1', ...env },
    encoding: 'utf8',
    timeout: 90000,
    maxBuffer: 16 * 1024 * 1024,
  });
}

function hasCommand(name) {
  const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' });
  return res.status === 0;
}

test('feature extraction: search, auth, themes, and generic fallback', () => {
  const search = extractFeature('How does search work in this app?');
  assert.equal(search.key, 'search');
  assert.equal(search.source, 'catalog');
  assert.ok(search.keywords.includes('query'));
  assert.ok(search.primary.includes('search'));

  assert.equal(extractFeature('How does login work?').key, 'auth');
  assert.equal(extractFeature('How does the dark mode work?').key, 'themes');
  assert.equal(extractFeature('How does file upload work?').key, 'upload');

  const generic = extractFeature('How does the frobnication pipeline work in this app?');
  assert.equal(generic.key, 'frobnication');
  assert.equal(generic.source, 'fallback');
  assert.deepEqual(generic.keywords, ['frobnication']);
});

test('keyword matching uses word boundaries and camelCase action prefixes', () => {
  const re = keywordRegex('search');
  assert.ok(re.test('search'));
  assert.ok(re.test('searching'));
  assert.ok(re.test('searchFiles'));
  assert.ok(re.test('handleSearch'));
  assert.ok(re.test('onSearch'));
  assert.ok(!re.test('research'));
  assert.ok(!re.test('researcher'));
  assert.ok(re.test('searcher'));
  assert.ok(!keywordRegex('auth').test('author'));
  assert.ok(keywordRegex('auth').test('auth'));
  assert.ok(keywordRegex('auth').test('auths'));
  assert.ok(keywordPattern('sign in').includes('sign in'));
});

test('static JS investigation: API call + route + handler, reports, and history', async () => {
  const dataDir = await tempDir();
  try {
    const c = await investigate({
      target: WEB_APP, question: 'How does search work in this app?', depth: 'standard', browser: false, dataDir,
    });
    assert.equal(c.feature.key, 'search');
    assert.equal(c.target.type, 'javascript');
    assert.equal(c.target.name, 'northstar-notes');
    assert.equal(c.behavior.ran, false);
    assert.match(c.behavior.reason, /disabled|--no-browser|not probed/i);
    assert.ok(c.evidence.length > 0 && c.evidence.length <= 24, `evidence capped at 24, got ${c.evidence.length}`);

    const apiEvidence = c.evidence.filter((e) => e.kind === 'api');
    const call = apiEvidence.find((e) => e.meta.api?.role === 'call' && e.meta.api.endpointPath === '/api/search');
    const def = apiEvidence.find((e) => e.meta.api?.role === 'definition' && e.meta.api.endpointPath === '/api/search');
    assert.ok(call, 'client API call should be evidence');
    assert.ok(def, 'server route definition should be evidence');
    assert.equal(call.meta.api.method, 'GET');
    assert.equal(def.meta.api.method, 'GET');
    assert.equal(call.source, 'public/app.js');
    assert.equal(def.source, 'src/server.js');

    const handlers = c.evidence.filter((e) => e.kind === 'handler');
    assert.ok(handlers.some((e) => e.meta.symbol === 'handleSearch'), 'handleSearch should be a handler anchor');
    assert.ok(c.evidence.some((e) => e.meta.subtype === 'ui' && e.source === 'public/index.html'), 'UI control evidence should exist');
    assert.ok(c.evidence.some((e) => e.meta.dependency === 'fuse.js'), 'related dependency should be noted');
    assert.ok(c.evidence.every((e) => /^E\d+$/.test(e.id)));

    assert.match(c.summary, /GET \/api\/search/);
    assert.match(c.summary, /handleSearch/);
    assert.equal(c.confidence.level, 'high');
    assert.ok(c.flow.length >= 3);
    assert.ok(c.flow.some((s) => /GET \/api\/search/.test(s.title)));
    assert.ok(c.flow.every((s) => Array.isArray(s.evidenceIds)));
    const allIds = new Set(c.evidence.map((e) => e.id));
    for (const s of c.flow) for (const id of s.evidenceIds) assert.ok(allIds.has(id), `flow references unknown ${id}`);
    assert.ok(c.limitations.some((l) => /Runtime behavior was not probed|browser probing was disabled/i.test(l)));

    // Persisted artifacts.
    const paths = getCasePaths(c.id, { dataDir });
    assert.ok(fs.existsSync(paths.json));
    assert.ok(fs.existsSync(paths.markdown));
    assert.ok(fs.existsSync(paths.html));
    assert.ok(fs.existsSync(paths.recreation));
    assert.ok(fs.existsSync(paths.evidenceDir));
    const md = fs.readFileSync(paths.markdown, 'utf8');
    assert.match(md, /^# How search works in northstar-notes/m);
    assert.match(md, /## Summary/);
    assert.match(md, /## How it works/);
    assert.match(md, /## Evidence/);
    assert.match(md, /## Runtime observations/);
    assert.match(md, /## Confidence and limits/);
    assert.match(md, /## Recreation guide/);
    assert.match(md, /recreation\.md/);
    assert.match(md, /GET \/api\/search/);
    const rec = fs.readFileSync(paths.recreation, 'utf8');
    assert.match(rec, /^# Recreate a similar search feature with a browser UI and API/m);
    assert.match(rec, /Clean-room/);
    assert.match(rec, /public\/search\.js/);
    assert.match(rec, /server\/search-route\.js/);
    assert.match(rec, /search-service\.js/);
    assert.match(rec, /test\/search\.test\.js/);
    assert.match(rec, /contextBridge|fetch\(/);
    assert.match(rec, /- \[ \]/);
    assert.ok(rec.length > 2000);
    const html = fs.readFileSync(paths.html, 'utf8');
    assert.match(html, /^<!doctype html>/i);
    assert.ok(!/<script\b/i.test(html), 'report HTML should not include scripts');
    assert.ok(!/(src|href)=["']https?:\/\//i.test(html), 'report HTML should not load remote assets');
    assert.match(html, /How search works in northstar-notes/);
    assert.match(html, /Confidence/);
    assert.match(html, /Recreate a similar search feature/);
    assert.match(html, /recreation\.md/);

    // Stored case and recreation object.
    const stored = getCase(c.id, { dataDir });
    assert.equal(stored.id, c.id);
    assert.equal(stored.evidence.length, c.evidence.length);
    assert.equal(stored.recreation.files.length, 4);
    const serviceFile = stored.recreation.files.find((f) => f.path === 'server/search-service.js');
    assert.ok(serviceFile.code.includes('export function createSearchService'));
    const recRoute = stored.recreation.files.find((f) => f.path === 'server/search-route.js');
    assert.ok(recRoute.code.includes('router.get("/api/search"'));
    assert.ok(stored.recreation.checklist.length >= 4);

    // Case index and list.
    const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'cases', 'index.json'), 'utf8'));
    assert.ok(Array.isArray(index));
    assert.equal(index[0].id, c.id);
    assert.equal(index[0].evidenceCount, c.evidence.length);
    const listed = listCases({ dataDir, limit: 5 });
    assert.equal(listed[0].id, c.id);
    assert.equal(listCases({ dataDir, feature: 'search' }).length, 1);
    assert.equal(listCases({ dataDir, feature: 'payments' }).length, 0);
    assert.equal(listCases({ dataDir, target: 'northstar' }).length, 1);
    // Prefix lookup and invalid ids.
    assert.equal(getCase(c.id.slice(0, 25), { dataDir }).id, c.id);
    assert.throws(() => getCase('../escape', { dataDir }), /Invalid case id/);
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
  }
});

test('client calls made through wrapper helpers are linked to server routes', async () => {
  const dataDir = await tempDir();
  const appDir = await tempDir('glassbox-wrapper-');
  try {
    await fsp.mkdir(path.join(appDir, 'public'), { recursive: true });
    await fsp.mkdir(path.join(appDir, 'server'), { recursive: true });
    await fsp.writeFile(path.join(appDir, 'package.json'), JSON.stringify({ name: 'wrapper-notes', type: 'module' }));
    await fsp.writeFile(path.join(appDir, 'public', 'index.html'), '<input type="search" placeholder="Search notes">');
    await fsp.writeFile(path.join(appDir, 'public', 'api.js'), [
      'async function request(url) { const res = await fetch(url); return res.json(); }',
      'export const searchNotes = (q) => request(`/api/notes/search${query({ q })}`);',
    ].join('\n'));
    await fsp.writeFile(path.join(appDir, 'public', 'app.js'), [
      "import { searchNotes } from './api.js';",
      'export function handleSearch(q) { return searchNotes(q); }',
    ].join('\n'));
    await fsp.writeFile(path.join(appDir, 'server', 'index.js'), [
      "import express from 'express';",
      'const app = express();',
      "app.get('/api/notes/search', async (req, res) => { res.json({ results: [] }); });",
    ].join('\n'));

    const c = await investigate({ target: appDir, question: 'How does search work in this app?', depth: 'standard', browser: false, dataDir });
    const api = c.evidence.filter((e) => e.kind === 'api');
    const call = api.find((e) => e.meta.api?.role === 'call' && e.meta.api.endpointPath === '/api/notes/search');
    const def = api.find((e) => e.meta.api?.role === 'definition' && e.meta.api.endpointPath === '/api/notes/search');
    assert.ok(call, 'wrapper API call should be evidence');
    assert.ok(def, 'server route should be evidence');
    assert.equal(call.source, 'public/api.js');
    assert.equal(def.source, 'server/index.js');
    assert.match(c.summary, /client calls GET \/api\/notes\/search/i);
    assert.ok(c.flow.some((s) => /GET \/api\/notes\/search: client request and server route/.test(s.title)));
    assert.equal(c.confidence.level, 'high');
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
    await fsp.rm(appDir, { recursive: true, force: true });
  }
});

test('Electron ASAR investigation links ipcRenderer to ipcMain and creates an Electron recreation guide', async () => {
  const dataDir = await tempDir();
  const workDir = await tempDir('glassbox-asar-');
  try {
    const asarPath = path.join(workDir, 'app.asar');
    await asar.createPackage(ELECTRON_APP, asarPath);
    assert.ok(fs.existsSync(asarPath));

    const c = await investigate({
      target: asarPath, question: 'How does search work in this app?', depth: 'standard', browser: false, dataDir,
    });
    assert.equal(c.target.type, 'asar');
    assert.equal(c.target.details.container, 'asar');
    assert.equal(c.target.details.isElectron, true);
    assert.equal(c.target.name, 'Vault Notes');
    assert.equal(c.target.details.fileCount, 5);

    const linked = c.evidence.find((e) => e.kind === 'ipc' && e.meta.linked);
    assert.ok(linked, 'linked IPC evidence should exist');
    assert.equal(linked.meta.channel, 'search-files');
    assert.equal(linked.meta.callers[0].source, 'electron/preload.cjs');
    assert.equal(linked.meta.handlers[0].source, 'electron/main.cjs');
    assert.equal(linked.meta.callers[0].mechanism, 'invoke');
    assert.equal(linked.meta.handlers[0].mechanism, 'handle');
    assert.match(linked.snippet, /ipcRenderer\.invoke\('search-files'/);
    assert.match(linked.snippet, /ipcMain\.handle\('search-files'/);
    assert.ok(linked.explanation.includes('cross-process'));

    assert.ok(c.evidence.some((e) => e.kind === 'metadata' && e.meta.subtype === 'security'), 'BrowserWindow evidence should exist');
    assert.ok(c.evidence.some((e) => e.meta.bridge || (e.kind === 'ipc' && /contextBridge/.test(e.explanation))), 'preload/contextBridge evidence should exist');
    assert.ok(!c.evidence.some((e) => e.source.startsWith('electron/preload.cjs') && e.kind === 'api'), 'preload should not be mistaken for an HTTP API');

    assert.match(c.summary, /Electron app/);
    assert.match(c.summary, /search-files/);
    assert.equal(c.confidence.level, 'high');
    assert.ok(c.flow.some((s) => /IPC channel "search-files"/.test(s.title)));
    assert.match(c.recreation.title, /Electron/);
    const filePaths = c.recreation.files.map((f) => f.path).sort();
    assert.deepEqual(filePaths, ['electron/main.cjs', 'electron/preload.cjs', 'electron/search-service.cjs', 'renderer/search.js']);
    const mainFile = c.recreation.files.find((f) => f.path === 'electron/main.cjs');
    const preloadFile = c.recreation.files.find((f) => f.path === 'electron/preload.cjs');
    const rendererFile = c.recreation.files.find((f) => f.path === 'renderer/search.js');
    assert.match(mainFile.code, /ipcMain\.handle\(CHANNEL/);
    assert.match(mainFile.code, /contextIsolation: true/);
    assert.match(mainFile.code, /nodeIntegration: false/);
    assert.match(mainFile.code, /sandbox: true/);
    assert.match(preloadFile.code, /contextBridge\.exposeInMainWorld/);
    assert.match(preloadFile.code, /ipcRenderer\.invoke\((?:CHANNEL|"search-files")/);
    assert.match(preloadFile.code, /contextBridge\.exposeInMainWorld\("vaultApi"/);
    assert.doesNotMatch(preloadFile.code, /exposeInMainWorld\([^)]*ipcRenderer/);
    assert.match(rendererFile.code, /window\.vaultApi\.search\(query\)/);
    assert.match(rendererFile.code, /textContent/);

    // ASAR stays a single archive: no extraction directory was created next to it.
    const extractedCandidates = fs.readdirSync(workDir).filter((n) => n !== 'app.asar');
    assert.deepEqual(extractedCandidates, []);
    assert.ok(c.limitations.some((l) => /ASAR archive were read in place/i.test(l)));

    const html = fs.readFileSync(getCasePaths(c.id, { dataDir }).html, 'utf8');
    assert.match(html, /IPC channel/);
    assert.ok(!/<script\b/i.test(html));
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
    await fsp.rm(workDir, { recursive: true, force: true });
  }
});

test('native ELF investigation finds strings, symbols, and disassembly without running the binary', async (t) => {
  if (!hasCommand('gcc') || !hasCommand('nm') || !hasCommand('objdump')) {
    t.skip('gcc, nm, and objdump are needed for the native fixture test');
    return;
  }
  const dataDir = await tempDir();
  const workDir = await tempDir('glassbox-native-');
  try {
    const binPath = path.join(workDir, 'search_tool');
    execFileSync('gcc', ['-g', '-O0', '-o', binPath, NATIVE_SRC], { stdio: 'ignore' });
    const c = await investigate({
      target: binPath, question: 'How does search work in this binary?', depth: 'standard', browser: false, dataDir,
    });
    assert.equal(c.target.type, 'native');
    assert.equal(c.target.details.format, 'ELF');
    assert.equal(c.behavior.ran, false);
    assert.match(c.behavior.reason, /Native binaries are not executed/i);
    assert.equal(c.confidence.level, 'medium');

    const symbols = c.evidence.filter((e) => e.kind === 'symbol');
    assert.ok(symbols.some((e) => e.meta.symbol === 'search_files' && !e.meta.imported), 'search_files symbol should be evidence');
    const strings = c.evidence.filter((e) => e.kind === 'string');
    assert.ok(strings.some((e) => e.snippet.includes('/api/search')), 'endpoint string should be evidence');
    assert.ok(strings.some((e) => /Search failed/i.test(e.snippet)), 'error string should be evidence');
    const disasm = c.evidence.filter((e) => e.kind === 'disassembly');
    assert.ok(disasm.some((e) => e.meta.symbol === 'search_files'), 'search_files disassembly should be evidence');
    assert.ok(disasm.every((e) => /^\s*[0-9a-f]+:/m.test(e.snippet)), 'disassembly should contain machine instruction lines');
    assert.ok(c.evidence.every((e) => typeof e.score === 'number' && e.score > 0));
    assert.ok(strings.every((e) => /^offset 0x[0-9a-f]+/.test(e.location)));
    assert.ok(c.toolsUsed.includes('nm') || c.toolsUsed.some((x) => x.startsWith('nm ')), 'nm should be listed in toolsUsed');
    assert.ok(c.toolsUsed.some((x) => x.includes('objdump')), 'objdump should be listed in toolsUsed');

    assert.match(c.summary, /an ELF/);
    assert.match(c.summary, /search_files/);
    assert.match(c.summary, /did not run it/);
    assert.ok(c.limitations.some((l) => /Native binaries are inspected statically only/i.test(l)));
    assert.match(c.recreation.title, /JavaScript/);
    assert.ok(c.recreation.files.some((f) => /search/.test(f.path)));
    assert.ok(c.capabilities.nativeTools.length > 0);
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
    await fsp.rm(workDir, { recursive: true, force: true });
  }
});

test('headless browser probe: real page, input, network, screenshots, and honest fallback', async (t) => {
  const dataDir = await tempDir();
  const { server, url } = await startServer(0);
  try {
    const c = await investigate({
      target: WEB_APP, question: 'How does search work in this app?', url, query: 'report', depth: 'standard', browser: true, dataDir,
    });

    if (!c.behavior.ran) {
      // Some Linux machines lack the system libraries Chromium needs. The tool must still succeed statically.
      assert.match(c.behavior.reason, /Chromium|Playwright|probe failed|install/i);
      assert.ok(c.evidence.some((e) => e.kind === 'api'), 'static analysis must still work when Chromium cannot start');
      assert.ok(c.limitations.some((l) => /Chromium|Playwright|probe failed/i.test(l)));
      t.diagnostic(`Browser probe unavailable in this environment: ${c.behavior.reason}`);
      return;
    }

    const shots = c.behavior.screenshots;
    assert.equal(shots.length, 2);
    assert.deepEqual(shots.map((s) => s.file), ['evidence/behavior-initial.png', 'evidence/behavior-after.png']);
    for (const shot of shots) {
      const file = path.join(c.caseDir, shot.file);
      assert.ok(fs.existsSync(file), `${shot.file} must exist`);
      const head = fs.readFileSync(file).subarray(0, 8);
      assert.deepEqual([...head], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'screenshot must be a real PNG');
      assert.ok(fs.statSync(file).size > 5000);
    }
    assert.ok(c.evidence.some((e) => e.kind === 'screenshot' && e.file === 'evidence/behavior-after.png'));
    assert.ok(c.evidence.some((e) => e.kind === 'screenshot' && e.file === 'evidence/behavior-initial.png'));

    const input = c.behavior.controls.find((ctrl) => ctrl.tag === 'input');
    assert.ok(input, 'search input should be found');
    assert.equal(input.type, 'search');
    assert.equal(input.placeholder, 'Search notes…');
    assert.ok(input.selector.startsWith('[data-glassbox-probe="c'));

    const call = c.behavior.network.find((n) => n.url.includes('/api/search?q=report'));
    assert.ok(call, 'network list should include the search request');
    assert.equal(call.method, 'GET');
    assert.equal(call.status, 200);
    assert.ok(['xhr', 'fetch'].includes(call.resourceType), `unexpected resource type ${call.resourceType}`);
    assert.equal(call.phase, 'submit');
    assert.ok(c.evidence.some((e) => e.kind === 'network' && e.meta.url.includes('/api/search?q=report') && e.meta.status === 200));
    assert.ok(c.evidence.some((e) => e.kind === 'dom' && e.meta.step === 'after-submit' && e.snippet.includes('Quarterly report')));
    assert.equal(c.behavior.initialTextChanged, true);
    assert.ok(c.behavior.observations.some((o) => o.step === 'submit' || o.step === 'interact'));
    assert.ok(c.behavior.observations.some((o) => o.step === 'network' && /GET \/api\/search/.test(o.detail)));
    assert.match(c.summary, /live browser probe/);
    assert.match(c.summary, /q=report/);
    assert.match(c.summary, /HTTP 200/);
    assert.equal(c.confidence.level, 'high');
    assert.ok(c.flow.some((s) => /Running page behavior observed/.test(s.title)));
    assert.ok(c.toolsUsed.includes('playwright-chromium'));

    // The generated reports show the screenshots and runtime observations.
    const paths = getCasePaths(c.id, { dataDir });
    const md = fs.readFileSync(paths.markdown, 'utf8');
    assert.match(md, /!\[.*\]\(evidence\/behavior-after\.png\)/);
    assert.match(md, /behavior-after\.png/);
    assert.match(md, /GET \/api\/search\?q=report/);
    const html = fs.readFileSync(paths.html, 'utf8');
    assert.match(html, /<img[^>]+src="evidence\/behavior-after\.png"/);
    assert.match(html, /<img[^>]+src="evidence\/behavior-initial\.png"/);
    assert.match(html, /Live page/);
    assert.ok(!/<script\b/i.test(html));
    const stored = JSON.parse(fs.readFileSync(paths.json, 'utf8'));
    assert.equal(stored.behavior.ran, true);
    assert.equal(stored.behavior.screenshots.length, 2);
    assert.ok(!('evidence' in stored.behavior), 'raw runtime evidence should not be duplicated in behavior');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(dataDir, { recursive: true, force: true });
  }
});

test('graceful degradation when Chromium is unavailable (CLI, exit 0)', async (t) => {
  const dataDir = await tempDir();
  try {
    const res = runCli(
      ['investigate', WEB_APP, 'How does search work in this app?', '--url', 'http://127.0.0.1:9/', '--json'],
      { GLASSBOX_HOME: dataDir, PLAYWRIGHT_BROWSERS_PATH: path.join(dataDir, 'no-browsers-here') },
    );
    assert.equal(res.status, 0, res.stderr);
    const c = JSON.parse(res.stdout);
    assert.equal(c.behavior.ran, false);
    assert.ok(c.behavior.reason && /Chromium|Playwright|probe failed|install/i.test(c.behavior.reason), `unexpected reason: ${c.behavior.reason}`);
    assert.ok(c.evidence.some((e) => e.kind === 'api' && e.meta.api.endpointPath === '/api/search'), 'static evidence should survive');
    assert.ok(c.limitations.some((l) => /Chromium|Playwright|probe failed/i.test(l)));
    assert.ok(c.reportPaths.html && fs.existsSync(c.reportPaths.html));
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
  }
});

test('generic fallback question: low confidence, no invented evidence, evidence-first recreation guide', async () => {
  const dataDir = await tempDir();
  try {
    const c = await investigate({
      target: PLAIN_APP, question: 'How does frobnication work?', depth: 'quick', browser: false, dataDir,
    });
    assert.equal(c.feature.key, 'frobnication');
    assert.equal(c.feature.source, 'fallback');
    assert.equal(c.evidence.length, 0);
    assert.equal(c.confidence.level, 'low');
    assert.match(c.summary, /no direct evidence/i);
    assert.match(c.flow[0].title, /No feature-specific flow/i);
    assert.match(c.recreation.title, /evidence first/i);
    assert.ok(c.limitations.some((l) => /literal terms/i.test(l)));
    assert.ok(fs.existsSync(c.reportPaths.html));
    const html = fs.readFileSync(c.reportPaths.html, 'utf8');
    assert.match(html, /No evidence items were collected/);
    assert.match(html, /not enough evidence/i);
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
  }
});

test('evidence selection is capped and depth changes the cap', async () => {
  const dataDir = await tempDir();
  try {
    const quick = await investigate({ target: WEB_APP, question: 'How does search work?', depth: 'quick', browser: false, dataDir });
    const deep = await investigate({ target: WEB_APP, question: 'How does search work?', depth: 'deep', browser: false, dataDir });
    assert.ok(quick.evidence.length <= 24);
    assert.ok(deep.evidence.length <= 28);
    assert.ok(quick.capabilities.static.filesScanned >= 5);
    assert.ok(deep.capabilities.static.filesScanned >= quick.capabilities.static.filesScanned);
    assert.ok(listCases({ dataDir }).length === 2);
    // Newest case first.
    assert.equal(listCases({ dataDir })[0].id, deep.id);
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
  }
});

test('case index tolerates corrupt entries and can be rebuilt from disk', async () => {
  const dataDir = await tempDir();
  try {
    const c = await investigate({ target: WEB_APP, question: 'How does search work?', depth: 'quick', browser: false, dataDir });
    const indexFile = path.join(dataDir, 'cases', 'index.json');
    const good = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    fs.writeFileSync(indexFile, JSON.stringify([...good, { id: '../nope', summary: 'bad' }, { id: 'missing-case', summary: 'x', createdAt: new Date().toISOString(), targetName: 'x', targetType: 'x', question: 'x', feature: 'x', confidence: 'low', evidenceCount: 0 }], null, 2));
    const listed = listCases({ dataDir });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, c.id);
    fs.writeFileSync(indexFile, '{ not json');
    const rebuilt = listCases({ dataDir });
    assert.equal(rebuilt.length, 1);
    assert.equal(rebuilt[0].id, c.id);
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
  }
});

test('CLI: help, version, JSON output, human output, cases, and errors', async () => {
  const dataDir = await tempDir();
  try {
    const help = runCli(['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /glassbox investigate <target>/);
    assert.match(help.stdout, /glassbox setup/);
    assert.match(help.stdout, /glassbox mcp/);

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const version = runCli(['--version']);
    assert.equal(version.status, 0);
    assert.equal(version.stdout.trim(), pkg.version);

    const jsonRun = runCli(['investigate', WEB_APP, 'How does search work?', '--no-browser', '--json'], { GLASSBOX_HOME: dataDir });
    assert.equal(jsonRun.status, 0, jsonRun.stderr);
    assert.equal(jsonRun.stderr.trim(), '', '--json should not print progress to stderr');
    const parsed = JSON.parse(jsonRun.stdout);
    assert.equal(parsed.id.length > 10, true);
    assert.equal(parsed.target.type, 'javascript');

    const human = runCli(['investigate', WEB_APP, 'How does search work?', '--no-browser'], { GLASSBOX_HOME: dataDir });
    assert.equal(human.status, 0, human.stderr);
    assert.match(human.stderr, /Scanning \d+ source files/);
    assert.match(human.stdout, /Summary/);
    assert.match(human.stdout, /How it works/);
    assert.match(human.stdout, /Key evidence/);
    assert.match(human.stdout, /Recreation guide/);
    assert.match(human.stdout, /Report \(HTML\)/);
    const humanId = /Case (\S+)/.exec(human.stdout)?.[1];
    assert.ok(humanId, 'human output should name the new case');
    assert.notEqual(humanId, parsed.id);

    const list = runCli(['cases', 'list'], { GLASSBOX_HOME: dataDir });
    assert.equal(list.status, 0);
    assert.match(list.stdout, /Saved investigations/);
    assert.match(list.stdout, new RegExp(parsed.id));

    const listJson = runCli(['cases', 'list', '--json'], { GLASSBOX_HOME: dataDir });
    const items = JSON.parse(listJson.stdout);
    assert.equal(items.length, 2);
    assert.ok(items[0].id);

    const showMd = runCli(['cases', 'show', parsed.id, '--markdown'], { GLASSBOX_HOME: dataDir });
    assert.equal(showMd.status, 0);
    assert.match(showMd.stdout, /^# How search works/);

    const showJson = runCli(['cases', 'show', parsed.id, '--json'], { GLASSBOX_HOME: dataDir });
    assert.equal(JSON.parse(showJson.stdout).id, parsed.id);

    const missing = runCli(['cases', 'show', 'does-not-exist'], { GLASSBOX_HOME: dataDir });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Case not found/);

    const badDepth = runCli(['investigate', WEB_APP, 'How does search work?', '--depth', 'extreme'], { GLASSBOX_HOME: dataDir });
    assert.notEqual(badDepth.status, 0);
    assert.match(badDepth.stderr, /Invalid --depth/);

    const badTarget = runCli(['investigate', path.join(ROOT, 'no-such-target'), 'How does search work?'], { GLASSBOX_HOME: dataDir });
    assert.notEqual(badTarget.status, 0);
    assert.match(badTarget.stderr, /Target not found/);

    const missingQ = runCli(['investigate', WEB_APP], { GLASSBOX_HOME: dataDir });
    assert.notEqual(missingQ.status, 0);
    assert.match(missingQ.stderr, /question|Usage/i);

    // A one-positional question with --url should work for probe-style usage.
    const onePos = runCli(['investigate', 'How does search work?', '--url', 'http://127.0.0.1:9/', '--no-browser', '--json'], { GLASSBOX_HOME: dataDir });
    assert.equal(onePos.status, 0, onePos.stderr);
    const oneCase = JSON.parse(onePos.stdout);
    assert.equal(oneCase.target.type, 'web');
    assert.equal(oneCase.feature.key, 'search');
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
  }
});

test('report HTML escapes hostile source content', async () => {
  const dataDir = await tempDir();
  const workDir = await tempDir('glassbox-xss-');
  try {
    await fsp.writeFile(path.join(workDir, 'index.js'), `
      // search <img src=x onerror=alert(1)> "quoted" & <script>alert(2)</script>
      function handleSearch(query) {
        const label = '<b>search</b> <script>window.pwned = true</script>';
        return fetch('/api/search?q=' + encodeURIComponent(query)).then(r => r.json());
      }
      window.handleSearch = handleSearch;
    `);
    const c = await investigate({ target: workDir, question: 'How does search work?', depth: 'quick', browser: false, dataDir });
    const html = fs.readFileSync(c.reportPaths.html, 'utf8');
    assert.ok(!/<script>window\.pwned/i.test(html));
    assert.ok(!/<img src=x onerror/i.test(html));
    assert.match(html, /&lt;script&gt;window\.pwned/);
    assert.match(html, /&lt;img src=x onerror/);
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
    await fsp.rm(workDir, { recursive: true, force: true });
  }
});
