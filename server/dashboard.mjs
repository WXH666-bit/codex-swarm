import { createServer } from 'node:http';
import { open, realpath, readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { startOrReuse } from './dashboard-process.mjs';
import { listBoards, overview, messagesAfter, withBoard } from './store.mjs';
import { imageType } from './messages.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/board.css', ['board.css', 'text/css; charset=utf-8']],
  ['/board.js', ['board.js', 'text/javascript; charset=utf-8']],
  ['/board-view.mjs', ['board-view.mjs', 'text/javascript; charset=utf-8']],
  ['/relations.mjs', ['relations.mjs', 'text/javascript; charset=utf-8']],
  ['/worker.png', ['worker.png', 'image/png']],
  ['/coordinator.png', ['coordinator.png', 'image/png']],
  ['/text.mjs', ['text.mjs', 'text/javascript; charset=utf-8']],
]);
function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
async function sendImage(res, swarmId, id) {
  const row = withBoard(swarmId, false, db => db.prepare('SELECT path,dev,ino FROM screenshots WHERE id=?').get(id));
  if (!row || await realpath(row.path) !== row.path) throw new Error('找不到截图');
  const file = await open(row.path, 'r');
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || String(stat.dev) !== row.dev || String(stat.ino) !== row.ino) throw new Error('截图已移动');
    const header = Buffer.alloc(12);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    const type = imageType(header.subarray(0, bytesRead));
    if (!type) throw new Error('图片格式不支持');
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': String(stat.size) });
    await pipeline(file.createReadStream({ start: 0, autoClose: false }), res);
  } finally { await file.close(); }
}
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  try {
    if (req.headers.host !== '127.0.0.1:' + server.address().port) return json(res, 403, { error: '请求来源无效' });
    if (req.method !== 'GET') return json(res, 405, { error: '只读接口' });
    const url = new URL(req.url, 'http://127.0.0.1');
    const asset = assets.get(url.pathname);
    if (asset) {
      const body = await readFile(new URL('./web/' + asset[0], import.meta.url));
      res.writeHead(200, { 'Content-Type': asset[1] });
      return res.end(body);
    }
    if (url.pathname === '/health') return json(res, 200, { service: 'codex-swarm', pid: process.pid });
    if (url.pathname === '/api/swarms') {
      const history = listBoards();
      return json(res, 200, url.searchParams.get('include') === 'unavailable' ? history : history.boards);
    }
    const route = /^\/api\/swarms\/([0-9a-f-]+)(?:\/images\/([1-9]\d*))?$/.exec(url.pathname);
    if (!route) return json(res, 404, { error: '找不到资源' });
    if (route[2]) {
      if (url.search) return json(res, 400, { error: '仅接受已登记的截图编号' });
      return await sendImage(res, route[1], route[2]);
    }
    const since = Number(url.searchParams.get('since') ?? 0);
    if (!Number.isSafeInteger(since) || since < 0) return json(res, 400, { error: '无效游标' });
    const board = withBoard(route[1], false, db => ({
      ...overview(db, route[1]), messages: messagesAfter(db, since, 200),
      screenshots: db.prepare('SELECT id,seq,caption FROM screenshots ORDER BY seq,id').all(),
    }));
    json(res, 200, board);
  } catch (error) {
    if (res.headersSent) return res.destroy();
    json(res, 404, { error: '请求的资源不可用' });
  }
});

try {
  const info = await startOrReuse(() => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  }));
  process.send?.({ info });
} catch (error) {
  if (server.listening) server.close();
  if (process.send) process.send({ error: error.message });
  else console.error(error.message);
  process.exitCode = 1;
}
