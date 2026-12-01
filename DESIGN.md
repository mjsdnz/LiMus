# LiMus — 技术设计

> 当前实现对应的架构说明（v0.34.3，2026-11-25）。界面规则见 [DESIGN-UI.md](DESIGN-UI.md)。

## 1. 产品定位

音乐播放器，不是看视频的软件。B 站提供声音，平台（网易云 / QQ）提供「这首歌是谁的、叫什么、歌词是什么」。
所有设计都围绕一件事：**把一个 B 站视频，变成一首有完整元数据的歌。**

## 2. 进程模型

```
┌─ 主进程 electron-main.js ─────────────────────────────────────┐
│  · 主窗口（无边框，窗口控制走 IPC）与登录窗口                    │
│  · 配置 / 本地收藏 / 播放队列持久化（userData/）                │
│  · bili-request：唯一的网络出口，按 name 分发到 api.js           │
│  · require('./js/bilibili/api.js')                             │
└──────────────┬────────────────────────────────────────────────┘
               │ contextBridge（electron-preload.js）
┌─ 渲染进程 ────▼────────────────────────────────────────────────┐
│  window.biliAPI = { search, view, playurl, subtitle, favs,     │
│                     musicSearch, sourceSearch, qqSearch,       │
│                     netSearch, netLyric, netSongDetail,        │
│                     localFavs, config, login, appWindow, … }   │
│  index.html + js/app.js（ES module）+ ui/ + model/ + bilibili/  │
└────────────────────────────────────────────────────────────────┘
```

约束：

- **渲染层不直接访问 bilibili.com**。接口调用、Cookie、Referer、WBI 签名全在主进程，
  既是绕 CORS，也是不让凭据进入页面上下文。
- 页面 CSP：`default-src 'self'; script-src 'self'; img-src https: data:; media-src https: blob:; style-src 'self' 'unsafe-inline'`。
  没有 `unsafe-eval`。所有封面地址必须过 `normPic()`（转 https），否则被 CSP 拦掉。
- `electron-preload.js` 同时作为登录窗口的 preload，但只暴露必要的窗口控制。

## 3. 找歌与播放的数据流

```
关键词
  │ musicSearch（网易云 cloudsearch + QQ 并行，合并去重）
  ▼
一级：平台歌曲列表 ── Enter ──▶ sourceSearch(song)：为这首歌去 B 站搜视频
  │                                   │ relevance 打分 + 按「与曲目时长的差」排序
  │                                   ▼
  │                            二级：音源列表 ── Enter ──▶ startTrack(track)
  │
  └─ B 站直搜模式：search(keyword) → renderSearchResults ──────────┘

startTrack(track)
  ├─ 立即可播：用标题解析结果填歌名/歌手，playurl 取音频流开始播放
  ├─ 入队：按 Song.key 查找 / 合并（见 §5）
  └─ 后台正规化：parseTitle → matchMusic（双引擎）→ 贴平台身份、封面、歌词
                 （matchToken 防竞态：切歌后旧结果丢弃）
```

关键点：

- **先播后匹配**。匹配要两三次网络请求，不阻塞播放；匹配完成后更新界面并弹 toast。
- **`paintNowPlaying` 在入队之前调用**，所以它拿到的是原始 track，不能读 `state.queue[state.index]`。
  需要当前对象时用 `state.currentSong`。

## 4. 标题解析与匹配

### 4.1 剥噪与结构提取（`bilibili/title-parser.js`）

`parseTitle(title, upName)`：

1. 去 `【】[]` 标签（4K / MV / 高燃 / 修复…）、画质词、UP 署名、多余分隔符。
2. 结构提取，按置信度：`《歌名》` 书名号 > `A - B`（歌手-歌名 / 歌名-歌手 两种解都留作候选）> 日英文的 `歌名 / 歌手`、`feat.`、`cover by`。
3. 显式署名（书名号旁、连字符旁）优先于 UP 名作为歌手候选。

### 4.2 正规化匹配（`bilibili/matcher.js`）

每个候选去网易云和 QQ 搜索，对每个结果打分：

