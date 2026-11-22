# 浮音 BiliMusic

基于 B 站视频音源的桌面音乐播放器 — 听 B 站上的音乐，但以「歌」为单位呈现：
标题、歌手、歌词、封面自动正规化为音乐元数据。

![status](https://img.shields.io/badge/version-0.1.1-blue) ![platform](https://img.shields.io/badge/platform-Windows-green)

## 特色

1. **智能标题解析 + 双引擎正规化匹配**
   B 站标题千奇百怪（`【4K无损】《晴天》- 周杰伦 高燃混剪`），三层管道剥噪 →
   结构提取 → 在网易云/QQ 搜索结果中按「名称相似度 0.5 + 时长±5s 0.25 + 歌手重合
   0.25」打分取最优。双引擎互补版权缺口（网易缺周杰伦，QQ 补位，同分优先官方曲库）。

2. **视频 CC 字幕直接当歌词**（需登录态），网络歌词优先级可配

3. **封面双源**：B 站视频封面 / 音乐平台专辑封面，auto/bili/net 可切

4. **迷你浏览器**：内置 B 站浏览器逛站，视频页一键「♪ 收听此视频」

5. **可视化**：bars / wave / circular / mirror 四插件（复用浮岛音乐插件体系），
   MediaElementSource→Analyser 实时频谱

## 使用

```
npm install
npm start          # 开发运行
scripts/build.ps1  # 打包 MSI（详见脚本内绕坑注释）
```

### 设置（应用内 设置 页）

| 项 | 说明 |
|---|---|
| SESSDATA | B 站 Cookie（F12 → Application → Cookies → bilibili.com）。填入解锁 192kbps+/FLAC、CC 字幕、收藏夹导入 |
| 封面源 | auto（网络优先）/ bili / net |
| 音质 | max（FLAC 优先，解码失败自动降级）/ high（AAC 192k）/ compat |
| 歌词源 | auto（网络优先）/ cc / net |

## 架构

见 [DESIGN.md](DESIGN.md)。核心模块：

```
js/bilibili/api.js          B 站 API（主进程）：WBI 签名/搜索/DASH/字幕/收藏夹 + 网易/QQ 音乐搜索
js/bilibili/title-parser.js 标题剥噪与候选提取（node js/bilibili/title-parser.js 可单测）
js/bilibili/matcher.js      正规化匹配打分（node js/bilibili/matcher.js 可单测）
js/bili-source.js           HTMLAudioElement 播放 + Web Audio 频谱
js/visualizer.js + viz-plugins/  可视化（复用浮岛音乐）
```

## 已知限制

- B 站搜索接口 ~1qps 风控，连续搜索会有随机间隔
- mcdn P2P 边缘节点浏览器直连不可靠，选流时已强制 upos CDN
- 未登录只拿 64/128kbps 音质，CC 字幕接口必须登录
- MSI 打包在 DSH 类沙盒环境需 scripts/build.ps1 的绕坑配置（详见注释）

## License

MIT
