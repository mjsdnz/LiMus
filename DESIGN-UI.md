# LiMus 交互与视觉设计

> 当前实现：**TUI 平铺式（Terminal UI + Window Tiling）**，v0.22.0 起。

## 1. 设计语言来源

| 来源 | 取用的规则 |
|---|---|
| [Monospace Design TUI](https://github.com/coreyt/monospace-design-tui)（coreyt, CC BY-SA 4.0） | 字符网格对齐；1px 边框即分割线；标题嵌在顶边框；**反色 = 选中**；状态栏常驻快捷键；有限命名调色板（源自 CUA / OS-2 / Turbo Vision / Norton Commander / DEC 等真实终端） |
| [Window Tiling](https://interfacelineage.com/window-tiling)（Interface Lineage） | 屏幕细分为**非重叠区域**，一个区域一个面板；面板由分割线界定而不是浮动卡片；焦点在区域间移动；「位置本身承载信息时不要用平铺」——所以列表保持固定列宽语义 |
| [Departure Mono](https://github.com/rektdeckard/departure-mono)（Helena Zhang, SIL OFL） | 拉丁字形：像素等宽 |
| [GNU Unifont](https://unifoundry.com/unifont/)（GPL + font embedding exception） | 中文字形：16px 全 CJK 点阵，**必须在 16px 字号下使用**才是清晰点阵 |

## 2. 硬性规则

- **没有圆角、没有阴影、没有渐变、没有缩放动画**（`border-radius: 0`）
- 基准字号 **16px**（Unifont 的原生点阵尺寸），行高 1.45
- 层次只靠三样：**1px 边框 + 反色 + 明度差**
- 尺寸用整数 px，与字符网格对齐
- 鼠标反馈同样受限：hover 只变色，active 才反色，不加光影
- 动效用 `steps()` 阶跃，不用平滑位移

## 3. 平铺骨架

```
┌───────────┬──────────────────────────────┐
│  nav      │  topbar（搜索/模式/窗口键）   │
│  168px    ├──────────────────────────────┤
│           │  content                     │
├───────────┴──────────────────────────────┤
│  dock（曲目 | 控制 | 进度 | 操作）         │
├──────────────────────────────────────────┤
│  statusbar（快捷键常驻 + 当前状态）        │
└──────────────────────────────────────────┘
```

面板标题用 `:: 名称` 写在头行；分区标签用 `-- 名称 ----` 收边。

## 4. 调色板

默认 **Default（蓝）**，其余在「设置 → 外观 → 配色」切换（即时生效，存 localStorage）：

| 名称 | 特征 |
|---|---|
| default | 深灰蓝底 + 蓝 accent |
| amber | 琥珀磷光（DEC VT 系） |
| green | 绿磷光 |
| commander | Norton Commander 蓝底黄字 |
| os2 | OS/2 青灰 + 白 |
| mono | 单色白 |

每套定义 6 个颜色变量：`--bg / --bg-2 / --bg-3 / --fg / --fg-dim / --fg-faint / --line / --accent`。

## 5. 交互：键盘焦点树

**先选大区，再在区内做小操作**（与预览页一致）：

```
TAB / Shift+TAB  →  在四个大区之间循环
                    nav  →  content  →  now  →  queue
```

| 大区 | 区内操作 |
|---|---|
| **导航** | `↑↓` 选视图 · `ENTER` 切换并进入内容区 |
| **内容** | `↑↓` 选行 · `ENTER` 播放/打开 · `←` 回导航 |
| **正在播放** | `←→` 上/下一首 · `ENTER` 播放暂停 · `↑↓` 音量 |
| **队列** | `ENTER` 打开队列抽屉 · `←` 回播放区 |

全局键（任何大区）：`/` 聚焦搜索 · `SPACE` 播放暂停 · `ESC` 逐层收起（沉浸层 → 可视化 → 队列抽屉 → 回导航）

焦点视觉：当前大区的**面板标题变成 accent 色**；区内光标用 **1px 内描边**（不引入光晕）。

- 鼠标与键盘共用同一入口 `goView()`，不会出现"鼠标能切、键盘切了不加载数据"
- 列表行 hover 只变背景色，选中用反色（与 TUI 一致）

## 6. 待做

- 全屏可视化目前仍是 Canvas 图形，需改成**字符频谱**（`▁▂▃▄▅▆▇█`），才算真正完成这套语言