| 项 | 权重 | 说明 |
|---|---|---|
| 名称相似度 | 0.40 | 归一化后编辑距离；完全相同 1.0，包含关系 0.9 |
| 时长吻合 | 0.40 | 差 ≤5s 0.92，≤10s 0.80，≤20s 0.60，≤35s 0.35，≤60s 0.15；**差 >90s 直接否决** |
| 歌手重合 | 0.20 | 候选歌手与结果歌手的分段重合；一侧缺失给中性分 0.25 |

修正：翻唱 / 伴奏 / live / 女声男声等衍生版本 −0.12；QQ 结果 +0.02（同分时倾向官方曲库）。
档位：≥0.75 `high`，0.5~0.75 `low`，否则 `none`（保留原始解析结果）。

`fetcher` 注入（`{ netSearch, qqSearch }`），所以 matcher 可以在 node 里用 stub 单独跑。

### 4.3 搜索结果的音乐相关性（`bilibili/relevance.js`）

B 站搜索没有「音乐」这个硬分类，只能从标题 + UP 名推断。分 0~10，≥4 视为音乐相关：
《书名号》歌名、「无损 / 试听 / 录音棚 / 纯音乐」等加分；时长越接近目标分越高（≤3s 最高，>90s 压到末尾）；
游戏实况 / 教程 / 混剪等负特征扣分。`musicOnly` 开关决定是否过滤掉不相关的结果。

## 5. Song 模型：一首歌 = 平台身份 + 多个音源

`js/model/song.js`。队列里存的是 `Song`，不是视频。

```
Song
├─ key          平台身份：netease:<id> | qq:<mid> | raw:<归一歌名>|<归一歌手>|<时长/5>
├─ sources[]    视频音源（track），activeSource 指向当前使用的那个
└─ （平铺字段）title / artistText / coverNet / bvid / duration … 兼容旧的 track 写法
```

规则：

- **入队按 key 去重**。同一首歌的另一个视频 → `addSource` 并入 `sources[]`，不新增队列条目。
- **先按对象身份找，再按 key 找**。`startTrack` 里 `queue.indexOf(track)` 优先：
  从队列里重播时对象本身就是队列成员，不需要也不应该按 key 重算。
- **key 会升级**。从 B 站直接播的歌初始是 `raw:` key；后台匹配到平台身份后升级成 `qq:` / `netease:`，
  这样之后从平台搜到同一首能合并进来。升级后立即落盘。
- **序列化时 key 必须原样存取**。`fromJSON` 重建 Song 时如果从音源重算 key，会退回 `raw:`，重启后就对不上。
- **启动时 `dedupeQueue()`**：合并同 key 的条目（历史版本留下的重复），当前曲跟随被并入的那一条。

为什么要这样做：同一首歌在 B 站有大量视频（不同 UP、MV、翻唱、完整版）。按视频入队会让队列里同一首歌出现很多次。

### 暂时没有音源的 Song

平台歌单里的歌入队时**只有平台身份，没有 B 站视频**（`sources` 为空，`bvid` 为空）：

```
songFromPlatform(p)        queue.js：平台歌曲 → Song，key = netease:<id> / qq:<mid>
addSongsToQueue(list)      整批插到当前曲之后（已在队列里的跳过）
playPlatformSong(p)        单首：入队并立即 startTrack
```

`startTrack` 发现曲目没有音源（`current` 为空或没有 `bvid`）时才调用 `ensureSource(song)`：
用歌名 + 歌手搜 B 站，按与曲目时长的吻合度挑最优的一个（和二级音源列表同一套排序），加为音源后继续播放；
一个都没找到就提示并停住，条目留在队列里，可以手动「变更音源」。

好处：上千首的歌单导入是瞬间完成的，只为真正播放的那几首去搜 B 站。

相关的几条规则：

- 从队列 / 抽屉 / 歌单里重播时，传给 `startTrack` 的就是队列里那个对象本身，不能再把它自己当成音源加一遍。
- **音源必须用 `makeTrackFromSong` 构造**，不能把 B 站搜索结果直接挂上去：搜索结果身上带着「未匹配」的标记，
  `Song._sync()` 把它平铺到歌上之后，播放流程会以为这首歌没被平台定名，再跑一遍标题匹配，把歌名换成别的版本。
- **恢复队列时以顶层的平台信息为准**（`SongQueue.fromJSON`）：`_sync()` 会把第一个音源的字段平铺到歌上，
  如果那个音源的标题不是平台歌名，每次启动都会被重新盖掉。
