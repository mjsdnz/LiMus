# LiMus 当前状态

> 更新时间：2026-11-24 · 版本 v0.32.4

## 一、定位

Electron 桌面音乐播放器。**B 站视频作音源**，元数据（歌名/歌手/专辑/歌词）以网易云 + QQ 为准。

## 二、现在能跑通的链路

```
输入关键词 → 平台搜索（网易云 + QQ 双引擎）
   ↓ 双击/Enter 选中一首歌
二级：为该歌找 B 站音源（按时长吻合度排序）
   ↓ 双击/Enter 播放
播放（B 站音频流 + 平台歌词 + 平台封面）
   ↓
沉浸层（封面/歌词滚动/进度控制）  /  全屏字符频谱
```

## 三、核心架构

### 三个 UI 类
| 类 | 文件 | 职责 |
|---|---|---|
| **TextBox** | `js/ui/text-box.js` | 所有会截断的文字：非选中=省略号，选中=单向恒速滚动（42px/s，尾部停 3.2s 再跳回开头） |
| **List** | `js/ui/list.js` | 所有列表：单击/↑↓=选中，双击/Enter=激活；行内 TextBox 自动跟随选中态 |
| **Song** | `js/model/song.js` | 按平台身份去重的"歌"，内部持多个视频音源 + 切换 |

### 已接 TextBox 的位置（全覆盖）
一级搜索、二级音源、本地收藏、B站收藏夹、队列视图、队列抽屉、
播放面板曲目名/歌手、沉浸层标题/歌手、二级面包屑标题/歌手。

### 已接 List 的位置（全覆盖）
一级搜索、二级音源、本地收藏、B站收藏夹、队列视图、队列抽屉。

### 键盘操作树
```
应用
├─ 区域层：ALT+方向 按空间邻接移动（不环绕）
│    [导航] [内容] [播放]
│           [频谱] [队列]
└─ 元素层：↑↓ 移动光标 · ENTER 激活 · ESC 返回上层
```

### 视觉语言
TUI 平铺 + Departure Mono（拉丁）+ GNU Unifont 16px（中日韩点阵）。
零圆角 / 零阴影 / 零渐变，层次只靠 1px 边框 + 反色 + 明度差。
6 套配色（设置 → 外观）。

## 四、已知问题与待办

### 死代码（不影响运行，但占体积）
| 项 | 体积 | 说明 |
|---|---|---|
| `js/visualizer.js` | 24K | Canvas 可视化插件宿主，字符频谱后不再使用 |
| `js/viz-plugins/` | 56K | 9 个插件（surface/bars/wave/circular/mirror/oscilloscope/lissajous/milkdrop/theme） |
| `viz-lab` 调试台 | — | 四列参数面板，对字符频谱无意义，按钮已隐藏 |
| `updateMarquee` / `scrollToRow` | — | 被 TextBox / List 取代的旧函数 |

### 功能缺口
- B 站收藏夹**文件夹内容**页仍是旧的 `forEach` 渲染（未接 List）
- 队列抽屉未接 List（点整条才打开）
- Milkdrop（Butterchurn）已从 UI 移除但依赖仍在 `package.json`

### 行为约定（容易踩的坑）
- `paintNowPlaying` 在 `startTrack` **入队之前**调用 → 不要在里面读 `state.queue[state.index]`
- `state.song` 会被多处改写 → 需要"当前对象"时用 `state.currentSong`
- 搜索框回车必须 `stopPropagation`，否则会被键盘树当成"激活列表"
- 选中态**只画描边不改背景**，否则会盖掉播放行的反色背景（黑底黑字）

## 五、测试方式

```bash
# 启动（必须在 D:\LiMusDev 跑，工作副本在 D:\workspace\limus）
cd /d/LiMusDev && env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe \
  --no-sandbox --disable-gpu --remote-debugging-port=9223 .

# 停止
pwsh -NoProfile -File scripts/dev-stop.ps1
```

CDP 测试脚本都在 `/tmp/*.mjs`（临时），仓库内保留了 `scripts/test-tui-mouse.mjs`。
