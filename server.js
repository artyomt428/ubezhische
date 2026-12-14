'use strict';
/*
 * Сервер «Убежища»: статика, REST для паков и WebSocket для мультиплеера.
 *   node server.js            — порт 3000 (или PORT из окружения)
 * Переменные окружения: PORT, HOST, USER_PACKS_DIR (куда сохранять опубликованные паки).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { Room, GameError } = require('./src/room');
const { PackStore } = require('./src/packs');
const Core = require('./public/js/pack-core.js');

const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2'
};

function createServer({ packsDir = path.join(__dirname, 'packs'), userPacksDir } = {}) {
  const store = new PackStore(packsDir, { userDir: userPacksDir });
  const rooms = new Map();
  const startedAt = Date.now();

  // ---------- HTTP ----------
  function sendJson(res, code, data) {
    res.writeHead(code, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }
  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('Слишком большой файл (максимум 3 МБ)')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async function api(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean); // ['api', 'packs', id?]
    // выгрузка паков одним файлом: опубликованные, с ?all=1 — вместе со встроенными
    if (parts[1] === 'export' && parts.length === 2 && req.method === 'GET') {
      const all = url.searchParams.get('all') === '1';
      const packs = [...store.entries.values()].filter((e) => all || !e.builtin).map((e) => e.pack);
      const day = new Date().toISOString().slice(0, 10);
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="ubezhische-packs-${day}.json"` });
      return res.end(Core.toBundle(packs));
    }
    if (parts[1] !== 'packs' || parts.length > 3) return sendJson(res, 404, { error: 'Не найдено' });
    const id = parts[2] ? decodeURIComponent(parts[2]) : null;
    try {
      if (req.method === 'GET' && !id) return sendJson(res, 200, store.list());
      if (req.method === 'GET' && id) {
        const e = store.entry(id);
        if (!e) return sendJson(res, 404, { error: 'Пак не найден' });
        if (url.searchParams.get('format') === 'xml') {
          res.writeHead(200, { 'Content-Type': MIME['.xml'], 'Content-Disposition': `attachment; filename="${e.pack.id}.xml"` });
          return res.end(Core.toXML(e.pack));
        }
        return sendJson(res, 200, e.pack);
      }
      if (req.method === 'POST' && !id) {
        const body = JSON.parse(await readBody(req, 3 * 1024 * 1024));
        const raw = typeof body.xml === 'string' ? Core.fromXML(body.xml) : body.pack;
        if (!raw || typeof raw !== 'object') return sendJson(res, 400, { error: 'Нет данных пака' });
        return sendJson(res, 200, store.save(raw, body.key));
      }
      if (req.method === 'DELETE' && id) {
        store.remove(id, req.headers['x-pack-key']);
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 405, { error: 'Метод не поддерживается' });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  function serveStatic(req, res, pathname) {
    if (pathname === '/') pathname = '/index.html';
    if (pathname === '/editor') pathname = '/editor.html';
    let file;
    try { file = path.normalize(path.join(PUBLIC, decodeURIComponent(pathname))); } catch { file = null; }
    if (!file || !file.startsWith(PUBLIC + path.sep)) { res.writeHead(400); return res.end('Bad request'); }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Не найдено'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      fs.createReadStream(file).pipe(res);
    });
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    // проверка живости для хостинга (Render и т. п.)
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true, rooms: rooms.size, packs: store.entries.size, uptime: Math.round((Date.now() - startedAt) / 1000) });
    if (url.pathname.startsWith('/api/')) return void api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    serveStatic(req, res, url.pathname);
  });

  // ---------- WebSocket ----------
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 3 * 1024 * 1024 });
  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };

  function scheduleBroadcast(room) {
    if (room.pending) return;
    room.pending = true;
    setImmediate(() => {
      room.pending = false;
      for (const [pid, ws] of room.sockets) {
        if (!room.players.has(pid)) { send(ws, { t: 'kicked' }); ws.room = null; room.sockets.delete(pid); ws.close(); continue; }
        send(ws, { t: 'state', state: room.view(pid) });
      }
    });
  }

  function makeCode() {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let c;
    do { c = ''; for (let i = 0; i < 5; i++) c += A[crypto.randomInt(A.length)]; } while (rooms.has(c));
    return c;
  }
  function attach(ws, room, p) {
    const old = room.sockets.get(p.id);
    if (old && old !== ws) { send(old, { t: 'replaced' }); old.room = null; old.close(); }
    if (ws.room && ws.room !== room) detach(ws);
    ws.room = room; ws.pid = p.id;
    room.sockets.set(p.id, ws);
    room.setConnected(p.id, true);
    send(ws, { t: 'joined', code: room.code, token: p.token, playerId: p.id });
    room.changed();
  }
  function detach(ws) {
    const room = ws.room;
    if (!room) return;
    ws.room = null;
    if (room.sockets.get(ws.pid) === ws) {
      room.sockets.delete(ws.pid);
      room.setConnected(ws.pid, false);
      room.changed();
    }
  }
  function findRoom(code) {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) throw new GameError('Комната не найдена — проверьте код');
    return room;
  }

  function onMessage(ws, msg) {
    switch (msg.t) {
      case 'ping': return send(ws, { t: 'pong' });
      case 'create': {
        if (rooms.size >= 500) throw new GameError('Сервер перегружен, попробуйте позже');
        const room = new Room(makeCode(), { packStore: store });
        room.sockets = new Map();
        room.onChange = () => scheduleBroadcast(room);
        rooms.set(room.code, room);
        return attach(ws, room, room.addPlayer(msg.name));
      }
      case 'join': {
        const room = findRoom(msg.code);
        if (msg.token) { const p = room.findByToken(msg.token); if (p) return attach(ws, room, p); }
        return attach(ws, room, room.addPlayer(msg.name));
      }
      case 'resume': {
        const room = findRoom(msg.code);
        const p = room.findByToken(msg.token);
        if (!p) throw new GameError('Сессия устарела — войдите заново');
        return attach(ws, room, p);
      }
      case 'leave': {
        const room = ws.room;
        if (!room) return;
        detach(ws);
        room.leave(ws.pid);
        return send(ws, { t: 'left' });
      }
      default:
        if (!ws.room) throw new GameError('Вы не в комнате');
        return ws.room.handle(ws.pid, msg);
    }
  }

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (!msg || typeof msg.t !== 'string') return;
      try { onMessage(ws, msg); } catch (e) {
        if (e instanceof GameError) send(ws, { t: 'error', message: e.message, req: msg.t });
        else { console.error(e); send(ws, { t: 'error', message: 'Внутренняя ошибка сервера', req: msg.t }); }
      }
    });
    ws.on('close', () => detach(ws));
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, 30000);
  const janitor = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      room.tick();
      if (room.sockets.size === 0 && now - room.lastActivity > 30 * 60 * 1000) { room.dispose(); rooms.delete(code); }
    }
  }, 5000);
  server.on('close', () => { clearInterval(heartbeat); clearInterval(janitor); for (const r of rooms.values()) r.dispose(); });

  return { server, wss, rooms, store };
}

if (require.main === module) {
  const PORT = parseInt(process.env.PORT, 10) || 3000;
  const HOST = process.env.HOST || '0.0.0.0';
  const { server, wss, store } = createServer({ userPacksDir: process.env.USER_PACKS_DIR || undefined });
  const onListenError = (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`\n  Порт ${PORT} уже занят — скорее всего, сервер уже запущен в другом окне.`);
      console.error('  Закройте его (Ctrl+C) или запустите на другом порту:');
      console.error(`    $env:PORT=${PORT + 1}; npm start      (PowerShell)`);
      console.error(`    PORT=${PORT + 1} npm start            (bash)\n`);
    } else if (e.code === 'EACCES') {
      console.error(`\n  Нет прав открыть порт ${PORT}. Попробуйте другой: $env:PORT=3001; npm start\n`);
    } else {
      console.error(e);
    }
    process.exit(1);
  };
  // ws пересылает ошибки HTTP-сервера в WebSocketServer — ловим в обоих местах
  server.on('error', onListenError);
  wss.on('error', onListenError);
  server.listen(PORT, HOST, () => {
    console.log(`\n  Убежище запущено. Паков загружено: ${store.entries.size}`);
    console.log(`  Локально:      http://localhost:${PORT}`);
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) if (a.family === 'IPv4' && !a.internal) console.log(`  В вашей сети:  http://${a.address}:${PORT}`);
    }
    console.log(`  Конструктор:   http://localhost:${PORT}/editor\n`);
  });
}

module.exports = { createServer };
