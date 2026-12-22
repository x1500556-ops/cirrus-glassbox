import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as asar from '@electron/asar';
import { extOf, isBinaryBuffer, toPosix, formatBytes } from './util.js';

export const TEXT_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'html', 'htm', 'css', 'scss', 'sass', 'less',
  'vue', 'svelte', 'astro', 'json', 'json5',
]);

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', '.cache', '.next', '.nuxt', '.output', '.parcel-cache', '.turbo', '.idea', '.vscode',
  'coverage', 'bower_components', 'vendor', '.yarn', '.pnpm-store', '__pycache__', '.svelte-kit', '.vercel', '.netlify',
]);

const SKIP_FILES = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'npm-shrinkwrap.json', 'composer.lock', 'Cargo.lock', 'poetry.lock',
  'tsconfig.tsbuildinfo',
]);

export const DEPTH_PROFILES = {
  quick: { maxFiles: 140, maxDepth: 6, maxFileBytes: 384 * 1024, totalBytes: 8 * 1024 * 1024, maxAsarEntries: 5000 },
  standard: { maxFiles: 500, maxDepth: 10, maxFileBytes: 2 * 1024 * 1024, totalBytes: 40 * 1024 * 1024, maxAsarEntries: 20000 },
  deep: { maxFiles: 1600, maxDepth: 16, maxFileBytes: 8 * 1024 * 1024, totalBytes: 128 * 1024 * 1024, maxAsarEntries: 60000 },
};

export function profileFor(depth) {
  return DEPTH_PROFILES[depth] || DEPTH_PROFILES.standard;
}

function priorityOf(relPath) {
  const p = relPath.toLowerCase();
  const base = path.posix.basename(p);
  if (base === 'package.json') return 0;
  if (/(^|\/)(preload|preload\.[^/]+|preload\/[^/]+)$/.test(p) || base.startsWith('preload')) return 1;
  if (/(^|\/)(main|background|electron|index)\.[cm]?[jt]sx?$/.test(p)) return 2;
  if (/(\.test\.|\.spec\.|__tests__|(^|\/)tests?\/)/.test(p)) return 30;
  if (/(^|\/)(locales?|i18n|translations?)\//.test(p)) return 16;
  if (/\.(min\.)?[cm]?js$/.test(base) && (/(bundle|chunk|vendor|runtime|polyfill)/.test(base) || /\.[0-9a-f]{6,}\./.test(base) || base.includes('.min.'))) return 14;
  if (/(^|\/)(dist|build|out|public|static)\//.test(p)) return 8;
  if (/(^|\/)(renderer|src|app|components|pages|views|routes|lib|utils?|hooks|store|state|services?|api|server|electron)\//.test(p)) return 4;
  if (/\.(html?|css|scss|sass|less)$/.test(base)) return 9;
  if (p.endsWith('.json')) return 12;
  return 10;
}

export function isTextCandidate(relPath) {
  const base = path.posix.basename(relPath);
  if (SKIP_FILES.has(base) || base.endsWith('.d.ts') || base.endsWith('.map')) return false;
  return TEXT_EXTENSIONS.has(extOf(base));
}

function parsePkg(text) {
  try {
    const pkg = JSON.parse(text);
    return pkg && typeof pkg === 'object' ? pkg : null;
  } catch {
    return null;
  }
}

function summarizePkg(pkg) {
  if (!pkg) return null;
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.peerDependencies || {}) };
  return {
    name: pkg.name || null,
    productName: pkg.productName || null,
    version: pkg.version || null,
    description: typeof pkg.description === 'string' ? pkg.description : null,
    main: pkg.main || null,
    type: pkg.type || null,
    dependencies: Object.keys(deps).sort(),
    scripts: pkg.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts) : [],
    isElectron: Boolean(
      deps.electron || deps['electron-builder'] || deps['@electron-forge/cli'] || deps['electron-updater'] ||
      (pkg.build && (pkg.build.appId || pkg.build.electronVersion)) || pkg.main && /electron|main\.js/i.test(String(pkg.main)) && deps.electron,
    ),
  };
}