- **从歌单重播时校正队列里的同名条目**（`playPlatformSong`）：歌单是这首歌身份的来源，队列里的条目可能被别的流程改过。
- 入队后 `startTrack` 会派发 `limus:track-changed`（`detail.key` 是平台身份 key）。歌单内容页靠它把正在播放的那一行标成反色，
  按 key 匹配而不是 bvid——平台歌单里的歌在找到音源之前没有 bvid。

### 变更音源

播放面板的「音源」按钮、播放坞和队列的右键菜单都能给一首已在队列里的歌重新挑视频。它复用二级音源列表的渲染
（`renderSourceResults({ picker: true })`），但有两点不同：

- 打开时记住来源（`state.pickerFrom`：视图、页签、按钮上写的地名）。**选完一个音源、或者点「返回」，都回到进来之前的地方**——
  从歌单内容页进来的就回到那个歌单，而不是搜索。回到歌单时只切视图、直接打开歌单，不触发页签列表加载
  （两者异步渲染、写同一块 DOM，会互相覆盖）。
- 模式以 `state.pickerSong` 为准，而不是靠调用参数：列表里的「仅音乐」会重新渲染，参数会丢。

## 6. 接口清单

全部在 `js/bilibili/api.js`（CommonJS，主进程 require），通过 `bili-request { name, params }` 分发。

| name | 作用 | 上游 |
|---|---|---|
| `musicSearch` | 平台搜歌（双引擎合并） | 网易云 `cloudsearch` + QQ `client_search_cp` |
| `netSearch` / `qqSearch` | 单引擎搜歌（matcher 的 fetcher 用） | 同上 |
| `sourceSearch` | 为一首歌找 B 站视频 | `x/web-interface/wbi/search/type` |
| `search` | B 站直搜 | 同上 |
| `view` | 视频信息（分 P、cid、时长） | `x/web-interface/wbi/view` |
| `playurl` | 取音频流 | `x/player/wbi/playurl`（`fnval=16`，DASH） |
| `subtitle` | CC 字幕 | `x/player/wbi/v2` |
| `favs` | 收藏夹与文件夹内容 | `x/v3/fav/folder/created/list-all`、`x/v3/fav/resource/list` |
| `netLyric` / `qqLyric` | 歌词 | 网易云、QQ `fcg_query_lyric_new` |
| `netSongDetail` | 歌曲详情（补专辑封面） | 网易云（`cloudsearch` 不返回封面时的兜底） |
| `biliStatus` / `biliUserInfo` | 登录态 | `x/web-interface/nav` 等 |

B 站接口的公共处理：

- **WBI 签名**：`nav` 取 `img_key` / `sub_key` → mixinKey → MD5，缓存约 12 小时。
- **限速**：搜索约 1 次/秒，自动加随机间隔。
- **选流**：`quality` 为 `max`（FLAC 优先：30280 > 30232 > 30250/30251 > 30216）、`high`（AAC 192k）、`compat`（AAC 64k）。
  强制走 upos CDN，不用 mcdn P2P 节点（浏览器直连不可靠）。
- 未登录只能拿到 64 / 128 kbps；CC 字幕和收藏夹接口必须登录。

登录：`bili-login-open` 打开独立窗口加载 `passport.bilibili.com/login`，每 1.5 秒轮询 session cookies，
出现 `SESSDATA` 即视为成功并关闭。

### 音乐平台账号与歌单（`js/platform/accounts.js`）

只读：账号信息、歌单列表、歌单曲目。通过 `platform-request { name, params }` 分发，统一返回
`{ platform, id, title, artistText, durationSec, albumText, coverNet }` 形状的平台歌曲。

| name | 平台 | 上游 | 说明 |
|---|---|---|---|
| `netAccount` | 网易云 | `music.163.com/api/nuser/account/get` | 取 uid、昵称 |
| `netPlaylists` | 网易云 | `music.163.com/api/user/playlist` | 创建的和收藏的都在返回里；用 `creator.userId` 区分 |
| `netPlaylistSongs` | 网易云 | `api/v6/playlist/detail` 取完整 trackIds → `api/v3/song/detail` 每批 100 首 | |
| `qqAccount` | QQ | `music.UserInfo.userInfoServer / GetLoginUserInfo` | |
| `qqPlaylists` | QQ | `music.musicasset.PlaylistBaseRead / GetPlaylistByUin` | 只有自己创建的（含「我喜欢」） |
| `qqPlaylistSongs` | QQ | `music.srfDissInfo.aiDissInfo / uniform_get_Dissinfo` | 每页 300 首 |

