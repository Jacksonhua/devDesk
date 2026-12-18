import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WorkflowError } from './issue.mjs';
import { renderBoard } from './render.mjs';
import { createWorkflow } from './workflow.mjs';

const MAX_BODY = 64 * 1024;
const DEFAULT_PORT = 4317;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, contentType, body) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; img-src data:; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(body);
}

function sendJson(res, status, payload) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(payload));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return reject(new HttpError(413, '请求体过大'));
      if (!size) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          return reject(new HttpError(400, '请求必须为 JSON 对象'));
        }
        resolve(value);
      } catch {
        reject(new HttpError(400, '请求不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function statusForError(error) {
  if (error instanceof HttpError) return error.status;
  if (error instanceof WorkflowError) {
    if (error.code === 'NOT_FOUND') return 404;
    if (error.code === 'ROLLBACK_FAILED' || error.code === 'GIT_ERROR' || error.code === 'TRACKER_WRITE_FAILED') return 500;
    if (['INVALID_INPUT', 'INVALID_SLUG', 'INVALID_CRITERION'].includes(error.code)) return 400;
    return 409;
  }
  return 500;
}

export function createRequestHandler({ repoRoot }) {
  const workflow = createWorkflow({ repoRoot });
  return async function handler(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/') {
        const html = renderBoard(workflow.getView(), { live: true });
        return send(res, 200, 'text/html; charset=utf-8', html);
      }
      if (req.method === 'POST') {
        if (!url.pathname.startsWith('/api/tasks')) throw new HttpError(404, '接口不存在');
        if (req.headers['x-devdesk-board'] !== '1') throw new HttpError(403, '缺少本地看板请求标记');
        if (req.headers.origin && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(req.headers.origin)) {
          throw new HttpError(403, '只接受来自本机看板的请求');
        }
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
          throw new HttpError(415, '请求 Content-Type 必须是 application/json');
        }
        const body = await readJson(req);
        if (url.pathname === '/api/tasks') {
          const view = workflow.createTask(body);
          return sendJson(res, 201, { ok: true, view });
        }
        const criteria = /^\/api\/tasks\/(\d{4})\/criteria\/(\d+)$/.exec(url.pathname);
        if (criteria) {
          if (typeof body.checked !== 'boolean') throw new HttpError(400, 'checked 必须是布尔值');
          const view = workflow.setCriterion(Number(criteria[1]), Number(criteria[2]), body.checked);
          return sendJson(res, 200, { ok: true, view });
        }
        const action = /^\/api\/tasks\/(\d{4})\/(start|complete)$/.exec(url.pathname);
        if (action) {
          const view = action[2] === 'start'
            ? workflow.startTask(Number(action[1]))
            : workflow.completeTask(Number(action[1]));
          return sendJson(res, 200, { ok: true, view });
        }
      }
      throw new HttpError(404, '接口不存在');
    } catch (error) {
      const status = statusForError(error);
      const message = error instanceof WorkflowError || error instanceof HttpError
        ? error.message
        : '本地看板服务内部错误';
      if (status === 500 && !(error instanceof WorkflowError)) console.error('[task-board]', error);
      if (!res.headersSent) sendJson(res, status, { ok: false, error: message });
      else res.end();
    }
  };
}

export function startServer({ repoRoot = process.cwd(), port = DEFAULT_PORT, host = '127.0.0.1', quiet = false } = {}) {
  if (host !== '127.0.0.1') throw new Error('任务看板只允许监听 127.0.0.1');
  const server = http.createServer(createRequestHandler({ repoRoot }));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const actualPort = server.address().port;
      const url = `http://127.0.0.1:${actualPort}/`;
      if (!quiet) console.log(`DevDesk task board: ${url}`);
      resolve({
        server,
        url,
        close: () => new Promise((done, fail) => server.close((error) => error ? fail(error) : done())),
      });
    });
  });
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMain()) {
  const args = process.argv.slice(2);
  let port = Number(process.env.PORT) || DEFAULT_PORT;
  const portAt = args.indexOf('--port');
  if (portAt !== -1) port = Number(args[portAt + 1]);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('端口必须是 0–65535 的整数');
    process.exit(1);
  }
  startServer({ repoRoot: process.cwd(), port }).then(({ server, url }) => {
    console.log('Press Ctrl+C to stop. This server only accepts loopback connections.');
    const stop = () => server.close(() => process.exit(0));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }).catch((error) => {
    console.error(`无法启动任务看板：${error.message}`);
    process.exit(1);
  });
}
