# LiMus — 当前状态

> 更新时间：2026-11-25 · 已发布版本 **v0.34.3**（[Releases](https://gitcode.com/mjsdnz/LiMus/releases)）
> 架构见 [DESIGN.md](DESIGN.md)，界面规则见 [DESIGN-UI.md](DESIGN-UI.md)，逐版本变更见 [CHANGELOG.md](CHANGELOG.md)。

## 一、定位

Electron 桌面音乐播放器。B 站视频作音源，元数据（歌名 / 歌手 / 专辑 / 歌词）以网易云 + QQ 为准。
界面是 TUI 平铺风格，全键盘可操作。

## 二、现在能用的（2026-11-25 实测）

主链路 12 步冒烟全部通过，0 异常（`scripts/smoke.ps1`）：

```
启动（字体 2/2、队列恢复）
 → 搜索 30 条
 → 进二级音源
 → 播放（B 站音频流 + 后台正规化）
 → 沉浸层
 → 频谱在动
 → 四个视图都能渲染（搜索 / 音乐库 / 队列 / 设置）
 → 键盘树：导航 → 内容 → 播放 → 队列，抽屉开关，光标同步
```

此外已具备：本地收藏、B 站收藏夹列表、队列按歌去重与持久化、音源切换、6 套配色、全屏字符频谱、
B 站登录窗口（SESSDATA 加密存储）。

## 三、已知问题

| 问题 | 说明 |
|---|---|
| B 站风控没有友好提示 | 搜索触发 `-412` / `-352` 时界面只是没结果 |
| 小数字号 | 中文用了 12.5 / 11.5 / 11px，Unifont 点阵在非整像素上边缘可能发虚；是否归整整数字号待定 |
| 强杀会丢最近的队列改动 | localStorage 由 Chromium 延迟落盘；正常关窗口会落盘。测试脚本硬杀进程时注意这一点 |
| 未代码签名 | 首次运行 SmartScreen 会拦 |
| 仅 Windows | 只打了 MSI |

## 四、技术债

按「加新功能前值不值得先处理」排序：

| 优先 | 项 | 现状 | 建议 |
|---|---|---|---|
| **高** | `js/app.js` 单文件 2,374 行 | 搜索 / 找音源 / 播放 / 队列 / 各视图 / 键盘树 / 沉浸层全在一起 | 加大功能前按领域拆成模块（如 `views/`、`playback/`、`keyboard.js`），否则只会更难改 |
| 中 | 两处列表未接 `List` | B 站直搜结果（`renderSearchResults`）、收藏夹文件夹内容（`openFavFolder`）是旧的手工渲染，没有键盘光标 | 动到时顺手迁 |
| 中 | `set-config` 没有字段白名单 | 渲染层传什么就合并进 `config.json` | 在主进程加白名单 |
| 低 | `pics/` 224 张历史截图（26 MB）入库 | 多数是旧界面的调试截图，CHANGELOG 里有引用 | 决定保留还是归档 |
| 低 | 开发脚本写死 `D:\LiMusDev` | `dev-start.ps1` / `dev-stop.ps1` | 换机器需要改 |
| 低 | `state.song` 多处改写 | 已知陷阱，靠约定回避 | 逐步收敛到 `state.currentSong` |

## 五、怎么测、怎么发

```powershell
# 冒烟：启动测试实例 → 走一遍主链路 → 关闭。需要网络
pwsh -NoProfile -File scripts/smoke.ps1

# 只启动，自己看界面
pwsh -NoProfile -File scripts/dev-start.ps1
pwsh -NoProfile -File scripts/dev-stop.ps1          # 关闭

# 打包
pwsh -NoProfile -File scripts/build.ps1              # → dist\LiMus <版本>.msi
```

- 测试副本在 `D:\LiMusDev`（原因见 README「开发」一节），`dev-start.ps1` 每次整目录同步源码。
- 冒烟脚本通过 CDP（端口 9223）驱动，用的是合成 `KeyboardEvent`，验证的是逻辑而不是真实按键的送达。
- 想在测试实例里直接读写内部状态：`localStorage.setItem('limus-debug','1')` 后刷新，用 `window.__limus`。
- 发布步骤（打包 → 推送 → 建 Release 传附件）见 DESIGN.md §9。

## 六、加新功能从哪里入手

| 要做的事 | 入口 |
|---|---|
| 加一个视图（左侧导航多一项） | `index.html` 的 `.rail-btn` → `NAV_VIEWS` → `goView()` → 写 `renderXxx()`，用 `List` + `TextBox`，结尾调 `paintFocus()` |
| 加一种音源 / 改搜索 | `js/bilibili/api.js` 里加 handler → `electron-preload.js` 暴露 → `app.js` 调用 |
| 改「怎么算同一首歌」 | `js/model/song.js` 的 `Song.keyOf`；注意 DESIGN.md §5 的几条规则 |
| 改匹配 / 排序 | `js/bilibili/matcher.js`（正规化匹配）、`relevance.js`（音源排序） |
| 加全局快捷键 | `app.js` 末尾的 `keydown` 处理器；面板间的移动只走 `Alt + 方向` |
| 加界面文字 / 列表 | 一律用 `TextBox` / `List`，不要手写截断和选中逻辑（规则见 DESIGN-UI.md §6） |
| 加运行时资源目录 | 必须同步加进 `package.json` 的 `build.files`，否则安装后缺文件 |

## 七、等你决定的事

1. **新功能是什么**——确定后我再判断上面哪些技术债应该先清（尤其是 `app.js` 拆分）。
2. 小数字号要不要归整。
3. `pics/` 历史截图保留还是归档。
4. 内容区普通 `←` 目前是「回导航」。队列区已经改成 `←` 只管收抽屉、面板移动只走 `Alt + 方向`；内容区要不要统一成同样的规则。