要点：

- **网易云直连官方旧版 `/api/` 接口**，只需要 `MUSIC_U` Cookie，不需要 weapi 加密。
  不走公开镜像 `msapi.awup.cn`——那等于把用户的登录凭据发给第三方服务器。
- **QQ 走 `u.y.qq.com/cgi-bin/musicu.fcg` 明文接口**：请求体是 `{ comm, req_0: { module, method, param } }`，
  带 Cookie 和 `g_tk`（对登录 key 做 hash33）。模块名、方法名和参数来自 QQ 音乐网页自己的代码
  （`y.qq.com/ryqq/js/common.chunk.*.js`）——网上流传的旧接口 `fcg_get_profile_homepage.fcg` 已经 404。
  QQ 音乐网页已不再展示「收藏的歌单」，所以也没有对应接口。
- QQ 的登录 key 有效期只有几天。Cookie 同时留在 Electron 会话里，每次启动用会话里的现值刷新配置；
  失效后接口返回非 0 的业务码，界面提示重新登录。
- 解析对方返回时按多个字段名兼容。字段对不上时把第一条原始数据打到主进程控制台，方便对着真实返回调整。

## 7. 存储

| 位置 | 内容 | 说明 |
|---|---|---|
| `userData/config.json` | B 站 SESSDATA / buvid3、网易云 Cookie、QQ 音乐 Cookie + uin、封面源、音质、歌词源 | 登录凭据用 `safeStorage` 加密（Windows 下是 DPAPI，绑定当前用户）；渲染层只能通过白名单字段改配置 |
| `userData/local-favs.json` | 本地收藏 | 主进程读写，按 bvid 去重 |
| `userData/queue.json` | 播放队列与当前下标 | 主进程通过 `queue-load` / `queue-save` 读写，启动时用 `SongQueue.fromJSON()` 重建 |
| `localStorage['limus-theme']` | 当前配色 | |
| `localStorage['limus-debug']` | 调试开关 | |

渲染层通过 `getConfig` / `setConfig` 读写配置。`getConfig` 返回的是去掉敏感信息的公开视图：
只有 `hasSession` / `hasNetease` / `hasQq` 三个布尔值，没有任何 Cookie。
渲染层拿到新的配置对象后用 `setConfig(next)` 整体替换（见 §8 规则 1）。
主进程的 `set-config` 有字段白名单（`SETTABLE_KEYS`）：只接受封面源、音质、歌词源和手动填的 SESSDATA，
登录凭据只能走各自的登录 / 退出流程。

首次启动时，如果 `queue.json` 尚未创建，渲染层会读取旧的 `localStorage['bm-queue']`，保存成功后清理旧键。
主进程把快照写入同目录临时文件，刷盘后替换 `queue.json`，并在替换完成后确认保存。写入中断时可以恢复上次已提交的快照。
文件读得到但内容损坏时：主进程把它改名为 `queue.json.corrupt-<时间>` 留底（不丢数据），按空队列继续，
并通过 `queue-recovered` 通知界面提示一次。备份成功后才允许保存新队列。文件读不到或备份失败时，保留原文件并提示加载失败。

调试：`localStorage.setItem('limus-debug', '1')` 后刷新，`window.__limus` 会暴露 `state` 等内部对象，
自动化测试可以直接读写状态，不必全靠模拟按键。

## 8. 渲染层的模块划分

渲染层从单个 2,400 行的 `app.js` 拆成了按职责分的 ES 模块。`js/app.js` 只剩启动顺序（约 50 行）。

