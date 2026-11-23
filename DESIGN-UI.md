# LiMus 交互与视觉设计

> 当前实现：**TUI 平铺式（Terminal UI + Window Tiling）**，v0.22.0 起。

## 1. 设计语言来源

| 来源 | 取用的规则 |
|---|---|
| [Monospace Design TUI](https://github.com/coreyt/monospace-design-tui)（coreyt, CC BY-SA 4.0） | 字符网格对齐；1px 边框即分割线；标题嵌在顶边框；**反色 = 选中**；状态栏常驻快捷键；有限命名调色板（源自 CUA / OS-2 / Turbo Vision / Norton Commander / DEC 等真实终端） |
| [Window Tiling](https://interfacelineage.com/window-tiling)（Interface Lineage） | 屏幕细分为**非重叠区域**，一个区域一个面板；面板由分割线界定而不是浮动卡片；焦点在区域间移动；「位置本身承载信息时不要用平铺」——所以列表保持固定列宽语义 |
| [Departure Mono](https://github.com/rektdeckard/departure-mono)（Helena Zhang, SIL OFL） | 像素等宽字体；13px / 行高 1.45 |

## 2. 硬性规则

- **没有圆角、没有阴影、没有渐变、没有缩放动画**（`border-radius: 0`）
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

## 5. 交互

- 鼠标：点击行选中、双击播放、点进度 seek、点面板切焦点、滚轮滚动
- 键盘：`SPACE` 播放暂停 / `←→` 快进退 / `↑↓` 音量 / `/` 聚焦搜索 / `ESC` 收起层
- 列表行 hover 只变背景色，选中用反色（与 TUI 一致）

## 6. 待做

- 全屏可视化目前仍是 Canvas 图形，需改成**字符频谱**（`▁▂▃▄▅▆▇█`），才算真正完成这套语言
