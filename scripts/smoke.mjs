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

// 两张频谱都要随播放变化；关闭全屏频谱后保留沉浸层。
const canvasMoves = async (id) => {
  const frame = `document.getElementById(${JSON.stringify(id)}).toDataURL()`;
  const first = await ev(frame);
  return until(`${frame} !== ${JSON.stringify(first)}`, 8000);
};
const compactMoves = playing && await canvasMoves('spec');
await ev(`document.getElementById('np-viz-menu-btn').click()`);
await sleep(150);
const fullMoves = playing && await canvasMoves('viz-chars');
await key('Escape');
const vizClosed = await ev(`!document.getElementById('viz-full').classList.contains('open') && document.getElementById('now-layer').classList.contains('open')`);
step('频谱', compactMoves && fullMoves && vizClosed, `底部动态 ${compactMoves} · 全屏动态 ${fullMoves} · Esc ${vizClosed}`);
await key('Escape');

// ---- 以下是不在主链路上的路径：模块化之后最容易出现「引用了没导入的名字」，只有真跑到那一行才会炸 ----
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
const menuShown = () => ev(`(() => { const m = document.getElementById('context-menu'); return !!m && !m.classList.contains('hidden'); })()`);
const clickMenuItem = (label) => ev(`(() => { const it = [...document.querySelectorAll('#context-menu .menu-item')].find(e => e.textContent.trim().startsWith(${JSON.stringify(label)})); if (!it) return false; it.click(); return true; })()`);
const toastText = () => ev(`document.getElementById('toast').textContent`);
const isPlaying = () => ev(`(() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime > 0.2; })()`);

// B 站直搜（另一条搜索分支）
await click('#search-mode button[data-mode="bili"]');
const direct = await until(`/B 站直搜/.test(document.getElementById('view-search').textContent) && document.querySelectorAll('#view-search .result-row').length >= 1`, 30000);
step('B 站直搜', direct, direct ? `${await ev(`document.querySelectorAll('#view-search .result-row').length`)} 条视频结果` : await ev(`document.getElementById('view-search').textContent.trim().slice(0, 40)`));
await click('#search-mode button[data-mode="platform"]');
await until(`!/B 站直搜/.test(document.getElementById('view-search').textContent) && document.querySelectorAll('#view-search .list-item').length >= 5`, 30000);
step('切回平台搜索', true, `${await ev(`document.querySelectorAll('#view-search .list-item').length`)} 条一级行`);

// 右键菜单：列表行 → 出菜单 → ESC 收起
await ev(`document.querySelector('#view-search .list-item').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 }))`);
let menu = await until(`!document.getElementById('context-menu').classList.contains('hidden')`, 3000);
const nItems = await ev(`document.querySelectorAll('#context-menu .menu-item').length`);
await key('Escape');
step('列表右键菜单', menu && nItems >= 1 && !(await menuShown()), `${nItems} 项，ESC 后收起`);
// 播放坞空白处右键（#now-pane）→ 「打开播放视图」→ 沉浸层 → ESC
// 曲目信息块上右键是专用菜单：只有「变更音源」，不能被通用菜单盖掉
await ev(`document.getElementById('dock-track').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 800, clientY: 300 }))`);
const trackItems = await ev(`[...document.querySelectorAll('#context-menu .menu-item')].map(e => e.textContent.trim())`);
step('曲目块右键 = 专用菜单', trackItems.length === 1 && trackItems[0] === '变更音源', trackItems.join(' / '));
await key('Escape');
await ev(`document.getElementById('now-pane').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 620 }))`);
await until(`!document.getElementById('context-menu').classList.contains('hidden')`, 3000);
const dockItems = await ev(`document.querySelectorAll('#context-menu .menu-item').length`);
const picked = await clickMenuItem('打开播放视图');
await until(`document.getElementById('now-layer').classList.contains('open')`, 4000);
step('播放坞右键 → 打开播放视图', picked && dockItems >= 4 && await ev(`document.getElementById('now-layer').classList.contains('open')`), `${dockItems} 项`);
await key('Escape');

// 配色：点一下换一套，再点回原来那套
const theme0 = await ev(`document.body.dataset.theme || 'default'`);
await click('#palette-btn');
const theme1 = await ev(`document.body.dataset.theme || 'default'`);
for (let i = 0; i < 8 && (await ev(`document.body.dataset.theme || 'default'`)) !== theme0; i++) await click('#palette-btn');
step('配色切换', theme1 !== theme0 && (await ev(`document.body.dataset.theme || 'default'`)) === theme0, `${theme0} → ${theme1} → 回到 ${theme0}`);

// 设置保存：config 整体替换后登录态不能丢
await click('.rail-btn[data-view="settings"]');
await sleep(400);
const sessionBefore = await ev(`window.biliAPI.getConfig().then(config => config.hasSession)`);
await click('#cfg-save');
await until(`/已保存/.test(document.getElementById('toast').textContent)`, 5000);
const sessionAfter = await ev(`window.biliAPI.getConfig().then(config => config.hasSession)`);
step('设置保存', /已保存/.test(await toastText()) && sessionAfter === sessionBefore, await toastText());

