# MCP 拓展坞 · dsh-mcp-dock

[![Release](https://img.shields.io/github/v/release/lusihan11/dsh-mcp-dock?label=release)](https://github.com/lusihan11/dsh-mcp-dock/releases)
[![License](https://img.shields.io/github/license/lusihan11/dsh-mcp-dock)](./LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%E2%89%A50.2.0-6c5ce7)](https://github.com/deepseek-ai/deepseek-harness)
[![CI](https://github.com/lusihan11/dsh-mcp-dock/actions/workflows/ci.yml/badge.svg)](https://github.com/lusihan11/dsh-mcp-dock/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-mcp-dock)](https://www.npmjs.com/package/dsh-mcp-dock)
[![awesome-dsh-plugin](https://img.shields.io/badge/awesome--dsh--plugin-%E5%B7%B2%E6%94%B6%E5%BD%95-brightgreen)](https://awesome-dsh-plugin.com)
[![Stars](https://img.shields.io/github/stars/lusihan11/dsh-mcp-dock?style=social)](https://github.com/lusihan11/dsh-mcp-dock/stargazers)

**一份清单，管所有 MCP 服务器。** 装、开、关、体检、试调、升级——在 DSH 里一个页面搞定，DSH 启动时自动拉起，**永远不用开终端敲命令**。

> 给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的插件。MCP 协议本身是标准的，但**怎么启动、要哪些环境变量、超时配多久、配置写在哪**各家都不一样。拓展坞管的就是后面这层脏活。

![MCP 拓展坞面板：一屏看清每个 server 的启用状态、PATCH 行、运行时健康与来源](docs/panel.png)

---

## 目录

- [它到底解决什么问题](#它到底解决什么问题)
- [七条能力](#七条能力)
- [它怎么工作（一张图）](#它怎么工作一张图)
- [安装](#安装)
- [五分钟上手](#五分钟上手)
- [命令参考](#命令参考)
- [manifest 字段](#manifest-字段)
- [三种 server 类型](#三种-server-类型)
- [配置项](#配置项)
- [服务级补丁](#服务级补丁)
- [真实案例：AutoClip 的 180 秒挂死](#真实案例autoclip-的-180-秒挂死)
- [故障排查](#故障排查)
- [已知边界](#已知边界)
- [隐私与数据](#隐私与数据)
- [路线图](#路线图)
- [License](#license)

---

## 它到底解决什么问题

MCP 的协议层（`initialize` / `tools/list` / `tools/call`）已经统一了。**没统一的是协议之外的一切**：

| 层 | 现实 |
| --- | --- |
| **启动层** | 同一个 server，Claude 写成 `uvx xxx`，DSH 写成 `command` + `args` + 一堆 env。哪条 exe、哪个 Python、要不要镜像源——都藏在 README 里 |
| **客户端配置层** | Claude 用 `.mcp.json`，Cursor 用 `mcp.json`，DSH 用 `cordis.patch.yml`，字段名和层级完全不同 |
| **运维层** | 装完就忘。版本多少？还活着吗？工具几个？挂了怎么重连？只能开终端盲猜 |
| **怪物级依赖** | 有的 server 要独立 Python venv、要塞 ffmpeg、要在源码里打补丁。手搓一遍能用，换台机器全部重来 |

拓展坞把上面四层收进**一份 manifest**，然后用一个面板 + 一套 CLI 把它们管起来。

**一句话**：别的工具帮你"看"配置，拓展坞帮你"从零到能用"。

---

## 七条能力

| 能力 | 具体做什么 | 为什么值钱 |
| --- | --- | --- |
| **① 一条命令装** | `pip-venv` 自动建 venv、走镜像源装包；`npx` 直接解析包；`http` 填好 header | 换台机器不用重讲一遍过程 |
| **② 一个面板管** | 设置里的「MCP 拓展坞」页 + 独立网页 `http://127.0.0.1:7788`，开关、体检、试调都在里面 | 不用记命令 |
| **③ 宿主自动起** | DSH 启动时宿主半自动拉起本地服务，DSH 退出时跟着退 | 真正做到"像插件一样" |
| **④ 体检 = 真握手** | 不是 ping 端口，是走完整 `initialize` → `tools/list`，报出**真实工具数** | 端口通 ≠ 能用 |
| **⑤ 工具试调台** | 选 server、选工具、填 JSON、点调用、看返回 | 排障不用写脚本 |
| **⑥ 服务级补丁** | 声明「文件 + 锚点 + 替换」，装完幂等重打，升级自动重来 | 上游有 bug 也能用 |
| **⑦ 升级不丢** | 全部走 profile patch 层，不动 `app.asar` | DSH 升级插件不消失 |

---

## 它怎么工作（一张图）

```text
┌──────────────────────────── DSH 进程 ────────────────────────────┐
│                                                                  │
│  profile: ~/.dsh/profiles/desktop/                                │
│    package.json ──── dsh.profile.bundles 里挂 dsh-mcp-dock        │
│    cordis.patch.yml                                               │
│      ├─ # >>> mcp-dock: managed block ... (dock.mjs 自动重写)     │
│      │    - id: autoclip-bridge  ← 每个 server 一行 MCP client    │
│      │      name: @deepseek-ai/dsh-mcp-client                     │
│      │      args: [<id>]                                          │
│      └─ - id: dsh-mcp-dock       ← 宿主半，负责拉起面板           │
│                                                                  │
└────────────────────────────────┬─────────────────────────────────┘
                                 │ DSH 启动时 apply()
                                 ▼
                    探测 127.0.0.1:7788 /api/state
                    ├─ 通  → 复用（adopt）
                    └─ 不通 → 以 detached 拉起 dock.mjs ui 7788
                                 │
                                 ▼
┌──────────────────── dock.mjs ui（独立 Node 进程）──────────────────┐
│  http://127.0.0.1:7788                                           │
│    GET  /api/state        清单 + 实况                             │
│    POST /api/install      建 venv / 装包 / 打补丁                 │
│    POST /api/doctor       真握手，数工具                          │
│    POST /api/call         调工具                                  │
│    POST /api/enable|disable  写/摘 cordis.patch.yml 的桥接行      │
└────────────────────────────────┬─────────────────────────────────┘
                                 │ stdio / http
                                 ▼
                 context7   autoclip   github-mcp-server   ...
```

三个关键设计：

1. **托管块**：`cordis.patch.yml` 里只动 `# >>> mcp-dock ... # <<< mcp-dock` 之间那一段。你的其它配置、注释、别人的 patch 行**一个字节都不碰**。每次重写前自动备份 `.bak-dock-<时间戳>`。
2. **谁监听谁落盘**：`ui.pid` 由 `dock.mjs ui` 在 `listen` 成功后自己写，宿主只读不写——避免两边抢写同一个 pid 文件。
3. **宿主侧绝不阻塞启动**：`apply()` 不 await 任何网络/进程操作，异常全部吞掉写日志。最坏结果是"面板提示连不上"，而不是 DSH 起不来。

---

## 安装

> 当前版本 **0.2.1**，npm 与 GitHub 双通道同步发布：`npm i dsh-mcp-dock@0.2.1` 与 `github:lusihan11/dsh-mcp-dock#v0.2.1` 装到的是同一份代码。下面三种装法都能拿到 0.2.1。

### 方式一：DSH 插件市场（推荐）

> 已收录进 [awesome-dsh-plugin](https://awesome-dsh-plugin.com)（PR [#22444](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/22444)）。该目录也是 DSH 插件市场（dshmarket）的内置数据源，所以市场里直接能搜到。

本仓库同时充当一个 [format 1 插件市场索引源](https://github.com/deepseek-ai/deepseek-harness)：

```text
https://lusihan11.github.io/dsh-mcp-dock/index.json
```

DSH 里 **插件 → 插件市场 → 索引源 → 添加** 上面这个 URL，搜 `MCP Dock` 或 `拓展坞`，点安装，重启 DSH。

> 为什么需要手动加索引源：DSH 的插件市场默认不扫 npm，它读的是你配置的索引源列表（源码 `@deepseek-ai/dsh-plugin-market` 的 `indexes` 默认 `[]`）。这个 JSON 就是按它的 `parseMarketIndex` 规范生成的。

### 方式二：命令行（npm 源）

```bash
# npm 官方源（推荐，版本号即 tag）
pnpm add -w dsh-mcp-dock@0.2.1

# npm 不通时走 GitHub tag，内容是同一份
pnpm add -w "github:lusihan11/dsh-mcp-dock#v0.2.1"

# 需要绝对可复现就钉死 commit
pnpm add -w "github:lusihan11/dsh-mcp-dock#<sha>"
```

然后在 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` 里加一项 `"dsh-mcp-dock"`，重启 DSH。

> 如果你的 pnpm 卡在代理证书（`unable to verify the first certificate`），先 `env -u HTTPS_PROXY -u HTTP_PROXY` 直连，或 `NODE_OPTIONS=--use-system-ca`。

### 方式三：手动放包

```bash
git clone --depth 1 --branch v0.2.1 https://github.com/lusihan11/dsh-mcp-dock.git
cp -r dsh-mcp-dock ~/.dsh/profiles/desktop/node_modules/
```

`~/.dsh/profiles/desktop/package.json` 里两处：

```jsonc
{
  "dependencies": {
    "dsh-mcp-dock": "0.2.1"   // 两种写法都行：npm 版本号，或 github:lusihan11/dsh-mcp-dock#v0.2.1
  },
  "dsh": {
    "profile": {
      "bundles": ["...", "dsh-mcp-dock"]
    }
  }
}
```

重启 DSH。

### 验证装上了

```bash
# 1. 面板服务活着
curl http://127.0.0.1:7788/api/state

# 2. 清单能列出
node ~/.dsh/mcp-dock/dock.mjs list

# 3. 宿主日志
cat ~/.dsh/mcp-dock/ui-host.log
```

看到 `ready via host runtime pid=...` 就是宿主半接管成功了。

---

## 五分钟上手

DSH 启动后，打开 `http://127.0.0.1:7788`，或侧栏 **MCP 拓展坞**。

```text
ID                KIND       版本    状态    patch  操作
context7          npx        latest  已启用  有     停用 · 体检
github-mcp-server http       latest  未启用  -      启用 · 体检
autoclip          pip-venv   1.6.9   已启用  有     停用 · 体检
```

三个动作就够用：

1. **体检** —— 真连一次，告诉你几个工具、能不能用、缺什么环境
2. **启用** —— 写进 `cordis.patch.yml` 的托管块，DSH 下次加载生效
3. **停用** —— 从托管块摘掉，产线和配置文件都不删

面板底下还有**工具试调台**：选 server、选工具、填 JSON、点调用、看返回。排障不用改代码。

---

## 命令参考

Node 不在 PATH 时用完整路径，或者 `npx dsh-mcp-dock`。

| 命令 | 作用 | 说明 |
| --- | --- | --- |
| `list` | 清单 + 实况 | 每个 server 的 kind / 版本 / 是否启用 / 是否装了 / patch 行在不在 |
| `search <关键词>` | 搜清单 | 按 id / title / package 模糊搜 |
| `add <json \| url>` | 加一个 server | 直接贴 JSON，或给 GitHub 仓库地址自动解析 |
| `probe <pkg[@ver]>` | 探测能不能用 | 不写清单、不动 patch：真握手，报工具数；失败时把裸报错翻译成人话。`--add` 直接收进清单，`--args "mcp"` 传子命令，`--json` 给脚本用 |
| `discover <owner/repo>` | 从仓库发现 | 读仓库里的 `server.json` / `.mcp.json`，生成清单条目 |
| `auth <id> <Header>=<value>` | 写认证头 | 支持 `env:VAR` 从环境变量展开；**最终明文落盘** |
| `install <id>` | 装 | pip-venv 建托管 venv；npx 解析包；装完自动打补丁 |
| `remove <id> [--purge]` | 卸载 | `--purge` 连 venv 和文件一起删；`--forget` 连清单条目一起清 |
| `enable <id>` / `disable <id>` | 开关 | 写 / 摘 `cordis.patch.yml` 里的桥接行 |
| `patch [id]` | 只打补丁 | 不重装，只把 `SERVER_PATCHES` 里的补丁幂等重打一遍 |
| `doctor [id]` | 体检 | 真握手，报告工具数；不带 id 检查全部已装 |
| `warm [id\|all]` | 预热缓存 | 只下载不启服务（npx / uvx）；把首次 20-45s 降到 1-3s |
| `call <id> <tool> '<json>'` | 调工具 | 例：`call autoclip get_version '{}'` |
| `latest <id>` | 查最新版 | pip-venv 查 PyPI，npx 查 npm |
| `outdated` | 谁落后了 | 遍历已装的，对比 pinned 与 latest |
| `update [id]` | 升级 | 不填 id = 全部升级 |
| `rows` | 看桥接行 | 打印当前托管块里的 `- id` 列表 |
| `sync` | 刷新清单版本 | 拉远端目录 / 更新 pin；不动已装服务 |
| `ui [port]` | 手工起面板 | 宿主半通常已经代劳了 |

常用组合：

```bash
mcp-dock list                      # 我有什么
mcp-dock install autoclip          # 装一个新的
mcp-dock doctor autoclip           # 能用吗
mcp-dock call autoclip get_version '{}'
mcp-dock outdated                  # 该升级谁
mcp-dock update                    # 全升
mcp-dock probe some-pkg --add      # 这个新包能不能用？能用就收进来
mcp-dock warm                      # 预热，下次启动不卡
```

### probe：先问「能不能用」，再决定装不装

```bash
mcp-dock probe @iris-eval/mcp-server
# probe @iris-eval/mcp-server@latest ... ok (12 tools)  18.9s
#   slow first run (npx download); cached runs are usually 1-3s

mcp-dock probe aws-lambda-mcp-server@2.0.3
# probe ... fail (exited 1 :: npm error could not determine executable to run)  3.4s
#   reason: package declares no bin — it is a library, not an MCP server

mcp-dock probe screenbench@0.2.6 --args "mcp" --add
# -> added as "screenbench" (installed=false, enabled=false)
```

`probe` 只做一件事：起一个临时进程、发 `initialize` + `tools/list`，然后杀掉。不写清单、不动 patch，所以拿它筛新包是零成本的。

---

## manifest 字段

清单在 `~/.dsh/mcp-dock/manifest.json`，格式：

```jsonc
{
  "version": 1,
  "updatedAt": "2026-12-10T00:00:00.000Z",
  "indexUrl": "https://mirrors.aliyun.com/pypi/simple/",  // pip-venv 的镜像源
  "reconcileUrl": "",                                     // 可选：远端清单地址
  "servers": [
    {
      "id": "autoclip",              // 必填，也是 patch 行 id 的前缀
      "serverName": "autoclip",      // 可选，默认 = id
      "title": "AutoClip",           // 面板显示名
      "description": "...",          // 面板里的说明
      "kind": "pip-venv",            // npx | pip-venv | uvx | http
      "package": "autoclip-mcp",     // npx / pip-venv / uvx 必填
      "version": "1.6.9",            // 版本或 "latest"
      "command": "autoclip-mcp",     // venv 里的 exe 名，默认 = id
      "url": "https://...",          // http 必填
      "headers": {},                 // http 的请求头
      "needsHeaders": ["Authorization"],  // 缺这些头时面板标红
      "env": {},                     // 额外环境变量，写进桥接行
      "toolCallTimeoutMs": 120000,
      "startupTimeoutMs": 120000,
      "installed": true,             // 拓展坞写的状态，别手改
      "enabled": true,               // 是否在托管块里
      "patched": []                  // 补丁结果，别手改
    }
  ]
}
```

**手写一条大约 8 行**——这是"新增一个 MCP"的最低成本。

---

## 五种 server 类型

| kind | 怎么跑 | 关键字段 | 适合 |
| --- | --- | --- | --- |
| `npx` | `npx <package>@<version>` | `package`、`version` | 官方 TS/JS MCP，零安装 |
| `pip-venv` | 托管 venv：`~/.dsh/mcp/<id>/venv`，支持 `args` | `package`、`version`、`command`、`args` | Python MCP，依赖多、要隔离 |
| `uvx` | `uvx <package>` | `package` | 有 uv 且不想建 venv |
| `http` | 直连远端 URL | `url`、`headers` | 托管式服务（GitHub 官方 MCP 等） |
| `binary` | 从 GitHub Release 下 asset，解包后直接跑 exe | `repo`、`asset`、`find`、`args` | Go/Rust 单文件发布的 MCP（没有 npm/PyPI 包） |

**pip-venv 是最省事的一类**：拓展坞自己建 venv、走镜像源装包、再用包里的 exe 起 stdio。装完就忘，下次升级 `mcp-dock update`。

**binary 是为「只有 release 没有包管理器」的那批项目准备的**。高星 MCP 里有不少是 Go/Rust 写的单文件程序（`codebase-memory-mcp` 5 万星、`xiaohongshu-mcp` 1.7 万星），既不在 npm 也不在 PyPI，只在 GitHub Release 挂一个 zip/tar.gz。以前只能人工下载解压改 yaml，现在一条命令：

```bash
# 直接探测：先下载、再握手，失败不留垃圾
mcp-dock probe DeusData/codebase-memory-mcp --asset "codebase-memory-mcp-{os}-{arch}.zip" --find "codebase-memory-mcp\.exe$"
# probe ...  download v0.13.0 / codebase-memory-mcp-windows-amd64.zip (49013 KB)
#           installed ...\__probe\bin\__probe.exe
#           ok (17 tools)  31.2s

# 装进清单
mcp-dock add codebase-memory-mcp --kind binary --repo DeusData/codebase-memory-mcp \
  --asset "codebase-memory-mcp-{os}-{arch}.zip" --find "codebase-memory-mcp\.exe$"
```

资产名用模板写，跨平台不用改配置：`{os}`（windows/darwin/linux）、`{arch}`（amd64/arm64）、`{ext}`（Windows 上 .exe）。也可以写死 `assetMap`（`"windows-amd64": "xxx.zip"`）或用 `assetPattern` 正则。压缩包统一用系统 `tar` 解，解完按 `find` 挑出目标文件，`chmod 0755`，落在 `~/.dsh/mcp/<id>/bin/`。


---

## 配置项

在 profile patch 里：

```yaml
- id: dsh-mcp-dock
  name: dsh-mcp-dock
  config:
    autoStart: true      # DSH 启动时拉起面板服务；false = 完全手动
    port: 7788           # 换端口就改这里
    dockDir: ""          # 默认 ~/.dsh/mcp-dock
    probeTimeoutMs: 800  # 启动探测单次超时
    readyTimeoutMs: 20000
```

宿主侧日志：`~/.dsh/mcp-dock/ui-host.log`。改配置后重启 DSH 生效。

---

## 服务级补丁

有些上游 server 有 bug，不改就用不了。拓展坞的 `install` 会**幂等地重打补丁**——升级包之后自动重来，不会丢。

补丁定义在 `lib/dock.mjs` 的 `SERVER_PATCHES`，每条声明「文件 + 锚点 + 注入片段 + 幂等标记」：

```js
SERVER_PATCHES = {
  autoclip: [{
    file: ["backend", "services", "whisper_runtime.py"],   // 相对 site-packages
    anchor: '"timeout": _PROBE_TIMEOUT_SECONDS,\n        "check": False,\n    }',
    inject: '"timeout": _PROBE_TIMEOUT_SECONDS,\n        "check": False,\n        "stdin": subprocess.DEVNULL,\n    }',
    marker: '"stdin": subprocess.DEVNULL',                  // 已打过就跳过
    why: "探测子进程继承协议 stdin 导致 15s 超时被误判为未安装",
  }],
}
```

机制：

1. 装完包，按补丁表逐条到 `~/.dsh/mcp/<id>/venv/Lib/site-packages/` 下找锚点
2. 已含 `marker` → `already` 跳过；含 `anchor` → 替换并备份原文件；锚点都找不到 → `stale`，打印告警等你人工复核
3. 结果记进 manifest 的 `patched` 字段；`doctor` 会顺带检查补丁是否还成立

---

## 真实案例：AutoClip 的 180 秒挂死

AutoClip 1.6.9 的 Whisper 探测，在 MCP stdio 进程里会继承协议 stdin，子进程启动挂死 180 秒。补一句 `stdin=subprocess.DEVNULL` 就回到 0.3 秒。

这就是**服务级补丁**存在的理由：不改上游源码、不 fork、不手工重打——写进 `SERVER_PATCHES`，装和升级都自动带上。

---

## 兼容性实测

### 手工验证的五个

2026-12 用同一份 `manifest.json` 装了五个此前没有任何 DSH 插件包装过的 MCP server，每个都跑通了 `doctor` 与真实 `tools/call`：

| server | 来源 | 类型 | 工具数 | 真实调用 | 结论 |
| --- | --- | --- | --- | --- | --- |
| duckduckgo-mcp-server 0.7.0 | nickclyde/duckduckgo-mcp-server | pip-venv | 3 | `fetch_content` 返回正文 | 通；`search` 被 DuckDuckGo 反爬拦（需 `[browser]` extra） |
| excel-mcp-server 2.5.0 | haris-musa/excel-mcp-server | pip-venv + `args: ["stdio"]` | 46 | `create_workbook` 建出 .xlsx | 通；必须带 `stdio` 子命令 |
| arxiv-mcp-server 0.8.2 | blazickjp/arxiv-mcp-server | pip-venv | 19 | `list_papers` 返回存储内容 | 通；`search_papers` 遇 arXiv 429 限流 |
| @modelcontextprotocol/server-memory 2.2.3 | 官方 reference | npx | 9 | `read_graph` 返回图谱 JSON | 通 |
| mcp-server-git 2026.8.18 | 官方 reference | pip-venv + `args: ["--repository", ...]` | 12 | `git_status` 读出分支与改动 | 通；GitPython 需找得到 `git.exe` |

这五个默认 `enabled: false`：留在清单里当实践记录，不占启动时间。要用时在面板点「启用」，或 `mcp-dock enable <id>`。

### 40 个随机 npm 包的真实通过率

2026-12 从 npm `keywords:mcp-server`（当时 14,089 个包）随机抽 40 个，逐个 `npx -y <pkg>` 拉起，发 `initialize` + `tools/list`，45 秒超时：

| 结果 | 数量 | 占比 |
| --- | --- | --- |
| 开箱即用（拿到工具列表） | 26 | **65%** |
| 补配置可用（缺凭据 / Windows 平台限制 / 下载未完成） | 4 | 10% |
| 根本不能当 MCP server 用 | 10 | **25%** |

10 个不可用的原因全部出在包本身：5 个是 CLI 工具（启动即 `exit 0`）、3 个包里没声明可执行 bin（`could not determine executable to run`）、2 个启动即崩溃（原生模块 ABI 不匹配）。

另外 26 个可用的里，**12 个（46%）首次启动超过 20 秒**——全是 npx 首次下载解包。所以：

- 默认 `npx -y <pkg>` 就覆盖了约 2/3 的 npm MCP 生态，不需要为每个包写适配代码；
- 剩下 1/3 的价值在**把失败原因说清楚**，所以有了 `probe` 的 `reason:` 那一行；
- 别把 npx 型 server 挂在宿主冷启动路径上，或者先 `warm` 一次。

---
## 故障排查

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| 面板打不开 / "本地服务未启动" | 宿主半没拉起，或端口被占 | 看 `~/.dsh/mcp-dock/ui-host.log`；手工 `node dock.mjs ui 7788` |
| `doctor` 报 0 tools | 服务能连但初始化失败 | 看 `doctor` 的 stderr；多半是缺 env / 依赖没装全 |
| `enable` 后 DSH 里没有工具 | 没重启，或 profile 不对 | 重启 DSH；确认写的是 `profiles/desktop` 这份 patch |
| `install` 卡在下载 | 代理 / 镜像 | pip-venv 改 `indexUrl`；npx 换 registry |
| `unable to verify the first certificate` | 代理做了 TLS MITM | `NODE_OPTIONS=--use-system-ca`，或 `env -u HTTPS_PROXY` 直连 |
| 升级后补丁失效 | 上游改了代码结构 | `doctor` 会报 `STALE`；按新锚点改 `SERVER_PATCHES` |

---

## 已知边界

- **面板不跨端**：只 bind `127.0.0.1`，没有公网访问，也没有多用户
- **http 类型不自带 OAuth 流程**：需要 token 的 server 用 `mcp-dock auth <id> Authorization=...` 写进 manifest（**明文落盘**，只适合个人机器）
- **版本探测依赖 registry**：离线时 `outdated` 会报失败，不影响已装的服务
- **Windows 优先**：pip-venv 的 venv 路径是 Windows 风格（`Scripts/*.exe`）；Linux/macOS 用 `npx` / `http` 没问题
- **0.1.3–0.1.6 只在 GitHub**：那几版 npm 发布卡在 2FA。**0.1.7 起双通道同步**，npm 与 git tag 内容一致，优先用 npm
- **pip-venv 的版本探测与安装走两个源**：`outdated` 查 pypi.org，安装走 `indexUrl`（默认阿里云镜像）。镜像滞后时会报 `No matching distribution found`（例如 excel-mcp-server 2.5.1）——把 manifest 的 `version` 改成镜像里有的版本，或给条目加 `pythonIndex` 指官方源
- **uvx 需要本机有 uvx**：DSH 默认运行时只有 node / pnpm / python；没有 uvx 时这类条目 `install` 直接报 `uvx not found on PATH`
- **依赖外部 CLI 的 server 要显式给环境**：dock 给子进程的是白名单 env，PATH 默认只含 node、Windows 目录和常见 Git for Windows 路径。像 `mcp-server-git` 需要 GitPython 找得到 `git.exe`，本机没有 Git for Windows 时用 manifest 的 `env.GIT_PYTHON_GIT_EXECUTABLE` 指到任意 git
- **manifest 并发写**：已改为先写临时文件再 rename，并与磁盘上已有的 server 合并，两个进程同时装不同 server 不会互相覆盖；`remove --forget` 用内部 `_removed` 墓碑保证删除不被合并复活
- **doctor 会带回 stderr 摘要**：失败时输出最后几行（如 `exited 1 :: ImportError: Bad git executable.`），不用再手工 probe

---

## 隐私与数据

- 清单、日志、venv 全在**本机** `~/.dsh/mcp-dock/` 和 `~/.dsh/mcp/<id>/`
- 无遥测、无上报、无账号、无云同步
- 唯一的联网行为：拉 npm/PyPI 版本号、装包、连你自己配置的 server

---

## 路线图

- [x] 清单化安装 / 启停 / 体检 / 试调
- [x] 宿主自启，DSH 启动即用
- [x] 服务级补丁（幂等重打）
- [x] 插件市场索引源 + dshmarket 目录
- [ ] 面板里的 manifest 可视化编辑器
- [ ] `discover` 支持更多仓库清单格式（smithery / mcpb）
- [ ] Linux / macOS 的 pip-venv 路径适配
- [ ] 一键导出/导入整套 MCP 配置

---

## 贡献

Issue、PR、新 server 的 manifest 条目都欢迎。加新 server 最省事的方式：`mcp-dock discover <owner/repo>` 生成条目 → 补 `title`/`description` → 提 PR 改 `templates/manifest.json`。

---

## License

MIT © lusihan11