export function detectNativeFormat(header) {
  if (!header || header.length < 4) return null;
  const b = header;
  const hex = b.subarray(0, 4).toString('hex');
  if (hex === '7f454c46') {
    const machine = b.length >= 20 ? (b[5] === 2 ? b.readUInt16BE(18) : b.readUInt16LE(18)) : 0;
    const arch = { 0x3e: 'x86-64', 0xb7: 'aarch64', 0x03: 'x86', 0x28: 'arm', 0xf3: 'riscv' }[machine] || (machine ? `machine 0x${machine.toString(16)}` : 'unknown');
    return { format: 'ELF', arch, bits: b[4] === 2 ? 64 : b[4] === 1 ? 32 : null };
  }
  if (hex === 'feedface' || hex === 'cefaedfe') return { format: 'Mach-O', arch: '32-bit', bits: 32 };
  if (hex === 'feedfacf' || hex === 'cffaedfe') return { format: 'Mach-O', arch: '64-bit', bits: 64 };
  if (hex === 'cafebabe' || hex === 'bebafeca') {
    // Java class files share the 0xcafebabe magic. Fat Mach-O has a small arch count at offset 4.
    const count = b.readUInt32BE(4);
    if (count > 0 && count <= 20 && b.length >= 8) return { format: 'Mach-O', arch: 'universal', bits: null };
  }
  if (b[0] === 0x4d && b[1] === 0x5a) return { format: 'PE', arch: 'Windows executable', bits: null };
  if (hex === '0061736d') return { format: 'WebAssembly', arch: 'wasm', bits: null };
  return null;
}

async function readTextFileLimited(absPath, maxBytes, remainingBudget) {
  const stat = await fsp.stat(absPath);
  if (!stat.isFile()) return null;
  const allowance = Math.max(0, Math.min(maxBytes, remainingBudget));
  if (allowance <= 0) return { skipped: 'budget' };
  const size = stat.size;
  if (size === 0) return { size: 0, bytesRead: 0, text: '', truncated: false };
  const handle = await fsp.open(absPath, 'r');
  try {
    const readLen = Math.min(size, allowance);
    const buf = Buffer.alloc(readLen);
    const { bytesRead } = await handle.read(buf, 0, readLen, 0);
    const actual = buf.subarray(0, bytesRead);
    if (isBinaryBuffer(actual)) return { skipped: 'binary', size };
    return { size, bytesRead, text: actual.toString('utf8'), truncated: bytesRead < size };
  } finally {
    await handle.close();
  }
}

async function collectTextFilesFromDir(rootAbs, profile) {
  const candidates = [];
  let discovered = 0;
  let skippedDirs = 0;
  let hitDiscoveryCap = false;
  const discoveryCap = Math.max(profile.maxFiles * 25, 6000);
  const queue = [{ dir: rootAbs, rel: '', depth: 0 }];
  while (queue.length) {
    const { dir, rel, depth } = queue.shift();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (discovered >= discoveryCap) { hitDiscoveryCap = true; break; }
      if (entry.isSymbolicLink()) continue;
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (depth + 1 > profile.maxDepth) { skippedDirs++; continue; }
        queue.push({ dir: path.join(dir, entry.name), rel: relPath, depth: depth + 1 });
      } else if (entry.isFile()) {
        if (!isTextCandidate(relPath)) continue;
        candidates.push({ relPath: toPosix(relPath), absPath: path.join(dir, entry.name) });
        discovered++;
      }
    }
    if (hitDiscoveryCap) break;
  }
  candidates.sort((a, b) => priorityOf(a.relPath) - priorityOf(b.relPath) || a.relPath.localeCompare(b.relPath));
  return { candidates, discovered, skippedDirs, hitDiscoveryCap };
}