| 目录 | 模块 | 职责 |
|---|---|---|
| `js/` | `app.js` | 入口：导入各模块，按顺序启动 |
| | `keyboard.js` | 键盘焦点树 |
| `core/` | `store.js` | `state`、`config`、`ui`（导航光标位置）、`setConfig` |
| | `dom.js` | `$`、`esc`、`fmtTime`、`toast`、状态栏文字、封面地址 |
| `ui/` | `text-box.js` / `list.js` | TextBox、List |
| | `theme.js` / `spectrum.js` / `spectrum-meter.js` / `now-layer.js` / `context-menu.js` / `window-controls.js` | 配色、频谱绘制、频谱分析、沉浸层、右键菜单、窗口键 |
| `views/` | `router.js` / `search.js` / `library.js` / `playlists.js` / `playlist.js` / `settings.js` | 导航路由、四个视图、音乐库里的「歌单」页签 |
| `playback/` | `player.js` / `track.js` / `queue.js` | 音频与控制、单曲播放流程、队列 |
| `platform/` | `accounts.js` | 网易云 / QQ 音乐的账号与歌单接口（主进程 require，CommonJS） |

依赖方向：`core` 不依赖任何渲染层模块；`ui`、`views`、`playback`、`keyboard` 之间有双向引用
（函数体内互调，ES 模块允许循环 import），但**模块顶层的代码只允许碰自己的声明、`core` 的导出和 DOM**。

### 三条规则

**1. 跨模块不能给导入的绑定赋值。** 需要被多个模块修改的状态放进可变对象：

```js
// core/store.js
export const state = { … };              // 各处改的是 state.xxx
export const config = { … };
export function setConfig(next) { … }    // 整体替换 config，不能写 config = …
export const ui = { navIdx: 0 };         // 导航点击和键盘都会改
```

**2. 只做副作用、没有导出的模块必须由入口显式导入。** `window-controls.js` 只绑事件、不导出任何东西，
没有任何模块会 import 它，于是它永远不会被加载——窗口键全部静默失效。
所以 `app.js` 里有一行 `import './ui/window-controls.js';`。新增这类模块时记得加。

**3. import 的相对路径是相对当前文件的。** 挪动文件时要同步改路径，尤其是引用 `bilibili/`、`model/`、
`ui/list.js` 这类外部模块的行。

### 启动顺序

各模块顶层的语句（事件绑定、`source.on(…)`、`api.onLoginState(…)`）在**被导入时**执行，
顺序由 import 关系决定，所以它们不能依赖其它模块是否已经求值。
真正有先后依赖的启动步骤（取配置、恢复队列、初始化文字框、上色、启动频谱…）全在 `app.js` 里，
用了顶层 `await`，在所有模块求值完之后才跑。

## 9. 界面实现的三块基石

详细语义见 DESIGN-UI.md，这里只说代码层面的分工：

- **`ui/text-box.js` TextBox** — 所有会截断的文字。非选中 = 省略号；选中 = 单向匀速滚动（42 px/s），
  一轮是「开头停 1.2s → 滚 → 尾部停 3.2s → 跳回开头」。动画用 Web Animations API 驱动，
  因为停顿要恒定时长而滚动距离随文字变化，CSS keyframes 的百分比做不到。
- **`ui/list.js` List** — 所有列表的选中 / 激活 / 正在播放三种状态，并驱动行内 TextBox 的滚动。
  单击或 `↑↓` = 选中，双击或 `Enter` = 激活。条数超过 60 时只渲染视口附近的那一段（虚拟化，见 DESIGN-UI.md §6），
  `rows` 是稀疏数组，取某行的元素用 `rowAt(i)`。
- **键盘焦点树（`app.js`）** — `Alt + 方向` 在四个区域间按空间邻接移动（`PANE_NEIGHBORS`），
  普通方向键只在区域内起作用。状态栏显示当前区域的可用键。

## 10. 打包与发布

`scripts/build.ps1` 封装了 `electron-builder --win msi`，处理了四个环境问题（镜像、缓存目录重定向、
TEMP 重定向、winCodeSign 手工解压），细节见脚本内注释。`package.json` 的 `build.files` 是**白名单**，
新增运行时需要的目录（比如再加一个资源目录）必须加进去，否则开发时正常、安装后缺文件——字体就曾这样漏过一次。

发布步骤：

