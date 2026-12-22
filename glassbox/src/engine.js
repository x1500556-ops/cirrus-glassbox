import fsp from 'node:fs/promises';
import path from 'node:path';
import { extractFeature } from './features.js';
import { detectTarget, profileFor } from './targets.js';
import { inspectJavaScript } from './inspect-js.js';
import { inspectNative } from './inspect-native.js';
import { probeBehavior } from './behavior.js';
import { buildAnalysis, renderMarkdown, renderRecreationMarkdown, renderHtml } from './report.js';
import {
  getDataDir, getCasePaths, createCaseId, writeCaseFiles, addToIndex, listCases, getCase,
} from './cases.js';
import { runCommand, VERSION, formatBytes } from './util.js';

export { getDataDir, listCases, getCase, getCasePaths };

export function createProgress() {
  return ({ stage, message }) => {
    if (process.env.GLASSBOX_DEBUG && message) process.stderr.write(`[${stage}] ${message}\n`);
  };
}

async function resolveNativeToolPaths() {
  const out = {};
  const probe = process.platform === 'win32' ? 'where' : 'which';
  for (const name of ['file', 'strings', 'nm', 'objdump', 'otool', 'readelf']) {
    const res = await runCommand(probe, [name], { timeout: 3000 });
    if (res.ok) {
      const first = res.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      if (first) out[name] = first;
    }
  }
  return out;
}

function emptyBehavior(reason, url = null) {
  return {
    ran: false, url, title: null, finalUrl: null, launchMode: url ? 'url' : 'none', httpStatus: null,
    reason, observations: [], controls: [], network: [], screenshots: [], initialTextChanged: null,
    evidence: [], limitations: [], warnings: [],
  };
}

function behaviorPublic(b) {
  return {
    ran: Boolean(b.ran),
    url: b.url || null,
    title: b.title || null,
    finalUrl: b.finalUrl || null,
    reason: b.reason || null,
    launchMode: b.launchMode || null,
    httpStatus: b.httpStatus ?? null,
    initialTextChanged: b.initialTextChanged ?? null,
    observations: b.observations || [],
    controls: b.controls || [],
    network: b.network || [],
    screenshots: b.screenshots || [],
  };
}

function evidenceForStorage(e) {
  const out = {
    kind: e.kind, title: e.title, source: e.source, location: e.location || '',
    snippet: e.snippet || '', explanation: e.explanation || '', score: e.score ?? 0,
  };
  if (e.file) out.file = e.file;
  if (e.meta && Object.keys(e.meta).length) out.meta = e.meta;
  return out;
}

/**
 * Run a full investigation and persist it as a case.
 * @param {object} options
 */
