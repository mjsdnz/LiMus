# LiMus

基于 B 站视频音源的桌面音乐播放器。听的是 B 站上的音乐视频，但界面以「歌」为单位：
歌名、歌手、专辑、歌词、封面都以网易云 / QQ 音乐为准，B 站只负责提供声音。

![version](https://img.shields.io/badge/version-0.34.3-blue) ![platform](https://img.shields.io/badge/platform-Windows%20x64-green) ![electron](https://img.shields.io/badge/electron-33.4-9feaf9) ![license](https://img.shields.io/badge/license-MIT-gray)

## 特色

**找歌**
- **两级找音源**：先在网易云 + QQ 双引擎搜歌，选定一首后，再为这首歌去 B 站找视频。
  两家曲库互补版权缺口（网易缺的 QQ 补）。
- **B 站直搜**：也可以跳过平台，直接搜 B 站视频。
- **音源排序看时长**：视频时长和曲目时长越接近越靠前，差 90 秒以上直接排除；
  纯音乐相关度另算（无损 / 试听 / 《书名号》歌名等特征加分）。

**元数据正规化**
- B 站标题千奇百怪（`【4K无损】《晴天》- 周杰伦 高燃混剪`），先剥噪、提取结构，
  再拿候选去双引擎匹配。权重：歌名 0.40 / 时长 0.40 / 歌手 0.20。
- **一首歌 = 多个音源**：同一个 UP 的不同视频、不同 UP 的版本，都归到同一首歌下面，可随时切换。
  队列按「歌」去重，而不是按视频。
- **歌词**：平台歌词（QQ / 网易）优先，视频 CC 字幕可作备选。
- **封面**：平台专辑封面 / B 站视频封面，可切换。

**界面**
- **TUI 平铺风格**：终端式界面，全键盘可操作。1px 边框、零圆角、零阴影，层次只靠边框 + 反色 + 明度差。
- 像素字体：拉丁 [Departure Mono](https://github.com/rektdeckard/departure-mono)，
  中文 [GNU Unifont](https://unifoundry.com/unifont/)。
- 6 套终端配色（默认蓝、琥珀、绿磷光、Norton Commander、OS/2、单色）。
- 沉浸层（大封面 + 滚动歌词），以及全屏字符频谱（`▁▂▃▄▅▆▇█`）。

**其它**
- **导入自己的歌单**：在应用里登录网易云音乐或 QQ 音乐，「音乐库 → 歌单」里就能看到自己的歌单，
  逐首播放或整张加入队列。歌单里的歌只有平台身份，B 站音源等到播放时才自动去找，所以上千首也是瞬间导入。
  （网易云能看到创建的和收藏的；QQ 音乐只能看到自己创建的，含「我喜欢」。）
- 播放队列、本地收藏持久化，重启恢复。
- B 站收藏夹导入（需登录）。
- 登录走应用内的独立窗口（B 站 / 网易云 / QQ 音乐），凭据用系统 DPAPI 加密存储。

## 安装

到 [Releases](https://gitcode.com/mjsdnz/LiMus/releases) 下载 `LiMus x.y.z.msi`（Windows x64，约 82 MB）。

> 安装包没有代码签名，首次运行 SmartScreen 会拦一下：点「更多信息 → 仍要运行」。

需要 Windows 10 及以上。播放需要网络。三个账号都是可选的，各自解锁：

| 登录 | 解锁 |
|---|---|
| B 站 | 192kbps 以上音质 / FLAC、视频 CC 字幕歌词、B 站收藏夹 |
| 网易云 | 「音乐库 → 歌单」里自己的歌单（创建的和收藏的） |
| QQ 音乐 | 「音乐库 → 歌单」里自己创建的歌单（含「我喜欢」） |

都不登录也能用：搜歌、找音源、播放、歌词、队列、本地收藏都不需要任何账号。

## 上手

打开后光标在左侧导航，直接打字搜索即可。

```
┌─────────┬────────────────────────────────┐
│ 导航     │ 搜索框                          │
│ 01 搜索  ├────────────────────────────────┤
│ 02 音乐库│ 内容区                          │
│ 03 队列  │ （搜索结果 / 音源 / 收藏…）      │
│ 04 设置  ├──────────────────┬─────────────┤
│         │ 正在播放          │             │
│         ├──────────────────┤             │
│         │ 频谱              │ 队列         │
├─────────┴──────────────────┴─────────────┤
│ 状态栏：当前区域的可用键                    │
└──────────────────────────────────────────┘
```

**先选区域，再在区域里操作。** 区域之间用 `Alt + 方向键`，按屏幕上的位置移动（`Alt+↓` 就是去下面那块）。

| 区域 | 按键 |
|---|---|
| 全局 | `/` 搜索 · `Space` 播放暂停 · `Esc` 逐层收起（收起浮层；没有浮层时回到导航） |
| 导航 | `↑↓` 选视图 · `Enter` 进入 |
| 内容 | `↑↓` 选行 · `Enter` 播放 / 进入下一级 |
| 正在播放 | `←→` 上一首 / 下一首 · `Enter` 沉浸层 · `↑↓` 音量 |
| 队列 | `↑↓` 选曲 · `Enter` 播放 · `→` 展开抽屉 · `←` 收起 |

普通方向键只做**当前区域内**的事；去别的区域一律用 `Alt + 方向`。

搜索流程：输入关键词 `Enter` → 平台结果里 `Enter` 一首歌 → 进入该歌的 B 站音源列表 → `Enter` 播放。
列表里单击是选中，双击或 `Enter` 才播放。

**导入歌单**：先到「设置」登录网易云音乐或 QQ 音乐（会弹出一个登录窗口，扫码或账号登录，登录后自动关闭），
然后到「02 音乐库 → 歌单」，选一个歌单按 `Enter` 进去：

| 操作 | 效果 |
|---|---|
| 在某首歌上 `Enter` | 立即播放（自动找 B 站音源） |
| 「全部加入队列」 | 整张歌单插到当前曲之后 |
| 「播放全部」 | 加入队列并从第一首开始播 |
| 播放中点「音源」换一个视频 | 选完自动回到这个歌单 |

正在播放的那一行会反色。几千首的歌单也是瞬间打开——列表只渲染看得见的那一段。

## 开发

环境：Node.js 20+，Windows。

```powershell
npm install

# 冒烟测试：启动测试实例 → 走 31 步（搜索→播放→沉浸层→直搜→右键菜单→配色→设置→变更音源→抽屉选曲→窗口键→键盘树→歌单流程）→ 关闭。需要网络
pwsh -NoProfile -File scripts/smoke.ps1

# 只启动测试版：把源码同步到 D:\LiMusDev 后运行（见下方说明），会先关掉旧实例
pwsh -NoProfile -File scripts/dev-start.ps1

# 关闭测试版
pwsh -NoProfile -File scripts/dev-stop.ps1

# 打包 MSI 到 dist/
pwsh -NoProfile -File scripts/build.ps1
```

**为什么测试版要拷到 `D:\LiMusDev`？** 在部分沙盒环境里，`D:\workspace` 下的路径带低完整性标签，
Electron 启动即崩。`dev-start.ps1` 每次启动前整目录同步源码过去，所以改完代码重跑一遍脚本即可。
路径写死在脚本里，换机器需要改。

### 目录结构

```
electron-main.js            主进程：窗口、配置与本地收藏持久化、B 站 / 音乐平台请求代理、三家的登录窗口
electron-preload.js         contextBridge：渲染层唯一能调用的接口 window.biliAPI（只挂在主窗口）
index.html                  唯一的页面：导航 / 内容 / 正在播放 / 频谱 / 队列 / 沉浸层 / 抽屉
css/app.css                 全部样式：TUI 主题、6 套配色、各面板

js/app.js                   渲染层入口：只有启动顺序（约 50 行）
js/keyboard.js              键盘焦点树：Alt+方向 在区域间移动，普通方向键在区域内起作用

js/core/
  store.js                    全局状态 state、配置 config、导航光标位置
  dom.js                      取元素、转义、时间格式、toast、封面地址
js/ui/
  text-box.js                 TextBox：文字框，放得下就省略，选中时匀速滚动
  list.js                     List：统一的列表行为（选中 / 激活 / 正在播放）；超过 60 条只渲染看得见的那一段
  theme.js                    6 套配色的切换
  spectrum.js                 字符频谱（底部面板 + 全屏）
  now-layer.js                沉浸层
  context-menu.js             右键菜单
  window-controls.js          窗口键、双击顶栏最大化
js/views/
  router.js                   左侧导航 ↔ 视图
  search.js                   两级搜索与结果渲染、B 站直搜
  library.js                  音乐库：本地收藏、B 站收藏夹
  playlists.js                音乐库 → 歌单：网易云 / QQ 音乐账号里的歌单
  playlist.js                 队列视图
  settings.js                 设置与三家账号的登录态
js/playback/
  player.js                   音频源、进度、播放控制、音量
  track.js                    一首歌的播放流程：入队、自动找音源、后台匹配、歌词、面板文字
  queue.js                    队列：持久化、去重、底部面板、抽屉、变更音源
js/bilibili/
  api.js                      B 站 / 网易云 / QQ 接口（主进程 require），含 WBI 签名
  title-parser.js             B 站标题剥噪与候选提取
  matcher.js                  双引擎正规化匹配与打分
  relevance.js                搜索结果的音乐相关性打分
js/platform/
  accounts.js                 网易云 / QQ 音乐的账号与歌单接口（主进程 require，只读）
js/model/song.js            Song / SongQueue：「一首歌 = 平台身份 + 多个视频音源」
js/lyrics-engine.js         LRC 解析与时间同步
js/bili-source.js           音频播放封装（HTMLAudioElement + AnalyserNode）

fonts/                      Departure Mono、GNU Unifont 及许可证
build/                      应用图标
scripts/                    dev-start / dev-stop（测试实例）、smoke（冒烟测试）、build（打包）、make-icon
```

`title-parser.js`、`matcher.js`、`relevance.js` 不依赖 DOM，可以在 node 里单独 import 做验证。
往渲染层加新模块时读一下 [DESIGN.md §8](DESIGN.md) 的三条规则，都是踩过坑的。

### 文档

| 文档 | 内容 |
|---|---|
| [DESIGN.md](DESIGN.md) | 技术设计：进程模型、数据流、匹配算法、Song 模型、接口清单、存储、发布流程、开发须知 |
| [DESIGN-UI.md](DESIGN-UI.md) | 界面设计：设计语言、硬性规则、平铺骨架、键盘焦点树、TextBox / List 的语义 |
| [STATUS.md](STATUS.md) | 当前状态：已验证的功能、已知问题、技术债、从哪里开始加功能 |
| [TODO.md](TODO.md) | 待办：按优先级分组，每项带改法和验收标准 |
| [CHANGELOG.md](CHANGELOG.md) | 逐版本变更记录 |

## 已知限制

- **播放队列的存储有上限**：队列存在浏览器的 localStorage 里（约 5 MB），3300 首约占 1 MB。
  整张导入几个大歌单会逼近上限，超出后队列不再保存（重启回到上次成功保存的状态）。界面本身不受影响。
- **QQ 音乐的登录只有几天有效**：这是对方的设定，过期后到设置页重新登录即可。登录态在有效期内重启不需要重新登录。
- **QQ 音乐读不到「收藏的歌单」**：QQ 音乐网页已不再提供这个功能，只能读自己创建的（含「我喜欢」）。网易云创建的和收藏的都能读。
- 依赖 B 站、网易云音乐、QQ 音乐的非官方接口，对方改版时可能失效。B 站风控（`-412` / `-352`）时搜索没有结果，目前没有友好提示。
- B 站搜索接口约 1 次/秒，连续搜索会自动加随机间隔。
- 仅 Windows（只打了 MSI）。界面为固定像素布局，最小窗口 900×600。
- 没有代码签名，首次运行 SmartScreen 会拦。

## License

代码以 [MIT](LICENSE) 发布。

内置字体各自有独立许可，随安装包一起分发：
- **Departure Mono** — SIL Open Font License 1.1，见 `fonts/LICENSE-DepartureMono.txt`
- **GNU Unifont** — GPL v2 + 字体嵌入例外（允许随任意文档 / 软件嵌入分发），双重许可含 OFL 1.1