// 变更音源：重新为当前这首歌找 B 站视频并切过去
await click('.rail-btn[data-view="search"]'); await sleep(300);
const pickedSrc = await click('#src-btn');
const srcList = await until(`!/正在为/.test(document.getElementById('view-search').textContent) && document.querySelectorAll('#view-search .list-item').length >= 1`, 30000);
const nSrc = await ev(`document.querySelectorAll('#view-search .list-item').length`);
await ev(`document.querySelector('#view-search .list-item').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))`);
const srcPlaying = await until(`(() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime > 0.2; })()`, 20000);
step('变更音源', pickedSrc && srcList && srcPlaying, `${nSrc} 个备选，双击后继续播放`);

// 窗口：双击顶栏切换最大化，再切回来
const max0 = await ev(`document.body.classList.contains('is-maximized')`);
await ev(`document.getElementById('topbar').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))`);
const max1 = await until(`document.body.classList.contains('is-maximized') !== ${max0}`, 5000);
await ev(`document.getElementById('topbar').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))`);
const max2 = await until(`document.body.classList.contains('is-maximized') === ${max0}`, 5000);
step('双击顶栏最大化/还原', max1 && max2, '');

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

// 调试钩子：入口文件末尾那段（用到 state / source / openSourcePicker）需要重新加载才生效
await ev(`localStorage.setItem('limus-debug', '1')`);
await send('Page.reload');
await sleep(3500);
const dbg = await ev(`({ ok: !!window.__limus, queue: window.__limus?.state?.queue?.length, pick: typeof window.__limus?.pickSource, src: typeof window.__limus?.source?.play })`);
step('调试钩子（重载后）', dbg.ok && dbg.queue >= 1 && dbg.pick === 'function' && dbg.src === 'function', JSON.stringify(dbg));

// ---- 音乐平台歌单（音乐库 → 歌单）----
// 登录没法自动化，这里把「取歌单」换成读网易云官方账号的公开歌单，把 列表 → 内容页 → 加入队列 → 自动找音源播放 整条走通。
// 前后备份并恢复队列，不在测试实例里留东西。
const qBackup = await ev(`window.biliAPI.queue.load()`) ?? { queue: [], index: -1 };
const qBefore = await ev(`window.__limus.state.queue.length`);
// loader 返回的也是 {ok, data}：和真实登录走同一段拆包逻辑
await ev(`window.__limus.playlists.setLoader((p) => p === 'netease' ? window.biliAPI.platform.playlists('netease', { uid: '1' }) : Promise.resolve({ ok: true, data: [] }))`);
await ev(`window.__limus.playlists.render()`);
const plRows = await until(`document.querySelectorAll('#view-favs .result-list .list-item').length >= 10`, 30000);
// 歌单超过 60 个就是虚拟列表，DOM 里只有看得见的几十行：条数要按数据算，不能数 DOM
step('歌单页签 · 列表', plRows && await ev(`document.querySelector('#view-favs .fav-tab[data-tab="pl"]').classList.contains('active')`), plRows ? `${await ev(`window.__limus.state.currentList.items.length`)} 个歌单` : '没渲染出来');
const small = await ev(`(() => { const it = window.__limus.state.currentList.items.filter(x => x.count > 0).sort((a, b) => a.count - b.count); const p = it[0]; return p ? { id: p.id, name: p.name, provider: p.provider, isOwn: p.isOwn, creator: p.creator, count: p.count } : null; })()`);
await ev(`window.__limus.playlists.open(${JSON.stringify(small)})`);
const gotSongs = await until(`document.querySelectorAll('#view-favs .result-list .list-item').length >= 1`, 30000);
const nSongs = await ev(`document.querySelectorAll('#view-favs .result-list .list-item').length`);
step('歌单内容页', gotSongs && await ev(`['pl-add-all', 'pl-play-all', 'pl-back'].every(id => !!document.getElementById(id))`), gotSongs ? `《${small.name}》 ${nSongs} 首` : '没加载出来');
await click('#pl-add-all'); await sleep(500);
const qAfter = await ev(`window.__limus.state.queue.length`);
step('全部加入队列', qAfter === qBefore + nSongs, `队列 ${qBefore} → ${qAfter}`);
const plTarget = await ev(`window.__limus.state.currentList.items[0]`);
await ev(`document.activeElement?.blur?.()`);
// 用 Alt+→ 进内容区。不能写「Esc + Enter」：那是「导航 → 音乐库」，会把歌单内容页重新加载成歌单列表
await key('Escape'); await key('ArrowRight', true);
await key('Enter');                         // 播放第一首：此时才去 B 站找音源
const maxWhite = await (async () => { let mx = 0; const t0 = Date.now(); while (Date.now() - t0 < 2500) { mx = Math.max(mx, await ev(`document.querySelectorAll('#view-favs .result-row.playing').length`).catch(() => 0)); await sleep(120); } return mx; })();
const autoPlayed = await until(`(() => { const a = document.querySelector('audio'); const s = window.__limus.state.queue[window.__limus.state.index]; return !!a && !a.paused && a.currentTime > 0.5 && !!s.bvid; })()`, 45000);
const played = await ev(`(() => { const s = window.__limus.state.queue[window.__limus.state.index]; return { title: s.title, canonical: s.canonical, bvid: s.bvid, sources: s.sources.length, white: document.querySelectorAll('#view-favs .result-row.playing').length, active: [...document.querySelectorAll('#view-favs .result-list .list-item.is-active .result-title')].map(e => e.textContent) }; })()`);
step('自动找 B 站音源并播放', autoPlayed && played.title === plTarget.title && played.canonical === true && played.sources >= 1, `《${played.title}》 → ${played.bvid || '（无）'}`);
// 找音源的那几秒 bvid 还是空的：没有 data-bvid 的行不能被整列标成「正在播放」（曾经整列变白）
step('播放时列表不整列变白', maxWhite <= 1 && played.white === 0, `最多同时变白 ${maxWhite} 行，残留 ${played.white} 行`);
step('正在播放的那一行反色', played.active.length === 1 && played.active[0] === played.title, `反色行：${played.active.join(' / ') || '（无）'}`);
// 变更音源 → 「返回」：回到刚才的歌单内容页（不是歌单列表，更不是搜索）
await ev(`window.__limus.pickSource()`); await sleep(300);
await until(`!!document.getElementById('crumb-back')`, 20000);
const backLabel = await ev(`document.getElementById('crumb-back').textContent.trim()`);
await click('#crumb-back'); await sleep(300);
await until(`document.querySelectorAll('#view-favs .result-list .list-item').length >= 1`, 30000);
const backTo = await ev(`({ tab: document.querySelector('#view-favs .fav-tab.active')?.dataset.tab, title: document.querySelector('#view-favs .crumb-title')?.textContent, rows: document.querySelectorAll('#view-favs .result-list .list-item').length })`);
step('变更音源 → 返回歌单', backLabel === '歌单' && backTo.tab === 'pl' && backTo.title === small.name && backTo.rows === nSongs, `「${backLabel}」→《${backTo.title}》${backTo.rows} 行`);

