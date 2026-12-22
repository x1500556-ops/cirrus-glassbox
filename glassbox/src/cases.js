import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  timestampSlug, slugify, shortHash, atomicWriteFileSync, atomicWriteFile, readJsonSafe,
} from './util.js';

export function getDataDir(override) {
  const chosen = override || process.env.GLASSBOX_HOME || path.join(os.homedir(), '.glassbox');
  return path.resolve(String(chosen));
}

export function getCasesDir(dataDir) {
  return path.join(getDataDir(dataDir), 'cases');
}

export function getCasePaths(id, options = {}) {
  const dataDir = getDataDir(options.dataDir);
  const clean = String(id || '');
  if (!/^[A-Za-z0-9._-]+$/.test(clean) || clean === '.' || clean === '..' || clean.includes('..')) {
    throw new Error(`Invalid case id: ${id}`);
  }
  const dir = path.join(dataDir, 'cases', clean);
  return {
    dir,
    json: path.join(dir, 'case.json'),
    markdown: path.join(dir, 'report.md'),
    html: path.join(dir, 'report.html'),
    recreation: path.join(dir, 'recreation.md'),
    evidenceDir: path.join(dir, 'evidence'),
  };
}

/** Create a unique, filesystem-safe case id and its directory. */
export function createCaseId(feature, question, options = {}) {
  const dataDir = getDataDir(options.dataDir);
  const casesDir = path.join(dataDir, 'cases');
  fs.mkdirSync(casesDir, { recursive: true });
  const stamp = timestampSlug(new Date());
  const qSlug = slugify(question, 34);
  const keySlug = slugify(feature?.key || 'feature', 18);
  for (let attempt = 0; attempt < 20; attempt++) {
    const suffix = shortHash(`${question}|${Date.now()}|${Math.random()}|${attempt}`, attempt > 8 ? 8 : 4);
    const id = `${stamp}-${keySlug}-${qSlug}-${suffix}`;
    const dir = path.join(casesDir, id);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(path.join(dir, 'evidence'), { recursive: true });
      return id;
    }
  }
  throw new Error('Could not create a unique case id.');
}

export function summaryOf(c) {
  return {
    id: c.id,
    createdAt: c.createdAt,
    question: c.question,
    feature: c.feature?.key || 'feature',
    featureLabel: c.feature?.label || c.feature?.key || 'feature',
    targetName: c.target?.name || c.target?.input || 'unknown',
    targetType: c.target?.type || 'unknown',
    confidence: c.confidence?.level || 'low',
    summary: c.summary || '',
    evidenceCount: c.evidence?.length || 0,
    caseDir: c.caseDir,
  };
}

function readIndexRaw(dataDir) {
  const file = path.join(getDataDir(dataDir), 'cases', 'index.json');
  const raw = readJsonSafe(file, null);
  return Array.isArray(raw) ? raw : null;
}

function validSummary(s) {
  return s && typeof s === 'object' && typeof s.id === 'string' && /^[A-Za-z0-9._-]+$/.test(s.id) && typeof s.summary === 'string';
}

function summarizeFromDisk(id, dataDir) {
  const paths = getCasePaths(id, { dataDir });
  const c = readJsonSafe(paths.json, null);
  if (!c || c.id !== id) return null;
  const summary = summaryOf(c);
  summary.caseDir = paths.dir;
  return summary;
}

