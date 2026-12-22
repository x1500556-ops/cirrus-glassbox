import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

const COOKIE_NAME = 'cirrus_session';
const CORE_APPS = ['files', 'editor', 'terminal', 'photos', 'music', 'settings', 'app-center', 'trash'];

async function bootApp(overrides = {}) {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'cirrus-api-'));
  const publicDir = path.join(tmpRoot, 'public');
  await fsp.mkdir(publicDir, { recursive: true });
  await fsp.writeFile(path.join(publicDir, 'index.html'), '<!doctype html><html><head><title>Cirrus</title></head><body><div id="app">Cirrus test shell</div></body></html>');
  const instance = await createApp({
    dataDir: path.join(tmpRoot, 'data'),
    publicDir,
    logger: { error() {} },
    ...overrides,
  });
  const server = await new Promise((resolve, reject) => {
    const listener = instance.app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.on('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = async () => {
    await new Promise((resolve) => {
      server.close(resolve);
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    });
    instance.close();
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  };
  return { base, instance, close, tmpRoot, publicDir, dataDir: instance.config.dataDir };
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookie = '';
    this.csrf = '';
  }

  async req(method, url, { json, raw, headers = {}, csrf = true } = {}) {
    const finalHeaders = { ...headers };
    if (this.cookie) finalHeaders.cookie = this.cookie;
    if (csrf && this.csrf && !['GET', 'HEAD'].includes(method)) finalHeaders['x-csrf-token'] = this.csrf;
    let body;
    if (json !== undefined) {
      finalHeaders['content-type'] = 'application/json';
      body = JSON.stringify(json);
    } else if (raw !== undefined) {
      body = raw;
    }
    const res = await fetch(this.base + url, { method, headers: finalHeaders, body });
    for (const cookie of res.headers.getSetCookie()) {
      const first = cookie.split(';')[0];
      if (!first.startsWith(`${COOKIE_NAME}=`)) continue;
      const value = first.slice(COOKIE_NAME.length + 1);
      const expired = /max-age=0/i.test(cookie) || /expires=thu, 01 jan 1970/i.test(cookie);
      this.cookie = !value || expired ? '' : first;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const contentType = res.headers.get('content-type') || '';
    let data = buf;
    if (contentType.includes('application/json')) data = JSON.parse(buf.toString('utf8'));
    return { status: res.status, res, data, buf, headers: res.headers };
  }

  get(url, opts) { return this.req('GET', url, opts); }
  post(url, json, opts = {}) { return this.req('POST', url, { ...opts, json }); }
  put(url, json, opts = {}) { return this.req('PUT', url, { ...opts, json }); }
  del(url, opts) { return this.req('DELETE', url, opts); }
}

const v = (p) => encodeURIComponent(p);
const q = (p) => encodeURIComponent(p);

test('Cirrus API end-to-end', async (t) => {
  const harness = await bootApp();
  const { base } = harness;
  const client = new Client(base);
  const slash = 'correct horse battery';

  try {
    await t.test('health, initial status, headers and SPA fallback', async () => {
      const health = await client.get('/api/health');
      assert.equal(health.status, 200);
      assert.deepEqual(health.data, { ok: true });
      assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(health.headers.get('x-frame-options'), 'DENY');
      assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
      assert.match(health.headers.get('permissions-policy'), /camera=\(\)/);
      assert.match(health.headers.get('content-security-policy'), /default-src 'self'/);
      assert.match(health.headers.get('content-security-policy'), /script-src 'self'/);
      assert.equal(health.headers.get('x-powered-by'), null);

      const status = await client.get('/api/status');
      assert.equal(status.status, 200);
      assert.deepEqual(status.data, { name: 'Cirrus', needsSetup: true, authenticated: false, username: null });

      const me = await client.get('/api/me');
      assert.equal(me.status, 401);
      assert.ok(me.data.error);

      const missing = await client.get('/api/does-not-exist');
      assert.equal(missing.status, 404);
      assert.ok(missing.data.error);

      const spa = await client.get('/some/client/route');
      assert.equal(spa.status, 200);
      assert.match(spa.buf.toString('utf8'), /Cirrus test shell/);
    });

    await t.test('first-run setup validation, account creation and seed data', async () => {
      const badUser = await client.post('/api/setup', { username: 'ab', password: slash });
      assert.equal(badUser.status, 400);
      const badPass = await client.post('/api/setup', { username: 'owner', password: 'short' });
      assert.equal(badPass.status, 400);
      const badChars = await client.post('/api/setup', { username: 'bad user!', password: slash });
      assert.equal(badChars.status, 400);

      const setup = await client.post('/api/setup', { username: 'owner', password: slash });
      assert.equal(setup.status, 201);
      assert.equal(setup.data.user.username, 'owner');
      assert.equal(typeof setup.data.csrfToken, 'string');
      assert.ok(client.cookie.startsWith(`${COOKIE_NAME}=`));
      const setCookie = setup.headers.getSetCookie().join(';');
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Lax/i);
      client.csrf = setup.data.csrfToken;

      const status = await client.get('/api/status');
      assert.deepEqual(status.data, { name: 'Cirrus', needsSetup: false, authenticated: true, username: 'owner' });

      const second = await client.post('/api/setup', { username: 'other', password: slash }, { csrf: false });
      assert.equal(second.status, 409);

      const me = await client.get('/api/me');
      assert.equal(me.status, 200);
      assert.equal(me.data.user.username, 'owner');
      assert.equal(me.data.csrfToken, client.csrf);

      const withoutCsrf = await client.req('POST', '/api/files/folder', { json: { path: '/x' }, csrf: false });
      assert.equal(withoutCsrf.status, 403);
      const wrongCsrf = await client.req('POST', '/api/files/folder', { json: { path: '/x' }, headers: { 'x-csrf-token': 'nope' }, csrf: false });
      assert.equal(wrongCsrf.status, 403);

      const root = await client.get('/api/files/list?path=%2F');
      assert.equal(root.status, 200);
      assert.equal(root.data.path, '/');
      const names = root.data.entries.map((e) => e.name);
      for (const dir of ['Desktop', 'Documents', 'Pictures', 'Music', 'Projects', 'Downloads']) {
        assert.ok(names.includes(dir), `expected seeded folder ${dir}`);
      }
      assert.ok(root.data.entries.every((e) => e.type === 'folder'));

      const welcome = await client.get(`/api/files/read?path=${q('/Desktop/Welcome.md')}`);
      assert.equal(welcome.status, 200);
      assert.match(welcome.data.content, /Welcome to Cirrus/);
      assert.equal(welcome.data.path, '/Desktop/Welcome.md');

      const hello = await client.get(`/api/files/read?path=${q('/Projects/hello.js')}`);
      assert.equal(hello.status, 200);
      assert.match(hello.data.content, /console\.log/);

      const reading = await client.get(`/api/files/read?path=${q('/Documents/Reading list.md')}`);
      assert.equal(reading.status, 200);
      assert.match(reading.data.content, /Reading list/);

      const art = await client.get(`/api/files/stat?path=${q('/Pictures/aurora.svg')}`);
      assert.equal(art.status, 200);
      assert.equal(art.data.kind, 'image');
      assert.equal(art.data.starred, false);
      const artRaw = await client.get(`/api/files/content?path=${q('/Pictures/aurora.svg')}&inline=1`);
      assert.equal(artRaw.status, 200);
      assert.match(artRaw.buf.toString('utf8'), /^<svg[\s\S]*<\/svg>\s*$/);
      assert.match(artRaw.headers.get('content-type'), /image\/svg\+xml/);
      assert.match(artRaw.headers.get('content-disposition'), /^inline/);

      const music = await client.get('/api/files/list?path=%2FMusic');
      assert.deepEqual(music.data.entries, []);
      const downloads = await client.get('/api/files/list?path=%2FDownloads');
      assert.deepEqual(downloads.data.entries, []);
    });

    await t.test('path traversal and malformed paths are rejected', async () => {
      const badPaths = [
        '/../etc',
        '/Documents/../../etc/passwd',
        'relative/path',
        '/Documents\\..\\etc',
        '/Documents/\u0000evil',
        '/Documents/' + 'a'.repeat(256),
      ];
      for (const bad of badPaths) {
        const res = await client.get(`/api/files/list?path=${q(bad)}`);
        assert.equal(res.status, 400, `list should reject ${JSON.stringify(bad)}`);
        assert.ok(res.data.error);
      }
      // A single URL decode of %2e%2e becomes ".." and must also be rejected.
      const pctEncoded = await client.get('/api/files/list?path=/Documents/%2e%2e/x');
      assert.equal(pctEncoded.status, 400);
      const noPath = await client.get('/api/files/stat');
      assert.equal(noPath.status, 400);
      const relativeRead = await client.get('/api/files/read?path=Desktop%2FWelcome.md');
      assert.equal(relativeRead.status, 400);

      assert.equal((await client.post('/api/files/folder', { path: '/safe/../../evil' })).status, 400);
      assert.equal((await client.put('/api/files/content', { path: '/a/../../x', content: 'x' })).status, 400);
      assert.equal((await client.post('/api/files/folder', { path: '/' })).status, 400);
      assert.equal((await client.req('POST', `/api/files/upload?path=%2FDownloads&name=${q('../evil.txt')}`, { raw: 'x', headers: { 'content-type': 'text/plain' } })).status, 400);
      assert.equal((await client.req('POST', `/api/files/upload?path=%2FDownloads&name=${q('a//b.txt')}`, { raw: 'x', headers: { 'content-type': 'text/plain' } })).status, 400);
      assert.equal((await client.req('POST', `/api/files/upload?path=%2FDownloads&name=${q('a\\b.txt')}`, { raw: 'x', headers: { 'content-type': 'text/plain' } })).status, 400);
      const downloads = await client.get('/api/files/list?path=%2FDownloads');
      assert.deepEqual(downloads.data.entries, []);
      const root = await client.get('/api/files/list?path=%2F');
      assert.ok(!root.data.entries.some((e) => e.name === 'evil' || e.name === 'x' || e.name === 'safe'));
    });

    await t.test('folders, text writes, reads and listing order', async () => {
      const folder = await client.post('/api/files/folder', { path: '/Documents/Notes' });
      assert.equal(folder.status, 201);
      assert.deepEqual(folder.data, { path: '/Documents/Notes' });
      const again = await client.post('/api/files/folder', { path: '/Documents/Notes' });
      assert.equal(again.status, 200);
      const conflict = await client.post('/api/files/folder', { path: '/Desktop/Welcome.md' });
      assert.equal(conflict.status, 409);

      const created = await client.put('/api/files/content', { path: '/Documents/Notes/plan.md', content: 'line one\nline two\n' });
      assert.equal(created.status, 200);
      assert.equal(created.data.path, '/Documents/Notes/plan.md');
      assert.equal(created.data.size, 18);
      assert.equal(typeof created.data.mtime, 'string');

      const read = await client.get(`/api/files/read?path=${q('/Documents/Notes/plan.md')}`);
      assert.equal(read.status, 200);
      assert.equal(read.data.content, 'line one\nline two\n');

      const overwritten = await client.put('/api/files/content', { path: '/Documents/Notes/plan.md', content: 'updated plan\n' });
      assert.equal(overwritten.status, 200);
      assert.equal(overwritten.data.size, 13);
      assert.equal((await client.get(`/api/files/read?path=${q('/Documents/Notes/plan.md')}`)).data.content, 'updated plan\n');

      assert.equal((await client.put('/api/files/content', { path: '/Documents/Notes', content: 'x' })).status, 400);
      assert.equal((await client.put('/api/files/content', { path: '/Documents/bad.txt', content: 42 })).status, 400);
      assert.equal((await client.get(`/api/files/read?path=${q('/Documents/Notes')}`)).status, 415);

      const deep = await client.put('/api/files/content', { path: '/Projects/new/deep/file.txt', content: 'deep' });
      assert.equal(deep.status, 200);
      assert.equal((await client.get(`/api/files/read?path=${q('/Projects/new/deep/file.txt')}`)).data.content, 'deep');

      await client.put('/api/files/content', { path: '/Documents/alpha.txt', content: 'alpha' });
      const docs = await client.get('/api/files/list?path=%2FDocuments');
      assert.equal(docs.status, 200);
      assert.equal(docs.data.entries[0].type, 'folder');
      assert.equal(docs.data.entries[0].name, 'Notes');
      for (let i = 1; i < docs.data.entries.length; i += 1) assert.equal(docs.data.entries[i].type, 'file');
      const sortedFiles = docs.data.entries.filter((e) => e.type === 'file').sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      assert.deepEqual(docs.data.entries.slice(1).map((e) => e.name), sortedFiles.map((e) => e.name));
      const entry = docs.data.entries.find((e) => e.name === 'alpha.txt');
      assert.deepEqual(Object.keys(entry).sort(), ['ext', 'kind', 'mtime', 'name', 'path', 'size', 'starred', 'type'].sort());
      assert.equal(entry.kind, 'text');
      assert.equal(entry.path, '/Documents/alpha.txt');
    });

    await t.test('raw uploads, download content, range requests and inline safety', async () => {
      const up = await client.req('POST', `/api/files/upload?path=%2FDownloads&name=${q('Reports/Q4 notes.txt')}`, {
        raw: 'Quarterly report\n',
        headers: { 'content-type': 'text/plain' },
      });
      assert.equal(up.status, 201);
      assert.equal(up.data.path, '/Downloads/Reports/Q4 notes.txt');
      assert.equal(up.data.size, 17);
      assert.equal((await client.get(`/api/files/read?path=${q('/Downloads/Reports/Q4 notes.txt')}`)).data.content, 'Quarterly report\n');

      // A .json upload with a JSON content type must stay raw and must not be parsed by express.json().
      const jsonUp = await client.req('POST', `/api/files/upload?path=%2FDownloads&name=data.json`, {
        raw: '{"hello":1}',
        headers: { 'content-type': 'application/json' },
      });
      assert.equal(jsonUp.status, 201);
      assert.equal(jsonUp.data.size, 11);
      assert.equal((await client.get(`/api/files/read?path=${q('/Downloads/data.json')}`)).data.content, '{"hello":1}');

      const binary = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]);
      const binUp = await client.req('POST', `/api/files/upload?path=%2FDownloads&name=pixel.bin`, { raw: binary, headers: { 'content-type': 'application/octet-stream' } });
      assert.equal(binUp.status, 201);
      assert.equal((await client.get(`/api/files/read?path=${q('/Downloads/pixel.bin')}`)).status, 415);
      const inlineBin = await client.get(`/api/files/content?path=${q('/Downloads/pixel.bin')}&inline=1`);
      assert.equal(inlineBin.status, 200);
      assert.deepEqual(inlineBin.buf, binary);

      const overwrite = await client.req('POST', `/api/files/upload?path=%2FDownloads&name=${q('Reports/Q4 notes.txt')}`, {
        raw: 'Quarterly report version two\n',
        headers: { 'content-type': 'text/plain' },
      });
      assert.equal(overwrite.status, 201);
      assert.equal(overwrite.data.size, 29);

      assert.equal((await client.req('POST', `/api/files/upload?path=${q('/Documents/alpha.txt')}&name=x`, { raw: 'x' })).status, 400);
      assert.equal((await client.req('POST', `/api/files/upload?path=%2FDocuments&name=Notes`, { raw: 'x' })).status, 400);
      const rootUpload = await client.req('POST', '/api/files/upload?name=no-path.txt', { raw: 'root' });
      assert.equal(rootUpload.status, 201);
      assert.equal(rootUpload.data.path, '/no-path.txt');
      assert.equal((await client.del(`/api/files?path=${q('/no-path.txt')}`)).status, 200);

      const attachment = await client.get(`/api/files/content?path=${q('/Downloads/Reports/Q4 notes.txt')}`);
      assert.equal(attachment.status, 200);
      assert.match(attachment.headers.get('content-disposition'), /^attachment;/);
      assert.match(attachment.headers.get('content-disposition'), /filename\*=UTF-8''Q4%20notes\.txt/);
      assert.equal(attachment.buf.toString('utf8'), 'Quarterly report version two\n');

      const inline = await client.get(`/api/files/content?path=${q('/Downloads/Reports/Q4 notes.txt')}&inline=1`);
      assert.match(inline.headers.get('content-disposition'), /^inline;/);
      const range = await client.get(`/api/files/content?path=${q('/Downloads/Reports/Q4 notes.txt')}&inline=1`, { headers: { range: 'bytes=0-8' } });
      assert.equal(range.status, 206);
      assert.equal(range.buf.toString('utf8'), 'Quarterly');
      assert.match(range.headers.get('content-range'), /^bytes 0-8\/29$/);
      assert.equal(range.headers.get('accept-ranges'), 'bytes');

      const htmlUp = await client.req('POST', `/api/files/upload?path=%2FDownloads&name=page.html`, {
        raw: '<!doctype html><script>alert(1)</script>',
        headers: { 'content-type': 'text/html' },
      });
      assert.equal(htmlUp.status, 201);
      const inlineHtml = await client.get(`/api/files/content?path=${q('/Downloads/page.html')}&inline=1`);
      assert.match(inlineHtml.headers.get('content-security-policy'), /(^|; )sandbox(;|$)/);
      const attachHtml = await client.get(`/api/files/content?path=${q('/Downloads/page.html')}`);
      assert.doesNotMatch(attachHtml.headers.get('content-security-policy'), /(^|; )sandbox(;|$)/);
    });

    await t.test('move, copy and stars', async () => {
      assert.equal((await client.post('/api/files/star', { path: '/Documents/Notes/plan.md', starred: true })).status, 200);
      let stat = await client.get(`/api/files/stat?path=${q('/Documents/Notes/plan.md')}`);
      assert.equal(stat.data.starred, true);
      const docs = await client.get('/api/files/list?path=%2FDocuments');
      assert.equal(docs.data.entries.find((e) => e.name === 'Notes').starred, false);

      const moved = await client.post('/api/files/move', { from: '/Documents/Notes', to: '/Projects/NotesArchive' });
      assert.equal(moved.status, 200);
      assert.deepEqual(moved.data, { path: '/Projects/NotesArchive' });
      assert.equal((await client.get(`/api/files/stat?path=${q('/Documents/Notes/plan.md')}`)).status, 404);
      assert.equal((await client.get(`/api/files/read?path=${q('/Projects/NotesArchive/plan.md')}`)).data.content, 'updated plan\n');
      stat = await client.get(`/api/files/stat?path=${q('/Projects/NotesArchive/plan.md')}`);
      assert.equal(stat.data.starred, true);

      assert.equal((await client.post('/api/files/move', { from: '/Projects/NotesArchive', to: '/Projects/NotesArchive/sub' })).status, 400);
      assert.equal((await client.post('/api/files/move', { from: '/Projects/NotesArchive', to: '/Projects/NotesArchive' })).status, 200);
      await client.post('/api/files/folder', { path: '/Projects/Other' });
      assert.equal((await client.post('/api/files/move', { from: '/Projects/NotesArchive', to: '/Projects/Other' })).status, 409);
      assert.equal((await client.post('/api/files/move', { from: '/Missing', to: '/Elsewhere' })).status, 404);
      assert.equal((await client.post('/api/files/move', { from: '/Missing', to: '/Missing' })).status, 404);
      assert.equal((await client.post('/api/files/move', { from: '/', to: '/Elsewhere' })).status, 400);
      await client.del('/api/files?path=%2FProjects%2FOther');

      const copied = await client.post('/api/files/copy', { from: '/Projects/NotesArchive', to: '/Documents/NotesCopy' });
      assert.equal(copied.status, 200);
      assert.equal((await client.get(`/api/files/read?path=${q('/Documents/NotesCopy/plan.md')}`)).data.content, 'updated plan\n');
      assert.equal((await client.get(`/api/files/stat?path=${q('/Projects/NotesArchive/plan.md')}`)).status, 200);
      assert.equal((await client.get(`/api/files/stat?path=${q('/Documents/NotesCopy/plan.md')}`)).data.starred, false);
      assert.equal((await client.post('/api/files/copy', { from: '/Projects/NotesArchive', to: '/Documents/NotesCopy' })).status, 409);
      assert.equal((await client.post('/api/files/copy', { from: '/Projects/NotesArchive', to: '/Projects/NotesArchive/inside' })).status, 400);
      assert.equal((await client.post('/api/files/copy', { from: '/Projects/NotesArchive', to: '/Projects/NotesArchive' })).status, 400);
      assert.equal((await client.post('/api/files/copy', { from: '/Nope', to: '/Nope2' })).status, 404);

      assert.equal((await client.post('/api/files/star', { path: '/Documents/NotesCopy/plan.md', starred: true })).status, 200);
      assert.equal((await client.get(`/api/files/stat?path=${q('/Documents/NotesCopy/plan.md')}`)).data.starred, true);
      assert.equal((await client.post('/api/files/star', { path: '/Documents/NotesCopy/plan.md', starred: false })).status, 200);
      assert.equal((await client.get(`/api/files/stat?path=${q('/Documents/NotesCopy/plan.md')}`)).data.starred, false);
      assert.equal((await client.post('/api/files/star', { path: '/missing.txt', starred: true })).status, 404);
      assert.equal((await client.post('/api/files/star', { path: '/Documents/alpha.txt', starred: 'yes' })).status, 400);
    });

    await t.test('search, recent files and storage', async () => {
      const plan = await client.get('/api/files/search?q=plan');
      assert.equal(plan.status, 200);
      assert.equal(plan.data.query, 'plan');
      const planPaths = plan.data.results.map((r) => r.path);
      assert.ok(planPaths.includes('/Projects/NotesArchive/plan.md'));
      assert.ok(planPaths.includes('/Documents/NotesCopy/plan.md'));

      const content = await client.get('/api/files/search?q=updated');
      assert.equal(content.status, 200);
      const withSnippet = content.data.results.find((r) => r.path === '/Projects/NotesArchive/plan.md');
      assert.ok(withSnippet);
      assert.match(withSnippet.snippet, /updated plan/);

      const folder = await client.get('/api/files/search?q=NotesArch');
      assert.ok(folder.data.results.some((r) => r.path === '/Projects/NotesArchive' && r.type === 'folder'));

      const report = await client.get('/api/files/search?q=Quarterly');
      assert.ok(report.data.results.some((r) => r.path === '/Downloads/Reports/Q4 notes.txt'));

      const binText = Buffer.concat([Buffer.from('zzbinaryclue'), Buffer.from([0, 1, 2, 3]), Buffer.from(' more')]);
      await client.req('POST', `/api/files/upload?path=%2FDownloads&name=blob.bin`, { raw: binText });
      const binaryHit = await client.get('/api/files/search?q=zzbinaryclue');
      assert.equal(binaryHit.data.results.length, 0);

      const empty = await client.get('/api/files/search?q=%20%20');
      assert.deepEqual(empty.data, { query: '', results: [] });
      const limited = await client.get('/api/files/search?q=plan&limit=1');
      assert.equal(limited.data.results.length, 1);
      const weirdLimit = await client.get('/api/files/search?q=plan&limit=9999');
      assert.ok(weirdLimit.data.results.length <= 100);

      const recent = await client.get('/api/files/recent?limit=4');
      assert.equal(recent.status, 200);
      assert.ok(recent.data.results.length <= 4);
      assert.ok(recent.data.results.every((r) => r.type === 'file'));
      for (let i = 1; i < recent.data.results.length; i += 1) {
        assert.ok(Date.parse(recent.data.results[i - 1].mtime) >= Date.parse(recent.data.results[i].mtime));
      }

      const storage = await client.get('/api/storage');
      assert.equal(storage.status, 200);
      assert.ok(storage.data.used > 0);
      assert.ok(storage.data.fileCount >= 8);
      assert.ok(storage.data.folderCount >= 6);
      assert.ok(Number.isInteger(storage.data.total));
      assert.ok(Number.isInteger(storage.data.available));
    });

    await t.test('trash: delete, restore with conflict names, permanent delete and empty', async () => {
      const delFolder = await client.del(`/api/files?path=${q('/Documents/NotesCopy')}`);
      assert.equal(delFolder.status, 200);
      assert.equal(delFolder.data.trashed, true);
      assert.equal(delFolder.data.name, 'NotesCopy');
      assert.equal((await client.get(`/api/files/stat?path=${q('/Documents/NotesCopy')}`)).status, 404);

      let trash = await client.get('/api/trash');
      assert.equal(trash.status, 200);
      const folderItem = trash.data.items.find((i) => i.id === delFolder.data.trashId);
      assert.ok(folderItem);
      assert.equal(folderItem.kind, 'folder');
      assert.equal(folderItem.originalPath, '/Documents/NotesCopy');
      assert.ok(folderItem.size > 0);

      const restored = await client.post('/api/trash/restore', { id: folderItem.id });
      assert.equal(restored.status, 200);
      assert.deepEqual(restored.data, { path: '/Documents/NotesCopy', name: 'NotesCopy' });
      assert.equal((await client.get(`/api/files/read?path=${q('/Documents/NotesCopy/plan.md')}`)).data.content, 'updated plan\n');

      const delStarred = await client.del(`/api/files?path=${q('/Projects/NotesArchive')}`);
      assert.equal(delStarred.status, 200);
      const starredGone = await client.get(`/api/files/stat?path=${q('/Projects/NotesArchive/plan.md')}`);
      assert.equal(starredGone.status, 404);
      await client.post('/api/files/folder', { path: '/Projects/NotesArchive' });
      const conflictRestore = await client.post('/api/trash/restore', { id: delStarred.data.trashId });
      assert.equal(conflictRestore.status, 200);
      assert.deepEqual(conflictRestore.data, { path: '/Projects/NotesArchive (restored)', name: 'NotesArchive (restored)' });
      assert.equal((await client.get(`/api/files/read?path=${q('/Projects/NotesArchive (restored)/plan.md')}`)).data.content, 'updated plan\n');
      assert.equal((await client.get(`/api/files/stat?path=${q('/Projects/NotesArchive (restored)/plan.md')}`)).data.starred, false);

      // Two items with the same original file name restore to "(restored)" and "(restored 2)".
      await client.put('/api/files/content', { path: '/Downloads/dup.txt', content: 'first' });
      const dupFirst = await client.del(`/api/files?path=${q('/Downloads/dup.txt')}`);
      await client.put('/api/files/content', { path: '/Downloads/dup.txt', content: 'second' });
      const dupSecond = await client.del(`/api/files?path=${q('/Downloads/dup.txt')}`);
      await client.put('/api/files/content', { path: '/Downloads/dup.txt', content: 'blocker' });
      const restoreFirst = await client.post('/api/trash/restore', { id: dupFirst.data.trashId });
      assert.equal(restoreFirst.data.path, '/Downloads/dup (restored).txt');
      const restoreSecond = await client.post('/api/trash/restore', { id: dupSecond.data.trashId });
      assert.equal(restoreSecond.data.path, '/Downloads/dup (restored 2).txt');
      assert.equal((await client.get(`/api/files/read?path=${q('/Downloads/dup.txt')}`)).data.content, 'blocker');
      assert.equal((await client.get(`/api/files/read?path=${q('/Downloads/dup (restored).txt')}`)).data.content, 'first');
      assert.equal((await client.get(`/api/files/read?path=${q('/Downloads/dup (restored 2).txt')}`)).data.content, 'second');

      // File name conflicts keep the extension.
      const delFile = await client.del(`/api/files?path=${q('/Documents/alpha.txt')}`);
      assert.equal(delFile.status, 200);
      await client.put('/api/files/content', { path: '/Documents/alpha.txt', content: 'new alpha' });
      const fileRestore = await client.post('/api/trash/restore', { id: delFile.data.trashId });
      assert.equal(fileRestore.status, 200);
      assert.equal(fileRestore.data.path, '/Documents/alpha (restored).txt');
      assert.equal(fileRestore.data.name, 'alpha (restored).txt');

      const trashBefore = await client.get('/api/trash');
      const toPurge = trashBefore.data.items[0];
      assert.ok(toPurge);
      assert.equal((await client.del(`/api/trash/${encodeURIComponent(toPurge.id)}`)).status, 204);
      assert.equal((await client.del(`/api/trash/${encodeURIComponent(toPurge.id)}`)).status, 404);
      assert.equal((await client.post('/api/trash/restore', { id: 'not-a-real-id' })).status, 404);

      await client.del(`/api/files?path=${q('/Downloads/blob.bin')}`);
      assert.equal((await client.del('/api/trash')).status, 204);
      assert.deepEqual((await client.get('/api/trash')).data.items, []);
      assert.equal((await client.del('/api/files?path=%2F')).status, 400);
      assert.equal((await client.del('/api/files?path=%2Fmissing-thing')).status, 404);

      // Verify payloads really left the trash directory.
      const trashDir = await fsp.readdir(path.join(harness.dataDir, 'trash'));
      assert.deepEqual(trashDir, []);
    });

    await t.test('apps install/uninstall guards and preference merging', async () => {
      const apps = await client.get('/api/apps');
      assert.equal(apps.status, 200);
      assert.deepEqual(apps.data.core, CORE_APPS);
      assert.deepEqual(apps.data.optional, ['calculator', 'paint']);
      assert.deepEqual(apps.data.installed, CORE_APPS);

      let res = await client.post('/api/apps/install', { appId: 'calculator' });
      assert.equal(res.status, 200);
      assert.deepEqual(res.data.installed, [...CORE_APPS, 'calculator']);
      res = await client.post('/api/apps/install', { appId: 'calculator' });
      assert.deepEqual(res.data.installed, [...CORE_APPS, 'calculator']);
      res = await client.post('/api/apps/uninstall', { appId: 'paint' });
      assert.equal(res.status, 200);
      assert.deepEqual(res.data.installed, [...CORE_APPS, 'calculator']);
      assert.equal((await client.post('/api/apps/uninstall', { appId: 'calculator' })).status, 200);
      assert.equal((await client.post('/api/apps/uninstall', { appId: 'files' })).status, 400);
      assert.equal((await client.post('/api/apps/install', { appId: 'malware' })).status, 400);
      assert.equal((await client.post('/api/apps/uninstall', { appId: 'malware' })).status, 400);
      assert.equal((await client.post('/api/apps/install', { appId: 7 })).status, 400);
      const after = await client.get('/api/apps');
      assert.deepEqual(after.data.installed, CORE_APPS);

      assert.deepEqual((await client.get('/api/prefs')).data, { prefs: {} });
      let prefs = await client.put('/api/prefs', { prefs: { wallpaper: 'aurora', accent: 'amber' } });
      assert.equal(prefs.status, 200);
      assert.deepEqual(prefs.data.prefs, { wallpaper: 'aurora', accent: 'amber' });
      prefs = await client.put('/api/prefs', { prefs: { accent: 'teal' } });
      assert.deepEqual(prefs.data.prefs, { wallpaper: 'aurora', accent: 'teal' });
      assert.deepEqual((await client.get('/api/prefs')).data.prefs, { wallpaper: 'aurora', accent: 'teal' });
      assert.equal((await client.put('/api/prefs', { prefs: ['no'] })).status, 400);
      assert.equal((await client.put('/api/prefs', { prefs: 'no' })).status, 400);
      assert.equal((await client.put('/api/prefs', { prefs: { huge: 'x'.repeat(40000) } })).status, 413);

      const polluted = await client.req('PUT', '/api/prefs', {
        raw: '{"prefs":{"__proto__":{"polluted":true},"theme":"dusk"}}',
        headers: { 'content-type': 'application/json' },
      });
      assert.equal(polluted.status, 200);
      assert.equal(polluted.data.prefs.theme, 'dusk');
      assert.equal({}.polluted, undefined);
      assert.equal(Object.getPrototypeOf(polluted.data.prefs), Object.prototype);
    });

    await t.test('password change, session invalidation, login/logout', async () => {
      const second = new Client(base);
      const login = await second.post('/api/login', { username: 'OWNER', password: slash });
      assert.equal(login.status, 200);
      assert.equal(login.data.user.username, 'owner');
      second.csrf = login.data.csrfToken;
      assert.equal((await second.get('/api/me')).status, 200);

      assert.equal((await client.post('/api/account/password', { currentPassword: 'wrong password', newPassword: 'new correct horse' })).status, 400);
      assert.equal((await client.post('/api/account/password', { currentPassword: slash, newPassword: 'short' })).status, 400);
      const changed = await client.post('/api/account/password', { currentPassword: slash, newPassword: 'new correct horse' });
      assert.equal(changed.status, 204);

      // Current session survives; other sessions are invalidated.
      assert.equal((await client.get('/api/me')).status, 200);
      assert.equal((await second.get('/api/me')).status, 401);

      const oldLogin = await new Client(base).post('/api/login', { username: 'owner', password: slash });
      assert.equal(oldLogin.status, 401);
      const login2 = new Client(base);
      const newLogin = await login2.post('/api/login', { username: 'owner', password: 'new correct horse' });
      assert.equal(newLogin.status, 200);
      login2.csrf = newLogin.data.csrfToken;
      assert.equal((await login2.get('/api/me')).status, 200);

      const logout = await login2.req('POST', '/api/logout', { csrf: false });
      assert.equal(logout.status, 204);
      assert.equal(login2.cookie, '');
      assert.equal((await login2.get('/api/me')).status, 401);
      assert.equal((await login2.req('POST', '/api/files/folder', { json: { path: '/nope' } })).status, 401);

      assert.equal((await client.get('/api/me')).status, 200);
      const anonymous = await new Client(base).get('/api/files/list?path=%2F');
      assert.equal(anonymous.status, 401);
    });
  } finally {
    await harness.close();
  }
});

