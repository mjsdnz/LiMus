/**
 * LiMus 冒烟测试：对正在运行的测试实例走一遍主链路，只打印事实（✓ / ✗ / 异常数）。
 *
 *   pwsh -NoProfile -File scripts/smoke.ps1          # 启动 → 测试 → 关闭，一步到位
 *   node scripts/smoke.mjs                            # 应用已在 9223 端口运行时单独跑
 *
 * 覆盖：启动与字体 → 搜索 → 进二级音源 → 播放 → 沉浸层 → 频谱 → 四个视图 → 键盘焦点树与抽屉。
 * 按实际状态轮询等待，不靠固定延时。需要网络（真实搜索与播放）。
 * 注意：会往测试实例的队列里加一首歌。
 */
const list = await (await fetch('http://127.0.0.1:9223/json')).json();
const ws = new WebSocket(list.find(p => p.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
const send = (method, params = {}) => new Promise(res => { const id = Math.floor(Math.random() * 1e6); const h = e => { const m = JSON.parse(e.data); if (m.id === id) { ws.removeEventListener('message', h); res(m.result); } }; ws.addEventListener('message', h); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => { const r = await send('Runtime.evaluate', { returnByValue: true, awaitPromise: true, expression }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const key = async (k, alt = false) => { await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(k)},altKey:${!!alt},bubbles:true,cancelable:true}))`); await sleep(150); };
// 轮询直到 expr 为真
const until = async (expr, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(300); } return false; };
const errors = [];
await send('Runtime.enable');
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).split('\n')[0]); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 160)); });
const steps = [];
let failed = 0;
const step = (name, ok, detail) => { if (!ok) failed++; return steps.push(ok ? `  ✓ ${name}${detail ? ' — ' + detail : ''}` : `  ✗ ${name} — ${detail}`); };
const pane = () => ev(`document.getElementById('sb-pane').textContent.split(' ·')[0]`);
const lvl = () => ev(`({ rows: document.querySelectorAll('#view-search .list-item').length, lvl2: /B 站音源/.test(document.getElementById('view-search').textContent) })`);

await sleep(2500);
step('启动', true, await ev(`'字体 ' + [...document.fonts].filter(f => f.status === 'loaded').length + '/2 · 队列 ' + document.querySelectorAll('#queue-line .ql-row').length + ' 行 · ' + document.querySelector('#queue-line .ql-stat').textContent`));

// 搜索
await ev(`(() => { const i = document.getElementById('search-input'); i.focus(); i.value = '晴天 周杰伦'; i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); })()`);
step('搜索', await until(`document.querySelectorAll('#view-search .list-item').length >= 5`), `${(await lvl()).rows} 条一级行`);
await ev(`document.activeElement?.blur?.()`);

// 一级 → 二级
await key('Escape');                       // 回导航（区域层）
await key('Enter');                        // 导航 Enter：进入内容区
const p1 = await pane();
await key('Enter');                        // 激活第一行 → 找音源
const got2 = await until(`/B 站音源/.test(document.getElementById('view-search').textContent)`);
const l2 = await lvl();
step('进二级音源', got2 && p1 === '内容', `区域 ${p1} · ${l2.rows} 个音源`);

// 播放
const q0 = await ev(`document.querySelectorAll('#queue-line .ql-row').length`);
await key('Enter');
const playing = await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 0.5; })()`);
const play = await ev(`({ now: document.getElementById('track-title')?.textContent, queue: document.querySelectorAll('#queue-line .ql-row').length, t: +(+document.querySelector('audio')?.currentTime || 0).toFixed(1) })`);
step('播放', playing, `《${play.now}》 ${play.t}s · 队列 ${q0}→${play.queue}`);

// 沉浸层
await key('ArrowRight', true);             // 内容 → 正在播放
const p2 = await pane();
await key('Enter');
await until(`document.getElementById('now-layer').classList.contains('open')`, 3000);
step('沉浸层', await ev(`document.getElementById('now-layer').classList.contains('open')`), `区域 ${p2}`);
await key('Escape');

// 频谱
await until(`[...document.querySelectorAll('#spec span')].some(s => s.textContent.trim() !== '')`, 8000);
step('频谱在动', true, `${await ev(`[...document.querySelectorAll('#spec span')].filter(s => s.textContent.trim() !== '').length`)}/56 列`);

// 四个视图
for (const v of ['favs', 'playlist', 'settings', 'search']) {
  await ev(`document.querySelector('.rail-btn[data-view="${v}"]').click()`);
  await sleep(400);
  step('视图 ' + v, await ev(`!!document.getElementById('view-${v}')`), await ev(`document.getElementById('view-${v}').textContent.trim().replace(/\\s+/g,' ').slice(0, 44)`));
}

// 键盘树
await ev(`document.activeElement?.blur?.()`);
await key('Escape');
const trail = [await pane()];
await key('ArrowRight', true); trail.push(await pane());
await key('ArrowRight', true); trail.push(await pane());
await key('ArrowDown', true);  trail.push(await pane());
await key('ArrowRight');       trail.push('抽屉开=' + await ev(`document.getElementById('queue-drawer').classList.contains('open')`));
await key('ArrowDown');
trail.push('光标同步=' + await ev(`[...document.querySelectorAll('#qd-list .list-item')].findIndex(r => r.classList.contains('is-selected')) === [...document.querySelectorAll('#queue-line .ql-row')].findIndex(r => r.classList.contains('is-selected'))`));
await key('ArrowLeft');        trail.push('抽屉关=' + !(await ev(`document.getElementById('queue-drawer').classList.contains('open')`)));
await key('Escape');           trail.push(await pane());
step('键盘树', trail.join(' → ') === '导航 → 内容 → 播放 → 队列 → 抽屉开=true → 光标同步=true → 抽屉关=true → 导航', trail.join(' → '));

console.log(steps.join('\n'));
console.log(`异常/错误：${errors.length}` + (errors.length ? '\n  ' + errors.join('\n  ') : ''));
ws.close();
const bad = failed + errors.length;
console.log(bad ? `结果：失败（${failed} 步未过，${errors.length} 个异常）` : '结果：全部通过');
process.exit(bad ? 1 : 0);
