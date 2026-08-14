'use strict';

/**
 * 独立多人聊天室后端
 * - HTTP 静态文件服务（public/）
 * - WebSocket 实时通信（ws）
 * - 房间隔离：连接 URL 带了 ?room=xxx 即进入对应房间
 * - 消息持久化：每个房间按 JSONL 存到 data/<room>.jsonl，重启可恢复最近 1000 条
 * - 记录上限：内存与落盘均保留最近 1000 条，超出自动删除最旧的
 * - 广播：新消息 / 系统消息（进出） / 在线人数 / 管理员清空
 *
 * 部署：监听 process.env.PORT（默认 3000）。平台 npm install 后会自动拿到 ws。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');

const MAX_HISTORY = 1000;                 // 单房间记录上限，超出自动删除最旧
const ADMIN_NAME = 'Charona';             // 管理员昵称
const ADMIN_PWD = process.env.ADMIN_PWD || 'changeme-admin'; // 管理员密码：部署务必在环境变量设 ADMIN_PWD 覆盖此占位值

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

/** 房间表：roomId -> { clients:Set<ws>, messages:[] } */
const rooms = new Map();

function safeRoom(id) {
  return (id || 'lobby').toString().replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 50) || 'lobby';
}

function roomFile(roomId) {
  return path.join(DATA_DIR, `${roomId}.jsonl`);
}

function loadHistory(roomId) {
  const f = roomFile(roomId);
  const msgs = [];
  try {
    if (fs.existsSync(f)) {
      const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
      for (const line of lines) {
        try { msgs.push(JSON.parse(line)); } catch (_) {}
      }
    }
  } catch (_) {}
  return msgs.slice(-MAX_HISTORY);
}

function appendHistory(roomId, msg) {
  try {
    const f = roomFile(roomId);
    let lines = [];
    if (fs.existsSync(f)) {
      lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    }
    lines.push(JSON.stringify(msg));
    if (lines.length > MAX_HISTORY) lines = lines.slice(-MAX_HISTORY);
    fs.writeFileSync(f, lines.join('\n') + '\n');
  } catch (_) {}
}

function getRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, { clients: new Set(), messages: loadHistory(roomId) });
  }
  return rooms.get(roomId);
}

function onlineCount(roomId) {
  const room = rooms.get(roomId);
  return room ? room.clients.size : 0;
}

function broadcast(roomId, payload, except) {
  const room = rooms.get(roomId);
  if (!room) return;
  const str = JSON.stringify(payload);
  for (const c of room.clients) {
    if (c !== except && c.readyState === 1) c.send(str);
  }
}

// ---------- 静态文件服务 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml'
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.join(PUBLIC, path.normalize(urlPath));
  if (!filePath.startsWith(PUBLIC)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  const params = new URL(req.url, 'http://localhost').searchParams;
  const roomId = safeRoom(params.get('room'));
  const room = getRoom(roomId);

  ws.roomId = roomId;
  ws.name = '匿名';
  ws.uid = crypto.randomUUID();
  room.clients.add(ws);

  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw.toString()); } catch (_) { return; }

    if (data.type === 'join') {
      if (data.uid) ws.uid = String(data.uid);
      ws.name = String(data.name || '匿名').replace(/[\r\n]/g, '').slice(0, 20) || '匿名';
      // 回放历史 + 在线人数给自己
      ws.send(JSON.stringify({ type: 'history', messages: room.messages }));
      ws.send(JSON.stringify({ type: 'online', count: onlineCount(roomId) }));
      // 通知其他人
      broadcast(roomId, { type: 'system', text: `${ws.name} 加入了聊天室`, ts: Date.now() }, ws);
      broadcast(roomId, { type: 'online', count: onlineCount(roomId) });

    } else if (data.type === 'msg') {
      const text = String(data.text || '').slice(0, 2000);
      if (!text.trim()) return;
      const msg = { type: 'chat', uid: ws.uid, name: ws.name, kind: 'text', text, ts: Date.now() };
      room.messages.push(msg);
      if (room.messages.length > MAX_HISTORY) room.messages.shift();
      appendHistory(roomId, msg);
      broadcast(roomId, msg);
    } else if (data.type === 'img') {
      const img = String(data.img || '').slice(0, 9000000);
      if (!img.startsWith('data:image/') || img.length < 50) return;
      const msg = { type: 'chat', uid: ws.uid, name: ws.name, kind: 'image', img, ts: Date.now() };
      room.messages.push(msg);
      if (room.messages.length > MAX_HISTORY) room.messages.shift();
      appendHistory(roomId, msg);
      broadcast(roomId, msg);
    } else if (data.type === 'clearall') {
      // 双校验：昵称必须为 Charona 且密码正确，缺一不可（对所有人生效）
      if (ws.name !== ADMIN_NAME || String(data.pwd || '') !== ADMIN_PWD) return;
      room.messages = [];
      try { fs.writeFileSync(roomFile(roomId), ''); } catch (_) {}
      broadcast(roomId, { type: 'cleared', ts: Date.now() });
      const sys = { type: 'chat', uid: 'system', name: '系统', kind: 'text', text: '聊天记录已被管理员清空', ts: Date.now() };
      room.messages.push(sys);
      appendHistory(roomId, sys);
      broadcast(roomId, sys);
    }
  });

  ws.on('close', () => {
    room.clients.delete(ws);
    broadcast(roomId, { type: 'system', text: `${ws.name} 离开了聊天室`, ts: Date.now() });
    broadcast(roomId, { type: 'online', count: onlineCount(roomId) });
  });

  ws.on('error', () => {});
});

server.listen(PORT, () => {
  console.log(`[fishchat] server running on http://localhost:${PORT}`);
});