async function loadDirFiles(rootAbs, profile) {
  const { candidates, discovered, skippedDirs, hitDiscoveryCap } = await collectTextFilesFromDir(rootAbs, profile);
  const files = [];
  const limitations = [];
  let totalBytes = 0;
  let candidatesSkippedByCount = 0;
  for (const cand of candidates) {
    if (files.length >= profile.maxFiles) { candidatesSkippedByCount++; continue; }
    const remainingBudget = profile.totalBytes - totalBytes;
    if (remainingBudget <= 1024) { candidatesSkippedByCount++; continue; }
    try {
      const read = await readTextFileLimited(cand.absPath, profile.maxFileBytes, remainingBudget);
      if (!read || read.skipped) continue;
      totalBytes += read.bytesRead;
      files.push({
        path: cand.relPath,
        source: 'fs',
        absPath: cand.absPath,
        ext: extOf(cand.relPath),
        size: read.size,
        bytesRead: read.bytesRead,
        text: read.text,
        truncated: read.truncated,
        minified: isLikelyMinified(read.text),
      });
      if (read.truncated) limitations.push(`Read only the first ${formatBytes(read.bytesRead)} of ${cand.relPath} (${formatBytes(read.size)}).`);
    } catch {
      // Ignore unreadable files; keep scanning.
    }
  }
  if (candidatesSkippedByCount > 0 || hitDiscoveryCap) {
    limitations.push(`Scan limit reached: inspected ${files.length} of ${candidates.length} candidate files (${discovered} discovered); ${candidatesSkippedByCount} files were not read at this depth. Use --depth deep for wider coverage.`);
  }
  return { files, discovered: candidates.length, skippedDirs, totalBytes, limitations };
}

async function loadAsarFiles(asarAbs, profile) {
  const listed = asar.listPackage(asarAbs);
  const allEntries = listed
    .map((p) => String(p).replace(/^\/+/, ''))
    .filter((p) => p && !p.endsWith('/'));
  let candidates = allEntries.filter((p) => {
    const base = path.posix.basename(p);
    if (SKIP_FILES.has(base) || base.endsWith('.d.ts') || base.endsWith('.map')) return false;
    if (p.startsWith('node_modules/')) return false;
    return isTextCandidate(p);
  });
  const truncatedListing = candidates.length > profile.maxAsarEntries || allEntries.length > profile.maxAsarEntries * 4;
  if (candidates.length > profile.maxAsarEntries) candidates = candidates.slice(0, profile.maxAsarEntries);
  candidates.sort((a, b) => priorityOf(a) - priorityOf(b) || a.localeCompare(b));
  const files = [];
  const limitations = [];
  let totalBytes = 0;
  let skippedByCount = 0;
  for (const entry of candidates) {
    if (files.length >= profile.maxFiles) { skippedByCount++; continue; }
    const remainingBudget = profile.totalBytes - totalBytes;
    if (remainingBudget <= 1024) { skippedByCount++; continue; }
    let size = 0;
    try {
      const st = asar.statFile(asarAbs, entry);
      size = Number(st.size) || 0;
    } catch {
      continue;
    }
    if (size > profile.maxFileBytes * 8) {
      limitations.push(`Skipped large archive entry ${entry} (${formatBytes(size)}).`);
      continue;
    }
    let buf;
    try {
      buf = asar.extractFile(asarAbs, entry);
    } catch {
      continue;
    }
    if (!buf || isBinaryBuffer(buf.subarray(0, Math.min(buf.length, 8192)))) continue;
    const limit = Math.min(profile.maxFileBytes, remainingBudget);
    const slice = buf.length > limit ? buf.subarray(0, limit) : buf;
    totalBytes += slice.length;
    const text = slice.toString('utf8');
    files.push({
      path: entry,
      source: 'asar',
      archivePath: entry,
      ext: extOf(entry),
      size: buf.length,
      bytesRead: slice.length,
      text,
      truncated: slice.length < buf.length,
      minified: isLikelyMinified(text),
    });
    if (slice.length < buf.length) limitations.push(`Read only the first ${formatBytes(slice.length)} of archive entry ${entry} (${formatBytes(buf.length)}).`);
  }
  if (skippedByCount > 0 || truncatedListing) {
    limitations.push(`Archive scan limit reached: inspected ${files.length} of ${candidates.length} candidate entries from ${allEntries.length} files. Use --depth deep for wider coverage.`);
  }
  return { files, discovered: candidates.length, totalEntries: allEntries.length, totalBytes, limitations };
}

