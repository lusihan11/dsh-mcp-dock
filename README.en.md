# dsh-mcp-dock · MCP Dock

**One manifest, every MCP server.** Install, toggle, check, try and upgrade MCP servers from a single page inside DeepSeek Harness — and have the service auto-start with DSH so you never open a terminal.

> A plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). The MCP *protocol* is standardized; **how a server starts, which env vars it needs, what timeout to use, and where the config lives** is not. That is the mess this dock handles.

---

## What it solves

`initialize` / `tools/list` / `tools/call` are unified. What is not:

| Layer | Reality |
| --- | --- |
| **Launch** | The same server is `uvx xxx` in one client and `command` + `args` + a pile of env in DSH. Which exe, which Python, which mirror — buried in the README |
| **Client config** | Claude uses `.mcp.json`, DSH uses `cordis.patch.yml`. Different fields, different nesting |
| **Operations** | Install and forget. What version? Still alive? How many tools? How to reconnect? |
| **Monsters** | Some servers need their own Python venv, a bundled ffmpeg, or a runtime patch. Works once, breaks on the next machine |

The dock collapses all of that into **one manifest**:

- **One-command install** (venv / npx package / http headers)
- **One panel** (settings `/mcp` page + standalone web UI, toggle/doctor/try)
- **Auto-start from the host** (spawned on DSH boot, dies with it)
- **Survives upgrades** (profile patch layer only, never touches app.asar)

---

## How it differs from a plain MCP panel

| | This | Plain panel |
| --- | --- | --- |
| Read-only config view | ✅ | ✅ |
| **Install** (venv / package / patch) | ✅ | ❌ |
| **Toggle** (patch rows) | ✅ | partial |
| **Doctor** (real handshake, tool count) | ✅ | partial |
| **Tool playground** (JSON in, result out) | ✅ | partial |
| **Host auto-start** | ✅ | ❌ |
| **Server-level patches** (fix upstream, reapply on upgrade) | ✅ | ❌ |

Not a replacement — a dock turns "not installed" into "working", end to end.

---

## Install

> Current channels: **npm `dsh-mcp-dock@0.1.3`** or straight from GitHub. Plugin-market listing is still in progress.

### Via npm

```bash
mkdir -p /tmp/dsh-mcp-dock && cd /tmp/dsh-mcp-dock
npm pack dsh-mcp-dock@0.1.3
tar -xzf dsh-mcp-dock-0.1.3.tgz
# the extracted package/ directory is the plugin itself — follow "Manually" steps 1–3
```

### From GitHub

```bash
git clone https://github.com/lusihan11/dsh-mcp-dock.git
```

Then follow steps 1–3 of "Manually" below to drop it into your profile.

### Manually

```bash
cp -r dsh-mcp-dock  ~/.dsh/profiles/desktop/node_modules/

# then edit ~/.dsh/profiles/desktop/package.json:
#   dependencies:        "dsh-mcp-dock": "0.1.0"
#   dsh.profile.bundles: "dsh-mcp-dock"
```

The plugin is **self-contained** (`dock.mjs` + `ui.html` + manifest template). On first boot it materializes them into `~/.dsh/mcp-dock/`.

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

1. **Check** — real handshake, reports tool count
2. **Enable** — writes the row into `cordis.patch.yml`
3. **Disable** — removes the row, keeps nothing else dirty

Below that: a **tool playground** — pick server, pick tool, paste JSON, call, inspect the reply.

---

## CLI

```bash
mcp-dock list                      # manifest + live status
mcp-dock install autoclip          # creates a managed venv for pip-venv
mcp-dock enable / disable <id>     # write / remove the patch row
mcp-dock doctor <id>               # real handshake, tool count
mcp-dock call <id> <tool> '<json>' # invoke a tool directly
mcp-dock outdated                  # who is behind
mcp-dock update [id]               # upgrade (all when omitted)
mcp-dock remove <id> [--purge]     # uninstall (--purge deletes files)
mcp-dock ui 7788                   # start the panel manually
```

Also: `search`, `add`, `discover`, `auth`, `latest`, `rows`, `sync`.

---

## Server kinds

| kind | How it runs | Fields |
| --- | --- | --- |
| `npx` | `npx <package>@<version>` | `package`, `version` |
| `pip-venv` | managed venv at `~/.dsh/mcp/<id>/venv` | `package`, `version`, `command` |
| `http` | remote URL | `url`, `headers` |

`pip-venv` is the nicest: the dock builds the venv, installs through your mirror, and launches the package's own executable over stdio.

---

## Configuration

In the profile patch:

```yaml
- id: dsh-mcp-dock
  name: dsh-mcp-dock
  config:
    autoStart: true
    port: 7788
    dockDir: ""          # defaults to ~/.dsh/mcp-dock
    probeTimeoutMs: 800
    readyTimeoutMs: 20000
```

Host log: `~/.dsh/mcp-dock/ui-host.log`.

---

## Server-level patches

Some upstream servers cannot work unpatched. `install` reapplies patches **idempotently** — upgrading the package re-applies them automatically.

Patches live in `SERVER_PATCHES` inside `lib/dock.mjs`: each entry declares a file, an anchor and a replacement. Applied state is recorded in the manifest's `patched` field.

Real case (AutoClip 1.6.9): its Whisper probe inherits the protocol stdin inside an MCP stdio process and the child deadlocks for 180 s. One `"stdin": subprocess.DEVNULL` brings it back to 0.3 s.

---

## Known limits

- **Local only** — binds `127.0.0.1`, no remote access
- **No OAuth flow for http** — use `mcp-dock auth <id> Authorization=...`; the value is stored **in plain text** in the manifest (personal machines only)
- **Version probing needs the registry** — `outdated` fails offline; installed servers are unaffected
- **Windows-first** — pip-venv paths are Windows-style; `npx` / `http` work anywhere

---

## Privacy

Manifests, logs and venvs stay in `~/.dsh/mcp-dock/` on this machine. No telemetry, no account. The only outbound traffic: registry version checks, package installs, and the servers you configured.

---

## License

MIT © lusihan11
