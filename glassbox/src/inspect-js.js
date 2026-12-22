import path from 'node:path';
import {
  keywordPattern, keywordWeight, findEnclosingSymbol, readTextSnippet, lineColAt, compactWhitespace, truncate, formatBytes, escapeRegExp,
} from './util.js';

const KIND_BONUS = { ipc: 8, api: 7.5, ui: 4.8, storage: 3.2, import: 2.2, handler: 4.2, code: 1, metadata: 2, security: 2.4 };

const UI_RE = /placeholder\s*[=:]|aria-label\s*[=:]|aria-labelledby|role\s*=\s*["']search|type\s*=\s*["']search|<input\b|<button\b|<label\b|<h[1-6]\b|<form\b|placeholder\s*:|<search\b|searchbox|search-bar|searchbar|search-input|searchinput/i;
const UI_STRICT_RE = /placeholder\s*[=:]|aria-label\s*[=:]|aria-labelledby|role\s*=\s*["']search|type\s*=\s*["']search|<input\b|<button\b|<label\b|<h[1-6]\b|<form\b|<search\b/i;
const API_CALL_RE = /\bfetch\s*\(|\baxios(?:\s*\.\s*(?:get|post|put|patch|delete|request|create))?\s*\(|\$\.(?:ajax|get|post|getJSON)\s*\(|XMLHttpRequest|\.open\s*\(\s*['"](?:GET|POST|PUT|PATCH|DELETE)|\buseSWR\s*\(|\buseQuery\s*\(|\btrpc\.[\w.]*(?:useQuery|useMutation)|\bky\.(?:get|post|put|delete)\s*\(/i;
const API_ROUTE_RE = /\b(?:app|router|server|api|routes?|fastify|koaRouter)\s*\.\s*(get|post|put|patch|delete|all|use)\s*\(\s*['"`]([^'"`]{1,200})['"`]|@(Get|Post|Put|Patch|Delete)\(\s*['"`]([^'"`]{1,200})['"`]/;
const API_WRAPPER_RE = /\b(?:request|fetchJson|fetchJSON|apiRequest|httpRequest|sendRequest|ajaxRequest|api|http|client|endpoints?)\s*(?:\.\s*[A-Za-z_$][\w$]*)?\s*\(/i;
const API_PATH_LITERAL_RE = /(['"`])(?:\/api\/|\/v\d+\/)[^'"`]*\1/;
const TEMPLATE_ENDPOINT_RE = /`((?:\/api\/|\/v\d+\/|\/graphql|\/search|\/[a-z0-9_-]+\/|https?:\/\/)[^`]{0,200})`/gi;
const ENDPOINT_LITERAL_RE = /(['"`])((?:\/api\/|\/v\d+\/|\/graphql|\/search|\/[a-z0-9_-]+\/[a-z0-9_:?=&${}\/.-]*|https?:\/\/)[^'"`\s]{0,200})\1/gi;
const STORAGE_RE = /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\bAsyncStorage\b|\belectron-store\b|\bsecureStore\b|\bSecureStore\b|\bsafeStorage\b|\bkeytar\b|\bkeychain\b|\bsqlite\b|\bIndexedDB\b|\bdb\.(?:get|set|put|add|delete|all|run|exec|query|prepare)\b|\bfs\.(?:writeFile|readFile|writeFileSync|readFileSync|appendFile|mkdir|createWriteStream)\b|\bwriteFile\b|\breadFile\b/i;
const EVENT_HANDLER_RE = /\b(?:addEventListener|onClick|onChange|onInput|onSubmit|onKeyDown|onKeyUp|onKeyPress|@click|@input|@change|@submit|v-on:click)\b/;
const HANDLER_NAME_RE = /\b(?:_?handle[A-Z]\w*|on[A-Z]\w*|onSearch|onSubmit|onInput|changeHandler|submitHandler|searchHandler|performSearch)\b/;
const IMPORT_RE = /^\s*import\b|\brequire\s*\(|^\s*from\s+['"]/;
const FRAMEWORK_HINTS = [
  ['electron', /\belectron\b|ipcRenderer|ipcMain|contextBridge|BrowserWindow/],
  ['react', /\bfrom\s+['"]react['"]|\brequire\(['"]react['"]\)|useState\s*\(|useEffect\s*\(|ReactDOM/],
  ['next.js', /\bfrom\s+['"]next(?:\/[^'"]*)?['"]|next\/router|next\/navigation/],
  ['vue', /\bfrom\s+['"]vue['"]|createApp\s*\(|defineComponent\s*\(|<template>/],
  ['svelte', /from\s+['"]svelte|svelte\/store|\$:\s|\bon:click=/],
  ['angular', /@Component\s*\(|@Injectable\s*\(|from\s+['"]@angular\//],
  ['express', /\bfrom\s+['"]express['"]|require\(['"]express['"]\)|express\.Router\s*\(|app\.(?:get|post|put|delete|listen)\s*\(/],
  ['fastify', /\bfrom\s+['"]fastify['"]|require\(['"]fastify['"]\)|fastify\.(?:get|post|register)\s*\(/],
  ['solid', /from\s+['"]solid-js/],
  ['jquery', /\$\(document\)|jQuery\(|jquery/],
  ['electron-updater', /electron-updater|autoUpdater/],
];
const LIBRARY_HINTS = [
  ['fuse.js', /fuse\.js|\bnew Fuse\s*\(/i],
  ['minisearch', /minisearch|\bnew MiniSearch\b/i],
  ['lunr', /\blunr(?:\.js)?\b/i],
  ['flexsearch', /flexsearch/i],
  ['axios', /\baxios\b/],
  ['react-query', /@tanstack\/react-query|react-query/],
  ['zod', /\bfrom\s+['"]zod['"]/],
];

function lineStartOf(text, index) {
  const p = text.lastIndexOf('\n', index - 1);
  return p + 1;
}

function lineEndOf(text, index) {
  const p = text.indexOf('\n', index);
  return p === -1 ? text.length : p;
}

function contextSnippet(text, lineIndex, lines, { minified = false, index = 0 } = {}) {
  if (minified || (lines[lineIndex] && lines[lineIndex].length > 700)) {
    return { snippet: readTextSnippet(text, index, { back: 160, forward: 300, maxLen: 430 }).snippet, startLine: 1, endLine: 1 };
  }
  const start = Math.max(0, lineIndex - 2);
  const end = Math.min(lines.length - 1, lineIndex + 2);
  const out = [];
  for (let i = start; i <= end; i++) {
    const prefix = i === lineIndex ? '>' : ' ';
    out.push(`${prefix} ${String(i + 1).padStart(4, ' ')} | ${truncate(lines[i], 500)}`);
  }
  return { snippet: out.join('\n'), startLine: start + 1, endLine: end + 1 };
}

function findMinifiedSymbol(text, index) {
  const before = text.slice(Math.max(0, index - 24000), index);
  const patterns = [
    /(?:async\s+)?function\s+([A-Za-z_$][\w$]{2,})\s*\([^)]*\)\s*\{/g,
    /(?:const|let|var)\s+([A-Za-z_$][\w$]{2,})\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g,
    /class\s+([A-Za-z_$][\w$]{2,})/g,
    /([A-Za-z_$][\w$]{2,})\s*:\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>)/g,
  ];
  let best = null;
  for (const re of patterns) {
    let m;
    while ((m = re.exec(before))) {
      if (!best || m.index + m[0].length > best.pos) best = { name: m[1], pos: m.index + m[0].length };
    }
  }
  return best ? best.name : null;
}

function shortEndpoint(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^https?:\/\/[^/]+/i, '');
  if (!s) return '/';
  return truncate(s, 80);
}

function endpointPath(raw) {
  // Wrapper helpers often append a query builder directly in a template literal:
  // request(`/api/notes/search${query({ q })}`) -> /api/notes/search
  const s = shortEndpoint(raw).replace(/\$\{\s*(?:query|qs|buildQuery|queryString|searchParams)\b.*\}$/i, '');
  const cut = s.indexOf('?');
  return cut === -1 ? s : s.slice(0, cut);
}

function extractEndpoints(line, apiRouteMatch) {
  if (apiRouteMatch) {
    const verb = (apiRouteMatch[1] || apiRouteMatch[3] || 'get').toUpperCase();
    const p = apiRouteMatch[2] || apiRouteMatch[4];
    return [{ endpoint: p, endpointPath: endpointPath(p), method: verb === 'USE' ? 'USE' : verb, role: 'definition' }];
  }
  const out = [];
  const methodOverride = /\bmethod\s*:\s*['"`](GET|POST|PUT|PATCH|DELETE)['"`]/i.exec(line);
  const callVerb = /\.(get|post|put|patch|delete)\s*\(/.exec(line);
  const method = methodOverride ? methodOverride[1].toUpperCase() : callVerb ? callVerb[1].toUpperCase() : 'GET';
  const add = (raw) => {
    if (/^https?:\/\//i.test(raw)) {
      try {
        const u = new URL(raw.replace(/\$\{[^}]*\}/g, 'x'));
        raw = u.pathname + u.search;
      } catch { /* keep raw */ }
    }
    const ep = { endpoint: truncate(raw, 140), endpointPath: endpointPath(raw), method, role: 'call' };
    if (out.length < 3 && !out.some((e) => e.endpoint === ep.endpoint && e.method === ep.method)) out.push(ep);
  };
  // Template literals can contain spaces inside query-builder interpolations, so scan them first.
  TEMPLATE_ENDPOINT_RE.lastIndex = 0;
  let t;
  while ((t = TEMPLATE_ENDPOINT_RE.exec(line)) && out.length < 3) add(t[1]);
  ENDPOINT_LITERAL_RE.lastIndex = 0;
  let m;
  while ((m = ENDPOINT_LITERAL_RE.exec(line)) && out.length < 3) add(m[2]);
  return out;
}

function classifyMatch({ line, ext, feature, isImport, hasTerm }) {
  const ipcRe = /ipcRenderer\s*\.\s*(invoke|send|sendSync|on|once)\s*\(|ipcMain\s*\.\s*(handle|handleOnce|on)\s*\(|webContents\s*\.\s*send\s*\(/;
  const apiRoute = API_ROUTE_RE.exec(line);
  const wrapperPath = (API_PATH_LITERAL_RE.exec(line)?.[0] || '').split('${')[0];
  const wrapperApi = API_WRAPPER_RE.test(line) && wrapperPath !== ''
    && (feature.keywords || []).some((k) => new RegExp(keywordPattern(k), 'i').test(wrapperPath));
  if (ipcRe.test(line)) return 'ipc';
  if (apiRoute || ((API_CALL_RE.test(line) || wrapperApi) && extractEndpoints(line).length > 0)) return 'api';
  const markupFile = ['html', 'htm', 'vue', 'svelte'].includes(ext);
  if ((markupFile && UI_RE.test(line)) || (!markupFile && UI_STRICT_RE.test(line))) return 'ui';
  if (STORAGE_RE.test(line)) return 'storage';
  if (isImport) return 'import';
  if (EVENT_HANDLER_RE.test(line) || HANDLER_NAME_RE.test(line)) return 'handler';
  return 'code';
}

function sourcePriority(file) {
  const p = file.path.toLowerCase();
  let score = 0;
  if (/(^|\/)(preload|main|background|electron|renderer)[^/]*\.[cm]?[jt]sx?$/.test(p)) score += 2;
  else if (/(^|\/)(src|app|components|pages|views|server|routes|services?|hooks|store)\//.test(p)) score += 1;
  if (/(^|\/)(tests?|__tests__|spec)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p)) score -= 2.8;
  if (/(^|\/)(locales?|i18n|translations?)\//.test(p)) score -= 1.2;
  if (/(^|\/)(dist|build|out)\//.test(p)) score -= 0.4;
  return score;
}

function extractIpcFromText(file, lines) {
  const facts = [];
  const patterns = [
    { re: /\bipcRenderer\s*\.\s*(invoke|send|sendSync|on|once)\s*\(\s*(['"`])([^'"`\n]{1,120})\2/g, side: 'renderer' },
    { re: /\bipcMain\s*\.\s*(handle|handleOnce|on)\s*\(\s*(['"`])([^'"`\n]{1,120})\2/g, side: 'main' },
    { re: /\bwebContents\s*\.\s*send\s*\(\s*(['"`])([^'"`\n]{1,120})\1/g, side: 'main-send' },
  ];
  const isCode = ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'vue', 'svelte', 'html', 'htm'].includes(file.ext);
  if (!isCode) return facts;
  let count = 0;
  for (let li = 0; li < lines.length && count < 120; li++) {
    const line = lines[li];
    if (line.length > 6000) {
      // Minified file: find calls and snippet by offset rather than by line constraints.
      for (const pat of patterns) {
        let m;
        pat.re.lastIndex = 0;
        while ((m = pat.re.exec(line)) && count < 120) {
          const mechanism = pat.side === 'main-send' ? 'send' : m[1];
          const channel = pat.side === 'main-send' ? m[2] : m[3];
          const sym = findMinifiedSymbol(line, m.index);
          facts.push({
            channel, mechanism, side: pat.side, source: file.path, line: li + 1, col: m.index + 1,
            lineText: compactWhitespace(readTextSnippet(line, m.index, { back: 80, forward: 160, maxLen: 260 }).snippet),
            symbol: sym,
          });
          count++;
        }
      }
      continue;
    }
    if (!/ipcRenderer|ipcMain|webContents/.test(line)) continue;
    for (const pat of patterns) {
      let m;
      pat.re.lastIndex = 0;
      while ((m = pat.re.exec(line))) {
        const mechanism = pat.side === 'main-send' ? 'send' : m[1];
        const channel = pat.side === 'main-send' ? m[2] : m[3];
        facts.push({
          channel, mechanism, side: pat.side, source: file.path, line: li + 1, col: m.index + 1,
          lineText: line.trim(), symbol: findEnclosingSymbol(lines, li),
        });
        count++;
        if (count >= 120) break;
      }
    }
  }
  if (facts.length > 0) facts[0].lastInFile = true; // harmless marker; kept for debugging
  return facts;
}

function extractBridgeExposures(file, lines) {
  const out = [];
  if (!['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'html'].includes(file.ext)) return out;
  const re = /contextBridge\s*\.\s*exposeInMainWorld\s*\(\s*(['"`])([A-Za-z_$][\w$]*)\1/g;
  for (let li = 0; li < lines.length && out.length < 20; li++) {
    const line = lines[li];
    if (line.length > 8000) {
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(line))) {
        const block = line.slice(m.index, m.index + 1800);
        out.push({ apiName: m[2], source: file.path, line: li + 1, block, methods: [...block.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g)].map((x) => x[1]).slice(0, 12) });
      }
      continue;
    }
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(line))) {
      const block = lines.slice(li, Math.min(lines.length, li + 18)).join('\n').slice(0, 1800);
      const methods = [...block.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g)].map((x) => x[1]);
      const shorthand = [...block.matchAll(/^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm)].map((x) => x[1]);
      out.push({ apiName: m[2], source: file.path, line: li + 1, block, methods: [...new Set([...methods, ...shorthand])].slice(0, 12) });
    }
  }
  return out;
}

function extractBrowserWindowFacts(file, lines) {
  const out = [];
  if (!['js', 'mjs', 'cjs', 'ts'].includes(file.ext)) return out;
  const re = /new\s+BrowserWindow\s*\(|webPreferences\s*:|nodeIntegration\s*:|contextIsolation\s*:|sandbox\s*:|preload\s*:/;
  for (let li = 0; li < lines.length && out.length < 30; li++) {
    if (re.test(lines[li]) && lines[li].length < 6000) {
      const block = lines.slice(li, Math.min(lines.length, li + 10)).join('\n').slice(0, 900);
      const security = {
        nodeIntegration: /nodeIntegration\s*:\s*true/.test(block),
        contextIsolation: /contextIsolation\s*:\s*false/.test(block) ? false : (/contextIsolation\s*:\s*true/.test(block) ? true : null),
        sandbox: /sandbox\s*:\s*true/.test(block),
        preload: /preload\s*:/.test(block),
      };
      out.push({ source: file.path, line: li + 1, lineText: lines[li].trim(), block: block.trim(), security });
    }
  }
  return out;
}

/**
 * Inspect loaded JS/TS/HTML/Electron files for feature evidence.
 * @param {object} params { target, files, packageJson, stats, feature, depth }
 */
export function inspectJavaScript({ target, files, packageJson, stats, feature, depth = 'standard' }) {
  const maxPerFile = depth === 'quick' ? 10 : depth === 'deep' ? 36 : 22;
  const maxPool = depth === 'quick' ? 140 : depth === 'deep' ? 420 : 260;
  const keywords = [...new Set(feature.keywords.map((k) => k.toLowerCase()))].sort((a, b) => b.length - a.length);
  const weightOf = new Map(keywords.map((k) => [k, keywordWeight(k, feature)]));
  const combined = new RegExp(keywords.map((k) => `(?:${keywordPattern(k)})`).join('|'), 'gi');
  const pool = [];
  const seen = new Set();
  const limitations = [];
  const warnings = [];
  const matchedFiles = [];
  const keywordsHit = new Set();
  const frameworks = new Set();
  const libraries = new Set();
  const ipcCalls = [];
  const bridgeExposures = [];
  const browserWindows = [];
  let filesScanned = 0;
  let bytesScanned = 0;
  let matchCapHit = false;

  if (stats?.isElectron || target.type === 'electron' || target.type === 'asar') frameworks.add('electron');

  for (const file of files) {
    filesScanned++;
    bytesScanned += file.bytesRead || 0;
    const text = file.text || '';
    const isJson = file.ext === 'json' || file.ext === 'json5';
    const isCss = ['css', 'scss', 'sass', 'less'].includes(file.ext);
    const lines = text.split('\n');
    const lineOffsets = null;

    // Framework hints from code and package.json (cheap substring tests).
    for (const [name, re] of FRAMEWORK_HINTS) if (!frameworks.has(name) && re.test(text)) frameworks.add(name);
    for (const [name, re] of LIBRARY_HINTS) if (!libraries.has(name) && re.test(text)) libraries.add(name);

    if (!isJson) {
      const fileIpc = extractIpcFromText(file, lines);
      for (const fact of fileIpc) if (ipcCalls.length < 500) ipcCalls.push(fact);
      if (file.ext !== 'css' && file.ext !== 'scss' && file.ext !== 'sass' && file.ext !== 'less') {
        const bridges = extractBridgeExposures(file, lines);
        for (const b of bridges) if (bridgeExposures.length < 40) bridgeExposures.push(b);
      }
      const bws = extractBrowserWindowFacts(file, lines);
      for (const b of bws) if (browserWindows.length < 40) browserWindows.push(b);
    }

    combined.lastIndex = 0;
    const matches = [];
    let m;
    while ((m = combined.exec(text))) {
      if (m[0].length === 0) { combined.lastIndex++; continue; }
      const term = m[0].toLowerCase();
      keywordsHit.add(term);
      matches.push({ index: m.index, term });
      if (matches.length > 4000) break;
    }
    if (matches.length === 0) continue;

    const minifiedLine = file.minified || (lines.length === 1 && text.length > 700);
    const longLineFile = lines.some((l) => l.length > 5000);
    const processedLines = new Set();
    let fileMatches = 0;
    let fileAdded = 0;
    const grouped = new Map();
    if (!minifiedLine && !longLineFile) {
      for (const hit of matches) {
        const lineIndex = lineColAt(text, hit.index).line - 1;
        if (!grouped.has(lineIndex)) grouped.set(lineIndex, []);
        grouped.get(lineIndex).push(hit);
      }
    }

    const processHit = (hit, lineIndex, hitsOnLine) => {
      if (fileAdded >= maxPerFile) { matchCapHit = true; return; }
      const line = lines[lineIndex] ?? '';
      const lineLower = line.toLowerCase();
      const windowed = minifiedLine || longLineFile;
      const { snippet, startLine, endLine } = contextSnippet(text, lineIndex, lines, { minified: windowed, index: hit.index });
      const col = lineColAt(text, hit.index).col;
      const symbol = windowed ? (minifiedLine ? findMinifiedSymbol(text, hit.index) : findEnclosingSymbol(lines, lineIndex)) : findEnclosingSymbol(lines, lineIndex);
      const isImport = IMPORT_RE.test(line) && (file.ext !== 'html' && file.ext !== 'htm');
      const kind = classifyMatch({ line, ext: file.ext, feature, isImport, hasTerm: true });
      const terms = hitsOnLine.map((h) => h.term);
      const bestWeight = Math.max(...hitsOnLine.map((h) => weightOf.get(h.term) ?? 2.4));
      const apiRoute = API_ROUTE_RE.exec(line);
      const endpoints = (kind === 'api') ? extractEndpoints(line, apiRoute) : [];
      const dedupeKey = windowed ? `${file.path}:${hit.index}:${kind}` : `${file.path}:${lineIndex + 1}:${kind}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);

      let score = bestWeight * 1.6 + KIND_BONUS[kind] + sourcePriority(file);
      if (hitsOnLine.length > 1) score += Math.min(1.5, (hitsOnLine.length - 1) * 0.3);
      if (file.truncated) score -= 0.5;
      if (file.minified) score -= 1.2;
      if (file.size < 10) score -= 2;
      if (['auth', 'settings', 'storage', 'routing'].includes(feature.key) && kind === 'code') score -= 1.2;

      const termLabel = hitsOnLine[0]?.term || hit.term;
      const shownTerm = hitsOnLine.some((h) => (feature.primary || []).includes(h.term)) ? termLabel : termLabel;
      let title;
      let explanation;
      const meta = {
        subtype: kind, term: shownTerm, terms, line: startLine, endLine, col, symbol,
        minified: Boolean(windowed), fileKind: file.ext,
      };
      if (kind === 'ui') {
        title = `UI control mentions "${shownTerm}"`;
        explanation = `The interface contains an element or label connected to "${shownTerm}". This is likely where the user starts the ${feature.label.toLowerCase()} flow.`;
        meta.ui = { tag: /<input/i.test(line) ? 'input' : /<button/i.test(line) ? 'button' : /<form/i.test(line) ? 'form' : /<label/i.test(line) ? 'label' : 'element' };
      } else if (kind === 'api') {
        const ep = endpoints[0];
        title = ep ? `${ep.role === 'definition' ? 'Exposes' : 'Calls'} ${ep.method} ${ep.endpointPath}` : `Network request in the ${shownTerm} flow`;
        explanation = ep
          ? ep.role === 'definition'
            ? `The server defines the ${ep.method} ${ep.endpointPath} endpoint here. This is likely the backend side of the ${feature.label.toLowerCase()} flow.`
            : `This line sends an HTTP request to ${ep.method} ${ep.endpointPath}. The front end likely uses the response to update the ${feature.label.toLowerCase()} results.`
          : `This line makes a network call near the "${shownTerm}" code. It is probably part of the ${feature.label.toLowerCase()} flow.`;
        meta.api = ep || null;
        meta.endpoints = endpoints;
        score += 1.5;
      } else if (kind === 'ipc') {
        title = `IPC bridge code mentions "${shownTerm}"`;
        explanation = `This Electron IPC call moves work between the renderer and the main process. The channel name or nearby code is tied to "${shownTerm}".`;
      } else if (kind === 'storage') {
        title = `Stores or reads ${shownTerm} data locally`;
        explanation = `The code touches a local storage API near the "${shownTerm}" logic. This may keep feature state or results on the device.`;
        meta.storage = compactWhitespace(line).slice(0, 160);
      } else if (kind === 'import') {
        title = `Imports a library or module for ${shownTerm}`;
        explanation = `This import is on the "${shownTerm}" path and may supply helpers or a framework used by the feature.`;
      } else if (kind === 'handler') {
        title = symbol ? `"${symbol}" sits on the ${shownTerm} path` : `Event handler references "${shownTerm}"`;
        explanation = `This code reacts to an event or defines a handler connected to "${shownTerm}". Follow its calls to see what happens after the user acts.`;
        score += 1.2;
      } else {
        title = symbol ? `"${symbol}" references "${shownTerm}"` : `${shownTerm} logic in ${path.posix.basename(file.path)}`;
        explanation = `This is direct code evidence for "${shownTerm}". It may be part of the ${feature.label.toLowerCase()} flow, so read the surrounding function for context.`;
      }
      if (file.ext === 'html' || file.ext === 'htm') {
        if (kind === 'code' && /<[a-z][^>]*>/i.test(line)) {
          meta.subtype = 'ui';
          meta.ui = { tag: 'html' };
          title = `Page markup mentions "${shownTerm}"`;
          explanation = `The HTML contains a visible element connected to "${shownTerm}". This is likely part of the ${feature.label.toLowerCase()} interface.`;
          score += 1.5;
        }
      }

      pool.push({
        kind, title, source: file.path, location: windowed ? `line ${lineIndex + 1}, col ${col}` : `line ${lineIndex + 1}`,
        snippet, explanation, score: Math.round(score * 100) / 100,
        meta, _order: pool.length,
      });
      fileAdded++;
      fileMatches++;
    };

    if (!minifiedLine && !longLineFile) {
      for (const [lineIndex, hits] of grouped) {
        if (processedLines.has(lineIndex)) continue;
        processedLines.add(lineIndex);
        processHit(hits[0], lineIndex, hits);
        if (fileAdded >= maxPerFile) { matchCapHit = true; break; }
      }
    } else {
      for (const hit of matches) {
        if (fileAdded >= maxPerFile) { matchCapHit = true; break; }
        const lineIndex = lineColAt(text, hit.index).line - 1;
        // For long-line files, merge hits that share the same index neighborhood (same statement).
        processHit(hit, lineIndex, [hit]);
      }
    }
    if (fileAdded > 0) matchedFiles.push(file.path);
    if (pool.length >= maxPool * 2) {
      matchCapHit = true;
      break;
    }
  }

  // Add framework/library metadata that matches the feature, plus Electron context.
  const allText = files.map((f) => f.text || '').join('\n');
  for (const [name, re] of FRAMEWORK_HINTS) if (re.test(allText)) frameworks.add(name);

  const depNames = stats?.package?.dependencies || [];
  for (const dep of depNames) {
    if (keywords.some((k) => dep.toLowerCase().includes(k)) || ['express', 'electron', 'react', 'next', 'vue', 'svelte', 'fastify', 'koa', 'fuse.js', 'minisearch', 'lunr', 'axios', '@tanstack/react-query', 'electron-updater'].includes(dep)) {
      const k = keywords.find((kw) => dep.toLowerCase().includes(kw));
      const relevant = Boolean(k) || ['express', 'fastify', 'koa'].includes(dep) || (dep === 'electron' && (feature.key === 'updates' || feature.key === 'ipc'));
      if (relevant || dep === 'electron') {
        const isDepRelevant = Boolean(k) || ['express', 'fastify', 'koa', 'fuse.js', 'minisearch', 'lunr', 'electron-updater', '@tanstack/react-query'].includes(dep);
        if (isDepRelevant) {
          pool.push({
            kind: 'metadata', title: `Dependency "${dep}" is installed`,
            source: 'package.json', location: 'dependencies',
            snippet: `"${dep}": "${(packageJson?.dependencies?.[dep] || packageJson?.devDependencies?.[dep] || '*')}"`,
            explanation: k ? `The project installs "${dep}", a package related to "${k}". It probably helps implement this feature.` : `The project installs "${dep}", which is commonly used for this kind of flow.`,
            score: 5.5 + (k ? 2 : 0), meta: { subtype: 'import', dependency: dep, term: k || null }, _order: pool.length,
          });
        }
      }
    }
  }

  // Link IPC calls by channel across preload/main/renderer.
  const ipcByChannel = new Map();
  for (const call of ipcCalls) {
    if (!ipcByChannel.has(call.channel)) ipcByChannel.set(call.channel, []);
    ipcByChannel.get(call.channel).push(call);
  }
  let linkedChannels = 0;
  for (const [channel, calls] of ipcByChannel) {
    const channelRelevant = keywords.some((k) => new RegExp(keywordPattern(k), 'i').test(channel)) || calls.some((c) => keywords.some((k) => new RegExp(keywordPattern(k), 'i').test(c.lineText)));
    if (!channelRelevant) continue;
    const callers = calls.filter((c) => c.side === 'renderer' && ['invoke', 'send', 'sendSync', 'on', 'once'].includes(c.mechanism));
    const handlers = calls.filter((c) => c.side === 'main' && ['handle', 'handleOnce', 'on'].includes(c.mechanism));
    if (callers.length === 0 && handlers.length === 0) continue;
    const channelTerms = keywords.filter((k) => new RegExp(keywordPattern(k), 'i').test(channel) || calls.some((c) => new RegExp(keywordPattern(k), 'i').test(c.lineText)));
    const isLinked = callers.length > 0 && handlers.length > 0;
    const caller = callers[0];
    const handler = handlers[0];
    const parts = [];
    if (caller) parts.push(`// renderer caller — ${caller.source}:${caller.line}\n${truncate(caller.lineText, 280)}`);
    if (handler) parts.push(`// main handler — ${handler.source}:${handler.line}\n${truncate(handler.lineText, 280)}`);
    if (!caller && handlers[0]) parts.push('// no matching renderer ipcRenderer call was found');
    if (!handler && caller) parts.push('// no matching ipcMain handler was found');
    const title = isLinked
      ? `IPC channel "${channel}" links ${path.posix.basename(caller.source)} to ${path.posix.basename(handler.source)}`
      : `IPC channel "${channel}" is used by the ${feature.label.toLowerCase()} flow`;
    const explanation = isLinked
      ? `The renderer calls ipcRenderer.${caller.mechanism}("${channel}") and the main process answers with ipcMain.${handler.mechanism}("${channel}"). This is the cross-process bridge for the feature: UI code in the renderer asks the privileged main process to do the work.`
      : caller
        ? `The renderer sends "${channel}" to the main process. No ipcMain handler for this exact channel string was found in the inspected files; it may be registered dynamically or in a file that was not scanned.`
        : `The main process listens on "${channel}". No matching renderer call was found in the inspected files; a preload script or another window may send it.`;
    pool.push({
      kind: 'ipc', title, source: isLinked ? `${caller.source} ↔ ${handler.source}` : (caller || handler).source,
      location: isLinked ? `${caller.source}:${caller.line} ↔ ${handler.source}:${handler.line}` : `${(caller || handler).source}:${(caller || handler).line}`,
      snippet: parts.join('\n\n'),
      explanation, score: isLinked ? 24 + (channelTerms.length ? 1 : 0) : 13,
      meta: { subtype: 'ipc', channel, linked: isLinked, terms: channelTerms, callers: callers.slice(0, 3).map((c) => ({ source: c.source, line: c.line, mechanism: c.mechanism, symbol: c.symbol })), handlers: handlers.slice(0, 3).map((c) => ({ source: c.source, line: c.line, mechanism: c.mechanism })) },
      _order: pool.length,
    });
    linkedChannels++;
    if (linkedChannels >= 12) break;
  }

  // contextBridge exposures tied to the feature.
  for (const bridge of bridgeExposures) {
    const combinedText = `${bridge.apiName} ${bridge.methods.join(' ')} ${bridge.block}`;
    const hitTerms = keywords.filter((k) => new RegExp(keywordPattern(k), 'i').test(combinedText));
    if (hitTerms.length === 0) continue;
    pool.push({
      kind: 'ipc', title: `Preload exposes "${bridge.apiName}" API to the renderer`,
      source: bridge.source, location: `line ${bridge.line}`,
      snippet: truncate(bridge.block, 520),
      explanation: `contextBridge.exposeInMainWorld("${bridge.apiName}", …) gives the page a safe API. The exposed methods include ${bridge.methods.slice(0, 5).map((x) => `"${x}"`).join(', ') || 'a matching function'}, so renderer code can request privileged work without direct Node.js access.`,
      score: 18 + hitTerms.length, meta: { subtype: 'ipc', apiName: bridge.apiName, methods: bridge.methods, terms: hitTerms, bridge: true }, _order: pool.length,
    });
  }

  // BrowserWindow and security settings (Electron context).
  if (browserWindows.length > 0 && (target.type === 'electron' || target.type === 'asar' || frameworks.has('electron'))) {
    const withPreload = browserWindows.find((b) => b.security.preload) || browserWindows[0];
    const securityNotes = [];
    if (browserWindows.some((b) => b.security.nodeIntegration)) securityNotes.push('nodeIntegration: true');
    if (browserWindows.some((b) => b.security.contextIsolation === false)) securityNotes.push('contextIsolation: false');
    if (withPreload.security.preload) securityNotes.push('a preload script');
    pool.push({
      kind: 'metadata', title: 'Electron creates a BrowserWindow with a preload bridge',
      source: withPreload.source, location: `line ${withPreload.line}`,
      snippet: truncate(withPreload.block, 520),
      explanation: `The main process opens the app window here${securityNotes.length ? ` (${securityNotes.join(', ')})` : ''}. Renderer pages run in this window and reach main-process features through the preload script or IPC.`,
      score: 10.5 + (withPreload.security.preload ? 1.5 : 0), meta: { subtype: 'security', security: withPreload.security }, _order: pool.length,
    });
  }

  // Handle IPC evidence already added above by deduping individual IPC-shaped code matches against linked channels.
  const linkedChannelSet = new Set(pool.filter((e) => e.kind === 'ipc' && e.meta?.linked).map((e) => e.meta.channel));
  const finalPool = pool.filter((e) => !(e.kind === 'ipc' && !e.meta?.bridge && !e.meta?.channel && /ipcRenderer|ipcMain/.test(e.snippet) && [...linkedChannelSet].some((ch) => e.snippet.includes(ch))));
  finalPool.sort((a, b) => b.score - a.score || a._order - b._order);

  // Keep API route definitions that pair with calls as separate evidence, but do not drop them in ranking.
  const trimmed = finalPool.slice(0, maxPool);
  if (finalPool.length > maxPool) limitations.push(`Evidence pool was capped at ${maxPool} items; ${finalPool.length - maxPool} lower-ranked matches are omitted.`);
  if (matchCapHit) limitations.push('Some files had more keyword matches than the per-file limit; only the first matches in those files were analyzed.');
  if (files.some((f) => f.truncated)) limitations.push('Some source files were only partly read because they exceed the depth size limit. Matches after the read limit were not inspected.');
  if (files.length === 0 || filesScanned === 0) limitations.push('No JavaScript, TypeScript, HTML, or JSON source files were available to inspect.');
  if (keywordsHit.size === 0 && pool.length === 0) {
    limitations.push(`The keyword set for "${feature.label}" (${keywords.slice(0, 10).join(', ')}…) did not appear in the inspected files. The feature may use different names, live in code that was skipped, or be implemented on a server outside this target.`);
  }

  const hasStaticCode = trimmed.some((e) => ['code', 'handler', 'api', 'ipc', 'ui', 'storage', 'import'].includes(e.kind));
  if (!hasStaticCode && trimmed.length === 0) {
    warnings.push('No direct static evidence matched the question. The report lists this honestly rather than guessing.');
  }

  return {
    evidence: trimmed,
    facts: {
      matchedFiles: [...new Set(matchedFiles)],
      keywordsHit: [...keywordsHit],
      frameworks: [...frameworks].sort(),
      libraries: [...libraries].sort(),
      ipc: [...ipcByChannel.entries()].filter(([ch]) => [...linkedChannelSet].includes(ch) || keywords.some((k) => new RegExp(keywordPattern(k), 'i').test(ch))).map(([channel, calls]) => ({ channel, calls: calls.map((c) => ({ side: c.side, mechanism: c.mechanism, source: c.source, line: c.line })) })),
      bridgeExposures: bridgeExposures.length,
      browserWindows: browserWindows.length,
      isElectron: Boolean(stats?.isElectron) || frameworks.has('electron') || target.type === 'electron',
      hasBackend: trimmed.some((e) => e.kind === 'api') || [...frameworks].some((f) => ['express', 'fastify', 'koa', 'next.js'].includes(f)),
      languages: [...new Set(files.map((f) => f.ext))].filter((x) => ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(x)),
    },
    scan: { filesScanned, bytesScanned, filesWithMatches: matchedFiles.length, candidates: files.length },
    limitations,
    warnings,
  };
}

/**
 * Generic library/framework scan for web targets and native report context.
 */
export function scanProjectHints(allText, packageJson) {
  const frameworks = new Set();
  const libraries = new Set();
  for (const [name, re] of FRAMEWORK_HINTS) if (re.test(allText)) frameworks.add(name);
  for (const [name, re] of LIBRARY_HINTS) if (re.test(allText)) libraries.add(name);
  const deps = Object.keys({ ...(packageJson?.dependencies || {}), ...(packageJson?.devDependencies || {}) });
  const depFrameworks = ['react', 'vue', 'svelte', 'next', 'express', 'fastify', 'electron', 'koa', '@angular/core', 'solid-js'];
  for (const dep of deps) if (depFrameworks.includes(dep)) frameworks.add(dep === 'next' ? 'next.js' : dep);
  return { frameworks: [...frameworks].sort(), libraries: [...libraries].sort(), dependencies: deps.sort() };
}
