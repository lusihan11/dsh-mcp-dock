# MCP Dock · dsh-mcp-dock

[![Release](https://img.shields.io/github/v/release/lusihan11/dsh-mcp-dock?label=release)](https://github.com/lusihan11/dsh-mcp-dock/releases)
[![License](https://img.shields.io/github/license/lusihan11/dsh-mcp-dock)](./LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%E2%89%A50.2.0-6c5ce7)](https://github.com/deepseek-ai/deepseek-harness)
[![CI](https://github.com/lusihan11/dsh-mcp-dock/actions/workflows/ci.yml/badge.svg)](https://github.com/lusihan11/dsh-mcp-dock/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-mcp-dock)](https://www.npmjs.com/package/dsh-mcp-dock)
[![awesome-dsh-plugin](https://img.shields.io/badge/awesome--dsh--plugin-listed-brightgreen)](https://awesome-dsh-plugin.com)
[![Stars](https://img.shields.io/github/stars/lusihan11/dsh-mcp-dock?style=social)](https://github.com/lusihan11/dsh-mcp-dock/stargazers)

**One manifest, every MCP server.** Install, toggle, doctor, try and upgrade MCP servers from a single page inside DeepSeek Harness — and have the service auto-start with DSH, so you **never open a terminal**.

> A plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). The MCP *protocol* is standardized; **how a server starts, which env vars it needs, what timeout to use, and where the config lives** is not. That is the mess this dock handles.

![The MCP Dock panel: enable state, patch row, runtime health and source for every server in one screen](docs/panel.png)

---

## Table of contents

- [What it actually solves](#what-it-actually-solves)
- [Seven capabilities](#seven-capabilities)
- [How it works](#how-it-works)
- [Install](#install)
- [Five-minute tour](#five-minute-tour)
- [CLI reference](#cli-reference)
- [The manifest](#the-manifest)
- [Server kinds](#server-kinds)
- [Configuration](#configuration)
- [Server-level patches](#server-level-patches)
- [Real case: AutoClip's 180-second hang](#real-case-autoclips-180-second-hang)
- [Troubleshooting](#troubleshooting)
- [Known limits](#known-limits)
- [Privacy](#privacy)
- [Roadmap](#roadmap)
- [License](#license)

---

## What it actually solves

The protocol layer (`initialize` / `tools/list` / `tools/call`) is unified. **Everything around it is not:**

| Layer | Reality |
| --- | --- |
| **Launch** | The same server is `uvx xxx` in one client and `command` + `args` + a pile of env in DSH. Which exe, which Python, which mirror — buried in the README |
| **Client config** | Claude uses `.mcp.json`, Cursor uses `mcp.json`, DSH uses `cordis.patch.yml`. Different fields, different nesting |
| **Operations** | Install and forget. What version? Still alive? How many tools? How to reconnect? |
| **Monsters** | Some servers need their own Python venv, a bundled ffmpeg, or a source patch. Works once, breaks on the next machine |

The dock collapses all four into **one manifest**, then puts a panel and a CLI on top of it.

**In one line**: other tools show you the config; the dock takes you from *nothing installed* to *working tool calls*.

---

## Seven capabilities

| Capability | What it does | Why it matters |
| --- | --- | --- |
| **① One-command install** | `pip-venv` builds a venv and installs through a mirror; `npx` resolves the package; `http` fills headers | The setup ritual never has to be repeated on another machine |
| **② One panel** | Settings page **MCP Dock** + standalone `http://127.0.0.1:7788` with toggle, doctor and playground | No command memorization |
| **③ Host auto-start** | The host half spawns the service on DSH boot and exits with it | Actually behaves like a plugin |
| **④ Doctor = real handshake** | Not a TCP ping — a full `initialize` → `tools/list` with a **real tool count** | An open port does not mean it works |
| **⑤ Tool playground** | Pick server, pick tool, paste JSON, call, inspect | Debug without writing scripts |
| **⑥ Server-level patches** | Declare *file + anchor + inject*, reapplied idempotently on every install/upgrade | Works even when upstream is buggy |
| **⑦ Survives upgrades** | Profile patch layer only, never touches `app.asar` | A DSH upgrade does not wipe it |

---

## How it works

```text
┌──────────────────────────── DSH process ─────────────────────────┐
│                                                                  │
│  profile: ~/.dsh/profiles/desktop/                                │
│    package.json ──── dsh.profile.bundles includes dsh-mcp-dock    │
│    cordis.patch.yml                                               │
│      ├─ # >>> mcp-dock: managed block ... (rewritten by dock)     │
│      │    - id: autoclip-bridge  ← one MCP client row per server  │
│      │      name: @deepseek-ai/dsh-mcp-client                     │
│      │      args: [<id>]                                          │
│      └─ - id: dsh-mcp-dock       ← host half, spawns the panel    │
│                                                                  │
└────────────────────────────────┬─────────────────────────────────┘
                                 │ apply() on DSH boot
                                 ▼
                    probe 127.0.0.1:7788 /api/state
                    ├─ up   → adopt the running service
                    └─ down → spawn dock.mjs ui 7788 (detached)
                                 │
                                 ▼
┌──────────────── dock.mjs ui (separate Node process) ──────────────┐
│  http://127.0.0.1:7788                                           │
│    GET  /api/state           manifest + live status               │
│    POST /api/install         venv / package / patches             │
│    POST /api/doctor          real handshake, tool count           │
│    POST /api/call            invoke a tool                        │
│    POST /api/enable|disable  write/remove the bridge row          │
└────────────────────────────────┬─────────────────────────────────┘
                                 │ stdio / http
                                 ▼
                 context7   autoclip   github-mcp-server   ...
```

Three design rules:

1. **Managed block.** Only the bytes between `# >>> mcp-dock ... # <<< mcp-dock` in `cordis.patch.yml` are touched. Your other rows, comments and other plugins' patches stay **byte-for-byte untouched**. Every rewrite is backed up as `.bak-dock-<timestamp>`.
2. **Whoever listens writes the pid.** `ui.pid` is written by `dock.mjs ui` after `listen` succeeds; the host half only reads it.
3. **The host half never blocks boot.** `apply()` awaits no network or process work, and every exception is swallowed into a log. Worst case: the panel says "cannot connect", never "DSH will not start".

---

## Install

> Current version **0.2.1**, published to both channels: `npm i dsh-mcp-dock@0.2.1` and `github:lusihan11/dsh-mcp-dock#v0.2.1` install the exact same code. All three methods below get 0.2.1.

### Option 1: DSH plugin market (recommended)

> Listed in [awesome-dsh-plugin](https://awesome-dsh-plugin.com) (PR [#22444](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/22444)). That catalog is also the built-in data source of the DSH plugin market (dshmarket), so it shows up there too.

This repo doubles as a [format 1 market index source](https://github.com/deepseek-ai/deepseek-harness):

```text
https://lusihan11.github.io/dsh-mcp-dock/index.json
```

In DSH: **Plugins → Market → Index sources → Add** that URL, search `MCP Dock`, install, restart DSH.

> Why add it manually: DSH's market does not scan npm by default; it reads the index sources you configure (`indexes` defaults to `[]` in `@deepseek-ai/dsh-plugin-market`). This JSON is generated to its `parseMarketIndex` spec.

### Option 2: CLI (npm source)

```bash
# npm registry (recommended, version number equals the tag)
pnpm add -w dsh-mcp-dock@0.2.1

# GitHub tag when npm is unreachable — identical content
pnpm add -w "github:lusihan11/dsh-mcp-dock#v0.2.1"

# pin an exact commit for full reproducibility
pnpm add -w "github:lusihan11/dsh-mcp-dock#<sha>"
```

Then add `"dsh-mcp-dock"` to `dsh.profile.bundles` in `~/.dsh/profiles/desktop/package.json` and restart DSH.

> If pnpm trips over a proxy certificate (`unable to verify the first certificate`), bypass the proxy with `env -u HTTPS_PROXY -u HTTP_PROXY` or set `NODE_OPTIONS=--use-system-ca`.

### Option 3: Manually

```bash
git clone --depth 1 --branch v0.2.1 https://github.com/lusihan11/dsh-mcp-dock.git
cp -r dsh-mcp-dock ~/.dsh/profiles/desktop/node_modules/
```

In `~/.dsh/profiles/desktop/package.json`:

```jsonc
{
  "dependencies": {
    "dsh-mcp-dock": "0.2.1"   // either form works: npm version, or github:lusihan11/dsh-mcp-dock#v0.2.1
  },
  "dsh": {
    "profile": {
      "bundles": ["...", "dsh-mcp-dock"]
    }
  }
}
```

Restart DSH.

### Verify

```bash
curl http://127.0.0.1:7788/api/state        # panel service is up
node ~/.dsh/mcp-dock/dock.mjs list          # manifest loads
cat ~/.dsh/mcp-dock/ui-host.log             # host half log
```

`ready via host runtime pid=...` means the host half took over.

---

## Five-minute tour

Open `http://127.0.0.1:7788` or the sidebar entry **MCP 拓展坞**.

```text
ID                KIND        VERSION  STATUS   PATCH  ACTIONS
context7          npx         latest   enabled  yes    disable · check
github-mcp-server http        latest   off      -      enable · check
autoclip          pip-venv    1.6.9    enabled  yes    disable · check
```

Three verbs:

1. **Check** — real handshake, reports tool count and missing environment
2. **Enable** — writes the bridge row into the managed block
3. **Disable** — removes the row, deletes nothing

Below that: a **tool playground** — pick server, pick tool, paste JSON, call, inspect the reply.

---

## CLI reference

```bash
mcp-dock list                      # manifest + live status
mcp-dock search <keyword>          # fuzzy search id / title / package
mcp-dock add <json|url>            # add a server entry
mcp-dock probe <pkg[@ver]>         # can this package act as an MCP server? (--add to keep it)
mcp-dock discover <owner/repo>     # read server.json / .mcp.json from a repo
mcp-dock auth <id> Header=value    # write an auth header (env:VAR expansion supported)
mcp-dock install <id>              # venv / package / patches
mcp-dock enable|disable <id>       # write / remove the bridge row
mcp-dock patch [id]                # reapply patches without reinstalling
mcp-dock doctor [id]               # real handshake, tool count
mcp-dock warm [id|all]             # download-only warm-up for npx / uvx entries
mcp-dock call <id> <tool> '<json>' # invoke a tool directly
mcp-dock latest <id>               # upstream latest version
mcp-dock outdated                  # what is behind
mcp-dock update [id]               # upgrade (all when omitted)
mcp-dock rows                      # bridge rows currently in the patch
mcp-dock sync                      # refresh manifest pins
mcp-dock remove <id> [--purge] [--forget]
mcp-dock ui [port]                 # start the panel manually
```

---

## The manifest

`~/.dsh/mcp-dock/manifest.json`:

```jsonc
{
  "version": 1,
  "updatedAt": "2026-12-10T00:00:00.000Z",
  "indexUrl": "https://mirrors.aliyun.com/pypi/simple/",  // mirror for pip-venv
  "reconcileUrl": "",                                     // optional remote manifest
  "servers": [
    {
      "id": "autoclip",              // required; prefix of the patch row id
      "serverName": "autoclip",      // optional, defaults to id
      "title": "AutoClip",
      "description": "...",
      "kind": "pip-venv",            // npx | pip-venv | uvx | http
      "package": "autoclip-mcp",     // required for npx / pip-venv / uvx
      "version": "1.6.9",            // or "latest"
      "command": "autoclip-mcp",     // venv exe name, defaults to id
      "url": "https://...",          // http only
      "headers": {},                 // http only
      "needsHeaders": ["Authorization"],
      "env": {},                     // extra env written into the bridge row
      "toolCallTimeoutMs": 120000,
      "startupTimeoutMs": 120000,
      "installed": true,             // written by the dock
      "enabled": true,               // whether a bridge row exists
      "patched": []                  // written by the dock
    }
  ]
}
```

**Adding a server is about eight lines of JSON** — that is the floor for onboarding a new MCP.

---

## Server kinds

| kind | How it runs | Fields | Best for |
| --- | --- | --- | --- |
| `npx` | `npx <package>@<version>` | `package`, `version` | Official TS/JS MCPs, zero install |
| `pip-venv` | managed venv at `~/.dsh/mcp/<id>/venv`, `args` supported | `package`, `version`, `command`, `args` | Python MCPs with heavy deps |
| `uvx` | `uvx <package>` | `package` | You have uv and want no venv |
| `http` | remote URL | `url`, `headers` | Hosted services (e.g. GitHub MCP) |
| `binary` | download a GitHub release asset, unpack it, run the exe | `repo`, `asset`, `find`, `args` | Go/Rust single-file MCPs with no npm/PyPI package |

`pip-venv` is the nicest: the dock builds the venv, installs through your mirror, and launches the package's own executable over stdio.

`binary` covers the gap for projects that ship only a GitHub release — plenty of high-star MCPs are single Go/Rust binaries (`codebase-memory-mcp`, 49k stars; `xiaohongshu-mcp`, 17k stars). No npm package, no PyPI, just a zip on the release page:

```bash
mcp-dock probe DeusData/codebase-memory-mcp --asset "codebase-memory-mcp-{os}-{arch}.zip" --find "codebase-memory-mcp\.exe$"
#   download v0.13.0 / codebase-memory-mcp-windows-amd64.zip (49013 KB)
#   ok (17 tools)  31.2s

mcp-dock add codebase-memory-mcp --kind binary --repo DeusData/codebase-memory-mcp \
  --asset "codebase-memory-mcp-{os}-{arch}.zip" --find "codebase-memory-mcp\.exe$"
```

Asset names are templated so one config works everywhere: `{os}` (windows/darwin/linux), `{arch}` (amd64/arm64), `{ext}` (.exe on Windows). You can also pin `assetMap` (`"windows-amd64": "xxx.zip"`) or use an `assetPattern` regex. Archives are unpacked with the system `tar`, the `find` pattern selects the executable, and the result lands in `~/.dsh/mcp/<id>/bin/`.


---

## Configuration

In the profile patch:

```yaml
- id: dsh-mcp-dock
  name: dsh-mcp-dock
  config:
    autoStart: true      # spawn the panel on DSH boot; false = manual only
    port: 7788
    dockDir: ""          # defaults to ~/.dsh/mcp-dock
    probeTimeoutMs: 800
    readyTimeoutMs: 20000
```

Host log: `~/.dsh/mcp-dock/ui-host.log`. Restart DSH after changes.

---

## Server-level patches

Some upstream servers cannot work unpatched. `install` reapplies patches **idempotently** — upgrading the package re-applies them automatically.

Patches live in `SERVER_PATCHES` in `lib/dock.mjs`; each declares *file + anchor + inject + marker*:

```js
SERVER_PATCHES = {
  autoclip: [{
    file: ["backend", "services", "whisper_runtime.py"],   // relative to site-packages
    anchor: '"timeout": _PROBE_TIMEOUT_SECONDS,\n        "check": False,\n    }',
    inject: '"timeout": _PROBE_TIMEOUT_SECONDS,\n        "check": False,\n        "stdin": subprocess.DEVNULL,\n    }',
    marker: '"stdin": subprocess.DEVNULL',                  // skip when already applied
    why: "probe subprocess inherits the protocol stdin and times out at 15s",
  }],
}
```

Mechanics:

1. After install, look for each anchor under `~/.dsh/mcp/<id>/venv/Lib/site-packages/`
2. `marker` present → `already`, skip; `anchor` present → replace and back up; neither → `stale`, warn for manual review
3. Results land in the manifest's `patched` field; `doctor` checks whether patches still hold

---

## Real case: AutoClip's 180-second hang

AutoClip 1.6.9 probes Whisper inside an MCP stdio process. The child inherits the protocol stdin and deadlocks for 180 seconds (its Whisper probe also gets misread as "not installed" after 15 s). One `stdin=subprocess.DEVNULL` brings it back to 0.3 s — applied at three sites, including a global `subprocess.Popen` guard.

That is exactly why server-level patches exist: no fork, no manual re-patching, no lost work on upgrade.

---

## Compatibility test

### Five hand-verified servers

In 2026-12 five MCP servers that no DSH plugin had wrapped before were installed from one `manifest.json`, and each passed both `doctor` and a real `tools/call`:

| server | source | kind | tools | real call | verdict |
| --- | --- | --- | --- | --- | --- |
| duckduckgo-mcp-server 0.7.0 | nickclyde/duckduckgo-mcp-server | pip-venv | 3 | `fetch_content` returned page text | works; `search` blocked by DDG anti-bot (needs the `[browser]` extra) |
| excel-mcp-server 2.5.0 | haris-musa/excel-mcp-server | pip-venv + `args: ["stdio"]` | 46 | `create_workbook` wrote an .xlsx | works; needs the `stdio` subcommand |
| arxiv-mcp-server 0.8.2 | blazickjp/arxiv-mcp-server | pip-venv | 19 | `list_papers` returned storage | works; `search_papers` hit arXiv HTTP 429 |
| @modelcontextprotocol/server-memory 2.2.3 | official reference | npx | 9 | `read_graph` returned graph JSON | works |
| mcp-server-git 2026.8.18 | official reference | pip-venv + `args: ["--repository", ...]` | 12 | `git_status` reported branch and changes | works; GitPython must find `git.exe` |

All five ship with `enabled: false`: kept in the manifest as evidence, costing no startup time. Flip them on in the panel or with `mcp-dock enable <id>`.

### Pass rate across 40 random npm packages

In 2026-12, 40 packages were sampled at random from npm `keywords:mcp-server` (14,089 packages at the time), each launched as `npx -y <pkg>` and sent `initialize` + `tools/list` with a 45 s timeout:

| Outcome | Count | Share |
| --- | --- | --- |
| Works out of the box (returned a tool list) | 26 | **65%** |
| Works after config (credentials / Windows restriction / slow download) | 4 | 10% |
| Cannot act as an MCP server at all | 10 | **25%** |

All 10 failures were the package's fault, not the client's: 5 are CLI tools that exit immediately, 3 declare no executable `bin` (`could not determine executable to run`), 2 crash on startup (native module ABI).

Of the 26 working ones, **12 (46%) took over 20 seconds on first start** — pure npx download and unpack. Hence:

- `npx -y <pkg>` already covers roughly two thirds of the npm MCP ecosystem; no per-package adapter is needed.
- The value in the remaining third is explaining *why* it failed — that is the `reason:` line `probe` prints.
- Do not put npx-backed servers on the host cold-start path, or run `warm` once.

---
## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Panel will not open / "local service not started" | Host half failed to spawn, or port taken | Check `~/.dsh/mcp-dock/ui-host.log`; run `node dock.mjs ui 7788` |
| `doctor` reports 0 tools | Connects but initialization fails | Read doctor's stderr; usually a missing env or dependency |
| `enable` but DSH has no tools | DSH not restarted, or wrong profile | Restart DSH; confirm the patch is under `profiles/desktop` |
| `install` stuck downloading | Proxy / mirror | Change `indexUrl` for pip-venv; change npx registry |
| `unable to verify the first certificate` | TLS-intercepting proxy | `NODE_OPTIONS=--use-system-ca` or bypass with `env -u HTTPS_PROXY` |
| Patch broke after upgrade | Upstream changed code | `doctor` reports `STALE`; update the anchor in `SERVER_PATCHES` |

---

## Known limits

- **Local only** — binds `127.0.0.1`; no remote access, no multi-user
- **No OAuth flow for http** — use `mcp-dock auth <id> Authorization=...`; the value is stored **in plain text** in the manifest (personal machines only)
- **Version probing needs the registry** — `outdated` fails offline; installed servers are unaffected
- **Windows-first** — pip-venv paths are Windows-style (`Scripts/*.exe`); `npx` / `http` work anywhere
- **0.1.3–0.1.6 shipped from GitHub only** — npm publish was blocked by 2FA back then. **0.1.7+ publishes to both channels** with identical content; prefer npm
- **pip-venv probes and installs from two different sources** — `outdated` asks pypi.org while installs go through `indexUrl` (Aliyun mirror by default). When the mirror lags you get `No matching distribution found` (e.g. excel-mcp-server 2.5.1): pin `version` to what the mirror has, or add `pythonIndex` pointing at the official index
- **uvx entries need uvx on the machine** — the default DSH runtime ships node / pnpm / python only; without uvx those entries fail with `uvx not found on PATH`
- **Servers that shell out need explicit env** — the dock hands children a whitelisted env whose PATH covers node, the Windows directories and the usual Git for Windows locations. `mcp-server-git` needs GitPython to find `git.exe`; on a machine without Git for Windows point `env.GIT_PYTHON_GIT_EXECUTABLE` at any git binary
- **Concurrent manifest writes** — writes go to a temp file and are renamed into place, merged with the servers already on disk, so two processes installing different servers no longer clobber each other; `remove --forget` uses an internal `_removed` tombstone so a delete cannot be resurrected by the merge
- **doctor surfaces stderr** — failures now include the last stderr lines (e.g. `exited 1 :: ImportError: Bad git executable.`) instead of a bare exit code

---

## Privacy

Manifests, logs and venvs stay in `~/.dsh/mcp-dock/` and `~/.dsh/mcp/<id>/` on this machine. No telemetry, no account, no cloud sync. The only outbound traffic: registry version checks, package installs, and the servers you configured.

---

## Roadmap

- [x] Manifest-driven install / toggle / doctor / playground
- [x] Host auto-start — usable the moment DSH boots
- [x] Idempotent server-level patches
- [x] Plugin market index source + dshmarket catalog
- [ ] Visual manifest editor in the panel
- [ ] `discover` for more registry formats (smithery / mcpb)
- [ ] Linux / macOS pip-venv paths
- [ ] Export / import a whole MCP setup

---

## Contributing

Issues, PRs and new manifest entries are welcome. The cheapest way to add a server: `mcp-dock discover <owner/repo>` → fill in `title`/`description` → PR against `templates/manifest.json`.

---

## License

MIT © lusihan11
