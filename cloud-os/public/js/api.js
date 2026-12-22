// Thin client for the Cirrus API. The CSRF token is kept only in memory.

let csrfToken = '';

export class ApiError extends Error {
  constructor(message, status = 0, data = null, retryAfter = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.retryAfter = retryAfter;
  }
}

export function setCsrfToken(token) {
  csrfToken = token || '';
}

export function getCsrfToken() {
  return csrfToken;
}

export function contentUrl(path, inline = true) {
  const params = new URLSearchParams({ path });
  if (inline) params.set('inline', '1');
  return `/api/files/content?${params.toString()}`;
}

function query(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null) search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

const AUTH_FREE = new Set(['/api/status', '/api/login', '/api/setup', '/api/health']);

async function request(path, options = {}) {
  const { method = 'GET', body, raw = false, headers = {} } = options;
  const init = {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...headers },
  };
  if (body !== undefined) {
    if (raw) {
      init.body = body;
    } else {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
  }
  if (method !== 'GET' && method !== 'HEAD' && csrfToken) {
    init.headers['X-CSRF-Token'] = csrfToken;
  }

  let response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError('Cannot reach your Cirrus server. Check your connection and try again.', 0);
  }

  const route = path.split('?')[0];
  if (response.status === 401 && !AUTH_FREE.has(route)) {
    csrfToken = '';
    window.dispatchEvent(new CustomEvent('cirrus:unauthorized'));
  }

  if (response.status === 204) return null;

  const type = response.headers.get('content-type') || '';
  let data = null;
  if (type.includes('application/json')) {
    data = await response.json().catch(() => null);
  } else {
    data = await response.text().catch(() => null);
  }

  if (!response.ok) {
    const message = (data && typeof data === 'object' && data.error)
      || (typeof data === 'string' && data.trim() && data.length < 200 ? data : '')
      || `Request failed (${response.status})`;
    throw new ApiError(message, response.status, data, response.headers.get('retry-after'));
  }
  return data;
}

export const api = {
  // Session
  status: () => request('/api/status'),
  setup: (username, password) => request('/api/setup', { method: 'POST', body: { username, password } }),
  login: (username, password) => request('/api/login', { method: 'POST', body: { username, password } }),
  logout: () => request('/api/logout', { method: 'POST' }),
  me: () => request('/api/me'),
  changePassword: (currentPassword, newPassword) => request('/api/account/password', {
    method: 'POST', body: { currentPassword, newPassword },
  }),

  // Files
  list: (path = '/') => request(`/api/files/list${query({ path })}`),
  stat: (path) => request(`/api/files/stat${query({ path })}`),
  readFile: (path) => request(`/api/files/read${query({ path })}`),
  writeContent: (path, content) => request('/api/files/content', { method: 'PUT', body: { path, content } }),
  createFolder: (path) => request('/api/files/folder', { method: 'POST', body: { path } }),
  move: (from, to) => request('/api/files/move', { method: 'POST', body: { from, to } }),
  copy: (from, to) => request('/api/files/copy', { method: 'POST', body: { from, to } }),
  remove: (path) => request(`/api/files${query({ path })}`, { method: 'DELETE' }),
  search: (q, limit = 50) => request(`/api/files/search${query({ q, limit })}`),
  recent: (limit = 12) => request(`/api/files/recent${query({ limit })}`),
  star: (path, starred) => request('/api/files/star', { method: 'POST', body: { path, starred } }),
  storage: () => request('/api/storage'),
  upload(folder, file, name = file.name) {
    const url = `/api/files/upload${query({ path: folder, name })}`;
    return request(url, {
      method: 'POST',
      raw: true,
      body: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    });
  },

  // Trash
  trash: {
    list: () => request('/api/trash'),
    restore: (id) => request('/api/trash/restore', { method: 'POST', body: { id } }),
    remove: (id) => request(`/api/trash/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    empty: () => request('/api/trash', { method: 'DELETE' }),
  },

  // Apps
  apps: {
    get: () => request('/api/apps'),
    install: (appId) => request('/api/apps/install', { method: 'POST', body: { appId } }),
    uninstall: (appId) => request('/api/apps/uninstall', { method: 'POST', body: { appId } }),
  },

  // Preferences
  prefs: {
    get: () => request('/api/prefs'),
    update: (prefs) => request('/api/prefs', { method: 'PUT', body: { prefs } }),
  },
};

export default api;