1. 对齐 `package.json` 的 `version` 与 CHANGELOG。
2. `pwsh -NoProfile -File scripts/build.ps1` → `dist/LiMus <版本>.msi` + `checksums.sha256`。
3. 提交并 `git push`（`dist/` 不入库）。
4. 建 Release 并传附件（gitcode API，令牌用 `access_token` 参数）：
   - `POST /api/v5/repos/:owner/:repo/releases`，`tag_name` + `target_commitish`
   - `GET  /api/v5/repos/:owner/:repo/releases/:tag/upload_url?file_name=…` → 得到 `{ url, headers }`
   - 用返回的 `headers` 把文件 `PUT` 到返回的 `url`

## 11. 开发须知（踩过的坑）

**渲染**

- 选中态**只画描边，不改背景**。正在播放的行是反色块，选中态再压一层深色背景就是黑底黑字。
- 列表未拿到焦点时要隐藏选中描边，但**不能清掉正在播放行的反色背景**，否则同样黑底黑字。
- 每个渲染函数设完 `state.currentList` 后都要调 `paintFocus()`，否则列表没有 `.focused`、光标不显示。
- 搜索框的 `Enter` 必须 `stopPropagation()`：输入框失焦后 `typing` 判断失效，事件会被键盘树当成「激活列表」。
- 抽屉这类浮层的开关按钮要 `stopPropagation()`，否则同一次点击冒泡到 document 的「点外部关闭」，开了又关。

**状态**

- `state.song` 会被多条流程改写，需要「当前这首歌」时显式传参或用 `state.currentSong`，不要读 `state.song`。
- 异步流程用 `matchToken` 之类的令牌防竞态，切歌后旧结果要丢弃。

**批量改代码**

- 按文本匹配删除代码两次删坏过（`find('});')` 命中嵌套闭包；模板串里的 `` `; `` 被当成语句结束）。
  删整段函数按花括号配对或按行号，删完 `node --check`。
- `a?.b = c` 是语法错误，而且会让整个 `app.js` 静默不执行——页面上什么都看不到，控制台才有。

**拆分 / 移动模块**

- **缺 import 只有跑到那一行才会炸。** 冒烟必须覆盖「不常走」的路径（B 站直搜、右键菜单、设置保存、变更音源、窗口键…），
  否则主链路全绿、点某个按钮才报 `ReferenceError`。
- **TypeScript 的 `checkJs` 对「找不到名字」每次只报第一个文件**，后面的文件会解析到同一个未定义符号上不再报。
  靠它批量找缺的 import 会漏得只剩第一个。要再加一道文本检查：模块里出现了自己既没声明也没导入的顶层名字就补上。
- **只做副作用的模块没人 import 就不会加载。** 加一步可达性检查：每个模块都要能从入口沿 import 到达。
- 用脚本拆文件时，`export` 要加在第一条**代码行**上——语句前面可能有多段注释、中间还夹着空行。
- 删除无调用点的代码前后都要跑一遍完整冒烟，并且删之前先确认引用数（按名字 grep 全文件，而不是凭印象）。

**给「需要登录」的功能做自动化**

- **测试用的替换入口必须和真实路径走同一段代码。** 自动化没法登录，于是给「取歌单列表」留了一个可替换的入口，
  测试用的入口直接返回数组，而真实路径返回的是 IPC 的 `{ok, data}`。拆包那一行只有真实路径会执行，测试从没走到——
  bug 留到用户登录后才炸。改成两种入口都返回 `{ok, data}`、共用一个拆包函数，并且冒烟加了一步：开发机上只要登录过就走真实路径。
- 开发机上登录过之后，把「真实路径」加进冒烟，标明「登录过才跑」。

**比较两个空值**

- 「正在播放」的行是按 `row.dataset.bvid === bvid` 标记的。没有 `data-bvid` 的行遇上还没找到音源的歌（bvid 为空），
  就是 `undefined === undefined`，整列都被标成播放中。凡是拿可能为空的值做相等比较，先排掉空值那一侧。
- 页面上同时有两个异步渲染写同一块 DOM 时（页签列表 vs 歌单内容页），后完成的会盖掉先完成的。要么别让它们同时发生，
  要么用序号裁决。

**测试脚本自身**

- 计时 / 断言要等条件满足，不能等固定帧数：渲染是异步的（要等接口回来）。一次「94 秒」的假警报就是这么来的。
- 让光标进内容区用 `Alt + →`。「Esc + Enter」是「导航 → 音乐库」，会重新加载当前视图，把打开的歌单冲回列表。