test('login failures are rate limited', async () => {
  const harness = await bootApp();
  const client = new Client(harness.base);
  try {
    await client.post('/api/setup', { username: 'owner', password: 'correct horse battery' });
    for (let i = 0; i < 10; i += 1) {
      const res = await new Client(harness.base).post('/api/login', { username: 'ghost', password: 'wrong-password' });
      assert.equal(res.status, 401);
    }
    const limited = await new Client(harness.base).post('/api/login', { username: 'ghost', password: 'wrong-password' });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.match(limited.data.error, /Too many/i);

    // A different username is not affected by the limiter.
    const other = await new Client(harness.base).post('/api/login', { username: 'owner', password: 'correct horse battery' });
    assert.equal(other.status, 200);
  } finally {
    await harness.close();
  }
});

test('upload size limits are enforced for declared and streamed bodies', async () => {
  const harness = await bootApp({ maxUploadBytes: 64, maxUploadMb: 0.000061 });
  const client = new Client(harness.base);
  try {
    const setup = await client.post('/api/setup', { username: 'owner', password: 'correct horse battery' });
    client.csrf = setup.data.csrfToken;

    const tooBig = await client.req('POST', `/api/files/upload?path=%2FDownloads&name=big.txt`, {
      raw: 'a'.repeat(100),
      headers: { 'content-type': 'text/plain' },
    });
    assert.equal(tooBig.status, 413);
    assert.match(tooBig.data.error, /Maximum upload size/);

    const ok = await client.req('POST', `/api/files/upload?path=%2FDownloads&name=small.txt`, {
      raw: 'a'.repeat(32),
      headers: { 'content-type': 'text/plain' },
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.size, 32);

    // Streamed body without content-length: the transform-style limiter must stop it.
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('b'.repeat(40)));
        controller.enqueue(new TextEncoder().encode('c'.repeat(80)));
        controller.close();
      },
    });
    const streamed = await fetch(`${harness.base}/api/files/upload?path=%2FDownloads&name=streamed.txt`, {
      method: 'POST',
      headers: { cookie: client.cookie, 'x-csrf-token': client.csrf },
      body: stream,
      duplex: 'half',
    });
    assert.equal(streamed.status, 413);
    const streamedBody = await streamed.json();
    assert.match(streamedBody.error, /Maximum upload size/);

    const list = await client.get('/api/files/list?path=%2FDownloads');
    assert.deepEqual(list.data.entries.map((e) => e.name), ['small.txt']);
    assert.equal((await client.req('POST', `/api/files/upload?path=%2FDownloads&name=small2.txt`, { raw: 'ok' })).status, 201);

    // No temporary files should leak into the user-visible tree or tmp directory.
    const root = await client.get('/api/files/list?path=%2FDownloads');
    assert.deepEqual(root.data.entries.map((e) => e.name).sort(), ['small.txt', 'small2.txt']);
    const tmpDir = await fsp.readdir(path.join(harness.dataDir, 'tmp'));
    assert.deepEqual(tmpDir, []);
  } finally {
    await harness.close();
  }
});

test('JSON body errors and large editor content', async () => {
  const harness = await bootApp();
  const client = new Client(harness.base);
  try {
    const setup = await client.post('/api/setup', { username: 'owner', password: 'correct horse battery' });
    client.csrf = setup.data.csrfToken;

    const malformed = await client.req('POST', '/api/files/folder', {
      raw: '{"path":',
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(malformed.status, 400);
    assert.match(malformed.data.error, /valid JSON/);

    const tooLarge = await client.req('PUT', '/api/files/content', {
      raw: JSON.stringify({ path: '/Documents/huge.txt', content: 'x'.repeat(5 * 1024 * 1024 + 10) }),
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(tooLarge.status, 413);

    const justRight = 'y'.repeat(1000);
    const saved = await client.put('/api/files/content', { path: '/Documents/ok.txt', content: justRight });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.size, 1000);
    assert.equal((await client.get(`/api/files/read?path=${q('/Documents/ok.txt')}`)).data.content, justRight);
  } finally {
    await harness.close();
  }
});
