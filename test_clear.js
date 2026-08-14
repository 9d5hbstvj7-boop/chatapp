'use strict';
const WebSocket = require('ws');
const BASE = 'ws://localhost:4180/?room=';
const ADMIN_NAME = 'Charona';
const SUFFIX = Date.now(); // 每次运行用唯一房间，避免磁盘残留数据干扰

function open(room) {
  return new Promise((res) => { const w = new WebSocket(BASE + room); w.on('open', () => res(w)); });
}
function recv(w, type, timeout = 2000) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout waiting ' + type)), timeout);
    w.on('message', function h(d) {
      let m; try { m = JSON.parse(d); } catch (_) { return; }
      if (m.type === type) { clearTimeout(t); w.removeListener('message', h); res(m); }
    });
  });
}
function joinHist(w, name, uid) {
  w.send(JSON.stringify({ type: 'join', name, uid }));
  return recv(w, 'history');
}
// 只统计真实用户消息（排除 uid=system 的系统提示）
const userChats = (hist) => (hist.messages || []).filter(m => m.type === 'chat' && m.uid !== 'system');

(async () => {
  let pass = 0, fail = 0;
  const ok = (c, msg) => { if (c) { pass++; console.log('PASS', msg); } else { fail++; console.log('FAIL', msg); } };

  // ---- 场景1：昵称鉴权 + 清空 ----
  const R1 = 'adm' + SUFFIX;
  const a = await open(R1);
  const b = await open(R1);
  await joinHist(a, 'A', 'ua');
  await joinHist(b, 'B', 'ub');

  for (let i = 0; i < 3; i++) b.send(JSON.stringify({ type: 'msg', text: 'm' + i }));
  await new Promise(r => setTimeout(r, 200));

  // 非管理员（昵称非 Charona）清空应被拒
  b.send(JSON.stringify({ type: 'clearall' }));
  await new Promise(r => setTimeout(r, 200));
  const histWrong = await joinHist(b, 'B', 'ub');
  ok(userChats(histWrong).length === 3, '非 Charona 昵称清空被拒（仍 3 条），实际 ' + userChats(histWrong).length);

  // 管理员（昵称 Charona）但密码错误 → 被拒
  a.send(JSON.stringify({ type: 'join', name: ADMIN_NAME, uid: 'ua' })); // a 改名为管理员昵称
  await new Promise(r => setTimeout(r, 200));
  a.send(JSON.stringify({ type: 'clearall', pwd: 'wrong-pwd' }));
  await new Promise(r => setTimeout(r, 200));
  const histPwdWrong = await joinHist(b, 'B', 'ub');
  ok(userChats(histPwdWrong).length === 3, 'Charona 但密码错误被拒（仍 3 条），实际 ' + userChats(histPwdWrong).length);

  // 管理员（昵称 Charona）+ 正确密码 → 成功
  let cleared = false;
  b.on('message', (d) => { try { if (JSON.parse(d).type === 'cleared') cleared = true; } catch (_) {} });
  a.send(JSON.stringify({ type: 'clearall', pwd: process.env.ADMIN_PWD || 'changeme-admin' }));
  await new Promise(r => setTimeout(r, 300));
  ok(cleared, 'Charona + 正确密码清空后，其他用户收到 cleared 广播（界面被清空）');

  const hist2 = await joinHist(b, 'B', 'ub');
  ok(userChats(hist2).length === 0, '清空后用户消息为 0，实际 ' + userChats(hist2).length);
  const sysMsg = (hist2.messages || []).some(m => m.type === 'chat' && m.text === '聊天记录已被管理员清空');
  ok(sysMsg, '清空后保留 1 条系统提示');
  a.close(); b.close();

  // ---- 场景2：1000 条上限 ----
  const R2 = 'cap' + SUFFIX;
  const s = await open(R2);
  await joinHist(s, 'S', 'us');
  for (let i = 0; i < 1003; i++) s.send(JSON.stringify({ type: 'msg', text: 'x' + i }));
  await new Promise(r => setTimeout(r, 400));
  const r2 = await open(R2);
  const hist = await joinHist(r2, 'R', 'ur');
  const count = userChats(hist).length;
  ok(count <= 1000, '历史不超过 1000 条，实际 ' + count);
  ok(count >= 999, '旧记录被裁剪（仅保留最近 1000），实际 ' + count);
  s.close(); r2.close();

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常', e); process.exit(2); });
