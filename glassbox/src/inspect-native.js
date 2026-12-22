import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  keywordPattern, keywordWeight, runCommand, truncate, formatBytes, compactWhitespace,
} from './util.js';

const SCAN_CAPS = {
  quick: 24 * 1024 * 1024,
  standard: 64 * 1024 * 1024,
  deep: 160 * 1024 * 1024,
};
const MAX_STRINGS = { quick: 8000, standard: 24000, deep: 60000 };
const MIN_STRING = 5;

function isPrintable(b) {
  return (b >= 32 && b <= 126) || b === 9;
}

function scanBufferStrings(buf, baseOffset, keywordTest, sink, limits, format) {
  // ASCII strings.
  let runStart = -1;
  const n = buf.length;
  for (let i = 0; i <= n; i++) {
    const printable = i < n && isPrintable(buf[i]);
    if (printable) {
      if (runStart === -1) runStart = i;
    } else if (runStart !== -1) {
      if (i - runStart >= MIN_STRING) {
        limits.totalFound++;
        if (limits.kept < limits.maxKept) {
          const value = buf.toString('latin1', runStart, i);
          if (keywordTest(value)) {
            sink.push({ value, offset: baseOffset + runStart, encoding: 'ascii' });
            limits.kept++;
          }
        }
      }
      runStart = -1;
    }
  }
  // UTF-16LE strings (common in Windows PE and some macOS metadata).
  if (format === 'PE' || format === 'Mach-O' || format === 'ELF') {
    let start = -1;
    let chars = 0;
    for (let i = 0; i + 1 < n; i += 2) {
      const lo = buf[i];
      const hi = buf[i + 1];
      if (hi === 0 && isPrintable(lo)) {
        if (start === -1) { start = i; chars = 0; }
        chars++;
      } else {
        if (start !== -1 && chars >= MIN_STRING) {
          limits.totalFound++;
          if (limits.kept < limits.maxKept) {
            const value = buf.toString('utf16le', start, i - (i - start) % 2);
            if (keywordTest(value)) {
              sink.push({ value, offset: baseOffset + start, encoding: 'utf16le' });
              limits.kept++;
            }
          }
        }
        start = -1;
        chars = 0;
        // Re-align: UTF-16 runs can start at odd offsets; step back one byte and test parity.
        if (hi !== 0 && lo === 0) i--;
      }
    }
    if (start !== -1 && chars >= MIN_STRING) {
      limits.totalFound++;
      if (limits.kept < limits.maxKept) {
        const end = n - ((n - start) % 2);
        const value = buf.toString('utf16le', start, end);
        if (keywordTest(value)) {
          sink.push({ value, offset: baseOffset + start, encoding: 'utf16le' });
          limits.kept++;
        }
      }
    }
  }
}

async function scanStrings(resolved, feature, depth, format, size) {
  const cap = SCAN_CAPS[depth] || SCAN_CAPS.standard;
  const maxKept = MAX_STRINGS[depth] || MAX_STRINGS.standard;
  const keywordRes = feature.keywords.map((k) => new RegExp(keywordPattern(k), 'i'));
  const keywordTest = (s) => keywordRes.some((re) => re.test(s));
  const sink = [];
  const limits = { totalFound: 0, kept: 0, maxKept };
  const limitations = [];
  let scannedBytes = 0;

  const handle = await fsp.open(resolved, 'r');
  try {
    if (size <= cap) {
      const buf = Buffer.allocUnsafe(size);
      const { bytesRead } = await handle.read(buf, 0, size, 0);
      scanBufferStrings(buf.subarray(0, bytesRead), 0, keywordTest, sink, limits, format);
      scannedBytes = bytesRead;
    } else {
      // Scan the head and the tail so strings at the end of the file are not always lost.
      const headLen = Math.floor(cap * 0.75);
      const tailLen = cap - headLen;
      const head = Buffer.allocUnsafe(headLen);
      const h = await handle.read(head, 0, headLen, 0);
      scanBufferStrings(head.subarray(0, h.bytesRead), 0, keywordTest, sink, limits, format);
      const tail = Buffer.allocUnsafe(tailLen);
      const tailStart = Math.max(headLen, size - tailLen);
      const t = await handle.read(tail, 0, tailLen, tailStart);
      scanBufferStrings(tail.subarray(0, t.bytesRead), tailStart, keywordTest, sink, limits, format);
      scannedBytes = h.bytesRead + t.bytesRead;
      limitations.push(`String scan was bounded to ${formatBytes(scannedBytes)} of ${formatBytes(size)} (head and tail). Strings in the unscanned middle were not checked. Use --depth deep or run strings/objdump manually for the full binary.`);
    }
  } finally {
    await handle.close();
  }
  if (limits.kept >= maxKept) {
    limitations.push(`String matches were capped at ${maxKept}; some lower-priority matches were skipped.`);
  }
  return { strings: sink, scannedBytes, totalFound: limits.totalFound, limitations, cap };
}