export async function investigate(options = {}) {
  const {
    target: targetInput, url, question, depth: rawDepth = 'standard', query, browser = true, launch = false,
    dataDir, onProgress,
  } = options;
  const startedMs = Date.now();
  const startedAt = new Date(startedMs);
  const depth = ['quick', 'standard', 'deep'].includes(rawDepth) ? rawDepth : 'standard';
  const emit = (stage, message) => {
    if (typeof onProgress !== 'function') return;
    try { onProgress({ stage, message }); } catch { /* progress listeners must not break a run */ }
  };

  if (!question || !String(question).trim()) throw new Error('A question is required, for example: "How does search work in this app?"');
  if (!targetInput && !url) throw new Error('A target path or --url is required. Pass a directory, file, Electron ASAR, native binary, or http(s) URL.');
  if (url) {
    try {
      const u = new URL(url);
      if (!['http:', 'https:', 'file:'].includes(u.protocol)) throw new Error('unsupported protocol');
    } catch {
      throw new Error(`Invalid --url value: ${url}. Use an http(s) or file URL.`);
    }
  }

  const cleanQuestion = String(question).trim();
  const feature = extractFeature(cleanQuestion);
  const featurePublic = {
    key: feature.key, label: feature.label, keywords: feature.keywords, primary: feature.primary, source: feature.source,
  };
  emit('feature', `Feature: ${feature.label} — terms: ${feature.keywords.slice(0, 8).join(', ')}${feature.keywords.length > 8 ? '…' : ''}`);

  // Target detection. If only a URL is supplied, the target is that URL.
  emit('target', `Inspecting ${targetInput || url}…`);
  const detected = await detectTarget(targetInput || url, { depth });
  const targetInfo = detected;
  const target = targetInfo.target;
  const profile = profileFor(depth);
  const staticFiles = targetInfo.files || [];
  const dataDirAbs = getDataDir(dataDir);
  const caseId = createCaseId(feature, cleanQuestion, { dataDir: dataDirAbs });
  const paths = getCasePaths(caseId, { dataDir: dataDirAbs });
  await fsp.mkdir(paths.evidenceDir, { recursive: true });
  emit('case', `Case ${caseId}`);

  const toolsUsed = new Set();
  const warnings = [];
  let staticResult = {
    evidence: [], facts: {}, limitations: [], warnings: [], scan: {}, toolsUsed: [],
  };
  let nativeTools = [];
  let nativeFormat = null;

  if (target.type === 'native') {
    emit('static', `Native ${target.details.format} binary: scanning strings, symbols, and disassembly anchors…`);
    const toolPaths = await resolveNativeToolPaths();
    const res = await inspectNative({ resolved: target.resolved, target, feature, depth, toolPaths });
    staticResult = {
      evidence: res.evidence, facts: res.facts, limitations: res.limitations, warnings: res.warnings,
      scan: { stringsFound: res.facts.stringsFound, bytesScanned: res.facts.scannedBytes, filesWithMatches: res.facts.stringsMatched },
      toolsUsed: res.toolsUsed,
    };
    nativeTools = res.toolsUsed || [];
    nativeFormat = res.facts.format;
    for (const t of nativeTools) toolsUsed.add(t);
    toolsUsed.add('static-native');
    warnings.push(...(res.warnings || []));
  } else if (staticFiles.length > 0) {
    emit('static', `Scanning ${staticFiles.length} source file${staticFiles.length === 1 ? '' : 's'} (${formatBytes(targetInfo.stats?.totalBytes || 0)}) for ${feature.label.toLowerCase()} clues…`);
    const res = inspectJavaScript({
      target, files: staticFiles, packageJson: targetInfo.packageJson, stats: targetInfo.stats, feature, depth,
    });
    staticResult = {
      evidence: res.evidence, facts: res.facts, limitations: res.limitations, warnings: res.warnings,
      scan: res.scan, toolsUsed: target.type === 'asar' && staticFiles[0]?.source === 'asar' ? ['@electron/asar'] : [],
    };
    toolsUsed.add(staticFiles.some((f) => f.source === 'asar') ? 'asar' : 'static-js');
    for (const t of staticResult.toolsUsed) toolsUsed.add(t);
    warnings.push(...(res.warnings || []));
    for (const l of targetInfo.limitations || []) staticResult.limitations.push(l);
  } else {
    emit('static', 'No static source files to inspect; the target is a URL or has no readable JS files.');
  }

  // Runtime probe.
  const isElectronTarget = target.type === 'electron' || target.type === 'asar' || Boolean(targetInfo.stats?.isElectron);
  const probeUrl = url || (detected.isUrl ? target.resolved : null);
  let behavior;
  const browserAllowed = browser !== false && browser !== 'false';
  if (target.type === 'native') {
    // Native binaries are never executed, even if a URL or browser option was supplied.
    behavior = emptyBehavior('Native binaries are not executed, so runtime behavior was not probed. Static analysis only.', null);
    emit('behavior', 'Skipping runtime probe (native target, static only).');
  } else if (!browserAllowed) {
    behavior = emptyBehavior(probeUrl
      ? 'Runtime behavior was not probed because browser probing was disabled (--no-browser / browser:false). Static analysis still ran.'
      : 'Runtime behavior was not probed because browser probing was disabled. Static analysis still ran.', probeUrl);
    emit('behavior', 'Skipping runtime probe (browser disabled).');
  } else if (probeUrl) {
    emit('behavior', `Probing ${probeUrl} in headless Chromium (safe ${feature.label.toLowerCase()} control only)…`);
    behavior = await probeBehavior({
      url: probeUrl, feature, query, caseDir: paths.dir, evidenceDir: paths.evidenceDir,
      timeoutMs: depth === 'quick' ? 18000 : 28000,
    });
    if (behavior.ran) toolsUsed.add('playwright-chromium');
  } else if (launch && isElectronTarget) {
    emit('behavior', 'Launching Electron app for a runtime probe (explicit --launch)…');
    const appDir = target.details?.appDirectory || (target.type === 'electron' ? target.resolved : null);
    behavior = await probeBehavior({
      appDir, launch: true, feature, query, caseDir: paths.dir, evidenceDir: paths.evidenceDir, timeoutMs: 30000,
    });
    if (behavior.ran) toolsUsed.add('playwright-electron');
  } else {
    const reason = target.type === 'native'
      ? 'Native binaries are not executed, so runtime behavior was not probed. Static analysis only.'
      : launch
        ? 'Electron launch was requested, but this target is not an unpacked Electron app directory. Pass --url for a running app instead.'
        : 'No --url was supplied, so Glassbox did not run the target. Use --url <app-url> to observe runtime behavior.';
    behavior = emptyBehavior(reason, null);
    emit('behavior', 'Skipping runtime probe: no URL supplied.');
  }
  if (behavior.reason) warnings.push(...(behavior.limitations?.length ? behavior.limitations : []));
  for (const w of behavior.warnings || []) warnings.push(w);
  if (behavior.ran) {
    emit('behavior', behavior.observations?.length ? behavior.observations.map((o) => o.detail).join(' ') : 'Runtime probe finished.');
  }

  // Select evidence: reserve the strongest runtime items, then fill by score.
  const maxEvidence = depth === 'deep' ? 28 : 24;
  const allRaw = [...staticResult.evidence, ...(behavior.evidence || [])].map((e, i) => ({ ...e, meta: e.meta || {}, _order: i }));
  const sortedAll = [...allRaw].sort((a, b) => (b.score || 0) - (a.score || 0) || a._order - b._order);
  const required = [];
  const reserve = (pred, max = 1) => {
    let taken = 0;
    for (const e of sortedAll) {
      if (taken >= max || required.length >= maxEvidence) break;
      if (required.includes(e)) continue;
      if (pred(e)) { required.push(e); taken++; }
    }
  };
  reserve((e) => e.kind === 'screenshot', 2);
  reserve((e) => e.kind === 'dom' && e.meta?.step === 'after-submit', 1);
  reserve((e) => e.kind === 'network', 2);
  reserve((e) => e.kind === 'ipc' && e.meta?.linked, 1);
  reserve((e) => e.kind === 'api' && e.meta?.api?.role === 'call', 1);
  reserve((e) => e.kind === 'api' && e.meta?.api?.role === 'definition', 1);
  reserve((e) => e.kind === 'ipc' && e.meta?.bridge, 1);
  reserve((e) => e.meta?.subtype === 'ui', 1);
  reserve((e) => e.kind === 'symbol' && !e.meta?.imported, 1);
  const selectedRaw = [...required];
  for (const e of sortedAll) {
    if (selectedRaw.length >= maxEvidence) break;
    if (!selectedRaw.includes(e)) selectedRaw.push(e);
  }
  selectedRaw.sort((a, b) => (b.score || 0) - (a.score || 0) || a._order - b._order);
  const evidence = selectedRaw.map((e, i) => ({ id: `E${i + 1}`, ...evidenceForStorage(e) }));
  const truncatedEvidenceCount = Math.max(0, allRaw.length - evidence.length);

  const publicTarget = JSON.parse(JSON.stringify(target));
  const facts = staticResult.facts || {};
  const scanInfo = staticResult.scan || {};
  const scanLimitations = [...(staticResult.limitations || [])];
  if (truncatedEvidenceCount > 0) scanLimitations.push(`Evidence was capped at ${evidence.length} items; ${truncatedEvidenceCount} lower-ranked items are not included in the report.`);

  // Plain-English analysis and recreation guide.
  emit('report', 'Writing the plain-English report and recreation guide…');
  const analysis = buildAnalysis({
    target: publicTarget, feature: featurePublic, evidence, behavior, facts,
    scanLimitations, warnings, staticFileCount: staticFiles.length, depth, toolsUsed: [...toolsUsed],
  });

  const behaviorPub = behaviorPublic(behavior);
  const createdAt = startedAt.toISOString();
  const reportPaths = {
    json: paths.json, markdown: paths.markdown, html: paths.html, recreation: paths.recreation,
  };
  const caseObj = {
    id: caseId,
    createdAt,
    durationMs: Date.now() - startedMs,
    question: cleanQuestion,
    feature: featurePublic,
    target: publicTarget,
    summary: analysis.summary,
    flow: analysis.flow,
    evidence,
    behavior: behaviorPub,
    capabilities: {
      static: {
        depth, filesAvailable: staticFiles.length, filesScanned: scanInfo.filesScanned ?? 0,
        filesWithMatches: scanInfo.filesWithMatches ?? 0, bytesScanned: scanInfo.bytesScanned ?? scanInfo.bytesScanned ?? 0,
        isElectron: Boolean(facts.isElectron), frameworks: facts.frameworks || [], hasBackend: Boolean(facts.hasBackend),
        matchedFiles: (facts.matchedFiles || []).slice(0, 40), matchedKeywords: facts.keywordsHit || [],
        nativeFormat, nativeFacts: target.type === 'native' ? facts : undefined,
        limits: staticResult.limitations || [],
      },
      behavior: {
        ran: behaviorPub.ran, engine: 'playwright', launchMode: behaviorPub.launchMode, reason: behaviorPub.reason,
        controlsFound: (behaviorPub.controls || []).filter((c) => !c.role).length,
        requestsObserved: behaviorPub.network?.length || 0, screenshots: behaviorPub.screenshots?.length || 0,
        httpStatus: behaviorPub.httpStatus,
      },
      nativeTools,
      warnings: analysis.warnings,
    },
    confidence: analysis.confidence,
    limitations: analysis.limitations,
    recreation: analysis.recreation,
    toolsUsed: [...toolsUsed],
    warnings: analysis.warnings,
    caseDir: paths.dir,
    reportPaths,
    glassboxVersion: VERSION,
  };

  const recreationMd = renderRecreationMarkdown(caseObj);
  const reportMd = renderMarkdown(caseObj);
  const reportHtml = renderHtml(caseObj);
  const markdown = [reportMd, '', '---', '', '## Full recreation guide', '', recreationMd].join('\n');
  // report.md includes the recreation guide inline so a single file is self-contained; report.html links to recreation.md.
  await fsp.writeFile(paths.recreation, recreationMd, 'utf8');
  await fsp.writeFile(paths.markdown, markdown, 'utf8');
  await fsp.writeFile(paths.html, reportHtml, 'utf8');
  caseObj.durationMs = Date.now() - startedMs;
  await writeCaseFiles(caseObj, { dataDir: dataDirAbs });
  try {
    await addToIndex(caseObj, { dataDir: dataDirAbs });
  } catch (err) {
    warnings.push(`Case saved, but the history index could not be updated: ${err.message}`);
    caseObj.warnings = [...new Set([...(caseObj.warnings || []), warnings[warnings.length - 1]])];
    await writeCaseFiles(caseObj, { dataDir: dataDirAbs });
  }
  emit('done', `Saved case ${caseId} to ${paths.dir}`);
  return caseObj;
}
