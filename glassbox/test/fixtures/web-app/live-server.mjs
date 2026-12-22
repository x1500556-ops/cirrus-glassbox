// Dependency-free server used by the behavior-probe tests. It serves the same page and API.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const NOTES = [
  { id: 'n1', title: 'Quarterly report', body: 'Revenue grew in every region this quarter.' },
  { id: 'n2', title: 'Hiring plan', body: 'The report recommends two engineers for the platform team.' },
  { id: 'n3', title: 'Garden notes', body: 'Water the tomatoes on Tuesday and prune the basil.' },
];

export function startServer(port = 0) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/search') {
        const q = String(url.searchParams.get('q') ?? '').toLowerCase().trim();
        const items = NOTES.map((note) => {
          let score = 0;
          for (const term of q.split(/\s+/).filter(Boolean)) {
            if (note.title.toLowerCase().includes(term)) score += 3;
            if (note.body.toLowerCase().includes(term)) score += 1;
          }
          return { ...note, snippet: note.body, score };
        }).filter((n) => n.score > 0).sort((a, b) => b.score - a.score);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items }));
        return;
      }
      const file = url.pathname === '/' ? 'public/index.html' : url.pathname === '/app.js' ? 'public/app.js' : null;
      if (!file) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(path.join(here, file)));
    });
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { url } = await startServer(Number(process.env.PORT) || 4173);
  console.log(`Northstar Notes test server: ${url}`);
}
