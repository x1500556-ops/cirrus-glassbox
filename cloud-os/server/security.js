import crypto from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_KEY_LENGTH = 64;

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'mkv', 'ogv']);
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'rtf', 'log', 'csv', 'tsv']);
const CODE_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'html', 'htm', 'css', 'scss', 'less',
  'py', 'rb', 'go', 'rs', 'java', 'c', 'h', 'cpp', 'hpp', 'sh', 'bash', 'zsh', 'yml',
  'yaml', 'xml', 'toml', 'ini', 'sql', 'graphql', 'vue', 'svelte',
]);
const ARCHIVE_EXTENSIONS = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar']);
const PDF_EXTENSIONS = new Set(['pdf']);

export const TEXT_SEARCH_KINDS = new Set(['text', 'code']);

export class HttpError extends Error {
  constructor(status, message, headers = undefined) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.headers = headers;
  }
}

export function extOf(name) {
  const ext = path.extname(String(name)).slice(1).toLowerCase();
  return ext;
}

export function kindFor(name, isFolder = false) {
  if (isFolder) return 'folder';
  const ext = extOf(name);
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (PDF_EXTENSIONS.has(ext)) return 'pdf';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (CODE_EXTENSIONS.has(ext)) return 'code';
  if (ARCHIVE_EXTENSIONS.has(ext)) return 'archive';
  return 'other';
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function safeEqualText(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.from(String(b ?? ''), 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(String(password), salt, SCRYPT_KEY_LENGTH);
  return `scrypt$${salt.toString('hex')}$${Buffer.from(derived).toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  let salt;
  let expected;
  try {
    salt = Buffer.from(parts[1], 'hex');
    expected = Buffer.from(parts[2], 'hex');
  } catch {
    return false;
  }
  if (!salt.length || !expected.length) return false;
  try {
    const actual = Buffer.from(await scryptAsync(String(password), salt, expected.length));
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function usernameError(username) {
  if (typeof username !== 'string') return 'Username is required';
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
    return 'Username must be 3-32 characters using letters, numbers, dot, dash or underscore';
  }
  return null;
}

export function passwordError(password) {
  if (typeof password !== 'string') return 'Password is required';
  if (password.length < 8) return 'Password must be at least 8 characters';
  if (password.length > 200) return 'Password must be at most 200 characters';
  return null;
}

/**
 * Normalize a virtual cloud path. Throws HttpError(400) on anything suspicious.
 * Returns an absolute, slash-separated path with no trailing slash (except "/").
 */
export function normalizeVirtualPath(input, { allowRoot = true } = {}) {
  if (typeof input !== 'string') throw new HttpError(400, 'Path is required');
  if (input.length === 0 || input.length > 4096) throw new HttpError(400, 'Invalid path length');
  if (!input.startsWith('/')) throw new HttpError(400, 'Path must start with /');
  if (input.includes('\\')) throw new HttpError(400, 'Backslashes are not allowed in paths');
  if (/[\u0000-\u001f\u007f]/.test(input)) throw new HttpError(400, 'Control characters are not allowed in paths');

  const segments = [];
  for (const segment of input.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') throw new HttpError(400, 'Parent path segments are not allowed');
    if (Buffer.byteLength(segment, 'utf8') > 255) throw new HttpError(400, 'Path segment is too long');
    segments.push(segment);
  }
  if (!allowRoot && segments.length === 0) throw new HttpError(400, 'A file or folder path is required');
  return segments.length ? `/${segments.join('/')}` : '/';
}

/**
 * Validate the `name` of an upload. It may contain "/" for folder uploads, but
 * every segment must be a plain, non-empty name. Returns a clean relative path.
 */
export function normalizeUploadName(input) {
  if (typeof input !== 'string') throw new HttpError(400, 'File name is required');
  if (input.length === 0 || input.length > 4096) throw new HttpError(400, 'Invalid file name length');
  if (input.includes('\\')) throw new HttpError(400, 'Backslashes are not allowed in file names');
  if (/[\u0000-\u001f\u007f]/.test(input)) throw new HttpError(400, 'Control characters are not allowed in file names');
  const segments = input.split('/');
  const clean = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new HttpError(400, 'Invalid file name');
    }
    if (Buffer.byteLength(segment, 'utf8') > 255) throw new HttpError(400, 'File name segment is too long');
    clean.push(segment);
  }
  if (!clean.length) throw new HttpError(400, 'File name is required');
  return clean.join('/');
}

export function joinVirtual(dirPath, relativeName) {
  return normalizeVirtualPath(dirPath === '/' ? `/${relativeName}` : `${dirPath}/${relativeName}`);
}

export function virtualParent(vpath) {
  if (vpath === '/') return '/';
  const index = vpath.lastIndexOf('/');
  return index <= 0 ? '/' : vpath.slice(0, index);
}

export function virtualBasename(vpath) {
  if (vpath === '/') return '';
  return vpath.slice(vpath.lastIndexOf('/') + 1);
}

export function contentDisposition(type, name) {
  const fallback = String(name)
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(String(name)).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function clampInt(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