// 歌单首曲已经播放，前一首是先前播放过的《晴天》，此时空白测试配置里也有两首可选。
await ev(`document.activeElement?.blur?.()`);
await key('Escape'); await key('ArrowRight', true); await key('ArrowRight', true); await key('ArrowDown', true);
await key('ArrowRight');
const before = await ev(`document.getElementById('track-title').textContent`);
await key('ArrowUp');
const target = await ev(`document.querySelector('#qd-list .list-item.is-selected .qd-title')?.textContent || ''`);
await key('Enter');
const switched = await until(`document.getElementById('track-title').textContent === ${JSON.stringify(target)} && (() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime > 0.2; })()`, 25000);
step('抽屉键盘选曲播放', switched && target !== before && !(await ev(`document.getElementById('queue-drawer').classList.contains('open')`)), `《${before}》→《${target}》，抽屉自动收起`);

// 真实登录路径：开发机上登录过网易云 / QQ 音乐才有。清掉测试入口，让歌单列表走主进程的真实返回。
//（「主进程返回带一层 {ok, data}」那个 bug 就是因为只有这条路没被自动化走到才漏掉的）
const loggedProviders = await ev(`['netease','qq'].filter(p => (p === 'netease' ? window.__limus.getConfig().hasNetease : window.__limus.getConfig().hasQq))`);
if (loggedProviders.length) {
  await ev(`window.__limus.playlists.setLoader(null)`);
  await ev(`window.__limus.playlists.render()`);
  const realOk = await until(`document.querySelectorAll('#view-favs .result-list .list-item').length >= 1`, 30000);
  const realRows = await ev(`document.querySelectorAll('#view-favs .result-list .list-item').length`);
  const realErr = await ev(`[...document.querySelectorAll('#view-favs .empty-tip')].map(e => e.textContent).find(t => /加载失败|code=/.test(t)) || ''`);
  step(`真实登录的歌单列表（${loggedProviders.join(' + ')}）`, realOk && !realErr, realOk ? `${realRows} 个歌单` : (realErr || '没渲染出来'));
} else {
  step('真实登录的歌单列表', true, '未登录任何平台，跳过');
}
// 恢复队列并重载（重载前先停播，避免再触发保存）
await ev(`(async () => {
  document.querySelector('audio').pause();
  window.__limus.state.matchToken++;
  await window.biliAPI.queue.save(${JSON.stringify(qBackup)});
  localStorage.removeItem('limus-debug');
})()`);
await send('Page.reload'); await sleep(3500);
const qRestored = await ev(`document.querySelector('#queue-line .ql-stat').textContent`);
step('队列已恢复', qBefore ? qRestored.startsWith(qBefore + ' 首') : qRestored === '', `${qBefore} 首 → ${qRestored || '空队列'}`);

console.log(steps.join('\n'));
console.log(`异常/错误：${errors.length}` + (errors.length ? '\n  ' + errors.join('\n  ') : ''));
ws.close();
const bad = failed + errors.length;
console.log(bad ? `结果：失败（${failed} 步未过，${errors.length} 个异常）` : '结果：全部通过');
process.exit(bad ? 1 : 0);
