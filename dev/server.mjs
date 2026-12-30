// Local test server: the app plus a pretend GitHub that keeps the file in memory.
// Usage: node dev/server.mjs [bookmarks.json [its first version]]   Sign in with any owner and repo, and the key "test-key".
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MockGitHub } from './mock-github.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const github = new MockGitHub(process.argv[2] ? readFileSync(process.argv[2], 'utf8') : null);
if (process.argv[3]) github.first = readFileSync(process.argv[3], 'utf8');
const port = process.env.PORT ?? 8787;

createServer(async (req, res) => {
  const { pathname, search } = new URL(req.url, 'http://x');
  const path = decodeURIComponent(pathname);
  let body = ''; for await (const c of req) body += c;
  if (path === '/dev/file') { // read, or replace as if another device had saved
    if (req.method === 'PUT') github.text = body;
    return res.end(github.text ?? '');
  }
  if (path === '/dev/offline') { github.offline = body === 'true'; return res.end(String(github.offline)); }
  if (path.startsWith('/api/')) {
    if (github.offline) return req.socket.destroy();
    const [status, json] = github.handle(req.method, path.slice(4) + search, req.headers, body);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(json));
  }
  const file = normalize(join(root, path === '/' ? 'index.html' : path));
  if (!file.startsWith(root) || file.includes(`${sep}.git`) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': `${types[extname(file)] ?? 'text/plain'}; charset=utf-8`, 'Cache-Control': 'no-cache' });
  res.end(readFileSync(file));
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
