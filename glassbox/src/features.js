/**
 * Feature extraction from plain-English questions.
 * The catalog gives common product features good recall. Unknown features fall
 * back to the meaningful nouns/verbs in the question.
 */

const CATALOG = [
  {
    key: 'search',
    label: 'Search',
    triggers: ['search', 'searching', 'find', 'lookup', 'filter', 'filtering', 'query', 'autocomplete', 'typeahead', 'fuzzy'],
    primary: ['search', 'query', 'searchbar', 'searchbox', 'searchterm', 'searchquery', 'searchfiles', 'searchresults', 'find', 'lookup', 'autocomplete', 'typeahead'],
    keywords: ['search', 'query', 'searchbar', 'searchbox', 'searchterm', 'searchquery', 'searchfiles', 'searchresults', 'find', 'lookup', 'autocomplete', 'typeahead', 'filter', 'filtering', 'filtered', 'match', 'matches', 'results', 'result', 'suggestion', 'suggestions', 'suggest', 'debounce', 'highlight', 'fuzzy', 'searchindex', 'searchfield', 'searchinput', 'searchhandler', 'performsearch', 'fuse', 'minisearch', 'lunr', 'algolia', 'elasticsearch', 'index'],
  },
  {
    key: 'auth',
    label: 'Login and authentication',
    triggers: ['login', 'signin', 'signup', 'register', 'registration', 'authentication', 'authenticate', 'auth', 'password', 'logout', 'oauth', 'sso', 'session'],
    primary: ['login', 'signin', 'sign-in', 'sign_in', 'authenticate', 'authentication', 'password', 'session', 'token', 'oauth', 'credentials', 'logout', 'signout', 'register'],
    keywords: ['login', 'signin', 'sign-in', 'sign_in', 'signup', 'sign-up', 'authenticate', 'authentication', 'password', 'passwd', 'session', 'token', 'jwt', 'oauth', 'credentials', 'credential', 'logout', 'signout', 'sign-out', 'register', 'bcrypt', 'argon2', 'scrypt', 'pbkdf2', 'refresh', 'cookie', 'csrf', 'authorize', 'authorization', 'passport', 'auth0', 'nextauth', 'isauthenticated', 'requireauth'],
  },
  {
    key: 'upload',
    label: 'File upload',
    triggers: ['upload', 'uploads', 'uploading', 'dropzone', 'dragdrop', 'attach', 'attachment'],
    primary: ['upload', 'uploading', 'dropzone', 'formdata', 'multipart', 'fileinput', 'filedrop', 'dragdrop', 'attachment', 'attach'],
    keywords: ['upload', 'uploading', 'uploaded', 'dropzone', 'dropzone', 'formdata', 'multipart', 'fileinput', 'filepicker', 'filedrop', 'dragdrop', 'dragover', 'ondrop', 'attachment', 'attach', 'choosefile', 'selectfile', 'chunk', 'resumable', 'busboy', 'multer', 'presigned', 'progress', 'filedata'],
  },
  {
    key: 'download',
    label: 'File download',
    triggers: ['download', 'downloads', 'downloading', 'export-file', 'savefile'],
    primary: ['download', 'downloading', 'content-disposition', 'attachment', 'blob', 'savefile'],
    keywords: ['download', 'downloading', 'downloaded', 'content-disposition', 'attachment', 'blob', 'createobjecturl', 'saveas', 'savefile', 'res.download', 'sendfile', 'stream', 'filename', 'exportfile'],
  },
  {
    key: 'sync',
    label: 'Sync',
    triggers: ['sync', 'syncing', 'synchronize', 'synchronization', 'realtime', 'realtime', 'live-update', 'conflict'],
    primary: ['sync', 'syncing', 'synchronize', 'synchronization', 'websocket', 'socket.io', 'conflict', 'merge', 'revision', 'crdt'],
    keywords: ['sync', 'syncing', 'synchronize', 'synchronization', 'websocket', 'socket.io', 'sse', 'eventsource', 'conflict', 'merge', 'revision', 'version', 'crdt', 'yjs', 'automerge', 'offline', 'queue', 'pusher', 'supabase', 'firestore', 'watch', 'subscribe', 'broadcast', 'realtime', 'changes'],
  },
  {
    key: 'notifications',
    label: 'Notifications',
    triggers: ['notification', 'notifications', 'notify', 'alert', 'alerts', 'toast', 'push'],
    primary: ['notification', 'notifications', 'notify', 'toast', 'push', 'webpush', 'serviceworker'],
    keywords: ['notification', 'notifications', 'notify', 'toast', 'alert', 'alerts', 'push', 'webpush', 'serviceworker', 'firebase', 'fcm', 'apns', 'onesignal', 'badge', 'unread', 'subscribe', 'permission', 'shownotification'],
  },
  {
    key: 'settings',
    label: 'Settings and preferences',
    triggers: ['settings', 'setting', 'preferences', 'preference', 'config', 'configuration', 'options', 'customize'],
    primary: ['settings', 'preferences', 'preference', 'config', 'configuration', 'localstorage', 'getconfig', 'saveconfig', 'setconfig'],
    keywords: ['settings', 'preferences', 'preference', 'config', 'configuration', 'options', 'localstorage', 'sessionstorage', 'getconfig', 'saveconfig', 'setconfig', 'updateconfig', 'userdefaults', 'defaults', 'store', 'persist', 'persisted', 'customize', 'appearance', 'toggle'],
  },
  {
    key: 'payments',
    label: 'Payments and checkout',
    triggers: ['payment', 'payments', 'pay', 'checkout', 'billing', 'subscription', 'stripe', 'purchase', 'cart', 'order'],
    primary: ['checkout', 'payment', 'stripe', 'billing', 'subscription', 'invoice', 'pay', 'cart', 'order'],
    keywords: ['checkout', 'payment', 'payments', 'stripe', 'paypal', 'billing', 'subscription', 'subscribe', 'invoice', 'price', 'pricing', 'plan', 'pay', 'purchase', 'cart', 'order', 'webhook', 'intent', 'customer', 'refund', 'coupon', 'total', 'tax', 'card'],
  },
  {
    key: 'chat',
    label: 'Chat and messaging',
    triggers: ['chat', 'message', 'messages', 'messaging', 'conversation', 'conversations', 'inbox', 'comment', 'comments'],
    primary: ['chat', 'message', 'messages', 'conversation', 'sendmessage', 'websocket', 'channel', 'inbox', 'thread'],
    keywords: ['chat', 'message', 'messages', 'messaging', 'conversation', 'conversations', 'sendmessage', 'inbox', 'thread', 'channel', 'dm', 'directmessage', 'unread', 'typing', 'socket', 'websocket', 'room', 'comment', 'comments', 'reply', 'presence'],
  },
  {
    key: 'storage',
    label: 'Data storage and database',
    triggers: ['database', 'storage', 'store', 'persist', 'persistence', 'save', 'persisted', 'sqlite', 'indexeddb', 'localstorage'],
    primary: ['database', 'sqlite', 'indexeddb', 'localstorage', 'postgres', 'mongodb', 'save', 'persist', 'query', 'repository'],
    keywords: ['database', 'db', 'sqlite', 'better-sqlite3', 'indexeddb', 'localstorage', 'sessionstorage', 'postgres', 'postgresql', 'mysql', 'mongodb', 'mongoose', 'prisma', 'sequelize', 'knex', 'drizzle', 'redis', 'save', 'persist', 'persistence', 'query', 'insert', 'update', 'delete', 'select', 'schema', 'migration', 'transaction', 'repository', 'datastore'],
  },
  {
    key: 'routing',
    label: 'Routing and navigation',
    triggers: ['routing', 'route', 'routes', 'router', 'navigation', 'navigate', 'navigating', 'redirect', 'pages'],
    primary: ['router', 'route', 'routes', 'navigate', 'navigation', 'redirect', 'pushstate', 'history'],
    keywords: ['router', 'route', 'routes', 'routing', 'navigate', 'navigation', 'navigator', 'redirect', 'pushstate', 'replacestate', 'history', 'pathname', 'location', 'href', 'link', 'redirect', 'react-router', 'vue-router', 'next/link', 'express.router', 'app.get', 'app.post', 'endpoint', 'path', 'outlet'],
  },
  {
    key: 'encryption',
    label: 'Encryption and security',
    triggers: ['encryption', 'encrypt', 'decrypt', 'crypto', 'cryptography', 'security', 'hash', 'hashing', 'tls', 'e2ee'],
    primary: ['encrypt', 'decrypt', 'encryption', 'crypto', 'cipher', 'aes', 'rsa', 'tls', 'certificate', 'hash'],
    keywords: ['encrypt', 'encrypting', 'encryption', 'encrypted', 'decrypt', 'decryption', 'crypto', 'cryptography', 'cipher', 'aes', 'aes-gcm', 'rsa', 'ecdsa', 'tls', 'ssl', 'certificate', 'hash', 'hashing', 'pbkdf2', 'scrypt', 'argon2', 'hmac', 'signature', 'safestorage', 'keytar', 'keychain', 'keystore', 'nonce', 'iv', 'salt', 'subtle'],
  },
  {
    key: 'updates',
    label: 'Updates',
    triggers: ['update', 'updates', 'updating', 'updater', 'upgrade', 'auto-update', 'autoupdate'],
    primary: ['updater', 'autoupdater', 'auto-update', 'checkforupdates', 'update', 'upgrade', 'downloadupdate'],
    keywords: ['update', 'updates', 'updater', 'autoupdater', 'auto-update', 'autoUpdater', 'checkforupdates', 'checkforupdate', 'update-available', 'upgrade', 'relaunch', 'quitandinstall', 'electron-updater', 'squirrel', 'feedurl', 'latest.yml', 'release', 'version', 'changelog'],
  },
  {
    key: 'permissions',
    label: 'Permissions and access control',
    triggers: ['permission', 'permissions', 'role', 'roles', 'access', 'authorization', 'authorize', 'acl', 'rbac', 'admin', 'privilege', 'privileges'],
    primary: ['permission', 'permissions', 'role', 'roles', 'authorize', 'authorization', 'access', 'acl', 'rbac', 'admin', 'can', 'capability', 'policy'],
    keywords: ['permission', 'permissions', 'role', 'roles', 'authorize', 'authorization', 'unauthorized', 'forbidden', 'access', 'acl', 'rbac', 'admin', 'isadmin', 'can', 'capability', 'capabilities', 'policy', 'grant', 'revoke', 'scope', 'scopes', 'checkpermission', 'haspermission', 'middleware', 'guard', 'entitlement'],
  },
  {
    key: 'export',
    label: 'Export',
    triggers: ['export', 'exporting', 'exported', 'csv', 'pdf', 'serialize'],
    primary: ['export', 'exporting', 'exported', 'csv', 'serialize', 'download', 'saveas', 'blob'],
    keywords: ['export', 'exporting', 'exported', 'exporter', 'exportdata', 'csv', 'tsv', 'xlsx', 'excel', 'pdf', 'json', 'serialize', 'serializer', 'tostring', 'download', 'saveas', 'blob', 'clipboard', 'copy', 'generate', 'report'],
  },
  {
    key: 'import',
    label: 'Import',
    triggers: ['import', 'importing', 'imported', 'parsefile', 'ingest', 'csv-import'],
    primary: ['import', 'importing', 'imported', 'importdata', 'parse', 'parser', 'readfile', 'upload'],
    keywords: ['import', 'importing', 'imported', 'importer', 'importdata', 'parse', 'parser', 'parsefile', 'readfile', 'readastext', 'filereader', 'csv', 'papaparse', 'xlsx', 'upload', 'ingest', 'validate', 'migrate', 'bulk', 'batch'],
  },
  {
    key: 'sharing',
    label: 'Sharing and collaboration',
    triggers: ['share', 'sharing', 'shared', 'collaboration', 'collaborate', 'invite', 'invite', 'link-sharing', 'collaborators'],
    primary: ['share', 'sharing', 'shared', 'sharelink', 'invite', 'collaborator', 'collaborators', 'permissions', 'public'],
    keywords: ['share', 'sharing', 'shared', 'sharelink', 'share-link', 'publiclink', 'invite', 'invitation', 'collaborator', 'collaborators', 'collaboration', 'collaborate', 'permission', 'permissions', 'access', 'link', 'copy-link', 'clipboard', 'viewer', 'editor', 'guest', 'members', 'team', 'workspace', 'presence'],
  },
  {
    key: 'caching',
    label: 'Caching',
    triggers: ['cache', 'caching', 'cached', 'memoize', 'memoization', 'cdn'],
    primary: ['cache', 'caching', 'cached', 'memoize', 'swr', 'react-query', 'tanstack', 'etag'],
    keywords: ['cache', 'caching', 'cached', 'cache-control', 'memoize', 'memoization', 'memo', 'swr', 'react-query', 'tanstack', 'etag', 'if-none-match', 'ttl', 'stale', 'revalidate', 'prefetch', 'serviceworker', 'workbox', 'localstorage', 'sessionstorage', 'redis', 'lru', 'max-age', 'immutable'],
  },
  {
    key: 'themes',
    label: 'Themes and appearance',
    triggers: ['theme', 'themes', 'dark-mode', 'darkmode', 'light-mode', 'lightmode', 'appearance', 'wallpaper', 'styling', 'colors', 'palette'],
    primary: ['theme', 'theme', 'darkmode', 'dark', 'appearance', 'wallpaper', 'accent', 'color-scheme', 'cssvariable', 'tokens'],
    keywords: ['theme', 'themes', 'theming', 'darkmode', 'dark-mode', 'lightmode', 'light-mode', 'dark', 'light', 'appearance', 'wallpaper', 'accent', 'color', 'colors', 'palette', 'colortheme', 'color-scheme', 'prefers-color-scheme', 'cssvariable', 'data-theme', 'tokens', 'styled-components', 'tailwind', 'classlist', 'background', 'font'],
  },
];

