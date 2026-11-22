# Changelog

## v0.1.0 (2026-11-22)

首个内部版本。

- B 站音源播放：WBI 签名搜索 → DASH 音频（AAC 优先，过滤 mcdn）→ Referer/CORS 注入直连播放
- 标题智能解析 + 双引擎正规化匹配（网易云+QQ，时长/相似度/歌手加权，QQ 同分优先）
- CC 字幕→歌词管道（需 Cookie）；网络歌词（QQ/网易）
- 迷你浏览器一键收听；播放列表；设置（SESSDATA/封面源/歌词源/音质）
- 可视化（bars/wave/circular/mirror，复用浮岛插件）
- 打包：MSI 81MB（-sval 绕 ICE；electronDist 本地；缓存重定向）

## v0.1.1 (2026-11-22)

- 可视化修复：布局未就绪时 rAF 跳帧（NaN 尺寸异常杀死渲染链，同步回浮岛音乐）
- 播放队列持久化：重启恢复队列与索引
- 音质档位生效：max(FLAC优先)/high(AAC192k)/compat(AAC64k)，解码失败自动降级重试
- 可视化展开即渲染（不再依赖播放态判断）

## v0.1.2 (2026-11-22)

### 滚动修复
- `#main-col` 补 `min-height:0; overflow:hidden`：grid 子项默认 `min-height:auto`
  会被内容撑高（实测 885px > 窗口 635px），整页溢出被 `body overflow:hidden`
  裁掉下半截，而 `#content` 自身无溢出导致滚轮无效 —— 表现为"内容被切 + 滚不动"
- `#content` / `#content-row` 补 `min-height:0`；新增细滚动条样式
- 实测：`bodyScroll == 窗口高`、`#content` 可滚动 322px

### 搜索相关性（用户反馈：搜出来很多不是音乐）
- 新增 `js/bilibili/relevance.js`：按「标题行话 + UP主命名 + 时长先验 + 播放量」
  打分（0~10）。正特征扒自真实音乐 UP 标题：无损试听 / Hi-Res / 录音棚 /
  音乐馆 / 音乐局 / 电台 / 现场直拍 / 歌词版 / 纯享 / 翻唱 / cover / 《书名号》；
  负特征：教程/盘点/实况/杂谈/鬼畜/整活/开箱/评测/直播录像等
- 搜索默认「仅音乐」过滤 + 按相关性重排；过滤后不足 3 条自动回退全部
- 结果行显示相关性徽标（悬停看命中理由）；修复 track 模型 upName/duration 字段

### UI（参考 affectui.com 设计语言）
- accent 由 B 站粉改为 `#2F6BFF → #5E3EE0` 渐变；中性冷灰层级、14px 圆角、
  柔和阴影、悬停微抬升、播放行左侧 accent 条、搜索框 focus 光环、渐变进度条

### 图标
- 新增 `scripts/make-icon.py` 生成：蓝紫渐变圆角底 + 深色内层 + 均衡器柱 + 粉色播放三角
- 多尺寸 ICO（16/24/32/48/64/128/256），替换原复用图标
