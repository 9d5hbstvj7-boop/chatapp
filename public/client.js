'use strict';

// ---------- 房间 & 连接地址 ----------
const qs = new URL(location.href).searchParams;
const room = qs.get('room') || 'lobby';
const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
const wsUrl = `${proto}//${location.host}/?room=${encodeURIComponent(room)}`;

const messagesEl = document.getElementById('messages');
const msgInput = document.getElementById('msgInput');
const nameInput = document.getElementById('nameInput');
const sendBtn = document.getElementById('sendBtn');
const clearBtn = document.getElementById('clearBtn');
const fullBtn = document.getElementById('fullBtn');
const connStatEl = document.getElementById('connStat');
const onlineStatEl = document.getElementById('onlineStat');
const countStatEl = document.getElementById('countStat');
const rowCountEl = document.getElementById('rowCount');
const roomStatEl = document.getElementById('roomStat');
const cellRefEl = document.getElementById('cellRef');

roomStatEl.textContent = room;

const colHeaderEl = document.getElementById('colHeader');

// ---------- 身份（本地记住） ----------
function genUid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'u' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}
let myUid = localStorage.getItem('fishchat_uid') || genUid();
localStorage.setItem('fishchat_uid', myUid);
let myName = localStorage.getItem('fishchat_name') || ('鱼友' + Math.floor(1000 + Math.random() * 9000));
nameInput.value = myName;

let ws = null;
let reconnectTimer = null;
let rowNum = 0;
let msgCount = 0;
let autoScroll = true;

// ---------- 工具 ----------
function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function setConn(state) {
  const map = { open: '已连接', connecting: '连接中…', closed: '已断开' };
  connStatEl.textContent = map[state] || map.closed;
}

// ---------- 渲染 ----------
// ---------- 网格列（铺满全屏，仿真实 Excel 列标 A B C D …） ----------
function colLetter(n) {
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
let columnsTotal = 4;
function calcCols() {
  const base = 50 + 115 + 150 + 300; // 行号 + A/B/C 列宽
  const rest = Math.max(8, Math.ceil((window.innerWidth - base) / 64) + 8);
  return 4 + rest;
}
function buildColHeader() {
  let h = '<div class="xl-rn-header"></div>';
  for (let i = 1; i <= columnsTotal; i++) h += `<div class="xl-col-h">${colLetter(i)}</div>`;
  colHeaderEl.innerHTML = h;
}
function emptyCells() {
  let s = '';
  const n = columnsTotal - 3;
  for (let i = 0; i < n; i++) s += '<div class="xl-cell xl-cell-empty"></div>';
  return s;
}
function adjustRowCells(row) {
  const targetEmpty = columnsTotal - 3;
  const empties = row.querySelectorAll('.xl-cell-empty');
  let cur = empties.length;
  if (cur < targetEmpty) {
    const frag = document.createDocumentFragment();
    for (let k = cur; k < targetEmpty; k++) { const d = document.createElement('div'); d.className = 'xl-cell xl-cell-empty'; frag.appendChild(d); }
    row.appendChild(frag);
  } else if (cur > targetEmpty) {
    const list = row.querySelectorAll('.xl-cell-empty');
    for (let k = cur - 1; k >= targetEmpty; k--) list[k].remove();
  }
}
function applyGrid() {
  columnsTotal = calcCols();
  const tpl = `50px 115px 150px 300px repeat(${columnsTotal - 4}, 64px)`;
  document.documentElement.style.setProperty('--grid-cols', tpl);
  buildColHeader();
  document.querySelectorAll('.xl-row').forEach(adjustRowCells);
}

function addRow(cellsHtml, cls) {
  const row = document.createElement('div');
  row.className = 'xl-row' + (cls ? ' ' + cls : '');
  row.innerHTML = `<div class="xl-rn"></div>` + cellsHtml;
  messagesEl.appendChild(row);
  row.querySelector('.xl-rn').textContent = ++rowNum;
  row.addEventListener('click', () => selectRow(row));
  if (autoScroll) messagesEl.scrollTop = messagesEl.scrollHeight;
}
function renderRow(m, animate) {
  const mine = m.uid && m.uid === myUid;
  const cls = (mine ? 'mine ' : '') + (animate ? 'xl-row-new' : '');
  addRow(`
    <div class="xl-cell xl-cell-a">${esc(m.name)}</div>
    <div class="xl-cell xl-cell-b">${fmtTime(m.ts)}</div>
    <div class="xl-cell xl-cell-c">${esc(m.text)}</div>
    ${emptyCells()}
  `, cls);
  msgCount++;
  countStatEl.textContent = msgCount;
  rowCountEl.textContent = msgCount;
}
function renderSystem(text, ts) {
  const row = document.createElement('div');
  row.className = 'xl-row sys';
  row.innerHTML = `<div class="xl-rn"></div>` +
    `<div class="xl-cell xl-cell-a">系统</div>` +
    `<div class="xl-cell xl-cell-b">${fmtTime(ts)}</div>` +
    `<div class="xl-cell xl-cell-c">${esc(text)}</div>` +
    emptyCells();
  messagesEl.appendChild(row);
  row.querySelector('.xl-rn').textContent = ++rowNum;
  row.addEventListener('click', () => selectRow(row));
  if (autoScroll) messagesEl.scrollTop = messagesEl.scrollHeight;
}
function selectRow(row) {
  document.querySelectorAll('.xl-row.xl-selected').forEach((r) => r.classList.remove('xl-selected'));
  row.classList.add('xl-selected');
  cellRefEl.textContent = 'C ' + row.querySelector('.xl-rn').textContent;
}

// ---------- WebSocket ----------
function connect() {
  setConn('connecting');
  ws = new WebSocket(wsUrl);
  ws.onopen = () => {
    setConn('open');
    ws.send(JSON.stringify({ type: 'join', name: myName, uid: myUid }));
  };
  ws.onmessage = (e) => {
    let data;
    try { data = JSON.parse(e.data); } catch (_) { return; }
    if (data.type === 'history') {
      messagesEl.innerHTML = '';
      rowNum = 0; msgCount = 0;
      (data.messages || []).forEach((m) => {
        if (m.type === 'chat') renderRow(m, false);
        else if (m.text) renderSystem(m.text, m.ts);
      });
      countStatEl.textContent = msgCount;
      rowCountEl.textContent = msgCount;
    } else if (data.type === 'chat') {
      renderRow(data, true);
    } else if (data.type === 'system') {
      renderSystem(data.text, data.ts);
    } else if (data.type === 'online') {
      onlineStatEl.textContent = data.count;
    }
  };
  ws.onclose = () => {
    setConn('closed');
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 2000);
  };
  ws.onerror = () => { try { ws.close(); } catch (_) {} };
}