const STOP_WORDS = new Set([
  'how', 'does', 'do', 'did', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'the', 'a', 'an', 'this', 'that', 'these', 'those',
  'app', 'apps', 'application', 'applications', 'program', 'programs', 'software', 'project', 'codebase', 'product', 'tool', 'system',
  'work', 'works', 'working', 'worked', 'feature', 'features', 'function', 'functions', 'functionality', 'behavior', 'behaviour', 'implement', 'implemented',
  'implementation', 'inside', 'under', 'hood', 'actually', 'exactly', 'please', 'explain', 'tell', 'show', 'give', 'me', 'us', 'my', 'your', 'our', 'its', 'it',
  'in', 'of', 'on', 'for', 'to', 'with', 'from', 'by', 'and', 'or', 'at', 'as', 'into', 'about', 'when', 'what', 'where', 'which', 'why', 'who', 'whom',
  'can', 'could', 'would', 'should', 'will', 'i', 'you', 'we', 'they', 'there', 'their', 'handle', 'handles', 'handled', 'handling', 'flow', 'pipeline', 'process', 'mechanism',
  'used', 'use', 'uses', 'using', 'built', 'build', 'make', 'makes', 'made', 'run', 'runs', 'running', 'find', 'need', 'want', 'know', 'understand', 'reverse', 'engineer', 'describe',
  'support', 'supports', 'occur', 'happen', 'happens', 'via', 'per', 'all', 'any', 'some', 'one', 'two', 'then', 'than', 'so', 'if', 'but', 'not', 'no', 'yes',
]);

