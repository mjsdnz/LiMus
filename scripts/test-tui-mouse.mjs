import { spawn } from 'node:child_process';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL = 'file:///D:/workspace/limus/preview/tui-preview.html';
const PORT = 9334;

const proc = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`,
  '--window-size=1400,900', '--hide-scrollbars',
  '--user-data-dir=C:/Users/lenovo/AppData/Local/Temp/edge-tui-test',
  URL,
], { stdio: 'ignore', detached: false });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// 等调试端口起来
let ok = false;
for (let i = 0; i < 40; i++) {
  await sleep(300);
  try {
    const v = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    if (v.ok) { ok = true; break; }
  } catch { /* retry */ }
}
if (!ok) { console.log('FAIL: 调试端口未就绪'); proc.kill(); process.exit(1); }

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find(t => t.type === 'page' && t.url.includes('tui-preview')) || list[0];
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 100; const pending = new Map(); const errs = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') errs.push((m.params.exceptionDetails.exception?.description || '').slice(0, 200));
};
await new Promise(r => { ws.onopen = r; });
ws.send(JSON.stringify({ id: ++id, method: 'Runtime.enable' }));
await sleep(600);

const call = (method, params, t = 15000) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, res);
  ws.send(JSON.stringify({ id: i, method, params }));
  setTimeout(() => rej(new Error('timeout ' + method)), t);
});
const ev = async (expr) => (await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;

const rectOf = async (sel) => JSON.parse(await ev(`(() => { const e = document.querySelector('${sel}'); if (!e) return 'null'; const r = e.getBoundingClientRect(); return JSON.stringify({x: r.left + r.width/2, y: r.top + r.height/2}); })()`));

async function click(x, y, clickCount = 1) {
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await sleep(60);
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount });
  await sleep(200);
}

console.log('=== 初始 ===');
console.log('选中行:', await ev(`document.querySelector('.row.sel')?.querySelector('.name')?.textContent`));
console.log('正在播放:', await ev(`document.getElementById('nowTitle').textContent`));

// 1) 单击第 5 行
const r5 = await rectOf('.row[data-i="4"]');
await click(r5.x, r5.y);
console.log('=== 单击第 5 行 ===');
console.log('选中行:', await ev(`document.querySelector('.row.sel')?.querySelector('.name')?.textContent`));
console.log('焦点面板:', await ev(`document.querySelector('.pane.focused')?.dataset.pane`));

// 2) 双击第 5 行 → 应播放
await click(r5.x, r5.y);
await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: r5.x, y: r5.y, button: 'left', clickCount: 2 });
await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r5.x, y: r5.y, button: 'left', clickCount: 2 });
await sleep(400);
console.log('=== 双击第 5 行 ===');
console.log('正在播放:', await ev(`document.getElementById('nowTitle').textContent`));
console.log('时长显示:', await ev(`document.querySelector('.prog span:last-child').textContent`));
console.log('▶ 标记:', await ev(`document.querySelector('.row.playing')?.querySelector('.name')?.textContent`));

// 3) 点播放/暂停
const b = await rectOf('.ctrl b');
const before = await ev(`document.querySelector('.ctrl b').textContent`);
await click(b.x, b.y);
console.log('=== 点击播放键 ===', before, '→', await ev(`document.querySelector('.ctrl b').textContent`));

// 4) 点下一首
const nx = await ev(`(() => { const els = [...document.querySelectorAll('.ctrl span')]; const e = els.find(x => x.textContent.trim() === '⏭'); const r = e.getBoundingClientRect(); return JSON.stringify({x: r.left + r.width/2, y: r.top + r.height/2}); })()`);
const nxP = JSON.parse(nx);
await click(nxP.x, nxP.y);
console.log('=== 下一首 === 正在播放:', await ev(`document.getElementById('nowTitle').textContent`));

// 5) 点进度条 75%
const tr = await ev(`(() => { const e = document.querySelector('.prog .track'); const r = e.getBoundingClientRect(); return JSON.stringify({x: r.left + r.width * 0.75, y: r.top + r.height/2}); })()`);
const trP = JSON.parse(tr);
await click(trP.x, trP.y);
console.log('=== 点进度条 75% === 当前时间:', await ev(`document.querySelector('.prog span:first-child').textContent`), '填充:', await ev(`getComputedStyle(document.querySelector('.prog .track'), '::after').width`));

// 6) 点导航第 3 项
const n3 = await rectOf('.nav-item:nth-child(3)');
await click(n3.x, n3.y);
console.log('=== 点导航第 3 项 === 列表标题:', await ev(`document.querySelector('[data-pane="list"] .title').textContent`));

// 7) 点顶栏调色板
const pal = await rectOf('#palette');
await click(pal.x, pal.y);
console.log('=== 点调色板 === ', await ev(`document.body.dataset.palette`));

// 8) hover 效果（用 CSS 检查而非视觉）
console.log('=== hover 规则存在 ===', await ev(`[...document.styleSheets[0].cssRules].some(r => r.selectorText === '.nav-item:hover')`));

console.log('errors:', JSON.stringify(errs.slice(0, 3)));
proc.kill();
process.exit(0);
