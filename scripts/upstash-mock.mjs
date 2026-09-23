/**
 * Minimal Upstash REST API mock for local census runs.
 * Implements the path-based command format used by @upstash/redis:
 *   POST /{CMD}/{key}[/{value}...] → {"result": ...}
 *   POST /pipeline → {"result": [...]}
 *
 * Usage: KV_REST_API_URL=http://localhost:8079 KV_REST_API_TOKEN=mock node scripts/upstash-mock.mjs &
 */
import http from 'node:http';

const store = new Map(); // key → {value, expiresAt}

function ttlSet(key, value, exSec) {
  store.set(key, { value, expiresAt: exSec ? Date.now() + Number(exSec) * 1000 : null });
}
function ttlGet(key) {
  const e = store.get(key);
  if (!e) return null;
  if (e.expiresAt && e.expiresAt < Date.now()) { store.delete(key); return null; }
  return e.value;
}

function runCmd(args) {
  const cmd = (args[0] ?? '').toUpperCase();
  if (cmd === 'SET') {
    const key = args[1]; let value = args[2]; let ex = null;
    for (let i = 3; i < args.length - 1; i++) {
      if (args[i].toUpperCase() === 'EX') { ex = args[i + 1]; break; }
    }
    ttlSet(key, value, ex);
    return 'OK';
  }
  if (cmd === 'GET') return ttlGet(args[1]);
  if (cmd === 'HSET') {
    const key = args[1]; const map = ttlGet(key) ?? {};
    for (let i = 2; i < args.length - 1; i += 2) map[args[i]] = args[i + 1];
    ttlSet(key, map, null); return Object.keys(map).length;
  }
  if (cmd === 'HGET') { const m = ttlGet(args[1]); return m ? (m[args[2]] ?? null) : null; }
  if (cmd === 'HGETALL') { const m = ttlGet(args[1]); return m ?? {}; }
  if (cmd === 'EXPIRE') {
    const e = store.get(args[1]);
    if (e) { e.expiresAt = Date.now() + Number(args[2]) * 1000; return 1; }
    return 0;
  }
  if (cmd === 'DEL') { store.delete(args[1]); return 1; }
  if (cmd === 'EXISTS') return ttlGet(args[1]) !== null ? 1 : 0;
  if (cmd === 'KEYS') {
    const pat = new RegExp('^' + args[1].replace(/\*/g, '.*') + '$');
    return [...store.keys()].filter(k => pat.test(k) && ttlGet(k) !== null);
  }
  if (cmd === 'LRANGE') return [];
  return null;
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
  let body = '';
  for await (const chunk of req) body += chunk;

  const parts = decodeURIComponent(req.url).split('/').filter(Boolean);

  let result;
  try {
    if (parts[0] === 'pipeline' || parts[0] === 'multi-exec') {
      const cmds = JSON.parse(body);
      const pipeResult = cmds.map(cmd => ({ result: runCmd(cmd) }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(pipeResult));
      return;
    } else {
      // Path-encoded command: /CMD/key[/value...]
      const bodyParsed = body ? (() => { try { return JSON.parse(body); } catch { return null; } })() : null;
      const args = bodyParsed !== null ? [parts[0], ...Array.isArray(bodyParsed) ? bodyParsed : [bodyParsed]] : parts;
      result = runCmd(args);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ result }));
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(e) }));
  }
});

const PORT = process.env.MOCK_PORT || 8079;
server.listen(PORT, () => console.log(`upstash-mock listening on :${PORT}`));