function normalizeWord(w) {
  return String(w).toLowerCase().replace(/^[^a-z0-9+#.-]+|[^a-z0-9+#.-]+$/g, '');
}

function uniq(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const w = String(raw).toLowerCase().trim();
    if (!w || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out;
}

function stemVariants(word) {
  const out = [word];
  if (word.length >= 5) {
    if (word.endsWith('ies') && word.length > 4) out.push(word.slice(0, -3) + 'y');
    else if (word.endsWith('ing') && word.length > 5) {
      const root = word.slice(0, -3);
      out.push(root, root + 'e');
      if (root.length > 2 && root.at(-1) === root.at(-2)) out.push(root.slice(0, -1));
    } else if (word.endsWith('ed') && word.length > 4) {
      out.push(word.slice(0, -2), word.slice(0, -1));
    } else if (word.endsWith('es') && word.length > 4) out.push(word.slice(0, -2));
    else if (word.endsWith('s') && !word.endsWith('ss')) out.push(word.slice(0, -1));
  }
  return out;
}

function extractQuestionWords(question) {
  return String(question ?? '')
    .toLowerCase()
    .replace(/["'`(){}\[\],;:!?/\\]/g, ' ')
    .split(/\s+/)
    .map(normalizeWord)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w) && !/^\d+$/.test(w));
}

function phraseMatches(questionLower, word) {
  if (word.includes('-') || word.includes(' ')) {
    return questionLower.includes(word) || questionLower.includes(word.replace(/-/g, ' ')) || questionLower.includes(word.replace(/[- ]/g, ''));
  }
  if (word.includes('/')) {
    return questionLower.includes(word.replace('/', ' ')) || questionLower.includes(word.replace('/', ''));
  }
  return new RegExp(`(?<![a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:s|es|ing|ed)?(?![a-z0-9])`).test(questionLower);
}

/**
 * Derive search keywords and a human label from the user's question.
 * @param {string} question
 * @returns {{key:string,label:string,keywords:string[],primary:string[],source:'catalog'|'fallback'}}
 */
export function extractFeature(question) {
  const q = String(question ?? '').trim();
  const lower = q.toLowerCase();
  let best = null;
  for (const def of CATALOG) {
    let hits = 0;
    const matched = [];
    for (const trigger of def.triggers) {
      if (phraseMatches(lower, trigger)) {
        hits++;
        matched.push(trigger);
      }
    }
    // "search" in "research" must not count; phraseMatches guards that.
    if (hits > 0 && (!best || hits > best.hits)) best = { def, hits, matched };
  }
  if (best) {
    return {
      key: best.def.key,
      label: best.def.label,
      keywords: uniq([...best.def.primary, ...best.def.keywords]),
      primary: uniq([...best.matched, ...best.def.primary]),
      source: 'catalog',
    };
  }

  const words = extractQuestionWords(q);
  if (words.length === 0) {
    const fallback = lower.replace(/[^a-z0-9]+/g, ' ').trim() || 'feature';
    return {
      key: fallback.split(/\s+/).slice(0, 2).join('-'),
      label: fallback,
      keywords: uniq(fallback.split(/\s+/).filter(Boolean)),
      primary: fallback.split(/\s+/).filter(Boolean),
      source: 'fallback',
    };
  }
  // Prefer the most distinctive (longest) words, keep at most 3 phrases.
  const ranked = [...words].sort((a, b) => b.length - a.length);
  const chosen = [];
  for (const w of ranked) {
    if (chosen.length >= 3) break;
    if (chosen.some((c) => c.startsWith(w) || w.startsWith(c))) continue;
    chosen.push(w);
  }
  const variants = uniq(chosen.flatMap(stemVariants));
  return {
    key: chosen.slice(0, 2).join('-'),
    label: chosen.join(' '),
    keywords: uniq([...chosen, ...variants]),
    primary: chosen,
    source: 'fallback',
  };
}

export function getFeatureCatalog() {
  return CATALOG.map((d) => ({ key: d.key, label: d.label, triggers: d.triggers }));
}

export function featureDisplayName(feature) {
  if (!feature) return 'feature';
  if (feature.key === 'search') return 'search';
  if (feature.label) return feature.label.toLowerCase();
  return feature.key.replace(/-/g, ' ');
}
