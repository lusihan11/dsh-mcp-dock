# dsh-mcp-dock · MCP 拓展坞

**一份清单，管所有 MCP。** 装、开、关、体检、试调、升级——在 DSH 里一个页面搞定，DSH 启动时自动拉起，不用每次开终端敲命令。

> 给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的插件。MCP 协议本身是标准的，但**怎么启动、要哪些环境变量、超时配多久、配置写在哪**各家都不一样。拓展坞管的就是后面这层脏活。

---

## 它解决什么问题

MCP 协议（`initialize` / `tools/list` / `tools/call`）已经统一了。没统一的是：

| 痛点 | 现实 |
| --- | --- |
| **启动层** | 同一个 server，Claude 写成 `uvx xxx`，DSH 写成 `command` + `args` + 一堆 env。哪条 exe、哪个 Python、要不要镜像源——都藏在 README 里 |
| **客户端配置层** | Claude 用 `.mcp.json`，DSH 用 `cordis.patch.yml`，字段名和层级完全不同 |
| **运维层** | 装完就忘。版本多少？还活着吗？工具几个？挂了怎么重连？只能开终端盲猜 |
| **怪物级依赖** | 有的 server 要独立 Python venv、要塞 ffmpeg、要打运行时补丁。手搓一遍能用，换台机器全部重来 |

拓展坞把这三层收进**一份 manifest**，然后：

- **一条命令装**（自动建 venv / 拉 npx 包 / 配 http 头）
- **一个面板管**（`/mcp` 设置页 + 独立网页面板，开关、体检、工具试调）
- **宿主自动起**（DSH 启动时拉起本地服务，关掉 DSH 它自己退）
- **升级不丢**（全部走 profile patch 层，不动 app.asar）

---

## 和别的 MCP 面板有什么不一样

| | 这个 | 一般面板 |
| --- | --- | --- |
| 只读展示配置 | ✅ | ✅ |
| **装机**（建 venv / 装包 / 打补丁） | ✅ | ❌ |
| **开关**（改 patch 行） | ✅ | 部分 |
| **体检**（真连一次、数工具） | ✅ | 部分 |
| **工具试调**（传 JSON、看返回） | ✅ | 部分 |
| **宿主自启**（不用手动开终端） | ✅ | ❌ |
| **服务级补丁**（修上游 bug，升级自动重打） | ✅ | ❌ |

不是替代品：通用的 MCP 面板做展示和管理，拓展坞做**从零到能用**这一整条链路。

---

## 安装

> 三个渠道：**DSH 插件市场**、**npm**、**GitHub 直装**。

### 方式零：从 DSH 插件市场装（推荐）

本仓库同时充当一个 format 1 的插件市场索引源：

```
https://lusihan11.github.io/dsh-mcp-dock/index.json
```

DSH 里 **插件 → 插件市场 → 索引源 → 添加** 上面这个 URL，索引会自动选中；搜 `MCP Dock` 或 `拓展坞`，点安装。

> 为什么需要这一步：DSH 的插件市场默认不扫 npm，它读的是你配置的索引源列表（源码 `@deepseek-ai/dsh-plugin-market` 的 `indexes` 默认 `[]`）。这个 JSON 就是按它的 `parseMarketIndex` 规范生成的，已用官方校验器验过。

### 方式一：npm 取包

```bash
mkdir -p /tmp/dsh-mcp-dock && cd /tmp/dsh-mcp-dock
npm pack dsh-mcp-dock@0.1.1
tar -xzf dsh-mcp-dock-0.1.1.tgz
# 解出的 package/ 目录就是插件本体，按「方式三」第 1–3 步放进 profile
```

### 方式二：从 GitHub 克隆

```bash
git clone https://github.com/lusihan11/dsh-mcp-dock.git
```

然后按下面「方式三」的第 1–3 步放到 profile 里。

### 方式三：手动放包

```bash
# 1. 放到 profile 的 node_modules
cp -r dsh-mcp-dock  ~/.dsh/profiles/desktop/node_modules/

# 2. 在 ~/.dsh/profiles/desktop/package.json 里加两处
#    dependencies 加一行  "dsh-mcp-dock": "0.1.0"
#    dsh.profile.bundles 加一项  "dsh-mcp-dock"

# 3. 重启 DSH
```