function parseNmOutput(stdout, defined) {
  const out = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^\s*(?:([0-9a-fA-F]{4,})\s+)?([A-Za-z?])\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const type = m[2];
    const name = m[3].trim();
    if (!name) continue;
    const isUndefined = type === 'U' || type === 'w' || type === 'v';
    if (defined && isUndefined) continue;
    if (!defined && !isUndefined) continue;
    out.push({ address: m[1] || null, type, name });
  }
  return out;
}

function looksLikeNoiseSymbol(name) {
  return /^(_GLOBAL_OFFSET_TABLE_|__|_ITM_|\.|GCC:|clang|rust_begin_unwind)/.test(name) || /@GLIBC/.test(name) && name.length > 80;
}

const DISASM_MAX_LINES = 38;

async function disassembleSymbol(resolved, rawName, tools) {
  let res;
  if (tools.objdump) {
    res = await runCommand(tools.objdump, ['-d', '--demangle', `--disassemble=${rawName}`, resolved], { timeout: 20000, maxBuffer: 5 * 1024 * 1024 });
    if (!res.ok && tools.otool) {
      const alt = await runCommand(tools.otool, ['-tV', resolved], { timeout: 20000, maxBuffer: 5 * 1024 * 1024 });
      res = alt.ok ? filterOtool(alt.stdout, rawName) : res;
    }
  } else if (tools.otool) {
    res = await runCommand(tools.otool, ['-tV', resolved], { timeout: 20000, maxBuffer: 5 * 1024 * 1024 });
    res = res.ok ? filterOtool(res.stdout, rawName) : res;
  } else {
    return { ok: false, error: 'No objdump or otool is available for disassembly.' };
  }
  if (!res.ok) return { ok: false, error: res.error || 'disassembler failed' };
  const lines = res.stdout.split(/\r?\n/);
  let start = lines.findIndex((l) => l.includes('<') && l.includes(rawName) && l.includes('>'));
  if (start === -1) start = lines.findIndex((l) => /^\s*[0-9a-f]+:/.test(l));
  if (start === -1) return { ok: false, error: 'symbol was not found in disassembly output' };
  const picked = [];
  for (let i = start; i < lines.length && picked.length < DISASM_MAX_LINES; i++) {
    const line = lines[i];
    if (i > start && /^[0-9a-fA-F]+\s+<[^>]+>:\s*$/.test(line) && picked.length > 3) break;
    if (line.trim()) picked.push(line.replace(/\t/g, '  '));
  }
  return { ok: true, text: picked.join('\n'), truncated: picked.length >= DISASM_MAX_LINES, command: tools.objdump ? 'objdump -d --demangle --disassemble' : 'otool -tV' };
}

function filterOtool(stdout, rawName) {
  const lines = stdout.split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes(`_${rawName}:`) || l.includes(`${rawName}:`));
  if (start === -1) return { ok: false, stdout: '', stderr: '', error: 'symbol not found in otool output' };
  return { ok: true, stdout: lines.slice(start, start + 200).join('\n'), stderr: '', error: null };
}

function fileOffset(offset) {
  return `0x${Number(offset).toString(16)}`;
}