// ---------- 发送 ----------
function sendMsg() {
  const text = msgInput.value.trim();
  if (!text) return;
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'msg', text }));
  msgInput.value = '';
  msgInput.focus();
}
sendBtn.addEventListener('click', sendMsg);
msgInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMsg(); }
});

// 改昵称
nameInput.addEventListener('change', () => {
  const n = nameInput.value.trim().slice(0, 20) || myName;
  myName = n;
  localStorage.setItem('fishchat_name', n);
  nameInput.value = n;
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'join', name: n, uid: myUid }));
});

clearBtn.addEventListener('click', () => {
  messagesEl.innerHTML = '';
  rowNum = 0; msgCount = 0;
  countStatEl.textContent = 0;
  rowCountEl.textContent = 0;
});
fullBtn.addEventListener('click', () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
  else document.exitFullscreen && document.exitFullscreen();
});

// 标签切换（装饰）
document.getElementById('tabs').addEventListener('click', (e) => {
  const t = e.target.closest('.xl-tab');
  if (!t) return;
  document.querySelectorAll('.xl-tab').forEach((x) => x.classList.remove('active'));
  t.classList.add('active');
});
// 工作表标签切换（装饰）
document.querySelector('.xl-sheet-tabs').addEventListener('click', (e) => {
  const s = e.target.closest('.xl-stab');
  if (!s) return;
  document.querySelectorAll('.xl-stab').forEach((x) => x.classList.remove('xl-stab-active'));
  s.classList.add('xl-stab-active');
});

// 滚动暂停自动跟随
messagesEl.addEventListener('scroll', () => {
  autoScroll = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 40;
});

applyGrid();
let rzTimer = null;
window.addEventListener('resize', () => {
  if (rzTimer) clearTimeout(rzTimer);
  rzTimer = setTimeout(applyGrid, 150);
});
connect();