/** Read summaries newest-first. Rebuilds missing/corrupt entries from case.json files. */
export function readIndex(options = {}) {
  const dataDir = getDataDir(options.dataDir);
  const casesDir = path.join(dataDir, 'cases');
  const raw = readIndexRaw(dataDir);
  const byId = new Map();
  if (raw) {
    for (const item of raw) {
      if (!validSummary(item)) continue;
      let caseDir = path.join(casesDir, item.id);
      if (!fs.existsSync(path.join(caseDir, 'case.json'))) continue;
      const summary = summarizeFromDisk(item.id, dataDir);
      if (summary) byId.set(summary.id, summary);
    }
  }
  // Pick up cases that are on disk but absent from the index (or when index was corrupt).
  try {
    for (const entry of fs.readdirSync(casesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || byId.has(entry.name)) continue;
      const summary = summarizeFromDisk(entry.name, dataDir);
      if (summary) byId.set(summary.id, summary);
    }
  } catch { /* no cases yet */ }
  const items = [...byId.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id));
  const indexFile = path.join(casesDir, 'index.json');
  if (items.length > 0 || raw) {
    try { atomicWriteFileSync(indexFile, JSON.stringify(items, null, 2)); } catch { /* index repair is best-effort */ }
  }
  return items;
}

export function listCases(options = {}) {
  const limit = Math.max(1, Math.min(500, Number(options.limit) || 20));
  const targetFilter = options.target ? String(options.target).toLowerCase() : null;
  const featureFilter = options.feature ? String(options.feature).toLowerCase() : null;
  let items = readIndex({ dataDir: options.dataDir });
  if (targetFilter) items = items.filter((s) => `${s.targetName} ${s.targetType}`.toLowerCase().includes(targetFilter));
  if (featureFilter) items = items.filter((s) => `${s.feature} ${s.featureLabel || ''}`.toLowerCase().includes(featureFilter));
  return items.slice(0, limit);
}

export function resolveCaseId(id, options = {}) {
  const wanted = String(id || '').trim();
  if (!wanted) throw new Error('A case id is required.');
  const paths = getCasePaths(wanted, options);
  if (fs.existsSync(paths.dir)) return wanted;
  // Allow a unique id prefix for convenience.
  let dirs = [];
  try {
    dirs = fs.readdirSync(path.join(getDataDir(options.dataDir), 'cases'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith(wanted))
      .map((e) => e.name);
  } catch { /* no cases dir */ }
  if (dirs.length === 1) return dirs[0];
  if (dirs.length > 1) throw new Error(`Case id "${wanted}" is ambiguous: ${dirs.slice(0, 5).join(', ')}. Use more characters.`);
  throw new Error(`Case not found: ${wanted}. Run "glassbox cases list" to see saved cases.`);
}

export function getCase(id, options = {}) {
  const resolved = resolveCaseId(id, options);
  const paths = getCasePaths(resolved, options);
  const c = readJsonSafe(paths.json, null);
  if (!c || typeof c !== 'object' || !c.id) throw new Error(`Case file is missing or corrupt: ${paths.json}`);
  return c;
}

export async function addToIndex(caseObj, options = {}) {
  const dataDir = getDataDir(options.dataDir);
  const casesDir = path.join(dataDir, 'cases');
  const indexFile = path.join(casesDir, 'index.json');
  const existing = readIndexRaw(dataDir) || [];
  const summary = summaryOf(caseObj);
  const next = [summary, ...existing.filter((s) => s && s.id && s.id !== caseObj.id)].filter(validSummary);
  await atomicWriteFile(indexFile, JSON.stringify(next, null, 2));
}

export async function writeCaseFiles(caseObj, options = {}) {
  const paths = getCasePaths(caseObj.id, options);
  await fsp.mkdir(paths.evidenceDir, { recursive: true });
  await atomicWriteFile(paths.json, JSON.stringify(caseObj, null, 2));
  return paths;
}

export function getCaseCount(options = {}) {
  try {
    return fs.readdirSync(path.join(getDataDir(options.dataDir), 'cases'), { withFileTypes: true }).filter((e) => e.isDirectory()).length;
  } catch {
    return 0;
  }
}

export function getCaseFile(id, filename, options = {}) {
  const resolved = resolveCaseId(id, options);
  const paths = getCasePaths(resolved, options);
  const map = { markdown: paths.markdown, html: paths.html, recreation: paths.recreation, json: paths.json };
  const file = map[filename] || paths.markdown;
  return { path: file, exists: fs.existsSync(file) };
}
