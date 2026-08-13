const WebSocket = require('ws');
const URL = 'ws://localhost:3000/?room=test';

function mk(name) {
  return new Promise((resolve) => {
    const ws = new WebSocket(URL);
    ws.buf = [];
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', name, uid: 'uid-' + name })));
    ws.on('message', (d) => ws.buf.push(JSON.parse(d.toString())));
    setTimeout(() => resolve(ws), 300);
  });
}

(async () => {
  const A = await mk('A');
  const B = await mk('B');
  await new Promise(r => setTimeout(r, 200));

  A.send(JSON.stringify({ type: 'msg', text: 'hello from A' }));
  await new Promise(r => setTimeout(r, 200));
  B.send(JSON.stringify({ type: 'msg', text: 'hi from B' }));
  await new Promise(r => setTimeout(r, 300));

  const bGotA = B.buf.some(m => m.type === 'chat' && m.text === 'hello from A');
  const aGotB = A.buf.some(m => m.type === 'chat' && m.text === 'hi from B');
  const online = (A.buf.filter(m => m.type === 'online').pop() || {}).count;

  console.log('[1] B 收到 A 的消息 :', bGotA);
  console.log('[2] A 收到 B 的消息 :', aGotB);
  console.log('[3] 在线人数(应=2)  :', online);

  // 历史回放：C 加入应拿到之前两条
  const C = await mk('C');
  await new Promise(r => setTimeout(r, 200));
  const hist = C.buf.find(m => m.type === 'history');
  const histLen = hist ? hist.messages.length : 0;
  const histHasA = hist ? hist.messages.some(m => m.text === 'hello from A') : false;
  console.log('[4] C 历史回放条数  :', histLen);
  console.log('[5] 历史含A的消息   :', histHasA);

  const ok = bGotA && aGotB && online === 2 && histLen >= 2 && histHasA;
  console.log('\nRESULT:', ok ? 'PASS ✅' : 'FAIL ❌');

  A.close(); B.close(); C.close();
  setTimeout(() => process.exit(ok ? 0 : 1), 200);
})();