export function isLikelyMinified(text) {
  if (!text) return false;
  const lines = text.split('\n');
  if (lines.length <= 2 && text.length > 5000) return true;
  let longLines = 0;
  for (const line of lines.slice(0, 200)) if (line.length > 500) longLines++;
  return longLines >= 2 && text.length / Math.max(1, lines.length) > 250;
}

async function describeDirectoryAsar(appDir, asarAbs, input, profile) {
  const meta = await loadAsarFiles(asarAbs, profile);
  const pkgText = await extractAsarText(asarAbs, 'package.json');
  const pkg = parsePkg(pkgText);
  const pkgSummary = summarizePkg(pkg);
  const isElectron = Boolean(pkgSummary?.isElectron) || meta.files.some((f) => /preload|ipcMain|ipcRenderer|contextBridge|BrowserWindow/.test(f.text));
  const target = {
    input,
    resolved: asarAbs,
    name: pkgSummary?.productName || pkgSummary?.name || path.basename(appDir),
    type: isElectron ? 'asar' : 'asar',
    details: {
      format: 'asar', container: 'asar', archivePath: asarAbs, appDirectory: appDir, package: pkgSummary,
      isElectron, fileCount: meta.files.length, discovered: meta.discovered, totalArchiveEntries: meta.totalEntries,
      totalBytes: meta.totalBytes, limitations: meta.limitations,
    },
  };
  return { target, files: meta.files, packageJson: pkg, limitations: [...meta.limitations], stats: { ...meta, isElectron, package: pkgSummary } };
}