function explainString(value, feature) {
  const v = value.trim();
  if (/^https?:\/\/|^\/api\/|^\/v\d+\/|^\/[a-z0-9_-]+\/[a-z0-9_:?=&/.-]+$|\/api\//i.test(v)) {
    return `The binary contains the literal "${truncate(v, 110)}". A URL or route-like string often marks a network request or endpoint used by the feature.`;
  }
  if (/\b(SELECT|INSERT|UPDATE|DELETE|CREATE TABLE)\b/i.test(v)) {
    return `The binary embeds an SQL statement ("${truncate(v, 110)}"). That suggests the ${feature.label.toLowerCase()} logic reads or writes a database nearby.`;
  }
  if (/%[-+ #0-9.]*[sdifux]|%\{/.test(v)) {
    return `This looks like a format string for logs, prompts, or errors. It is often passed to a logging or UI function close to the code that implements the feature.`;
  }
  if (/\b(error|failed|invalid|denied|not found|cannot|unable|timeout|unauthori[sz]ed|forbidden)\b/i.test(v)) {
    return `This is an error or failure message related to "${feature.label.toLowerCase()}". Error strings are useful anchors: they usually sit next to the validation or failure branch of the feature.`;
  }
  if (/^[A-Z][A-Za-z0-9 ,.'!?&()\/-]{3,80}$/.test(v) && /\s/.test(v)) {
    return `This literal reads like user-facing text or a label. It probably appears in the interface, a dialog, a menu, or a help message for the feature.`;
  }
  return `The binary contains the literal "${truncate(v, 110)}", which matches the "${feature.label.toLowerCase()}" keywords. Strings like this are often keys, log messages, config values, or labels used by the surrounding code.`;
}

function scoreString(entry, feature) {
  const v = entry.value;
  const terms = feature.keywords.filter((k) => new RegExp(keywordPattern(k), 'i').test(v));
  let score = 5.5 + (terms.some((t) => (feature.primary || []).includes(t)) ? 3.2 : 1.8);
  let extra = '';
  if (/^https?:\/\/|^\/api\/|^\/v\d+\/|^\/search/i.test(v) || /\/api\//i.test(v)) { score += 2.4; extra = 'URL/route'; }
  if (/\b(SELECT|INSERT|UPDATE|DELETE)\b/i.test(v)) { score += 2.2; extra = 'SQL'; }
  if (/\b(error|failed|invalid|denied|cannot|unable|timeout)\b/i.test(v)) { score += 1.4; extra = 'error'; }
  if (/%[-+ #0-9.]*[sdifux]/.test(v)) { score += 1.0; extra = 'format'; }
  if (v.length >= 8 && v.length <= 120 && /\s/.test(v) && /^[A-Za-z]/.test(v)) score += 0.8;
  // Debug/build paths and compiler noise are usually weak clues.
  if (/(\/usr\/|\/build\/|CMakeFiles|\.(c|cc|cpp|h|hpp|o|rs|go)$|GCC:|clang version|llvm-project)/.test(v)) score -= 5.5;
  if (v.length > 220) score -= 3;
  if (v.length < 7) score -= 1.2;
  return { score: Math.round(score * 100) / 100, terms, extra };
}

/**
 * Inspect a native executable statically. The binary is never executed.
 */
export async function inspectNative({ resolved, target, feature, depth = 'standard', toolPaths = {} }) {
  const format = target?.details?.format || 'native';
  const size = target?.details?.size || 0;
  const evidence = [];
  const limitations = [];
  const warnings = [];
  const toolsUsed = [];
  const tools = { ...toolPaths };

  const { strings, scannedBytes, totalFound, limitations: scanLimits } = await scanStrings(resolved, feature, depth, format, size);
  limitations.push(...scanLimits);

  // Feature-matched strings, deduped and ranked.
  const byValue = new Map();
  for (const s of strings) {
    const clean = s.value.replace(/[\u0000-\u001f]+/g, ' ').trim();
    if (!clean || clean.length < MIN_STRING) continue;
    const key = clean.toLowerCase();
    const scored = scoreString({ ...s, value: clean }, feature);
    const existing = byValue.get(key);
    if (!existing || scored.score > existing.scored.score) byValue.set(key, { ...s, value: clean, scored });
  }
  const rankedStrings = [...byValue.values()].sort((a, b) => b.scored.score - a.scored.score || a.offset - b.offset);
  const maxStringEvidence = depth === 'deep' ? 26 : 16;
  for (const s of rankedStrings.slice(0, maxStringEvidence)) {
    const v = compactWhitespace(s.value);
    const uiLike = /^[A-Z][A-Za-z0-9 ,.'!?&()\/-]{3,80}$/.test(v) && /\s/.test(v);
    evidence.push({
      kind: 'string',
      title: `String${uiLike ? ' (user-facing?)' : ''}: "${truncate(v, 64)}"`,
      source: path.basename(resolved), location: `offset ${fileOffset(s.offset)}${s.encoding === 'utf16le' ? ' (UTF-16LE)' : ''}`,
      snippet: `"${truncate(v, 220)}"`,
      explanation: explainString(v, feature),
      score: s.scored.score,
      meta: { subtype: 'string', offset: s.offset, encoding: s.encoding, terms: s.scored.terms, extra: s.scored.extra, byteLength: s.value.length, native: true },
    });
  }
  if (rankedStrings.length > maxStringEvidence) {
    limitations.push(`${rankedStrings.length} strings matched the feature keywords; the ${maxStringEvidence} strongest are shown.`);
  }

  // `file` description.
  if (tools.file) {
    const fileRes = await runCommand(tools.file, ['-b', resolved], { timeout: 5000 });
    if (fileRes.ok && fileRes.stdout.trim()) {
      const desc = fileRes.stdout.trim().split('\n')[0].slice(0, 240);
      toolsUsed.push('file');
      evidence.push({
        kind: 'metadata', title: `Binary format: ${format}`, source: path.basename(resolved), location: 'file header',
        snippet: desc, explanation: `The executable is a ${desc}. Glassbox read it as data and did not run it. Format and architecture help choose the right analysis tools.`,
        score: 4.2, meta: { subtype: 'format', format, description: desc },
      });
      target.details.fileDescription = desc;
    }
  }

  // Symbols via nm. Prefer full symbol tables, then dynamic tables.
  const nmCmds = [];
  if (process.platform === 'darwin') {
    nmCmds.push({ defined: ['-gU', '-C'], undefined: ['-u', '-C'], rawDefined: ['-gU'] });
  } else {
    nmCmds.push({ defined: ['-C', '--defined-only'], undefined: ['-D', '-u', '-C'], rawDefined: ['--defined-only'] });
    nmCmds.push({ defined: ['-D', '--defined-only', '-C'], undefined: ['-D', '-u', '-C'], rawDefined: ['-D', '--defined-only'] });
  }
  let definedSymbols = [];
  let importedSymbols = [];
  let rawDefinedByAddress = new Map();
  if (tools.nm) {
    for (const set of nmCmds) {
      const [def, raw] = await Promise.all([
        runCommand(tools.nm, [...set.defined, resolved], { timeout: 15000, maxBuffer: 24 * 1024 * 1024 }),
        runCommand(tools.nm, [...set.rawDefined, resolved], { timeout: 15000, maxBuffer: 24 * 1024 * 1024 }),
      ]);
      if (def.ok) {
        definedSymbols = parseNmOutput(def.stdout, true);
        if (definedSymbols.length > 0) {
          rawDefinedByAddress = new Map(parseNmOutput(raw.ok ? raw.stdout : '', true).map((s) => [s.address, s.name]));
          toolsUsed.push(`nm ${set.defined.join(' ')}`);
          break;
        }
      }
    }
    for (const set of nmCmds) {
      const res = await runCommand(tools.nm, [...set.undefined, resolved], { timeout: 15000, maxBuffer: 24 * 1024 * 1024 });
      if (res.ok) {
        importedSymbols = parseNmOutput(res.stdout, false);
        if (importedSymbols.length > 0) {
          toolsUsed.push(`nm ${set.undefined.join(' ')}`);
          break;
        }
      }
    }
    if (definedSymbols.length === 0) limitations.push('No defined symbols were available from nm. The binary may be stripped, or nm could not read its symbol table.');
    if (definedSymbols.length > 150000) {
      definedSymbols = definedSymbols.slice(0, 150000);
      limitations.push('The symbol table is very large; only the first 150,000 symbols were inspected.');
    }
  } else {
    limitations.push('The nm tool was not found, so Glassbox could not inspect the symbol table.');
  }

  const symbolRes = feature.keywords.map((k) => new RegExp(keywordPattern(k), 'i'));
  const matchesFeature = (name) => symbolRes.some((re) => re.test(name));
  const definedMatches = definedSymbols
    .filter((s) => matchesFeature(s.name) && !looksLikeNoiseSymbol(s.name))
    .map((s) => ({ ...s, raw: rawDefinedByAddress.get(s.address) || s.name, terms: feature.keywords.filter((k) => new RegExp(keywordPattern(k), 'i').test(s.name)) }))
    .sort((a, b) => (b.terms.some((t) => (feature.primary || []).includes(t)) ? 2 : 0) - (a.terms.some((t) => (feature.primary || []).includes(t)) ? 2 : 0) || a.name.length - b.name.length);
  const importedMatches = importedSymbols
    .filter((s) => matchesFeature(s.name) && !looksLikeNoiseSymbol(s.name))
    .map((s) => ({ ...s, terms: feature.keywords.filter((k) => new RegExp(keywordPattern(k), 'i').test(s.name)) }));

  const maxSymbols = depth === 'deep' ? 14 : 8;
  for (const sym of definedMatches.slice(0, maxSymbols)) {
    const primary = sym.terms.some((t) => (feature.primary || []).includes(t));
    evidence.push({
      kind: 'symbol', title: `Defined symbol "${truncate(sym.name, 80)}"`,
      source: path.basename(resolved), location: sym.address ? `symbol at ${fileOffset(parseInt(sym.address, 16))}` : 'symbol table',
      snippet: `${sym.address ? sym.address.padStart(16, '0') + ' ' : ''}${sym.type} ${sym.name}`,
      explanation: `The binary defines a function or data symbol named "${truncate(sym.name, 100)}". A matching symbol is a direct code anchor: the ${feature.label.toLowerCase()} behavior is likely implemented in or around this function.`,
      score: 16 + (primary ? 3 : 1.5) + sym.terms.length * 0.4,
      meta: { subtype: 'symbol', symbol: sym.name, rawSymbol: sym.raw, address: sym.address, symbolType: sym.type, terms: sym.terms, native: true },
    });
  }
  for (const sym of importedMatches.slice(0, 6)) {
    evidence.push({
      kind: 'symbol', title: `Imports symbol "${truncate(sym.name, 80)}"`,
      source: path.basename(resolved), location: 'imported symbol',
      snippet: `U ${sym.name}`,
      explanation: `The binary imports "${truncate(sym.name, 90)}" from a shared library. The feature likely delegates part of its work to this external function.`,
      score: 11.5 + sym.terms.length * 0.4,
      meta: { subtype: 'symbol', symbol: sym.name, imported: true, terms: sym.terms, native: true },
    });
  }
  if (definedMatches.length === 0 && importedMatches.length === 0) {
    limitations.push('No symbols matched the feature keywords. Symbol names may be stripped or use different naming.');
  }

  // Disassemble the best few defined matches when possible.
  const disasmCandidates = definedMatches.slice(0, depth === 'deep' ? 4 : 2);
  let disassembled = 0;
  for (const sym of disasmCandidates) {
    if (!sym.raw) continue;
    const d = await disassembleSymbol(resolved, sym.raw, tools);
    if (d.ok) {
      disassembled++;
      if (!toolsUsed.includes(d.command)) toolsUsed.push(d.command);
      evidence.push({
        kind: 'disassembly', title: `Disassembly of "${truncate(sym.name, 70)}"`,
        source: path.basename(resolved), location: `symbol ${sym.address ? fileOffset(parseInt(sym.address, 16)) : sym.name} (first ${DISASM_MAX_LINES} lines)`,
        snippet: d.text + (d.truncated ? '\n… more instructions omitted …' : ''),
        explanation: `These machine instructions belong to "${truncate(sym.name, 90)}". They are a starting point, not a full explanation: look for calls to other functions, string references, loops, and comparisons to understand the algorithm. The binary was not executed.`,
        score: 13.5 + disassembled * 0.3,
        meta: { subtype: 'disassembly', symbol: sym.name, rawSymbol: sym.raw, address: sym.address, native: true, truncated: d.truncated },
      });
    } else {
      limitations.push(`Could not disassemble "${sym.name}": ${d.error}`);
    }
  }
  if (definedMatches.length > 0 && !tools.objdump && !tools.otool) {
    limitations.push('Neither objdump nor otool is available, so symbol-level disassembly was skipped.');
  }

  // If there are no keyword strings or symbols at all, give the user a concrete next step.
  if (evidence.filter((e) => e.kind !== 'metadata').length === 0) {
    limitations.push(`No feature strings or symbols for "${feature.label}" were found in the inspected portion of the binary. Try a different keyword, a deeper scan, or a debug build with symbols.`);
  }
  if (!['ELF', 'Mach-O', 'PE'].includes(format)) {
    limitations.push(`Native analysis for ${format} is limited to string scanning and basic tools.`);
  }

  evidence.sort((a, b) => b.score - a.score);
  return {
    evidence,
    facts: {
      format, arch: target.details.arch, bits: target.details.bits, size,
      scannedBytes, stringsFound: totalFound, stringsMatched: rankedStrings.length,
      stringsAnalyzed: Math.min(rankedStrings.length, maxStringEvidence),
      definedSymbols: definedSymbols.length, importedSymbols: importedSymbols.length,
      matchedDefinedSymbols: definedMatches.length, matchedImportedSymbols: importedMatches.length,
      disassembledSymbols: disassembled, toolsUsed, nativeStaticOnly: true,
    },
    toolsUsed,
    limitations,
    warnings,
  };
}

export async function resolveNativeTools(commandExistsFn) {
  const out = {};
  for (const name of ['file', 'nm', 'objdump', 'otool', 'readelf']) {
    const p = await commandExistsFn(name);
    if (p) out[name] = p;
  }
  return out;
}
