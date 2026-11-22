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
