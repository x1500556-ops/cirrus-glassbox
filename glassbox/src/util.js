import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

export const VERSION = '0.1.0';

export function toPosix(p) {
  return String(p).split(path.sep).join('/');
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function truncate(value, max = 200) {
  const s = String(value ?? '');
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function timestampSlug(date = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

export function shortHash(value, len = 4) {
  return crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, len);
}

export function slugify(value, max = 40) {
  const s = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return s || 'case';
}

export function isBinaryBuffer(buf) {
  if (!buf || buf.length === 0) return false;
  const len = Math.min(buf.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < len; i++) {
    const b = buf[i];
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 32 && b !== 27)) suspicious++;
  }
  return suspicious / len > 0.1;
}

/**
 * Build a case-insensitive regex source for a feature keyword.
 * Short words need a real word boundary; longer words may match camelCase or suffix
 * forms such as "searching" or "searchFiles", but not a word like "research".
 */
const ACTION_PREFIXES = '(?:(?:handle|on|perform|run|do|submit|trigger|start|init|get|set|fetch|load|save|update|delete|render|show|toggle|apply|clear|reset|open|process|execute|dispatch|create|edit|view|select|check|validate)[A-Za-z]?)?';

export function keywordPattern(term) {
  const e = escapeRegExp(term);
  if (term.length <= 4) return `(?<![A-Za-z0-9])${e}(?:s|es)?(?![A-Za-z0-9])`;
  // Longer terms may appear after a common action prefix (handleSearch, onUpload, getSettings),
  // or at the start of a camelCase word (searchFiles, searching). A word like "research" still fails.
  return `(?<![A-Za-z])${ACTION_PREFIXES}${e}`;
}

export function keywordRegex(term, flags = 'i') {
  return new RegExp(keywordPattern(term), flags);
}

export function keywordWeight(term, feature) {
  const primary = new Set((feature.primary || []).map((k) => k.toLowerCase()));
  const t = term.toLowerCase();
  if (primary.has(t)) return 3;
  if (feature.source === 'fallback') return 2.4;
  return 1.6;
}

/** Extract readable identifier-ish names from around a match. */
export function findEnclosingSymbol(lines, lineIndex) {
  const patterns = [
    /(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/,
    /(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
    /(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b/,
    /^\s*(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/,
    /\b(?:class|interface|enum)\s+([A-Za-z_$][\w$]*)/,
    /\b([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  ];
  const skip = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'else', 'do', 'try', 'with', 'constructor']);
  const stop = Math.max(0, lineIndex - 80);
  for (let i = lineIndex; i >= stop; i--) {
    const line = lines[i];
    if (!line || line.length > 400) continue;
    for (const re of patterns) {
      const m = line.match(re);
      if (m && m[1] && !skip.has(m[1])) return m[1];
    }
  }
  // One-line minified bundle: look backwards in nearby text for a named declaration.
  const windowStart = Math.max(0, lineIndex - 3);
  for (let i = lineIndex; i >= windowStart; i--) {
    const chunk = lines[i] || '';
    const idx = chunk.length > 1 ? Math.min(chunk.length, 6000) : chunk.length;
    const before = chunk.slice(0, idx);
    const defs = [...before.matchAll(/function\s+([A-Za-z_$][\w$]{2,})\s*\(/g)];
    if (defs.length) return defs[defs.length - 1][1];
  }
  return null;
}

export function readTextSnippet(text, index, { back = 180, forward = 260, maxLen = 460 } = {}) {
  const start = Math.max(0, index - back);
  const end = Math.min(text.length, index + forward);
  let snippet = text.slice(start, end);
  if (snippet.length > maxLen) snippet = snippet.slice(0, maxLen);
  return {
    snippet: snippet.replace(/[ \t]+/g, ' ').trim(),
    truncatedStart: start > 0,
    truncatedEnd: end < text.length,
  };
}

export function lineColAt(text, index) {
  let line = 1;
  let last = -1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      last = i;
    }
  }
  return { line, col: index - last };
}

export function lineOfIndex(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function compactWhitespace(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function runCommand(cmd, args, { timeout = 15000, maxBuffer = 8 * 1024 * 1024, cwd } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer, cwd, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        resolve({ ok: false, stdout: stdout || '', stderr: stderr || '', code: error.code ?? null, error: error.killed ? `timed out after ${timeout}ms` : error.message });
      } else {
        resolve({ ok: true, stdout: stdout || '', stderr: stderr || '', code: 0, error: null });
      }
    });
  });
}

export async function commandExists(cmd) {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const res = await runCommand(probe, [cmd], { timeout: 3000 });
  return res.ok;
}

export function atomicWriteFileSync(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export async function atomicWriteFile(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}

export function readJsonSafe(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function isSubPath(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function extOf(filePath) {
  const m = /\.([A-Za-z0-9]+)$/.exec(filePath);
  return m ? m[1].toLowerCase() : '';
}

export function uniqueBy(items, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = keyFn(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function normalizeForMatch(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function listAvailableTools() {
  return ['file', 'strings', 'nm', 'objdump', 'readelf', 'otool', 'unzip'];
}

export { fs, fsp, path };