function extractAsarText(asarAbs, entry) {
  try {
    const buf = asar.extractFile(asarAbs, entry);
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

async function detectDirectory(input, resolvedAbs, profile) {
  let appDir = resolvedAbs;
  const base = path.basename(resolvedAbs);
  // macOS .app bundle: prefer the archived payload, which is what users actually run.
  if (base.endsWith('.app')) {
    const candidateAsar = path.join(resolvedAbs, 'Contents', 'Resources', 'app.asar');
    try {
      await fsp.access(candidateAsar);
      return describeDirectoryAsar(resolvedAbs, candidateAsar, input, profile);
    } catch { /* not an asar bundle */ }
    const inner = path.join(resolvedAbs, 'Contents', 'Resources', 'app');
    try {
      const st = await fsp.stat(inner);
      if (st.isDirectory()) appDir = inner;
    } catch { /* keep the .app root */ }
  }
  const resourcesAsar = path.join(appDir, 'resources', 'app.asar');
  if (appDir === resolvedAbs) {
    try {
      const st = await fsp.stat(resourcesAsar);
      if (st.isFile()) return describeDirectoryAsar(resolvedAbs, resourcesAsar, input, profile);
    } catch { /* no packaged payload */ }
  }

  const seedFiles = (await collectTextFilesFromDir(appDir, { maxFiles: 1, maxDepth: 2, maxFileBytes: 1, totalBytes: 1, maxAsarEntries: 1 })).candidates;
  const hasPackage = seedFiles.some((c) => c.relPath === 'package.json');
  let pkg = null;
  if (hasPackage) {
    try {
      const text = await fsp.readFile(path.join(appDir, 'package.json'), 'utf8');
      pkg = parsePkg(text);
    } catch { /* ignore */ }
  }
  if (!hasPackage && seedFiles.length === 0) {
    // Maybe a directory containing resources/app.asar at another depth, e.g. unpacked Windows app.
    const candidates = [path.join(appDir, 'resources', 'app.asar'), path.join(appDir, 'app', 'resources', 'app.asar')];
    for (const c of candidates) {
      try { if ((await fsp.stat(c)).isFile()) return describeDirectoryAsar(appDir, c, input, profile); } catch { /* ignore */ }
    }
    // A bare macOS .app bundle has only a native executable in Contents/MacOS.
    if (base.endsWith('.app')) {
      for (const sub of ['Contents/MacOS', 'MacOS']) {
        try {
          const d = path.join(appDir, sub);
          const names = await fsp.readdir(d);
          const exe = names.find((n) => !n.startsWith('.'));
          if (exe) {
            const exeAbs = path.join(d, exe);
            return detectSingleFile(exeAbs, input, profile, { insideApp: true });
          }
        } catch { /* ignore */ }
      }
    }
    const loaded = await loadDirFiles(appDir, profile);
    if (loaded.files.length === 0) {
      throw new Error(`No inspectable source files were found in ${input}. Supported: JS/TS/HTML/CSS apps, Electron resources/app.asar, and native binaries.`);
    }
  }
  const loaded = await loadDirFiles(appDir, profile);
  const pkgSummary = summarizePkg(pkg);
  const ipcRe = /ipcMain\.(?:handle|on|handleOnce)|ipcRenderer\.(?:invoke|send|on)|contextBridge\.exposeInMainWorld|BrowserWindow/;
  const isElectron = Boolean(pkgSummary?.isElectron) || loaded.files.some((f) => (f.ext === 'js' || f.ext === 'cjs' || f.ext === 'mjs' || f.ext === 'ts') && ipcRe.test(f.text));
  const webRoots = [];
  for (const d of ['dist', 'build', 'public', 'out', 'src']) {
    try { if ((await fsp.stat(path.join(appDir, d))).isDirectory()) webRoots.push(d); } catch { /* ignore */ }
  }
  const target = {
    input,
    resolved: appDir,
    name: pkgSummary?.productName || pkgSummary?.name || path.basename(appDir),
    type: isElectron ? 'electron' : 'javascript',
    details: {
      format: 'directory', package: pkgSummary, isElectron, entry: pkgSummary?.main || null, webRoots,
      fileCount: loaded.files.length, discovered: loaded.discovered, totalBytes: loaded.totalBytes,
      limitations: loaded.limitations,
    },
  };
  return { target, files: loaded.files, packageJson: pkg, limitations: [...loaded.limitations], stats: { ...loaded, isElectron, package: pkgSummary, webRoots } };
}

async function detectSingleFile(absPath, input, profile) {
  const base = path.basename(absPath);
  const ext = extOf(base);
  if (ext === 'asar') {
    try {
      const exists = await fsp.stat(absPath);
      if (!exists.isFile()) throw new Error('not a file');
    } catch {
      throw new Error(`ASAR archive not found: ${input}`);
    }
    const meta = await loadAsarFiles(absPath, profile);
    const pkgText = await extractAsarText(absPath, 'package.json');
    const pkg = parsePkg(pkgText);
    const pkgSummary = summarizePkg(pkg);
    const isElectron = Boolean(pkgSummary?.isElectron) || meta.files.some((f) => /ipcMain|ipcRenderer|contextBridge|BrowserWindow|preload/.test(f.text));
    const target = {
      input, resolved: absPath, name: pkgSummary?.productName || pkgSummary?.name || base.replace(/\.asar$/i, ''), type: 'asar',
      details: {
        format: 'asar', container: 'asar', archivePath: absPath, package: pkgSummary, isElectron,
        fileCount: meta.files.length, discovered: meta.discovered, totalArchiveEntries: meta.totalEntries, totalBytes: meta.totalBytes, limitations: meta.limitations,
      },
    };
    return { target, files: meta.files, packageJson: pkg, limitations: [...meta.limitations], stats: { ...meta, isElectron, package: pkgSummary } };
  }

  let handle;
  try {
    handle = await fsp.open(absPath, 'r');
  } catch (err) {
    throw new Error(`Cannot open target ${input}: ${err.message}`);
  }
  let header;
  let size = 0;
  try {
    const st = await handle.stat();
    size = st.size;
    header = Buffer.alloc(Math.min(4096, Math.max(16, Math.min(size, 4096))));
    await handle.read(header, 0, header.length, 0);
  } finally {
    await handle.close();
  }

  if (isTextCandidate(base) || (ext === 'txt' && !isBinaryBuffer(header))) {
    const read = await readTextFileLimited(absPath, profile.maxFileBytes * 2, profile.totalBytes);
    if (!read || read.skipped) throw new Error(`Cannot read ${input} as text (${read?.skipped || 'empty'}).`);
    const pkg = base === 'package.json' ? parsePkg(read.text) : null;
    const pkgSummary = summarizePkg(pkg);
    const files = [{
      path: base, source: 'fs', absPath, ext, size: read.size, bytesRead: read.bytesRead, text: read.text,
      truncated: read.truncated, minified: isLikelyMinified(read.text),
    }];
    const limitations = [];
    if (read.truncated) limitations.push(`Read only the first ${formatBytes(read.bytesRead)} of ${base} (${formatBytes(read.size)}).`);
    const target = {
      input, resolved: absPath, name: pkgSummary?.name || base, type: 'javascript',
      details: { format: ext || 'text', package: pkgSummary, isElectron: Boolean(pkgSummary?.isElectron), fileCount: 1, discovered: 1, totalBytes: read.bytesRead, limitations },
    };
    return { target, files, packageJson: pkg, limitations, stats: { discovered: 1, totalBytes: read.bytesRead, isElectron: Boolean(pkgSummary?.isElectron), package: pkgSummary } };
  }

  const native = detectNativeFormat(header);
  if (native) {
    const target = {
      input, resolved: absPath, name: base, type: 'native',
      details: { format: native.format, arch: native.arch, bits: native.bits, size, isElectron: false, fileCount: 0, limitations: [] },
    };
    return { target, files: [], packageJson: null, limitations: [], native: { format: native.format, arch: native.arch, bits: native.bits, size }, stats: { totalBytes: 0, isElectron: false } };
  }

  const target = {
    input, resolved: absPath, name: base, type: 'unknown',
    details: { format: 'unknown', size, fileCount: 0, limitations: ['Unrecognized file type. Glassbox inspected only the file header.'] },
  };
  return { target, files: [], packageJson: null, limitations: ['Unrecognized file type. Glassbox inspected only the file header.'], stats: { totalBytes: 0, isElectron: false } };
}

/**
 * Detect what kind of target we have and load its inspectable text payload.
 * @param {string} input Path or http(s) URL.
 * @param {{depth?: string}} options
 */
export async function detectTarget(input, { depth = 'standard' } = {}) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('A target path or URL is required.');
  const profile = profileFor(depth);

  if (/^https?:\/\//i.test(raw)) {
    let url;
    try { url = new URL(raw); } catch { throw new Error(`Invalid URL: ${raw}`); }
    const target = {
      input: raw, resolved: url.href, name: url.hostname + (url.pathname !== '/' ? url.pathname : ''), type: 'web',
      details: { format: 'url', origin: url.origin, pathname: url.pathname, protocol: url.protocol, isElectron: false, fileCount: 0 },
    };
    return { target, files: [], packageJson: null, limitations: [], stats: { totalBytes: 0, isElectron: false }, isUrl: true };
  }

  if (/^file:\/\//i.test(raw)) {
    const { fileURLToPath } = await import('node:url');
    input = fileURLToPath(raw);
  }

  let resolvedAbs;
  try {
    resolvedAbs = await fsp.realpath(path.resolve(String(input)));
  } catch {
    throw new Error(`Target not found: ${input}. Pass a directory, JS bundle, Electron app/ASAR, native binary, or http(s) URL.`);
  }
  const st = await fsp.stat(resolvedAbs);
  if (st.isDirectory()) return detectDirectory(String(input), resolvedAbs, profile);
  if (st.isFile()) return detectSingleFile(resolvedAbs, String(input), profile);
  throw new Error(`Unsupported target: ${input}`);
}

export function defaultDataDirName() {
  return path.join(os.homedir(), '.glassbox');
}
