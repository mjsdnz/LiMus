# 浮音 BiliMusic — 设计文档

> 基于 B 站视频音源的桌面音乐播放器。v0.1 设计（2026-11-22）。
> 复用浮岛音乐（dynamic-island-desktop）的可视化插件、歌词引擎、音频引擎。

## 1. 产品定位

- 音乐软件（不是看视频的）：听 B 站上的音乐视频，但以「歌」为单位呈现 —
  标题、歌手、歌词、封面全部正规化为音乐元数据
- 特色能力：
  1. **智能标题解析 + 音乐平台正规化匹配**
  2. **视频 CC 字幕直接当歌词**（时间轴比网络歌词更贴合该视频）
  3. **封面双源**：B 站视频封面 / 网络音乐平台封面，可切换
  4. **内置迷你浏览器**：逛 B 站时一键「收听」当前视频
  5. 可视化（复用 viz-plugins 四插件）+ 播放列表 + 收藏夹导入

## 2. 架构

```
Electron 主进程
├─ bilibili-cookie 存储（userData/config.json，设置页录入 SESSDATA）
├─ 迷你浏览器窗口（BrowserWindow 加载 bilibili.com，注入「收听」按钮）
└─ net 代理（渲染进程跨域统一走主进程 net.fetch，附 Cookie/Referer）

渲染进程
├─ js/bilibili/api.js        B站API层：wbi签名/搜索/playurl/字幕/收藏夹
├─ js/bilibili/title-parser.js  标题剥噪 + 结构提取
├─ js/bilibili/matcher.js    音乐平台正规化匹配（网易云/QQ，时长+相似度打分）
├─ js/bilibili/subtitle2lrc.js  CC字幕 JSON → LRC
├─ js/bili-source.js         MusicSource 实现（对接播放状态机）
├─ js/visualizer.js + viz-plugins/  复用浮岛的可视化（AnalyserNode 驱动）
└─ js/app.js                 UI 逻辑（搜索/播放列表/歌词/封面）
```

## 3. 标题解析与匹配（核心技术）

三层管道，宁缺毋滥：

1. **剥噪**：去 `【】〔】[]` 标签（4K/MV/高燃/修复…）、`1080P` 等画质词、
   UP 署名（`~by xxx`、`- xxx投稿`）、多余分隔符 `丨 | / _`
2. **结构提取**（按优先级）：
   - `《歌名》` 书名号引用 → 直接采纳，最高置信
   - `A - B`：区分「歌手-歌名」vs「歌名-歌手」交给匹配阶段双解尝试
   - 日文/英文 `歌名 / 歌手`、`feat.`、`cover by` 等
3. **正规化匹配**：候选（歌名±歌手组合）→ 网易云/QQ 搜索 → 打分：
   - 名称归一化相似度（去空格/全半角/大小写）权重 0.5
   - 歌手重合 权重 0.3
   - **视频时长 vs 曲目时长 ±5s** 权重 0.2（强判别器）
   - 综合 ≥0.75 采纳（confidence=high），0.5~0.75 low（展示但标注），
     <0.5 用原始解析结果，状态「未匹配」

## 4. B 站 API（非官方，全部走主进程 net.fetch）

| 功能 | 接口 | 备注 |
|---|---|---|
| WBI 签名 | `x/web-interface/nav` 取 img_key/sub_key → mixinKey → MD5 | node crypto，缓存 ~12h |
| 搜索 | `x/web-interface/wbi/search/type?search_type=video` | 需 Cookie+签名；限速 1qps 随机间隔 |
| 视频信息 | `x/web-interface/wbi/view?bvid=` | 分 P：pages[] 每页 cid/duration |
| 播放地址 | `x/player/wbi/playurl?fnval=16` | DASH，取 audio 最高码率（30280>30232>30216） |
| 字幕 | `x/player/wbi/v2?bvid&cid` → data.subtitle.subtitles[] | 需 SESSDATA；subtitle_url JSON→LRC |
| 收藏夹 | `x/v3/fav/resource/list` | 需 Cookie；批量导入播放列表 |
| 检测音乐区 | tid ∈ {28,31,59,194,130...} 音乐分区加分 | 搜索结果排序用 |

音质策略：登录态（SESSDATA）→ 192kbps+；游客 64/128kbps。
m4s 音频直接 `<audio src>` 播放（fMP4 moov 在头部，Chromium 可直接解码；
Phase 1 实测，失败则退 MSE 或附带 ffmpeg remux）。

## 5. 迷你浏览器

独立 BrowserWindow 加载 bilibili.com（完整登录可用）：
- 监听导航到 `video/BV...` 页 → 浮出「♪ 收听此视频」按钮 → 提取 bvid 加入播放列表
- 工具条极简：地址栏 + 返回 + 收听按钮，其余不加

## 6. 里程碑

- [x] M0 设计 + 脚手架（复用模块拷贝）
- [x] M1（2026-11-22 完成，真实 API 冒烟通过）
- [x] M2（2026-11-22 完成，端到端：搜索→播放24s→匹配晴天-周杰伦(high)→网络歌词）
- [x] M3 部分（2026-11-22）：迷你浏览器收听链路 ✅ / 设置持久化 ✅ / 封面双源 ✅；收藏夹导入待用户提供 SESSDATA
- [x] M4 打包（2026-11-22）：BiliMusic 0.1.0.msi 81MB 构建成功，安装产物冒烟通过（search/play/api）；失败降级与限速已在 api 层内置；打磨项随 v0.2 迭代
