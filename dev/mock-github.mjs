// An in-memory stand-in for the few GitHub API calls the app makes. Used by the tests and `npm run dev`.
import { createHash } from 'node:crypto';

export const TEST_KEY = 'test-key';
export const blobSha = (text) => {
  const b = Buffer.from(text);
  return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
};

export class MockGitHub {
  constructor(text = null) {
    this.first = this.text = text; this.offline = false; this.stale = null; this.dropReply = false; this.beforeWrite = null; this.messages = [];
  }

  handle(method, path, headers, body) {
    const auth = headers.authorization ?? headers.Authorization;
    if (auth !== `Bearer ${TEST_KEY}`) return [401, { message: 'Bad credentials' }];
    const m = path.match(/^\/repos\/([^/]+)\/([^/]+)(?:\/(contents|git\/blobs|commits)(?:\/([^?]+))?)?/);
    if (!m || m[2] === 'missing') return [404, { message: 'Not Found' }];
    if (!m[3]) return [200, { full_name: `${m[1]}/${m[2]}`, private: m[2] !== 'public' }];
    if (m[3] === 'commits') return [200, [{ sha: 'latest' }, { sha: 'first' }]];
    const text = path.endsWith('?ref=first') ? this.first : this.stale ?? this.text;
    if (method === 'GET') {
      if (text === null) return [404, { message: 'Not Found' }];
      const b64 = Buffer.from(text).toString('base64');
      if (m[3] === 'git/blobs') return [200, { sha: m[4], encoding: 'base64', content: b64 }];
      const big = Buffer.byteLength(text) > 1024 * 1024;
      return [200, { sha: blobSha(text), encoding: big ? 'none' : 'base64', content: big ? '' : b64.replace(/.{60}/g, '$&\n') }];
    }
    this.beforeWrite?.();
    const { content, sha, message } = JSON.parse(body);
    if (this.text !== null && !sha) return [422, { message: 'Invalid request. "sha" wasn\'t supplied.' }];
    if (this.text !== null && sha !== blobSha(this.text)) return [409, { message: 'does not match' }];
    this.text = Buffer.from(content, 'base64').toString();
    this.messages.push(message);
    return [200, { content: { sha: blobSha(this.text) } }];
  }

  fetch = async (url, { method = 'GET', headers = {}, body } = {}) => {
    if (this.offline) throw new TypeError('Failed to fetch');
    const [status, json] = this.handle(method, new URL(url).pathname + new URL(url).search, headers, body);
    if (this.dropReply && method === 'PUT') { this.dropReply = false; throw new TypeError('Failed to fetch'); }
    return new Response(JSON.stringify(json), { status });
  };
}
