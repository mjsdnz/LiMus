# LiMus — 技术设计

> 当前实现对应的架构说明（v0.34.3，2026-11-25）。界面规则见 [DESIGN-UI.md](DESIGN-UI.md)。

## 1. 产品定位

音乐播放器，不是看视频的软件。B 站提供声音，平台（网易云 / QQ）提供「这首歌是谁的、叫什么、歌词是什么」。
所有设计都围绕一件事：**把一个 B 站视频，变成一首有完整元数据的歌。**

## 2. 进程模型

```
┌─ 主进程 electron-main.js ─────────────────────────────────────┐
│  · 主窗口（无边框，窗口控制走 IPC）与登录窗口                    │
│  · 配置 / 本地收藏持久化（userData/）                           │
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

## 7. 存储

| 位置 | 内容 | 说明 |
|---|---|---|
| `userData/config.json` | SESSDATA、封面源、音质、歌词源 | SESSDATA 用 `safeStorage` 加密（Windows 下是 DPAPI，绑定当前用户） |
| `userData/local-favs.json` | 本地收藏 | 主进程读写，按 bvid 去重 |
| `localStorage['bm-queue']` | 播放队列与当前下标 | `SongQueue.toJSON()` 的结果，启动时 `fromJSON` 重建 |
| `localStorage['limus-theme']` | 当前配色 | |
| `localStorage['limus-debug']` | 调试开关 | |

渲染层通过 `getConfig` / `setConfig` 读写配置。`getConfig` 返回的是去掉敏感信息的公开视图（只有 `hasSession` 布尔，没有 SESSDATA 本身）。
注意 `setConfig` 目前**没有字段白名单**，传入的 patch 会原样合并进 `config.json`（见 STATUS.md 技术债）。

调试：`localStorage.setItem('limus-debug', '1')` 后刷新，`window.__limus` 会暴露 `state` 等内部对象，
自动化测试可以直接读写状态，不必全靠模拟按键。

## 8. 界面实现的三块基石

详细语义见 DESIGN-UI.md，这里只说代码层面的分工：

- **`ui/text-box.js` TextBox** — 所有会截断的文字。非选中 = 省略号；选中 = 单向匀速滚动（42 px/s），
  一轮是「开头停 1.2s → 滚 → 尾部停 3.2s → 跳回开头」。动画用 Web Animations API 驱动，
  因为停顿要恒定时长而滚动距离随文字变化，CSS keyframes 的百分比做不到。
- **`ui/list.js` List** — 所有列表的选中 / 激活 / 正在播放三种状态，并驱动行内 TextBox 的滚动。
  单击或 `↑↓` = 选中，双击或 `Enter` = 激活。
- **键盘焦点树（`app.js`）** — `Alt + 方向` 在四个区域间按空间邻接移动（`PANE_NEIGHBORS`），
  普通方向键只在区域内起作用。状态栏显示当前区域的可用键。

## 9. 打包与发布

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

## 10. 开发须知（踩过的坑）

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
