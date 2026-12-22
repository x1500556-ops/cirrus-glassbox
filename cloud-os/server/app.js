import express from 'express';
import fsp from 'node:fs/promises';
import { constants as fsConstants, createWriteStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { openDatabase, runInTransaction } from './db.js';
import { seedStarterFiles } from './seed.js';
import { CORE_APPS, OPTIONAL_APPS, COOKIE_NAME, PRODUCT_NAME, MAX_TEXT_READ_BYTES, MAX_TEXT_WRITE_BYTES, MAX_SEARCH_FILE_BYTES, MAX_PREFS_BYTES } from './constants.js';
import {
  HttpError,
  clampInt,
  contentDisposition,
  extOf,
  hashPassword,
  hashToken,
  joinVirtual,
  kindFor,
  normalizeUploadName,
  normalizeVirtualPath,
  passwordError,
  randomToken,
  safeEqualText,
  usernameError,
  verifyPassword,
  virtualBasename,
  virtualParent,
  TEXT_SEARCH_KINDS,
} from './security.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "frame-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

// Inline user files that a browser could execute (HTML, SVG, XML, JS) get a
// strict sandbox so they cannot act with the Cirrus origin.
const INLINE_SANDBOX_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:";
const ACTIVE_INLINE_EXTENSIONS = new Set(['html', 'htm', 'xhtml', 'svg', 'xml', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte']);

const FORBIDDEN_PREF_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function envFlag(value) {
  return value === '1' || value === 'true' || value === 'TRUE' || value === 'yes';
}

export function resolveConfig(overrides = {}) {
  const env = process.env;
  const dataDir = path.resolve(overrides.dataDir ?? env.DATA_DIR ?? path.join(PROJECT_ROOT, 'data'));
  const envUploadMb = Number(env.MAX_UPLOAD_MB);
  const maxUploadMb = overrides.maxUploadMb ?? (Number.isFinite(envUploadMb) && envUploadMb > 0 ? envUploadMb : 512);
  const maxUploadBytes = overrides.maxUploadBytes ?? Math.max(1, Math.floor(maxUploadMb * 1024 * 1024));
  const envSessionDays = Number(env.SESSION_DAYS);
  const sessionDays = overrides.sessionDays ?? (Number.isFinite(envSessionDays) && envSessionDays > 0 ? envSessionDays : 30);
  const envPort = Number(env.PORT);
  return {
    port: overrides.port ?? (Number.isFinite(envPort) && envPort > 0 ? envPort : 3000),
    host: overrides.host ?? env.HOST ?? '0.0.0.0',
    dataDir,
    filesRoot: path.join(dataDir, 'files'),
    trashRoot: path.join(dataDir, 'trash'),
    tmpRoot: path.join(dataDir, 'tmp'),
    publicDir: path.resolve(overrides.publicDir ?? path.join(PROJECT_ROOT, 'public')),
    maxUploadMb,
    maxUploadBytes,
    sessionDays,
    cookieSecure: overrides.cookieSecure ?? envFlag(env.COOKIE_SECURE),
    trustProxy: overrides.trustProxy ?? envFlag(env.TRUST_PROXY),
    loginMaxFailures: overrides.loginMaxFailures ?? 10,
    loginWindowMs: overrides.loginWindowMs ?? 10 * 60 * 1000,
    logger: overrides.logger ?? console,
  };
}

function parseCookies(header) {
  const out = Object.create(null);
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    const value = part.slice(index + 1).trim();
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

function wrap(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

async function lstatOrNull(absPath) {
  try {
    return await fsp.lstat(absPath);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

function rejectSymlink(stats, label = 'Path') {
  if (stats.isSymbolicLink()) throw new HttpError(400, `${label} is a symbolic link, which is not supported`);
}

/**
 * Receive a raw request body into a temporary file without buffering it in
 * memory. Stops as soon as maxBytes is exceeded and drains the rest.
 */
function streamRequestToFile(req, tmpAbs, maxBytes, tooLargeError) {
  return new Promise((resolve, reject) => {
    const ws = createWriteStream(tmpAbs, { flags: 'wx', mode: 0o600 });
    let size = 0;
    let settled = false;

    const cleanup = () => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('aborted', onAborted);
      req.removeListener('error', onRequestError);
      req.removeListener('close', onClose);
      ws.removeListener('error', onWriteError);
      ws.removeListener('drain', onDrain);
    };

    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      ws.destroy();
      if (!req.destroyed) {
        try {
          req.resume();
        } catch {
          // The request may already be gone.
        }
      }
      fsp.rm(tmpAbs, { force: true }).catch(() => {}).finally(() => reject(error));
    };

    const onData = (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        fail(tooLargeError);
        return;
      }
      if (!ws.write(chunk)) req.pause();
    };
    const onDrain = () => {
      if (!settled) req.resume();
    };
    const onEnd = () => {
      if (settled) return;
      ws.end(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(size);
      });
    };
    const onAborted = () => fail(new HttpError(400, 'Upload aborted'));
    const onRequestError = (error) => fail(error);
    const onWriteError = (error) => fail(error);
    const onClose = () => {
      if (!settled && !req.complete) fail(new HttpError(400, 'Upload aborted'));
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('aborted', onAborted);
    req.on('error', onRequestError);
    req.on('close', onClose);
    ws.on('error', onWriteError);
    ws.on('drain', onDrain);
  });
}

async function copyTree(srcAbs, destAbs) {
  const stats = await fsp.lstat(srcAbs);
  rejectSymlink(stats, 'Source');
  if (stats.isDirectory()) {
    await fsp.mkdir(destAbs);
    const entries = await fsp.readdir(srcAbs, { withFileTypes: true });
    for (const dirent of entries) {
      if (dirent.isSymbolicLink()) throw new HttpError(400, 'Symbolic links are not supported');
      await copyTree(path.join(srcAbs, dirent.name), path.join(destAbs, dirent.name));
    }
  } else if (stats.isFile()) {
    await fsp.copyFile(srcAbs, destAbs, fsConstants.COPYFILE_EXCL);
  } else {
    throw new HttpError(400, 'Unsupported file type');
  }
}

export async function createApp(overrides = {}) {
  const config = resolveConfig(overrides);
  await fsp.mkdir(config.filesRoot, { recursive: true });
  await fsp.mkdir(config.trashRoot, { recursive: true });
  await fsp.mkdir(config.tmpRoot, { recursive: true });

  const db = openDatabase(config.dataDir);
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  // ---------- helpers bound to this instance ----------

  const absFor = (vpath) => (vpath === '/' ? config.filesRoot : path.join(config.filesRoot, ...vpath.slice(1).split('/')));
  const nowIso = () => new Date().toISOString();
  const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

  function userCount() {
    return db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  }

  function publicUser(row) {
    return { username: row.username, createdAt: row.created_at };
  }

  function entryFor(vpath, stats, starredSet) {
    const name = virtualBasename(vpath);
    const isDir = stats.isDirectory();
    return {
      name,
      path: vpath,
      type: isDir ? 'folder' : 'file',
      size: isDir ? 0 : stats.size,
      mtime: stats.mtime.toISOString(),
      kind: kindFor(name, isDir),
      starred: starredSet ? starredSet.has(vpath) : false,
      ext: isDir ? '' : extOf(name),
    };
  }

  function starredPaths(userId) {
    return new Set(db.prepare('SELECT path FROM stars WHERE user_id = ?').all(userId).map((row) => row.path));
  }

  function installedApps(userId) {
    const rows = db.prepare('SELECT app_id FROM apps WHERE user_id = ?').all(userId).map((row) => row.app_id);
    const set = new Set(rows.filter((id) => OPTIONAL_APPS.includes(id)));
    return [...CORE_APPS, ...OPTIONAL_APPS.filter((id) => set.has(id))];
  }

  function readAuth(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[COOKIE_NAME];
    if (!token) return null;
    const row = db.prepare(`
      SELECT s.id AS session_id, s.csrf_token, s.expires_at,
             u.id AS user_id, u.username, u.created_at
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ?
    `).get(hashToken(token));
    if (!row) return null;
    if (row.expires_at <= Date.now()) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id);
      return null;
    }
    return {
      userId: row.user_id,
      username: row.username,
      createdAt: row.created_at,
      sessionId: row.session_id,
      csrfToken: row.csrf_token,
    };
  }

  function issueSession(userId, req, res) {
    const token = randomToken(32);
    const sessionId = hashToken(token);
    const csrfToken = randomToken(24);
    const now = Date.now();
    const expiresAt = now + config.sessionDays * 24 * 60 * 60 * 1000;
    db.prepare('INSERT INTO sessions (id, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, userId, csrfToken, new Date(now).toISOString(), expiresAt);
    res.cookie(COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: config.cookieSecure || req.secure,
      maxAge: expiresAt - now,
    });
    return csrfToken;
  }

  function requireAuth(req, res, next) {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const provided = req.get('x-csrf-token');
      if (!safeEqualText(provided, req.auth.csrfToken)) {
        res.status(403).json({ error: 'Invalid CSRF token' });
        return;
      }
    }
    next();
  }

  function removeStarsUnder(userId, vpath, prefix) {
    db.prepare('DELETE FROM stars WHERE user_id = ? AND (path = ? OR substr(path, 1, ?) = ?)')
      .run(userId, vpath, prefix.length, prefix);
  }

  async function walkTree({ maxEntries = 10000, maxDepth = 24 } = {}) {
    const out = [];
    const queue = [{ abs: config.filesRoot, rel: '', depth: 0 }];
    let head = 0;
    while (head < queue.length && out.length < maxEntries) {
      const current = queue[head++];
      let entries;
      try {
        entries = await fsp.readdir(current.abs, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      for (const dirent of entries) {
        if (out.length >= maxEntries) break;
        if (dirent.isSymbolicLink()) continue;
        if (!dirent.isDirectory() && !dirent.isFile()) continue;
        if (dirent.name.includes('/') || dirent.name.includes('\\')) continue;
        const abs = path.join(current.abs, dirent.name);
        const rel = current.rel ? `${current.rel}/${dirent.name}` : dirent.name;
        let stats;
        try {
          stats = await fsp.lstat(abs);
        } catch {
          continue;
        }
        if (stats.isSymbolicLink()) continue;
        const isDir = stats.isDirectory();
        if (!isDir && !stats.isFile()) continue;
        const vpath = `/${rel}`;
        out.push({ abs, rel, vpath, name: dirent.name, isDir, stats });
        if (isDir && current.depth < maxDepth) {
          queue.push({ abs, rel, depth: current.depth + 1 });
        }
      }
    }
    return out;
  }

  async function pathSize(absPath) {
    const top = await lstatOrNull(absPath);
    if (!top) return { size: 0, files: 0, folders: 0 };
    if (top.isFile()) return { size: top.size, files: 1, folders: 0 };
    if (!top.isDirectory()) return { size: 0, files: 0, folders: 0 };
    let size = 0;
    let files = 0;
    let folders = 1;
    const stack = [absPath];
    let guard = 0;
    while (stack.length && guard < 300000) {
      const dir = stack.pop();
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const dirent of entries) {
        guard += 1;
        if (guard >= 300000) break;
        const child = path.join(dir, dirent.name);
        let stats;
        try {
          stats = await fsp.lstat(child);
        } catch {
          continue;
        }
        if (stats.isSymbolicLink()) continue;
        if (stats.isDirectory()) {
          folders += 1;
          stack.push(child);
        } else if (stats.isFile()) {
          files += 1;
          size += stats.size;
        }
      }
    }
    return { size, files, folders };
  }

  // ---------- security headers and body parsing ----------

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    next();
  });

  const smallJson = express.json({ limit: '1mb' });
  const contentJson = express.json({ limit: '6mb' });

  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/')) return next();
    if (req.path === '/api/files/upload') return next(); // raw binary body, never parsed as JSON
    if (req.path === '/api/files/content' && req.method === 'PUT') return contentJson(req, res, next);
    return smallJson(req, res, next);
  });

  app.use('/api', (req, res, next) => {
    try {
      req.auth = readAuth(req);
      next();
    } catch (error) {
      next(error);
    }
  });

  // ---------- auth ----------

  app.get('/api/health', (req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/status', (req, res) => {
    const needsSetup = userCount() === 0;
    res.json({
      name: PRODUCT_NAME,
      needsSetup,
      authenticated: Boolean(req.auth) && !needsSetup,
      username: !needsSetup && req.auth ? req.auth.username : null,
    });
  });

  app.post('/api/setup', wrap(async (req, res) => {
    if (userCount() > 0) throw new HttpError(409, 'Cirrus is already set up');
    const body = isPlainObject(req.body) ? req.body : {};
    const username = typeof body.username === 'string' ? body.username.trim() : body.username;
    const uErr = usernameError(username);
    if (uErr) throw new HttpError(400, uErr);
    const pErr = passwordError(body.password);
    if (pErr) throw new HttpError(400, pErr);

    const passwordHash = await hashPassword(body.password);
    await seedStarterFiles(config.filesRoot);

    let userId;
    runInTransaction(db, () => {
      if (userCount() > 0) throw new HttpError(409, 'Cirrus is already set up');
      const now = nowIso();
      const info = db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
        .run(username, passwordHash, now);
      userId = Number(info.lastInsertRowid);
      db.prepare('INSERT INTO prefs (user_id, data, updated_at) VALUES (?, ?, ?)').run(userId, '{}', now);
      const insertApp = db.prepare('INSERT INTO apps (user_id, app_id, installed_at) VALUES (?, ?, ?)');
      for (const appId of CORE_APPS) insertApp.run(userId, appId, now);
    });

    const user = db.prepare('SELECT id, username, created_at FROM users WHERE id = ?').get(userId);
    const csrfToken = issueSession(user.id, req, res);
    res.status(201).json({ user: publicUser(user), csrfToken });
  }));

  // Login rate limiting state (in memory, per app instance).
  const loginAttempts = new Map();
  let dummyHashPromise = null;
  const dummyHash = () => {
    if (!dummyHashPromise) dummyHashPromise = hashPassword('dummy-password-for-timing-equalization');
    return dummyHashPromise;
  };

  function rateLimitKey(req, username) {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    return `${ip}|${String(username).toLowerCase()}`;
  }

  function retryAfterSeconds(key) {
    const entry = loginAttempts.get(key);
    if (!entry) return 0;
    const now = Date.now();
    if (entry.resetAt <= now) {
      loginAttempts.delete(key);
      return 0;
    }
    if (entry.count < config.loginMaxFailures) return 0;
    return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  }

  function recordLoginFailure(key) {
    const now = Date.now();
    let entry = loginAttempts.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + config.loginWindowMs };
      loginAttempts.set(key, entry);
    }
    entry.count += 1;
    if (loginAttempts.size > 5000) {
      for (const [k, v] of loginAttempts) {
        if (v.resetAt <= now) loginAttempts.delete(k);
      }
    }
  }

  app.post('/api/login', wrap(async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username || !password) throw new HttpError(400, 'Username and password are required');

    const key = rateLimitKey(req, username);
    const retryAfter = retryAfterSeconds(key);
    if (retryAfter > 0) {
      throw new HttpError(429, 'Too many sign-in attempts. Try again later.', { 'Retry-After': String(retryAfter) });
    }
    // Bound the input before scrypt work; do not reveal whether the user exists.
    if (username.length > 64 || password.length > 1024) {
      recordLoginFailure(key);
      throw new HttpError(401, 'Invalid username or password');
    }

    const user = db.prepare('SELECT id, username, password_hash, created_at FROM users WHERE username = ? COLLATE NOCASE').get(username);
    const storedHash = user ? user.password_hash : await dummyHash();
    const valid = await verifyPassword(password, storedHash);
    if (!user || !valid) {
      recordLoginFailure(key);
      throw new HttpError(401, 'Invalid username or password');
    }
    loginAttempts.delete(key);
    const csrfToken = issueSession(user.id, req, res);
    res.json({ user: publicUser(user), csrfToken });
  }));

  app.post('/api/logout', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[COOKIE_NAME];
    if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(hashToken(token));
    res.clearCookie(COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: config.cookieSecure || req.secure,
    });
    res.status(204).end();
  });

  app.get('/api/me', requireAuth, (req, res) => {
    res.json({
      user: { username: req.auth.username, createdAt: req.auth.createdAt },
      csrfToken: req.auth.csrfToken,
    });
  });

  app.post('/api/account/password', requireAuth, wrap(async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    if (!currentPassword) throw new HttpError(400, 'Current password is required');
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.auth.userId);
    const ok = await verifyPassword(currentPassword, row.password_hash);
    if (!ok) throw new HttpError(400, 'Current password is incorrect');
    const pErr = passwordError(body.newPassword);
    if (pErr) throw new HttpError(400, pErr);
    const newHash = await hashPassword(body.newPassword);
    runInTransaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, req.auth.userId);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.auth.userId, req.auth.sessionId);
    });
    res.status(204).end();
  }));

  // ---------- files ----------

  app.get('/api/files/list', requireAuth, wrap(async (req, res) => {
    const dirPath = normalizeVirtualPath(req.query.path ?? '/');
    const abs = absFor(dirPath);
    const stats = await lstatOrNull(abs);
    if (!stats) throw new HttpError(404, 'Folder not found');
    rejectSymlink(stats, 'Folder');
    if (!stats.isDirectory()) throw new HttpError(400, 'Path is not a folder');

    const starred = starredPaths(req.auth.userId);
    const dirents = await fsp.readdir(abs, { withFileTypes: true });
    const entries = [];
    for (const dirent of dirents) {
      if (dirent.isSymbolicLink()) continue;
      if (!dirent.isDirectory() && !dirent.isFile()) continue;
      const childAbs = path.join(abs, dirent.name);
      let childStats;
      try {
        childStats = await fsp.lstat(childAbs);
      } catch {
        continue;
      }
      if (childStats.isSymbolicLink()) continue;
      const childPath = dirPath === '/' ? `/${dirent.name}` : `${dirPath}/${dirent.name}`;
      entries.push(entryFor(childPath, childStats, starred));
    }
    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
    res.json({ path: dirPath, entries });
  }));

  app.get('/api/files/stat', requireAuth, wrap(async (req, res) => {
    const vpath = normalizeVirtualPath(req.query.path, { allowRoot: false });
    const stats = await lstatOrNull(absFor(vpath));
    if (!stats) throw new HttpError(404, 'Item not found');
    rejectSymlink(stats, 'Item');
    res.json(entryFor(vpath, stats, starredPaths(req.auth.userId)));
  }));

  app.get('/api/files/read', requireAuth, wrap(async (req, res) => {
    const vpath = normalizeVirtualPath(req.query.path, { allowRoot: false });
    const stats = await lstatOrNull(absFor(vpath));
    if (!stats) throw new HttpError(404, 'File not found');
    rejectSymlink(stats, 'File');
    if (!stats.isFile()) throw new HttpError(415, 'Path is not a file');
    if (stats.size > MAX_TEXT_READ_BYTES) throw new HttpError(413, 'File is too large to open in the editor (maximum 2 MB)');
    const buffer = await fsp.readFile(absFor(vpath));
    if (buffer.includes(0)) throw new HttpError(415, 'This file is not plain text');
    res.json({ path: vpath, content: buffer.toString('utf8'), size: stats.size, mtime: stats.mtime.toISOString() });
  }));

  app.put('/api/files/content', requireAuth, wrap(async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const vpath = normalizeVirtualPath(body.path, { allowRoot: false });
    if (typeof body.content !== 'string') throw new HttpError(400, 'File content must be a string');
    if (Buffer.byteLength(body.content, 'utf8') > MAX_TEXT_WRITE_BYTES) {
      throw new HttpError(413, 'File content is too large (maximum 5 MB)');
    }
    const abs = absFor(vpath);
    const existing = await lstatOrNull(abs);
    if (existing) {
      rejectSymlink(existing, 'Path');
      if (existing.isDirectory()) throw new HttpError(400, 'Path is an existing folder');
    }
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    const tmp = path.join(config.tmpRoot, `${crypto.randomUUID()}.part`);
    try {
      await fsp.writeFile(tmp, body.content, { flag: 'wx', mode: 0o600 });
      await fsp.rename(tmp, abs);
    } catch (error) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
    const stats = await fsp.stat(abs);
    res.json({ path: vpath, size: stats.size, mtime: stats.mtime.toISOString() });
  }));

  app.post('/api/files/upload', requireAuth, wrap(async (req, res) => {
    const dirPath = normalizeVirtualPath(req.query.path ?? '/');
    const relName = normalizeUploadName(req.query.name);
    const vpath = joinVirtual(dirPath, relName);
    const dirAbs = absFor(dirPath);
    if (dirPath !== '/') {
      const dirStats = await lstatOrNull(dirAbs);
      if (dirStats) {
        rejectSymlink(dirStats, 'Upload folder');
        if (!dirStats.isDirectory()) throw new HttpError(400, 'Upload target is not a folder');
      }
    }
    const abs = absFor(vpath);
    const existing = await lstatOrNull(abs);
    if (existing) {
      rejectSymlink(existing, 'Upload target');
      if (existing.isDirectory()) throw new HttpError(400, 'A folder with that name already exists');
    }

    const tooLarge = new HttpError(413, `File is too large. Maximum upload size is ${config.maxUploadMb} MB`);
    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > config.maxUploadBytes) {
      req.resume();
      throw tooLarge;
    }

    const tmp = path.join(config.tmpRoot, `${crypto.randomUUID()}.part`);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await streamRequestToFile(req, tmp, config.maxUploadBytes, tooLarge);
    try {
      await fsp.rename(tmp, abs);
    } catch (error) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
    const stats = await fsp.stat(abs);
    res.status(201).json({ path: vpath, size: stats.size, mtime: stats.mtime.toISOString() });
  }));

  app.get('/api/files/content', requireAuth, wrap(async (req, res, next) => {
    const vpath = normalizeVirtualPath(req.query.path, { allowRoot: false });
    const abs = absFor(vpath);
    const stats = await lstatOrNull(abs);
    if (!stats) throw new HttpError(404, 'File not found');
    rejectSymlink(stats, 'File');
    if (!stats.isFile()) throw new HttpError(400, 'Path is not a file');
    const inline = req.query.inline === '1' || req.query.inline === 'true';
    if (inline && ACTIVE_INLINE_EXTENSIONS.has(extOf(vpath))) {
      res.setHeader('Content-Security-Policy', INLINE_SANDBOX_CSP);
    }
    const filename = virtualBasename(vpath);
    res.setHeader('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', filename));
    res.sendFile(abs, {
      dotfiles: 'allow',
      acceptRanges: true,
      headers: { 'Cache-Control': 'private, no-cache' },
    }, (error) => {
      if (!error) return;
      if (res.headersSent || res.destroyed) return;
      if (error.code === 'ECONNABORTED' || error.code === 'ECONNRESET') return;
      if (error.status === 404 || error.code === 'ENOENT') return next(new HttpError(404, 'File not found'));
      return next(error);
    });
  }));

  app.post('/api/files/folder', requireAuth, wrap(async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const vpath = normalizeVirtualPath(body.path, { allowRoot: false });
    const abs = absFor(vpath);
    const existing = await lstatOrNull(abs);
    if (existing) {
      rejectSymlink(existing, 'Path');
      if (!existing.isDirectory()) throw new HttpError(409, 'A file with that name already exists');
      res.status(200).json({ path: vpath });
      return;
    }
    await fsp.mkdir(abs, { recursive: true });
    res.status(201).json({ path: vpath });
  }));

  app.post('/api/files/move', requireAuth, wrap(async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const from = normalizeVirtualPath(body.from, { allowRoot: false });
    const to = normalizeVirtualPath(body.to, { allowRoot: false });
    const fromAbs = absFor(from);
    const toAbs = absFor(to);
    const fromStats = await lstatOrNull(fromAbs);
    if (!fromStats) throw new HttpError(404, 'Source not found');
    rejectSymlink(fromStats, 'Source');
    if (from === to) {
      res.json({ path: to });
      return;
    }
    if (to.startsWith(`${from}/`)) throw new HttpError(400, 'Cannot move a folder into itself');
    const destStats = await lstatOrNull(toAbs);
    if (destStats) {
      rejectSymlink(destStats, 'Destination');
      throw new HttpError(409, 'Destination already exists');
    }
    await fsp.mkdir(path.dirname(toAbs), { recursive: true });
    await fsp.rename(fromAbs, toAbs);

    const prefix = `${from}/`;
    runInTransaction(db, () => {
      const rows = db.prepare('SELECT path FROM stars WHERE user_id = ? AND (path = ? OR substr(path, 1, ?) = ?)')
        .all(req.auth.userId, from, prefix.length, prefix);
      const insert = db.prepare('INSERT OR IGNORE INTO stars (user_id, path, created_at) VALUES (?, ?, ?)');
      for (const row of rows) {
        db.prepare('DELETE FROM stars WHERE user_id = ? AND path = ?').run(req.auth.userId, row.path);
        insert.run(req.auth.userId, `${to}${row.path.slice(from.length)}`, nowIso());
      }
    });
    res.json({ path: to });
  }));

  app.post('/api/files/copy', requireAuth, wrap(async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const from = normalizeVirtualPath(body.from, { allowRoot: false });
    const to = normalizeVirtualPath(body.to, { allowRoot: false });
    if (to === from || to.startsWith(`${from}/`)) throw new HttpError(400, 'Cannot copy a folder into itself');
    const fromAbs = absFor(from);
    const toAbs = absFor(to);
    const fromStats = await lstatOrNull(fromAbs);
    if (!fromStats) throw new HttpError(404, 'Source not found');
    rejectSymlink(fromStats, 'Source');
    const destStats = await lstatOrNull(toAbs);
    if (destStats) {
      rejectSymlink(destStats, 'Destination');
      throw new HttpError(409, 'Destination already exists');
    }
    await fsp.mkdir(path.dirname(toAbs), { recursive: true });
    try {
      await copyTree(fromAbs, toAbs);
    } catch (error) {
      await fsp.rm(toAbs, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    res.json({ path: to });
  }));

  app.delete('/api/files', requireAuth, wrap(async (req, res) => {
    const vpath = normalizeVirtualPath(req.query.path);
    if (vpath === '/') throw new HttpError(400, 'The root folder cannot be deleted');
    const abs = absFor(vpath);
    const stats = await lstatOrNull(abs);
    if (!stats) throw new HttpError(404, 'Item not found');
    rejectSymlink(stats, 'Item');

    const name = virtualBasename(vpath);
    const kind = stats.isDirectory() ? 'folder' : 'file';
    const sizeInfo = await pathSize(abs);
    const id = crypto.randomUUID();
    const trashAbs = path.join(config.trashRoot, id);
    try {
      await fsp.rename(abs, trashAbs);
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
      await copyTree(abs, trashAbs);
      await fsp.rm(abs, { recursive: true, force: true });
    }
    try {
      runInTransaction(db, () => {
        db.prepare('INSERT INTO trash (id, user_id, original_path, stored_name, name, kind, size, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, req.auth.userId, vpath, id, name, kind, sizeInfo.size, nowIso());
        const prefix = `${vpath}/`;
        removeStarsUnder(req.auth.userId, vpath, prefix);
      });
    } catch (error) {
      await fsp.rename(trashAbs, abs).catch(() => {});
      throw error;
    }
    res.json({ trashed: true, trashId: id, name });
  }));

  app.get('/api/files/search', requireAuth, wrap(async (req, res) => {
    const rawQuery = req.query.q ?? '';
    if (typeof rawQuery !== 'string') throw new HttpError(400, 'Search query must be text');
    const query = rawQuery.trim().slice(0, 200);
    const limit = clampInt(req.query.limit, 1, 100, 50);
    if (!query) {
      res.json({ query: '', results: [] });
      return;
    }
    const needle = query.toLowerCase();
    const starred = starredPaths(req.auth.userId);
    const nodes = await walkTree({ maxEntries: 8000 });
    const matches = [];

    for (const node of nodes) {
      const lowerName = node.name.toLowerCase();
      const lowerPath = node.vpath.toLowerCase();
      let score = 0;
      if (lowerName === needle) score += 100;
      else if (lowerName.startsWith(needle)) score += 70;
      else if (lowerName.includes(needle)) score += 50;
      else if (lowerPath.includes(needle)) score += 30;

      let snippet;
      if (!node.isDir && node.stats.size <= MAX_SEARCH_FILE_BYTES && TEXT_SEARCH_KINDS.has(kindFor(node.name, false))) {
        let buffer;
        try {
          buffer = await fsp.readFile(node.abs);
        } catch {
          buffer = null;
        }
        if (buffer && !buffer.includes(0)) {
          const content = buffer.toString('utf8');
          const index = content.toLowerCase().indexOf(needle);
          if (index >= 0) {
            score += score > 0 ? 5 : 25;
            const start = Math.max(0, index - 60);
            const end = Math.min(content.length, index + needle.length + 90);
            snippet = `${start > 0 ? '...' : ''}${content.slice(start, end).replace(/\s+/g, ' ').trim()}${end < content.length ? '...' : ''}`;
          }
        }
      }
      if (score > 0) {
        const entry = entryFor(node.vpath, node.stats, starred);
        matches.push({ score, entry: snippet ? { ...entry, snippet } : entry });
      }
    }

    matches.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.entry.type !== b.entry.type) return a.entry.type === 'folder' ? -1 : 1;
      return a.entry.name.localeCompare(b.entry.name, undefined, { numeric: true, sensitivity: 'base' });
    });
    res.json({ query, results: matches.slice(0, limit).map((match) => match.entry) });
  }));

  app.get('/api/files/recent', requireAuth, wrap(async (req, res) => {
    const limit = clampInt(req.query.limit, 1, 50, 12);
    const starred = starredPaths(req.auth.userId);
    const nodes = await walkTree({ maxEntries: 8000 });
    const files = nodes.filter((node) => !node.isDir);
    files.sort((a, b) => b.stats.mtimeMs - a.stats.mtimeMs);
    res.json({ results: files.slice(0, limit).map((node) => entryFor(node.vpath, node.stats, starred)) });
  }));

  app.post('/api/files/star', requireAuth, wrap(async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const vpath = normalizeVirtualPath(body.path, { allowRoot: false });
    if (typeof body.starred !== 'boolean') throw new HttpError(400, 'starred must be true or false');
    const stats = await lstatOrNull(absFor(vpath));
    if (!stats) throw new HttpError(404, 'Item not found');
    rejectSymlink(stats, 'Item');
    if (body.starred) {
      db.prepare('INSERT OR IGNORE INTO stars (user_id, path, created_at) VALUES (?, ?, ?)').run(req.auth.userId, vpath, nowIso());
    } else {
      db.prepare('DELETE FROM stars WHERE user_id = ? AND path = ?').run(req.auth.userId, vpath);
    }
    res.json({ path: vpath, starred: body.starred });
  }));

  app.get('/api/storage', requireAuth, wrap(async (req, res) => {
    const nodes = await walkTree({ maxEntries: 1000000 });
    let used = 0;
    let fileCount = 0;
    let folderCount = 0;
    for (const node of nodes) {
      if (node.isDir) folderCount += 1;
      else {
        fileCount += 1;
        used += node.stats.size;
      }
    }
    let total = 0;
    let available = 0;
    try {
      const info = await fsp.statfs(config.dataDir);
      total = Number(info.bsize) * Number(info.blocks);
      available = Number(info.bsize) * Number(info.bavail);
      if (!Number.isFinite(total)) total = 0;
      if (!Number.isFinite(available)) available = 0;
    } catch {
      total = 0;
      available = 0;
    }
    res.json({ used, total, available, fileCount, folderCount });
  }));

  // ---------- trash ----------

  app.get('/api/trash', requireAuth, (req, res) => {
    const items = db.prepare(`
      SELECT id, name, original_path AS originalPath, kind, size, deleted_at AS deletedAt
      FROM trash WHERE user_id = ? ORDER BY deleted_at DESC, id DESC
    `).all(req.auth.userId).map((row) => ({ ...row }));
    res.json({ items });
  });

  app.post('/api/trash/restore', requireAuth, wrap(async (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    if (typeof body.id !== 'string' || !body.id) throw new HttpError(400, 'Trash item id is required');
    const row = db.prepare('SELECT * FROM trash WHERE id = ? AND user_id = ?').get(body.id, req.auth.userId);
    if (!row) throw new HttpError(404, 'Trash item not found');
    const payloadAbs = path.join(config.trashRoot, row.stored_name);
    const payloadStats = await lstatOrNull(payloadAbs);
    if (!payloadStats) throw new HttpError(404, 'Trash item data is missing');

    const originalPath = normalizeVirtualPath(row.original_path, { allowRoot: false });
    const parent = virtualParent(originalPath);
    let chosenPath = originalPath;
    let chosenName = virtualBasename(originalPath);
    const originalBase = virtualBasename(originalPath);
    const extension = row.kind === 'file' ? path.extname(originalBase) : '';
    const stem = extension ? originalBase.slice(0, -extension.length) : originalBase;

    for (let attempt = 1; attempt <= 10000; attempt += 1) {
      if (await lstatOrNull(absFor(chosenPath)) === null) break;
      const suffix = attempt === 1 ? '(restored)' : `(restored ${attempt})`;
      chosenName = `${stem} ${suffix}${extension}`;
      chosenPath = joinVirtual(parent, chosenName);
      if (attempt === 10000) throw new HttpError(409, 'Could not find a free name to restore this item');
    }

    const destAbs = absFor(chosenPath);
    await fsp.mkdir(path.dirname(destAbs), { recursive: true });
    await fsp.rename(payloadAbs, destAbs);
    db.prepare('DELETE FROM trash WHERE id = ? AND user_id = ?').run(row.id, req.auth.userId);
    res.json({ path: chosenPath, name: chosenName });
  }));

  app.delete('/api/trash/:id', requireAuth, wrap(async (req, res) => {
    const row = db.prepare('SELECT * FROM trash WHERE id = ? AND user_id = ?').get(String(req.params.id), req.auth.userId);
    if (!row) throw new HttpError(404, 'Trash item not found');
    await fsp.rm(path.join(config.trashRoot, row.stored_name), { recursive: true, force: true });
    db.prepare('DELETE FROM trash WHERE id = ? AND user_id = ?').run(row.id, req.auth.userId);
    res.status(204).end();
  }));

  app.delete('/api/trash', requireAuth, wrap(async (req, res) => {
    const rows = db.prepare('SELECT stored_name FROM trash WHERE user_id = ?').all(req.auth.userId);
    for (const row of rows) {
      await fsp.rm(path.join(config.trashRoot, row.stored_name), { recursive: true, force: true });
    }
    db.prepare('DELETE FROM trash WHERE user_id = ?').run(req.auth.userId);
    res.status(204).end();
  }));

  // ---------- apps ----------

  app.get('/api/apps', requireAuth, (req, res) => {
    res.json({ core: [...CORE_APPS], optional: [...OPTIONAL_APPS], installed: installedApps(req.auth.userId) });
  });

  app.post('/api/apps/install', requireAuth, (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const appId = body.appId;
    if (typeof appId !== 'string' || !OPTIONAL_APPS.includes(appId)) throw new HttpError(400, 'Unknown app');
    db.prepare('INSERT OR IGNORE INTO apps (user_id, app_id, installed_at) VALUES (?, ?, ?)').run(req.auth.userId, appId, nowIso());
    res.json({ installed: installedApps(req.auth.userId) });
  });

  app.post('/api/apps/uninstall', requireAuth, (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    const appId = body.appId;
    if (typeof appId !== 'string' || !OPTIONAL_APPS.includes(appId)) throw new HttpError(400, 'Unknown or non-optional app');
    if (CORE_APPS.includes(appId)) throw new HttpError(400, 'Core apps cannot be uninstalled');
    db.prepare('DELETE FROM apps WHERE user_id = ? AND app_id = ?').run(req.auth.userId, appId);
    res.json({ installed: installedApps(req.auth.userId) });
  });

  // ---------- preferences ----------

  app.get('/api/prefs', requireAuth, (req, res) => {
    const row = db.prepare('SELECT data FROM prefs WHERE user_id = ?').get(req.auth.userId);
    let prefs = {};
    if (row) {
      try {
        const parsed = JSON.parse(row.data);
        if (isPlainObject(parsed)) prefs = parsed;
      } catch {
        prefs = {};
      }
    }
    res.json({ prefs });
  });

  app.put('/api/prefs', requireAuth, (req, res) => {
    const body = isPlainObject(req.body) ? req.body : {};
    if (!isPlainObject(body.prefs)) throw new HttpError(400, 'prefs must be an object');
    const safeIncoming = {};
    for (const [key, value] of Object.entries(body.prefs)) {
      if (FORBIDDEN_PREF_KEYS.has(key)) continue;
      safeIncoming[key] = value;
    }
    const row = db.prepare('SELECT data FROM prefs WHERE user_id = ?').get(req.auth.userId);
    let existing = {};
    if (row) {
      try {
        const parsed = JSON.parse(row.data);
        if (isPlainObject(parsed)) {
          for (const [key, value] of Object.entries(parsed)) {
            if (!FORBIDDEN_PREF_KEYS.has(key)) existing[key] = value;
          }
        }
      } catch {
        existing = {};
      }
    }
    const merged = { ...existing, ...safeIncoming };
    const serialized = JSON.stringify(merged);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PREFS_BYTES) {
      throw new HttpError(413, 'Preferences are too large (maximum 32 KB)');
    }
    db.prepare('INSERT INTO prefs (user_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
      .run(req.auth.userId, serialized, nowIso());
    res.json({ prefs: merged });
  });

  // ---------- static frontend and fallbacks ----------

  app.use(express.static(config.publicDir, {
    index: 'index.html',
    dotfiles: 'ignore',
    fallthrough: true,
  }));

  app.get(/^(?!\/api(?:\/|$)).*/, (req, res, next) => {
    res.sendFile(path.join(config.publicDir, 'index.html'), (error) => {
      if (error) next();
    });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) {
      if (!res.destroyed) res.end();
      return;
    }
    if (req.path === '/api/files/upload' && req.readable && !req.readableEnded && !req.destroyed) {
      try {
        req.resume();
      } catch {
        // Ignore: the socket may be gone.
      }
    }
    // Note: req.destroyed can be true after the request body was fully read
    // (auto-destroyed streams). Only the response side means we cannot reply.
    if (res.destroyed || res.writableEnded) return;

    let status;
    let message;
    let headers;

    if (error instanceof HttpError) {
      status = error.status;
      message = error.message;
      headers = error.headers;
    } else if (error && error.type === 'entity.too.large') {
      status = 413;
      message = 'Request body is too large';
    } else if (error && (error.type === 'entity.parse.failed' || (error instanceof SyntaxError && error.status === 400))) {
      status = 400;
      message = 'Request body must be valid JSON';
    } else {
      const fsMap = {
        ENOENT: [404, 'Item not found'],
        EEXIST: [409, 'Destination already exists'],
        ENOTDIR: [400, 'A parent path is not a folder'],
        EISDIR: [400, 'Path is a folder'],
        ENAMETOOLONG: [400, 'Path is too long'],
        EACCES: [403, 'Permission denied'],
        EPERM: [403, 'Operation not permitted'],
      };
      if (error && fsMap[error.code]) {
        [status, message] = fsMap[error.code];
      } else {
        status = 500;
        message = 'Internal server error';
        try {
          config.logger.error(`[cirrus] ${req.method} ${req.originalUrl} failed:`, error);
        } catch {
          // Logging must never break the response.
        }
      }
    }

    if (headers) {
      for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    }
    if (status === 413 && req.path === '/api/files/upload') {
      res.setHeader('Connection', 'close');
    }
    res.status(status).json({ error: message });
  });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try {
      db.close();
    } catch {
      // Already closed.
    }
  };

  return { app, db, config, close };
}

export { CONTENT_SECURITY_POLICY, INLINE_SANDBOX_CSP };