插件**自带运行时**（`dock.mjs` + `ui.html` + manifest 模板）。第一次启动时自动落到 `~/.dsh/mcp-dock/`，不需要你事先准备任何文件。

---

## 五分钟上手

DSH 启动后，打开 `http://127.0.0.1:7788`，或者侧栏 **MCP 拓展坞**。

```text
ID                KIND       版本    状态    patch  操作
context7          npx        latest  已启用  有     停用 · 体检
github-mcp-server http       latest  未启用  -      启用 · 体检
autoclip          pip-venv   1.6.9   已启用  有     停用 · 体检
```

三个动作就够用：

1. **体检** —— 真连一次，告诉你几个工具、能不能用
2. **启用** —— 写进 `cordis.patch.yml`，DSH 下次加载生效
3. **停用** —— 从 patch 里摘掉，产线和配置都不删

面板底下还有**工具试调台**：选 server、选工具、填 JSON、点调用、看返回。排障不用改代码。

---

## 命令行

Node 不在 PATH 时用完整路径，或者 `npx dsh-mcp-dock`。

```bash
mcp-dock list                      # 清单 + 实况
mcp-dock install autoclip          # 装：pip-venv 会建托管 venv
mcp-dock enable / disable <id>     # 写/摘 patch 行
mcp-dock doctor <id>               # 真连一次，数工具
mcp-dock call <id> <tool> '<json>' # 直接调工具
mcp-dock outdated                  # 看看谁落后了
mcp-dock update [id]               # 升级（不填 id = 全部）
mcp-dock remove <id> [--purge]     # 卸载（--purge 连文件一起删）
mcp-dock ui 7788                   # 手工起面板（宿主半会自动做）
```

还有：`search` / `add` / `discover` / `auth` / `latest` / `rows` / `sync`。

---

## 三种 server 类型

| kind | 怎么跑 | 关键字段 |
| --- | --- | --- |
| `npx` | `npx <package>@<version>` | `package`、`version` |
| `pip-venv` | 托管 venv：`~/.dsh/mcp/<id>/venv` | `package`、`version`、`command` |
| `http` | 直连远端 URL | `url`、`headers` |

**pip-venv 是最省事的一类**：拓展坞自己建 venv、走镜像源装包、再用包里的 exe 起 stdio。装完就忘，下次升级 `mcp-dock update`。

---

## 配置

在 profile patch 里：

```yaml
- id: dsh-mcp-dock
  name: dsh-mcp-dock
  config:
    autoStart: true      # DSH 启动时拉起面板服务
    port: 7788           # 换端口就改这里
    dockDir: ""          # 默认 ~/.dsh/mcp-dock
    probeTimeoutMs: 800  # 启动探测单次超时
    readyTimeoutMs: 20000
```

服务日志：`~/.dsh/mcp-dock/ui-host.log`。

---

## 服务级补丁

有些上游 server 有 bug，不改就用不了。拓展坞的 `install` 会**幂等地重打补丁**——升级包之后自动重来，不会丢。

补丁定义在 `lib/dock.mjs` 的 `SERVER_PATCHES`，每条声明「文件 + 锚点 + 替换」。机制：

1. 装完包，按补丁表逐条找锚点
2. 已打过 → 跳过；没打过 → 替换并备份原文件
3. 记录到 manifest 的 `patched` 字段

真实案例（AutoClip 1.6.9）：它的 Whisper 探测在 MCP stdio 进程里会继承协议 stdin，导致子进程启动挂死 180 秒。补一句 `"stdin": subprocess.DEVNULL` 就回到 0.3 秒。

---

## 已知边界

- **面板不跨端**：只服务本机，`127.0.0.1`，没有公网访问
- **http 类型不自带 OAuth 流程**：需要 token 的 server 用 `mcp-dock auth <id> Authorization=...` 写进 manifest（**明文落盘**，只适合个人机器）
- **npm 包版本探测依赖 registry**：离线时 `outdated` 会报失败，不影响已装的服务
- **Windows 优先**：pip-venv 的 venv 路径是 Windows 风格；Linux/macOS 用 `npx` / `http` 没问题

---

## 数据与隐私

- 清单、日志、venv 全在**本机** `~/.dsh/mcp-dock/`
- 无遥测、无上报、无账号
- 唯一的联网行为：拉 npm/PyPI 版本号、装包、连你自己配置的 server

---

## License

MIT © lusihan11
