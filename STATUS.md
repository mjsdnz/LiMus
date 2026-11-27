# LiMus — 当前状态

> 更新时间：2026-11-27 · 已发布版本 **v0.34.3**（[Releases](https://gitcode.com/mjsdnz/LiMus/releases)），
> 之后有一个未发布的整理版本（模块化 + 若干修复），见 CHANGELOG 末尾。
> 架构见 [DESIGN.md](DESIGN.md)，界面规则见 [DESIGN-UI.md](DESIGN-UI.md)。

## 一、定位

Electron 桌面音乐播放器。B 站视频作音源，元数据（歌名 / 歌手 / 专辑 / 歌词）以网易云 + QQ 为准。
界面是 TUI 平铺风格，全键盘可操作。

## 二、现在能用的（2026-11-27 实测）

冒烟测试 31 步全部通过，0 异常（`pwsh -NoProfile -File scripts/smoke.ps1`）：

```
启动（字体、队列恢复） → 搜索 → 进二级音源 → 播放 → 沉浸层 → 频谱
 → B 站直搜 → 切回平台搜索
 → 列表右键菜单 → 曲目块右键（专用菜单）→ 播放坞右键（通用菜单）
 → 配色切换 → 设置保存 → 变更音源 → 抽屉里键盘选曲播放
 → 双击顶栏最大化 / 还原 → 四个视图 → 键盘焦点树 → 调试钩子
 → 歌单：列表 → 内容页 → 全部加入队列 → 自动找音源播放 → 队列恢复
```

此外已具备：本地收藏、B 站收藏夹列表、队列按歌去重与持久化、6 套配色、全屏字符频谱。

## 二·五、导入自己的歌单（网易云音乐 / QQ 音乐）——两家都在真实账号上验证过

到「设置」登录网易云音乐或 QQ 音乐，「02 音乐库 → 歌单」里就会出现账号里的歌单，逐首播放或整张加入队列。

| | QQ 音乐（真实账号实测） | 网易云（真实账号实测） |
|---|---|---|
| 登录窗口 → 自动识别 → 重启后仍在 | ✓ | ✓ |
| 昵称 | ✓ | ✓ |
| 歌单列表 | 5 个（我喜欢 3547 / 开车 4 / 最近爱听 35 / …） | 2 个（我喜欢的音乐 169 / 2025 年度歌单 10） |
| 曲目解析（歌名 / 歌手 / 时长 / 专辑 / 封面） | ✓，3547 首分页读取 2.6 秒 | ✓ |
| 收藏的歌单 | 读不到（QQ 音乐网页已不再提供，旧接口全部 404） | 能读 |

- QQ 音乐的登录凭据只有几天有效，过期后设置页显示「已过期」，重新登录即可。
- 登录后的接口字段是按对方网页代码写的，对方改版时可能失效：接口层会把对不上的原始数据字段名打到主进程控制台。
- **队列存在浏览器的 localStorage 里（上限约 5 MB）**：3300 首的队列约占 1 MB 字符。整张导入几个大歌单后接近上限，
  超出后队列不再持久化（不会报错，重启恢复到上次成功保存的状态）。见技术债。

## 二·六、大列表性能（2026-11-27）

所有列表在条数超过 60 时只渲染看得见的那一段（`ui/list.js` 的虚拟化，规则见 DESIGN-UI.md §6）。

| 3299 首的歌单 | 之前 | 现在 |
|---|---|---|
| DOM 节点 | 46,186 | 324 |
| 光标移动一次 | 333 ms | 2.3 ms |
| 滚动一屏 | 74 ms | 9 ms |

队列里有 3302 首时：整张加入 52 ms，「队列」视图 14 ms，抽屉打开 8 ms，光标移动 0.1~0.2 ms。


## 三、已知问题

| 问题 | 说明 |
|---|---|
| B 站风控没有友好提示 | 搜索触发 `-412` / `-352` 时界面只是没结果 |
| 强杀会丢最近的队列改动 | localStorage 由 Chromium 延迟落盘；正常关窗口会落盘。`dev-stop.ps1` 是强杀 |
| 未代码签名 | 首次运行 SmartScreen 会拦 |
| 仅 Windows | 只打了 MSI |

## 四、技术债

| 优先 | 项 | 现状 | 建议 |
|---|---|---|---|
| **中** | 播放队列存在 localStorage 里 | 上限约 5 MB，3300 首约占 1 MB 字符（每首找到音源后还会变大）。超出后 `saveQueue` 静默失败，队列不再持久化 | 挪到 `userData/queue.json`（和 `local-favs.json` 一样由主进程读写），没有大小限制 |
| **中** | 两处列表未接 `List` | B 站直搜结果（`views/search.js` 的 `renderSearchResults`）、收藏夹文件夹内容（`views/library.js` 的 `openFavFolder`）是旧的手工渲染，没有键盘光标，也没有虚拟化 | 动到时顺手迁 |
| 低 | 开发脚本写死 `D:\LiMusDev` | `dev-start.ps1` / `dev-stop.ps1` / `smoke.ps1` | 换机器需要改 |
| 低 | `state.song` 多处改写 | 已知陷阱，靠约定回避 | 逐步收敛到 `state.currentSong` |
| 低 | 播放坞右键菜单的那支分支曾长期失效 | 已修（选择器从 `#dock` 改成 `#now-pane`） | — |

~~主进程 `set-config` 没有字段白名单~~ —— 已加白名单（`SETTABLE_KEYS`），登录凭据只能走各自的登录 / 退出流程。

~~`app.js` 单文件 2,400 行~~ —— 已拆成 17 个模块，见 DESIGN.md §8。
~~`pics/` 历史截图~~ —— 已删除 222 张无引用的，只留 2 张 CHANGELOG 用图。

## 五、怎么测、怎么发

```powershell
# 冒烟：启动测试实例 → 走 31 步 → 关闭。需要网络，大约 3 分钟
pwsh -NoProfile -File scripts/smoke.ps1

# 只启动，自己看界面
pwsh -NoProfile -File scripts/dev-start.ps1
pwsh -NoProfile -File scripts/dev-stop.ps1          # 关闭（强杀进程）

# 打包
pwsh -NoProfile -File scripts/build.ps1              # → dist\LiMus <版本>.msi
```

- 测试副本在 `D:\LiMusDev`（原因见 README「开发」一节），`dev-start.ps1` 每次整目录同步源码（含 `fonts/`）。
- 冒烟脚本通过 CDP（端口 9223）驱动，用的是合成 `KeyboardEvent` / `MouseEvent`，验证的是逻辑而不是真实按键的送达。
  它会往测试实例的队列里加一首《晴天》、切一次当前曲、给这首歌换一次音源；不删队列、不动收藏、不写剪贴板。
  歌单流程那段会临时往队列里加几首，结束后恢复原队列并重载。
- **冒烟没覆盖的**：
  - 三家的登录 / 退出本身（会弹登录窗口）。登录之后的接口在开发机上登录过才测得到（冒烟里有一步，登录过就跑）。
  - 本地收藏的增删、B 站收藏夹文件夹内容页、队列里移除、「下一首播放」、复制类操作（写剪贴板）、在浏览器打开。动到这些时手动验。
- 想在测试实例里直接读写内部状态：`localStorage.setItem('limus-debug','1')` 后刷新，用 `window.__limus`。
- 发布步骤（打包 → 推送 → 建 Release 传附件）见 DESIGN.md §10。

## 六、加新功能从哪里入手

先读 DESIGN.md §8 的三条规则。然后：

| 要做的事 | 入口 |
|---|---|
| 加一个视图（左侧导航多一项） | `index.html` 的 `.rail-btn` → `keyboard.js` 的 `NAV_VIEWS` → `views/router.js` 的 `VIEW_TITLES` / `goView()` → 新建 `views/xxx.js`，用 `List` + `TextBox`，结尾调 `paintFocus()` |
| 加一种音源 / 改搜索 | `js/bilibili/api.js` 里加 handler → `electron-preload.js` 暴露 → `views/search.js` 调用 |
| 改「怎么算同一首歌」 | `js/model/song.js` 的 `Song.keyOf`；注意 DESIGN.md §5 的几条规则 |
| 改匹配 / 排序 | `js/bilibili/matcher.js`（正规化匹配）、`relevance.js`（音源排序） |
| 加全局快捷键 | `keyboard.js` 末尾的 `keydown` 处理器；面板间的移动只走 `Alt + 方向` |
| 加界面文字 / 列表 | 一律用 `TextBox` / `List`，不要手写截断和选中逻辑（规则见 DESIGN-UI.md §6） |
| 加需要共享的可变状态 | 放进 `core/store.js` 的 `state` / `config` / `ui`，不要导出新的 `let` |
| 加只做事件绑定的模块 | 必须在 `app.js` 里 `import` 一次，否则不会被加载 |
| 加运行时资源目录 | 必须同步加进 `package.json` 的 `build.files`，否则安装后缺文件 |
| 加一个需要登录的平台账号 | `electron-main.js` 的 `PROVIDERS` 里加一项（登录页、怎么读 Cookie、怎么算登录成功）→ `js/platform/accounts.js` 加接口 → `electron-preload.js` 的 `platform` 暴露 → 设置页加卡片 |

## 七、下一步

「导入歌单」两家都已在真实账号上验证，可以发布（等你说了再构建）。
技术债里值得先做的一项：把播放队列从 localStorage 挪到文件——现在整张导入几个大歌单就会逼近存储上限。
