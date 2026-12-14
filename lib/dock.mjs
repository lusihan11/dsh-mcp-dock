#!/usr/bin/env node
// mcp-dock — one manifest, one bridge block, many MCP servers.
// Commands: list | probe <pkg[@ver]> | warm [id] | install <id> [--force] | update <id> | remove <id> [--purge] [--forget] | doctor [id] | discover <owner/repo> | rows | sync
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";

const HOME = os.homedir();
const DOCK = process.env.MCP_DOCK_HOME || path.join(HOME, ".dsh", "mcp-dock");
const MANIFEST = path.join(DOCK, "manifest.json");
const SERVERS = path.join(HOME, ".dsh", "mcp");
const PATCH = path.join(HOME, ".dsh", "profiles", "desktop", "cordis.patch.yml");
const PY = path.join(HOME, ".dsh", "dsh-runtimes", "dsh-primary-runtime", "dependencies", "python", "python.exe");
const BEGIN = "# >>> mcp-dock: managed block, rewritten by dock.mjs — edit manifest.json instead >>>";
const END = "# <<< mcp-dock <<<";
const LEGACY = /# >>> autoclip-mcp:[\s\S]*?# <<< autoclip-mcp <<<\n?/g;

const NODE_DIR = path.dirname(process.execPath);
// process.execPath is the desktop shell (Electron) when the panel service is
// spawned by the host, not a node that ships npx. Probe the bundled runtime so
// hasCommand("npx") and doctor work identically from CLI and from the panel.
function runtimeNodeBin() {
  const cands = [
    NODE_DIR,
    path.join(HOME, ".dsh", "dsh-runtimes", "dsh-primary-runtime", "dependencies", "node", "bin"),
    path.join(HOME, ".dsh", "dsh-runtimes", "dsh-primary-runtime", "dependencies", "node"),
  ];
  for (const d of cands) {
    try {
      if (fs.existsSync(path.join(d, "npx.cmd")) || fs.existsSync(path.join(d, "npx"))) return d;
    } catch {}
  }
  return NODE_DIR;
}
const NODE_BIN = runtimeNodeBin();
const BASE_ENV = () => ({
  TEMP: path.join(HOME, "AppData", "Local", "Temp"),
  TMP: path.join(HOME, "AppData", "Local", "Temp"),
  SystemRoot: "C:\\Windows",
  ComSpec: "C:\\Windows\\system32\\cmd.exe",
  PATHEXT: ".COM;.EXE;.BAT;.CMD",
  PATH: [
    NODE_BIN,
    ...(NODE_BIN === NODE_DIR ? [] : [NODE_DIR]),
    "C:\\Windows\\system32",
    "C:\\Windows",
    "C:\\Windows\\System32\\Wbem",
    path.join(HOME, "AppData", "Local", "Microsoft", "WindowsApps"),
    path.join("C:", "Program Files", "Git", "cmd"),
    path.join("C:", "Program Files", "Git", "bin"),
    path.join(HOME, "AppData", "Local", "Programs", "Git", "cmd"),
  ].join(";"),
  USERPROFILE: HOME,
  APPDATA: path.join(HOME, "AppData", "Roaming"),
  LOCALAPPDATA: path.join(HOME, "AppData", "Local"),
  HOME,
  PYTHONUTF8: "1",
  PYTHONIOENCODING: "utf-8",
});

// npx 的 JS 入口：优先用当前 node 自带的 npm，避免 shell:true 的引号与注入问题。
function npxCliPath() {
  const cands = [
    path.join(NODE_DIR, "..", "lib", "node_modules", "npm", "bin", "npx-cli.js"),
    path.join(NODE_DIR, "node_modules", "npm", "bin", "npx-cli.js"),
  ];
  return cands.find((p) => fs.existsSync(p)) || null;
}

function hasCommand(cmd) {
  const r = spawnSync("where.exe", [cmd], { env: BASE_ENV(), windowsHide: true, encoding: "utf8" });
  return r.status === 0;
}
function runtimeMissing(kind) {
  if (kind === "npx") return hasCommand("npx") ? null : "npx not found on PATH";
  if (kind === "uvx") return hasCommand("uvx") ? null : "uvx not found on PATH";
  return null;
}
const readManifest = () => JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
const writeManifest = (m) => {
  // merge with disk so concurrent dock processes (panel + CLI) do not drop each other servers
  const removed = new Set(m._removed || []);
  delete m._removed;
  m.updatedAt = new Date().toISOString();
  let out = m;
  try {
    const disk = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    const byId = new Map((disk.servers || []).map((s) => [s.id, s]));
    for (const s of m.servers || []) byId.set(s.id, s);
    for (const id of removed) byId.delete(id);
    out = { ...disk, ...m, servers: [...byId.values()] };
  } catch {}
  const tmp = MANIFEST + ".tmp-" + process.pid + "-" + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + "\n");
  fs.renameSync(tmp, MANIFEST);
};
const serverDir = (id) => path.join(SERVERS, id);
const venvPython = (id) => path.join(serverDir(id), "venv", "Scripts", "python.exe");
const venvExe = (id, name) => path.join(serverDir(id), "venv", "Scripts", name + ".exe");

// --- kind: binary —— 直接把 GitHub Release 里的单文件可执行程序装进受管目录 ---
// 为什么需要：不少高星 MCP 是 Go/Rust 单文件发布（xiaohongshu-mcp 1.7w 星、codebase-memory-mcp 5w 星），
// 只有 release asset，没有 npm/PyPI 包。没有这个 kind，dock 只能看着它们干瞪眼。
const OS_SLUG = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux";
const ARCH_SLUG = { x64: "amd64", arm64: "arm64", ia32: "386", arm: "armv7" }[process.arch] || process.arch;
const binDir = (id) => path.join(serverDir(id), "bin");
const defaultBin = (s) => s.bin || s.id + (process.platform === "win32" ? ".exe" : "");
const binPath = (s) => path.join(binDir(s.id), defaultBin(s));

// 资产名解析顺序：assetMap[os-arch] > asset 模板（{os} {arch} {ext} {target}）> assetPattern 正则
function assetNameFor(s) {
  const map = s.assetMap && (s.assetMap[OS_SLUG + "-" + ARCH_SLUG] || s.assetMap[OS_SLUG]);
  if (map) return map;
  if (!s.asset) return null;
  return String(s.asset)
    .replace(/\{target\}/g, OS_SLUG + "-" + ARCH_SLUG)
    .replace(/\{os\}/g, OS_SLUG)
    .replace(/\{arch\}/g, ARCH_SLUG)
    .replace(/\{ext\}/g, process.platform === "win32" ? ".exe" : "");
}

function pickAsset(rel, s) {
  const assets = (rel && rel.assets) || [];
  const want = assetNameFor(s);
  let hit;
  if (want) hit = assets.find((a) => a.name === want);
  else if (s.assetPattern) {
    const re = new RegExp(s.assetPattern);
    hit = assets.find((a) => re.test(a.name) && !/\.(sha256|sha512|sig|asc|txt|json)$/i.test(a.name));
  }
  if (!hit) {
    const names = assets.map((a) => a.name).join(", ") || "(no assets)";
    throw new Error(s.id + ": no release asset for " + OS_SLUG + "/" + ARCH_SLUG +
      (want ? " (wanted " + want + ")" : "") + "; repo has: " + names);
  }
  return hit;
}

const releaseCache = new Map();
async function ghRelease(repo, tag) {
  const key = repo + "@" + (tag || "latest");
  if (releaseCache.has(key)) return releaseCache.get(key);
  const url = "https://api.github.com/repos/" + repo + (tag ? "/releases/tags/" + encodeURIComponent(tag) : "/releases/latest");
  const headers = { accept: "application/vnd.github+json", "user-agent": "dsh-mcp-dock" };
  const tok = ghToken();
  if (tok) headers.authorization = "Bearer " + tok;
  const res = await fetch(url, { headers, redirect: "follow" });
  if (!res.ok) throw new Error("github release " + repo + " http " + res.status + (res.status === 403 || res.status === 429 ? " (anonymous rate limit — export GITHUB_TOKEN to raise it)" : ""));
  const rel = await res.json();
  releaseCache.set(key, rel);
  return rel;
}

function findFile(root, pattern, depth = 0) {
  const re = pattern ? new RegExp(pattern, "i") : null;
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) {
      if (depth >= 4) continue;
      const x = findFile(p, pattern, depth + 1);
      if (x) return x;
    } else if (e.isFile() && (!re || re.test(e.name))) return p;
  }
  return null;
}

async function installBinary(s) {
  if (!s.repo) throw new Error("binary server needs repo: " + s.id);
  const rel = await ghRelease(s.repo, s.tag);
  const asset = pickAsset(rel, s);
  const dir = binDir(s.id);
  fs.mkdirSync(dir, { recursive: true });
  const dest = binPath(s);
  const tmp = dest + ".part-" + process.pid + "-" + Date.now();
  console.log("  download " + rel.tag_name + " / " + asset.name + " (" + Math.round((asset.size || 0) / 1024) + " KB)");
  const res = await fetch(asset.browser_download_url, { redirect: "follow", headers: { "user-agent": "dsh-mcp-dock" } });
  if (!res.ok) throw new Error("download http " + res.status + " for " + asset.name);
  const buf = Buffer.from(await res.arrayBuffer());
  if (s.sha256) {
    const got = crypto.createHash("sha256").update(buf).digest("hex");
    if (got.toLowerCase() !== String(s.sha256).toLowerCase()) throw new Error("sha256 mismatch for " + asset.name);
  }
  fs.writeFileSync(tmp, buf);
  const isArchive = s.unpack || /\.(zip|mcpb|tgz)$/i.test(asset.name) || /\.tar\.gz$/i.test(asset.name);
  if (isArchive) {
    const stage = path.join(dir, ".stage-" + Date.now());
    fs.mkdirSync(stage, { recursive: true });
    try {
      const tar = process.platform === "win32" ? "tar.exe" : "tar";
      const r = spawnSync(tar, ["-xf", tmp, "-C", stage], { windowsHide: true, encoding: "utf8" });
      if (r.status !== 0) throw new Error("unpack " + asset.name + " failed: " + String((r.stderr || r.error || "").trim()).slice(0, 200));
      const picked = findFile(stage, s.find || (process.platform === "win32" ? "\\.exe$" : ""));
      if (!picked) throw new Error("unpacked " + asset.name + " has no file matching " + (s.find || "an executable"));
      if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });
      fs.copyFileSync(picked, dest);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
      fs.rmSync(tmp, { force: true });
    }
  } else {
    if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });
    fs.renameSync(tmp, dest);
  }
  try { fs.chmodSync(dest, 0o755); } catch {}
  s.installed = true;
  s.version = String(rel.tag_name || "").replace(/^v/, "") || s.version;
  s.resolvedTag = rel.tag_name;
  console.log("  installed " + dest);
}

function normHeaders(h) {
  const out = {};
  if (!h) return out;
  if (Array.isArray(h)) {
    for (const it of h) {
      if (!it) continue;
      const k = it.name || it.key || it.header;
      const v = it.value != null ? it.value : it.val;
      if (k && typeof v === "string") out[String(k)] = v;
    }
    return out;
  }
  for (const [k, v] of Object.entries(h)) if (typeof v === "string") out[k] = v;
  return out;
}

// 探测失败原因翻译：把 registry / 启动阶段的裸报错变成一句人能看懂的结论。
// 归类口径来自 40 个随机 npm MCP 样本的实测（~/.dsh/mcp-dock/_probe40.jsonl，65% 通过）。
const PROBE_HINTS = [
  [/could not determine executable to run/i, "package declares no bin — it is a library, not an MCP server"],
  [/E404|404 Not Found|is not in this registry|no matching version/i, "package or version does not exist on the registry"],
  [/ELIFECYCLE|preinstall|postinstall|build failed/i, "install script failed — native dependency or platform mismatch"],
  [/Missing required|API_KEY|api key|token.*required|must be set|must start with|environment variable/i, "needs credentials — pass env in the manifest, or run: auth <id> <Header>=<value>"],
  [/not recognized as an internal|cannot find module|ENOENT/i, "runtime or entry file missing"],
  [/interactive launch|current Windows user/i, "interactive-launch restriction on Windows — needs a desktop session"],
];
function probeHint(extra) {
  for (const [re, hint] of PROBE_HINTS) if (re.test(extra)) return hint;
  return "";
}
// @scope/pkg@1.2.3 → { pkg: "@scope/pkg", version: "1.2.3" }；桶开始的 @ 不是版本分隔符。
function probeEntry(target) {
  const at = target.lastIndexOf("@");
  const hasVer = at > 0;
  const pkg = hasVer ? target.slice(0, at) : target;
  const version = hasVer ? target.slice(at + 1) : "latest";
  // @scope/pkg → scope-pkg，避免两个 scope 下同名包撞 id
  const id = pkg.replace(/^@/, "").replace(/\//g, "-").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "probe";
  return { pkg, version, id };
}

function spec(s, m) {
  if (s.kind === "pip-venv") return { command: venvExe(s.id, s.command || s.id), args: s.args || [] };
  if (s.kind === "uvx") return { command: "uvx", args: [s.package + "@" + s.version, ...(s.args || [])] };
  if (s.kind === "npx") return { command: "npx", args: ["-y", s.package + "@" + (s.version || "latest"), ...(s.args || [])] };
  if (s.kind === "binary") return { command: binPath(s), args: s.args || [] };
  if (s.kind === "command") return { command: s.command, args: s.args || [] };
  if (s.kind === "http") return { url: s.url, headers: normHeaders(s.headers) };
  throw new Error("unknown kind " + s.kind);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", env: { ...BASE_ENV(), ...(opts.env || {}) }, cwd: opts.cwd, windowsHide: true });
  if (r.status !== 0) throw new Error(`${cmd} exited ${r.status}`);
}

async function installServer(s, m) {
  if (s.kind === "http") {
    if (!s.url) throw new Error("http server needs a url: " + s.id);
    console.log("  remote streamable-http, nothing to install:", s.url);
    s.installed = true;
    writeManifest(m);
    return;
  }
  if (s.kind === "binary") {
    await installBinary(s);
  } else if (s.kind === "pip-venv") {
    const dir = serverDir(s.id);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(venvPython(s.id))) {
      console.log("  create venv", dir);
      run(PY, ["-m", "venv", path.join(dir, "venv")]);
    }
    const index = s.pythonIndex || m.indexUrl || "https://mirrors.aliyun.com/pypi/simple/";
    const pin = s.version && s.version !== "latest" ? s.package + "==" + s.version : s.package;
    console.log("  pip install", pin, "from", index);
    const pip = path.join(dir, "venv", "Scripts", "pip.exe");
    run(pip, ["install", "--index-url", index, "--upgrade", pin]);
    s.patched = applyServerPatches(s);
    s.patchedVersion = installedVersion(s);
  } else {
    const miss = runtimeMissing(s.kind);
    if (miss) throw new Error(s.id + ": " + miss + " - install the runtime, or switch kind to command with an absolute path");
    console.log("  " + s.kind + " resolves at boot:", spec(s, m).command, spec(s, m).args.join(" "));
  }
  s.installed = true;
  writeManifest(m);
}

// --- 服务级补丁：MCP 宿主环境下必须改掉的上游 bug，升级/重装后自动重打 ---
const SERVER_PATCHES = {
  autoclip: [
    {
      file: ["backend", "services", "whisper_runtime.py"],
      anchor: '        "timeout": _PROBE_TIMEOUT_SECONDS,\n        "check": False,\n    }',
      inject: '        "timeout": _PROBE_TIMEOUT_SECONDS,\n        "check": False,\n        # mcp-dock patch: MCP stdio 宿主里子探测进程会继承协议 stdin 而挂住，置空 stdin 即可\n        "stdin": subprocess.DEVNULL,\n    }',
      marker: '"stdin": subprocess.DEVNULL',
      why: "autoclip 的 whisper 运行时候选探测在 MCP stdio 进程中会继承协议 stdin 导致 15s 超时被误判为未安装",
    },
    {
      file: ["backend", "utils", "speech_recognizer.py"],
      anchor: '        "env": env,\n        **child_guard.popen_kwargs(),\n    }',
      inject: '        "env": env,\n        "stdin": subprocess.DEVNULL,\n        **child_guard.popen_kwargs(),\n    }',
      marker: '"stdin": subprocess.DEVNULL,\n        **child_guard.popen_kwargs(),',
      why: "whisper worker 子进程在 MCP stdio 宿主里继承协议 stdin，Python 解释器启动即挂住，表现是 180s startup timeout 静默无日志",
    },
    {
      file: ["backend", "services", "local_runner.py"],
      anchor: 'def configure_environment(data_dir: Optional[Path] = None, quiet: bool = True) -> Path:',
      inject: `def _guard_child_stdin() -> None:
    """mcp-dock patch: MCP stdio 宿主里，未显式指定 stdin 的子进程会继承协议管道，
    在 Windows 上导致子进程启动即挂住（whisper worker 180s、ffmpeg 渲染 474s 超时）。
    这里给 subprocess.Popen 统一兜底 stdin=DEVNULL；显式传 stdin 的调用不受影响。"""
    if getattr(subprocess.Popen, "_autoclip_stdin_guard", False):
        return
    original_init = subprocess.Popen.__init__

    def guarded_init(self, *args, **kwargs):
        if "stdin" not in kwargs and len(args) < 4:
            kwargs["stdin"] = subprocess.DEVNULL
        original_init(self, *args, **kwargs)

    subprocess.Popen.__init__ = guarded_init
    subprocess.Popen._autoclip_stdin_guard = True


` + 'def configure_environment(data_dir: Optional[Path] = None, quiet: bool = True) -> Path:',
      marker: '_autoclip_stdin_guard',
      why: "兜底修法：MCP stdio 宿主里任何未显式传 stdin 的子进程都会继承协议管道并挂住（whisper 180s / ffmpeg 渲染 474s 都源于此）",
    },
  ],
};

// 补丁状态（只读，不改任何文件）。四种状态：
//   already —— 文件里已有 marker，补丁在位
//   apply   —— 锚点还在、marker 不在，能直接打
//   stale   —— 锚点和 marker 都不在：上游代码变了，补丁可能已失效或被官方修复，需要人工复核
//   missing —— 目标文件不存在（包没装、或路径布局变了）
// 关键点：stale 不能静默。以前锚点失配只往 manifest 里塞一条记录，
// 用户升级 AutoClip 后补丁失效毫无感知，只有等到 180s 超时才会发现。
function patchState(s) {
  const list = SERVER_PATCHES[s.id];
  if (!list) return null;
  const out = [];
  for (const p of list) {
    const rel = p.file.join("/");
    const f = path.join(serverDir(s.id), "venv", "Lib", "site-packages", ...p.file);
    if (!fs.existsSync(f)) { out.push({ file: rel, state: "missing", why: p.why }); continue; }
    const body = fs.readFileSync(f, "utf8");
    if (body.includes(p.marker)) { out.push({ file: rel, state: "already", why: p.why }); continue; }
    if (!body.includes(p.anchor)) { out.push({ file: rel, state: "stale", why: p.why }); continue; }
    out.push({ file: rel, state: "apply", why: p.why });
  }
  return out;
}

// 从 site-packages 的 .dist-info 目录名读当前安装版本，不调 pip（快、离线、无副作用）
function installedVersion(s) {
  if (s.kind === "binary") return s.version;
  if (s.kind !== "pip-venv" || !s.package) return undefined;
  const spDir = path.join(serverDir(s.id), "venv", "Lib", "site-packages");
  try {
    const prefix = String(s.package).replace(/-/g, "_").toLowerCase() + "-";
    const hit = fs.readdirSync(spDir)
      .filter((n) => n.toLowerCase().startsWith(prefix) && n.toLowerCase().endsWith(".dist-info"))
      .sort().pop();
    return hit ? hit.slice(prefix.length, -".dist-info".length) : undefined;
  } catch { return undefined; }
}

// 一句话汇总，给 list / doctor / patch 共用
function patchSummary(s) {
  const st = patchState(s);
  if (!st) return null;
  const bad = st.filter((x) => x.state === "stale" || x.state === "missing");
  const todo = st.filter((x) => x.state === "apply");
  if (bad.length) return { level: "STALE", text: (st.length - bad.length) + "/" + st.length + " ok, " + bad.length + " STALE", detail: st };
  if (todo.length) return { level: "PENDING", text: (st.length - todo.length) + "/" + st.length + " ok, " + todo.length + " pending", detail: st };
  return { level: "ok", text: st.length + "/" + st.length + " ok", detail: st };
}

// 版本漂移：补丁是在 patchedVersion 打的，现在装的是别的版本 -> 补丁需要复核
function patchVersionDrift(s) {
  if (!s.patchedVersion) return null;
  const cur = installedVersion(s);
  if (!cur || cur === s.patchedVersion) return null;
  return { from: s.patchedVersion, to: cur };
}

function applyServerPatches(s) {
  const st = patchState(s);
  if (!st) return undefined;
  const byFile = new Map(SERVER_PATCHES[s.id].map((p) => [p.file.join("/"), p]));
  const out = [];
  for (const item of st) {
    if (item.state === "already" || item.state === "missing") { out.push(item); continue; }
    const p = byFile.get(item.file);
    if (item.state === "stale") {
      out.push(item);
      console.log("  !! STALE", item.file, "- 锚点已变，补丁无法自动重打（上游代码更新了？）");
      console.log("     why:", p.why);
      continue;
    }
    const f = path.join(serverDir(s.id), "venv", "Lib", "site-packages", ...p.file);
    const body = fs.readFileSync(f, "utf8");
    fs.writeFileSync(f, body.replace(p.anchor, p.inject));
    out.push({ file: item.file, state: "patched", why: p.why });
    console.log("  patched", item.file, "-", p.why);
  }
  return out;
}

function managedBlock(m) {
  const active = m.servers.filter((s) => s.installed && s.enabled !== false);
  if (active.length === 0) return "";
  const lines = [BEGIN, "- insert:"];
  for (const s of active) {
    const sp = spec(s, m);
    lines.push("    - id: " + s.id + "-bridge");
    lines.push("      name: '@deepseek-ai/dsh-mcp-client'");
    lines.push("      config:");
    lines.push("        serverName: " + (s.serverName || s.id));
    if (s.kind === "http") {
      lines.push("        transport: streamable-http");
      lines.push("        url: '" + String(sp.url).replace(/'/g, "''") + "'");
      const hs = Object.entries(normHeaders(sp.headers));
      if (hs.length) {
        lines.push("        headers:");
        for (const [hk, hv] of hs) lines.push("          " + hk + ": '" + String(hv).replace(/'/g, "''") + "'");
      }
    } else {
      lines.push("        transport: stdio");
      lines.push("        command: '" + String(sp.command).replace(/'/g, "''") + "'");
      lines.push("        args: [" + sp.args.map((a) => "'" + String(a).replace(/'/g, "''") + "'").join(", ") + "]");
    }
    lines.push("        startupTimeoutMs: " + (s.startupTimeoutMs || 120000));
    lines.push("        toolCallTimeoutMs: " + (s.toolCallTimeoutMs || 120000));
    lines.push("        failOnStartupError: false");
    lines.push("        reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30000, maxAttempts: 10 }");
    if (s.kind !== "http") {
      lines.push("        env:");
      const env = { ...BASE_ENV(), ...(s.env || {}) };
      if (s.kind === "uvx") {
        if (!env.UV_NATIVE_TLS) env.UV_NATIVE_TLS = "1";
        if (!env.UV_PYTHON_DOWNLOADS) env.UV_PYTHON_DOWNLOADS = "never";
        if (!env.UV_DEFAULT_INDEX) env.UV_DEFAULT_INDEX = "https://mirrors.aliyun.com/pypi/simple/";
        if (!env.UV_INDEX_URL) env.UV_INDEX_URL = env.UV_DEFAULT_INDEX;
      }
      for (const [k, v] of Object.entries(env)) lines.push("          " + k + ": '" + String(v).replace(/'/g, "''") + "'");
    }
  }
  lines.push(END);
  return lines.join("\n") + "\n";
}

function reconcile(m) {
  if (!fs.existsSync(PATCH)) throw new Error("profile patch not found: " + PATCH);
  let text = fs.readFileSync(PATCH, "utf8");
  text = text.replace(LEGACY, "");
  const blockRe = new RegExp(BEGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[\\s\\S]*?" + END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\n?", "g");
  text = text.replace(blockRe, "").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  const block = managedBlock(m);
  if (block) text = text.trimEnd() + "\n\n" + block;
  const backup = PATCH + ".bak-dock-" + Date.now();
  fs.copyFileSync(PATCH, backup);
  fs.writeFileSync(PATCH, text);
  console.log("  patch rewritten (backup " + path.basename(backup) + "), active rows: " + m.servers.filter((s) => s.installed && s.enabled !== false).length);
}

async function latestOf(s) {
  try {
    if (s.kind === "binary") {
      const rel = await ghRelease(s.repo, undefined);
      return String(rel.tag_name || "").replace(/^v/, "") || null;
    }
    if (s.kind === "pip-venv") {
      const res = await fetch("https://pypi.org/pypi/" + encodeURIComponent(s.package) + "/json");
      if (!res.ok) return null;
      return (await res.json()).info.version;
    }
    const res = await fetch("https://registry.npmjs.org/" + encodeURIComponent(s.package).replace("%40", "@") + "/latest");
    if (!res.ok) return null;
    return (await res.json()).version;
  } catch { return null; }
}

const REGISTRY = "https://registry.modelcontextprotocol.io/v0/servers";

function localIdFor(name) {
  const tail = String(name).split("/").pop() || String(name);
  let id = tail.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  return id || "mcp";
}

async function registryList(q, limit = 15) {
  const url = REGISTRY + "?limit=" + limit + (q ? "&search=" + encodeURIComponent(q) : "");
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error("registry search http " + res.status);
  return (await res.json()).servers || [];
}

async function registryLatest(name) {
  const res = await fetch(REGISTRY + "/" + encodeURIComponent(name) + "/versions/latest", { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error("registry detail http " + res.status + " for " + name);
  const d = await res.json();
  if (!d.server) throw new Error("registry entry missing for " + name);
  return d.server;
}

function transportOf(pkg) {
  return pkg && pkg.transport ? pkg.transport.type : "";
}

function fromRegistry(srv) {
  const stdio = (srv.packages || []).find((p) => transportOf(p) === "stdio" && (p.registryType === "pypi" || p.registryType === "npm"));
  if (!stdio) {
    const remote = (srv.remotes || []).find((r) => r.type === "streamable-http");
    if (!remote) throw new Error("no stdio package and no streamable-http remote in " + srv.name);
    const id0 = localIdFor(srv.name);
    return {
      id: id0, serverName: id0, title: srv.title || srv.name, description: srv.description || "",
      registryName: srv.name, kind: "http", url: remote.url, headers: normHeaders(remote.headers),
      needsHeaders: (remote.headers || []).filter((h) => h && h.name && (h.value == null || h.value === "")).map((h) => h.name),
      toolCallTimeoutMs: 120000, startupTimeoutMs: 120000, installed: false,
    };
  }
  const rt = stdio.registryType;
  const kind = rt === "pypi" ? "pip-venv" : rt === "npm" ? "npx" : "";
  if (!kind) throw new Error("unsupported registryType in " + srv.name + ": " + rt + " (with " + transportOf(stdio) + " transport)");
  const id = localIdFor(srv.name);
  const out = {
    id, serverName: id, title: srv.title || srv.name, description: srv.description || "",
    registryName: srv.name, kind, package: stdio.identifier, version: "latest",
    toolCallTimeoutMs: 120000, startupTimeoutMs: 120000, installed: false,
  };
  if (kind === "pip-venv") out.command = stdio.identifier;
  const vars = (stdio.environmentVariables || []).map((v) => v.name).filter(Boolean);
  if (vars.length) out.requiredEnv = vars;
  if (srv.repository && srv.repository.url) out.github = srv.repository.url;
  return out;
}

// ---------- GitHub (anonymous works; GITHUB_TOKEN raises the 60/h limit) ----------
const ghToken = () => process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
async function ghGet(p) {
  const h = { "user-agent": "dsh-mcp-dock/1.0", accept: "application/vnd.github+json" };
  if (ghToken()) h.authorization = "Bearer " + ghToken();
  const res = await fetch("https://api.github.com" + p, { headers: h, signal: AbortSignal.timeout(25000) });
  const text = await res.text();
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("github " + res.status + " " + p + ": " + text.slice(0, 180));
  try { return JSON.parse(text); } catch { return null; }
}
async function ghFile(slug, file) {
  for (const br of ["main", "master"]) {
    const j = await ghGet("/repos/" + slug + "/contents/" + file + "?ref=" + br);
    if (j && j.content && j.encoding === "base64") return Buffer.from(j.content, "base64").toString("utf8");
  }
  return null;
}
function entryFromMcpJson(slug, name, spec0) {
  const id = localIdFor(String(slug).split("/").pop() || name);
  const cmd = String(spec0.command || "");
  const args = Array.isArray(spec0.args) ? spec0.args.map(String) : [];
  const pkg = args.find((a) => a && !a.startsWith("-"));
  const base = { id: id, serverName: id, title: name, description: "from github.com/" + slug + "/.mcp.json",
                 github: "https://github.com/" + slug, toolCallTimeoutMs: 120000, startupTimeoutMs: 120000, installed: false };
  if (!pkg) return Object.assign({}, base, { kind: null, note: "no package in args" });
  if (cmd === "npx" || cmd === "bunx") return Object.assign({}, base, { kind: "npx", package: pkg, version: "latest" });
  if (cmd === "uvx") return Object.assign({}, base, { kind: "pip-venv", package: pkg, version: "latest", command: pkg });
  if (cmd === "docker") return Object.assign({}, base, { kind: null, note: "docker-based, add by hand" });
  return Object.assign({}, base, { kind: null, note: "unusual launcher: " + cmd });
}

async function httpProbe(s) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mcp-dock", version: "0.1.0" } } });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(s.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...normHeaders(s.headers) },
      body,
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (res.status === 401 || res.status === 403) return { verdict: "auth", extra: "http " + res.status + " reachable, needs token" };
    if (!res.ok) return { verdict: "fail", extra: "http " + res.status };
    const proto = /"protocolVersion"\s*:\s*"([^"]+)"/.exec(text);
    return { verdict: "ok", extra: proto ? "protocol " + proto[1] : "http " + res.status };
  } catch (e) {
    return { verdict: "fail", extra: String((e && e.message) || e) };
  } finally {
    clearTimeout(timer);
  }
}

function doctorRow(s) {
  if (s.kind === "pip-venv") return fs.existsSync(venvExe(s.id, s.command || s.id));
  if (s.kind === "binary") return fs.existsSync(binPath(s));
  if (s.kind === "npx" || s.kind === "uvx") return !runtimeMissing(s.kind);
  return true;
}

// runtime 列 = "这台机器现在能不能真跑起来这个服务"。
// 未安装的服务不参与运行时判断：报 "-"，而不是因为本机有 npx 就误报 ok。
function runtimeCell(s) {
  if (!s.installed) return "-";
  if (s.kind === "pip-venv" || s.kind === "binary") return doctorRow(s) ? "ok" : "no-files";
  return runtimeMissing(s.kind) ? "MISSING" : "ok";
}

function rowPresent(id) {
  if (!fs.existsSync(PATCH)) return false;
  const text = fs.readFileSync(PATCH, "utf8");
  return text.includes("id: " + id + "-bridge");
}

function doctorOne(s, m, timeoutMs = 90000) {
  if (s.kind === "http") return httpProbe(s);
  return new Promise((resolve) => {
    const sp = spec(s, m);
    const child = spawn(sp.command, sp.args, { env: { ...BASE_ENV(), ...(s.env || {}) }, windowsHide: true, shell: sp.command === "npx" || sp.command === "uvx" });
    let buf = "";
    let errBuf = "";
    let done = false;
    const finish = (verdict, extra) => {
      if (done) return;
      done = true;
      try { child.stdin.end(); } catch {}
      try {
        // shell:true 时 child 是 cmd.exe，直接 kill 会留下 npx 的孙进程吊住 stdio 管道。
        if (process.platform === "win32" && child.pid) {
          spawnSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], { windowsHide: true, stdio: "ignore" });
        } else {
          child.kill("SIGKILL");
        }
      } catch {}
      resolve({ verdict, extra });
    };
    child.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
        } else if (msg.id === 2) {
          const tools = (msg.result && msg.result.tools) || [];
          finish("ok", tools.map((t) => t.name).length + " tools");
        }
      }
    });
    child.stderr.on("data", (d) => { if (errBuf.length < 4000) errBuf += d.toString("utf8"); });
    child.on("error", (e) => finish("fail", e.message));
    child.on("exit", (code) => finish("fail", "exited " + code + (errBuf.trim() ? " :: " + errBuf.trim().split(/\r?\n/).slice(-3).join(" | ") : "")));
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mcp-dock", version: "0.1.0" } } }) + "\n");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    } catch (e) { finish("fail", String(e)); }
    setTimeout(() => finish("timeout", "no tools/list within " + Math.round(timeoutMs / 1000) + "s"), timeoutMs);
  });
}

/** 列工具：起一个进程走 initialize → tools/list，返回完整定义（name/description/inputSchema）。 */
function listTools(s, m) {
  if (s.kind === "http") return Promise.resolve({ ok: false, error: "http transport: dock 不带 tool 清单（走 DSH 运行时看）" });
  return new Promise((resolve) => {
    const sp = spec(s, m);
    const child = spawn(sp.command, sp.args, { env: { ...BASE_ENV(), ...(s.env || {}) }, windowsHide: true, shell: sp.command === "npx" || sp.command === "uvx" });
    let buf = "";
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      try { child.stdin.end(); } catch {}
      try { child.kill(); } catch {}
      resolve(r);
    };
    child.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
        } else if (msg.id === 2) {
          const tools = (msg.result && msg.result.tools) || [];
          finish({ ok: true, id: s.id, count: tools.length, tools });
        }
      }
    });
    child.stderr.on("data", () => {});
    child.on("error", (e) => finish({ ok: false, error: String(e.message) }));
    child.on("exit", (code) => finish({ ok: false, error: "exited " + code }));
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mcp-dock", version: "0.1.0" } } }) + "\n");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    } catch (e) { finish({ ok: false, error: String(e) }); }
    setTimeout(() => finish({ ok: false, error: "timeout: no tools/list within 90s" }), 90000);
  });
}

function callTool(s, m, tool, args) {
  return new Promise((resolve) => {
    const sp = spec(s, m);
    const child = spawn(sp.command, sp.args, { env: { ...BASE_ENV(), ...(s.env || {}) }, windowsHide: true, shell: sp.command === "npx" || sp.command === "uvx" });
    let buf = "";
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      try { child.stdin.end(); } catch {}
      try { child.kill(); } catch {}
      resolve(r);
    };
    child.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args || {} } }) + "\n");
        } else if (msg.id === 2) {
          finish(msg.error ? { ok: false, body: msg.error } : { ok: true, body: msg.result });
        }
      }
    });
    child.stderr.on("data", () => {});
    child.on("error", (e) => finish({ ok: false, body: String(e.message) }));
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mcp-dock", version: "0.1.0" } } }) + "\n");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    } catch (e) { finish({ ok: false, body: String(e) }); }
    setTimeout(() => finish({ ok: false, body: "timeout 120s" }), 120000);
  });
}

function stateSnapshot(m) {
  return {
    ok: true,
    patch: PATCH,
    servers: m.servers.map((s) => {
      const ps = patchSummary(s);
      return {
        id: s.id,
        kind: s.kind,
        version: s.version || "latest",
        installed: !!s.installed,
        enabled: s.enabled !== false,
        row: rowPresent(s.id),
        runtime: runtimeCell(s),
        // 补丁状态给 UI 用：level = ok / PENDING / STALE / "-"，patchStale 是要人看的文件清单
        patch: ps ? ps.level : "-",
        patchText: ps ? ps.text : "",
        patchStale: ps ? ps.detail.filter((x) => x.state === "stale" || x.state === "missing").map((x) => x.file) : [],
        patchVersionDrift: patchVersionDrift(s),
        source: s.github || s.source || s.package || s.npm || s.url || "",
        needsHeaders: s.needsHeaders || [],
      };
    }),
  };
}
async function setEnabled(m, s, on) {
  // installed 只描述"文件是否就绪"，enabled 才是"是否进托管块"。
  // 启用时若文件还没就绪，先把它补齐——否则按钮成了假开关。
  if (on && !s.installed) {
    if (s.kind === "pip-venv" || s.kind === "binary") { await installServer(s, m); } else { s.installed = true; }
  }
  s.enabled = !!on;
  writeManifest(m);
  reconcile(m);
  return stateSnapshot(m);
}

function serveUi(port, opts = {}) {
  return new Promise(async (resolve, reject) => {
    const http = await import("node:http");
    const fs = await import("node:fs");
    const pathMod = await import("node:path");

    const htmlPath = pathMod.join(DOCK, "ui.html");
    // 2026-12-07：DSH 插件面板（源 http://127.0.0.1:<dsh port>）要跨源读这里，
    // 所以回环服务放行 CORS。只绑 127.0.0.1，不做凭据，暴露面不变。
    const CORS = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-max-age": "600",
    };
    const send = (res, code, type, body) => {
      res.writeHead(code, { ...CORS, "content-type": type + "; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
    };
    const sendJson = (res, code, obj) => send(res, code, "application/json", JSON.stringify(obj));
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, "http://127.0.0.1");
        if (req.method === "OPTIONS") {
          res.writeHead(204, CORS);
          return res.end();
        }
        if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
          if (!fs.existsSync(htmlPath)) return send(res, 500, "text/plain", "ui.html missing next to dock.mjs: " + htmlPath);
          return send(res, 200, "text/html", fs.readFileSync(htmlPath, "utf8"));
        }
        if (req.method === "GET" && url.pathname === "/api/state") {
          return sendJson(res, 200, stateSnapshot(readManifest()));
        }
        if (req.method === "GET" && url.pathname === "/api/tools") {
          const m = readManifest();
          const id = url.searchParams.get("id");
          const s = m.servers.find((x) => x.id === id);
          if (!s) return sendJson(res, 404, { ok: false, error: "no such server: " + id });
          if (!doctorRow(s)) return sendJson(res, 200, { ok: false, error: "runtime MISSING for " + id });
          const listed = await listTools(s, m);
          return sendJson(res, 200, listed);
        }
        if (req.method === "POST" && url.pathname.startsWith("/api/")) {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
          const m = readManifest();
          const s = m.servers.find((x) => x.id === body.id);
          if (!s) return sendJson(res, 404, { ok: false, error: "no such server: " + body.id });
          const action = url.pathname.slice("/api/".length);
          if (action === "toggle") {
            const next = s.enabled === false;
            const state = await setEnabled(m, s, next);
            return sendJson(res, 200, { ok: true, id: s.id, installed: s.installed, enabled: s.enabled !== false, state });
          }
          if (action === "doctor") {
            const r = await doctorOne(s, m);
            return sendJson(res, 200, { ok: true, id: s.id, verdict: r.verdict, extra: r.extra || "" });
          }
          if (action === "call") {
            const tool = String(body.tool || "");
            if (!tool) return sendJson(res, 400, { ok: false, error: "tool required" });
            if (!doctorRow(s)) return sendJson(res, 200, { ok: false, error: "runtime MISSING for " + s.id });
            const r = await callTool(s, m, tool, body.args && typeof body.args === "object" ? body.args : {});
            return sendJson(res, 200, r);
          }
          return sendJson(res, 400, { ok: false, error: "unknown action: " + action });
        }
        send(res, 404, "text/plain", "not found");
      } catch (e) {
        try { sendJson(res, 500, { ok: false, error: String(e.message || e) }); } catch (_) {}
      }
    });
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      // 2026-12-07：宿主侧（DSH 的 mcp-dock host 半）靠这个文件判断「服务在跑但僵死」，
      // 所以 pid 只在真正 listen 成功后落盘，退出时按 pid 认领删除，避免两个写者互删。
      const pidFile = pathMod.join(DOCK, "ui.pid");
      try {
        fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, port, startedAt: new Date().toISOString() }, null, 2));
      } catch (_) { /* 只影响僵死恢复，不影响服务 */ }
      const dropPidFile = () => {
        try {
          const cur = JSON.parse(fs.readFileSync(pidFile, "utf8"));
          if (cur.pid === process.pid) fs.unlinkSync(pidFile);
        } catch (_) { /* 已被删或从没写成功 */ }
      };
      process.on("exit", dropPidFile);
      if (opts.parentPid > 0) {
        const watch = setInterval(() => {
          try { process.kill(opts.parentPid, 0); } catch (_) {
            clearInterval(watch);
            console.log("parent pid " + opts.parentPid + " gone; shutting down");
            server.close(() => process.exit(0));
            setTimeout(() => process.exit(0), 1500).unref();
          }
        }, 5000);
        watch.unref();
      }
      console.log("mcp-dock ui: http://127.0.0.1:" + port + "/");
      console.log("patch: " + PATCH);
      console.log("Ctrl+C to stop");
    });
    process.on("SIGINT", () => { server.close(); console.log("\nui stopped"); resolve(); });
  });
}

async function main() {
  const [cmd, arg, ...rest] = process.argv.slice(2);
  const m = readManifest();
  const find = (id) => {
    const s = m.servers.find((x) => x.id === id);
    if (!s) throw new Error("no such server in manifest: " + id);
    return s;
  };
  switch (cmd) {
    case "list": {
      console.log("id                 kind       installed enabled  row  runtime  patch   source");
      let warned = false;
      for (const s of m.servers) {
        const runtime = runtimeCell(s);
        const ps = patchSummary(s);
        const pc = ps ? (ps.level === "ok" ? "ok" : ps.level) : "-";
        console.log(
          (s.id + "                 ").slice(0, 18) + " " +
          (s.kind + "          ").slice(0, 10) + " " +
          (s.installed ? "yes" : "no ") + "        " +
          (s.enabled === false ? "no " : "yes") + "      " +
          (rowPresent(s.id) ? "yes" : "no ") + "  " +
          (runtime + "        ").slice(0, 8) + "  " +
          (pc + "       ").slice(0, 7) + " " +
          (s.github || s.repo || s.package)
        );
        const drift = patchVersionDrift(s);
        if (drift) { console.log("  !! " + s.id + " 版本 " + drift.from + " -> " + drift.to + "，补丁需复核（patch " + s.id + "）"); warned = true; }
        if (ps && ps.level === "STALE") { console.log("  !! " + s.id + " 有补丁锚点失配（patch " + s.id + " 看详情）"); warned = true; }
      }
      if (warned) console.log("\n  patch <id>  重打并复核；patch all  全部重打");
      break;
    }
    case "search": {
      if (!arg) throw new Error("usage: search <keyword> [limit]");
      const raw = await registryList(arg, Math.min(50, Number(rest[0]) || 15));
      const byName = new Map();
      for (const h of raw) {
        const cur = byName.get(h.server.name);
        if (!cur) { byName.set(h.server.name, h); continue; }
        const latestFlag = (x) => (x._meta && x._meta["io.modelcontextprotocol.registry/official"] || {}).isLatest === true;
        if (latestFlag(h) && !latestFlag(cur)) byName.set(h.server.name, h);
        else if (latestFlag(h) === latestFlag(cur) && String(h.server.version || "") > String(cur.server.version || "")) byName.set(h.server.name, h);
      }
      const hits = [...byName.values()];
      if (!hits.length) { console.log("registry: no match for " + arg); break; }
      console.log("name".padEnd(44) + "ver".padEnd(12) + "transport".padEnd(18) + "runtime".padEnd(9) + "package / url");
      for (const h of hits) {
        const s = h.server;
        const p = (s.packages || [])[0];
        const remote = (s.remotes || [])[0];
        const tr = p ? transportOf(p) : (remote ? remote.type : "?");
        const rt = p ? (p.runtimeHint || p.registryType || "") : "remote";
        const target = p ? (p.registryType + ":" + p.identifier) : (remote ? remote.url : "");
        console.log(String(s.name).padEnd(44) + String(s.version || "?").padEnd(12) + String(tr).padEnd(18) + String(rt).padEnd(9) + target);
      }
      console.log("\nadd with: add <full-name>   (full name keeps it unambiguous)");
      break;
    }
    case "add": {
      if (!arg) throw new Error("usage: add <registry-name|keyword|owner/repo> [--kind binary --asset <template> [--find <regex>]] [--keep-disabled]");
      const optVal = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
      const kindOpt = optVal("--kind");
      let srv;
      let entry;
      const isBin = kindOpt === "binary" || (!arg.startsWith("@") && arg.includes("/") && (!!optVal("--asset") || !!optVal("--repo")));
      if (isBin) {
        const repo = arg.includes("/") ? String(arg).replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/+$/, "") : optVal("--repo");
        if (!repo || !repo.includes("/")) throw new Error("binary add needs owner/repo (and --asset, unless --assetPattern is in the manifest)");
        entry = {
          id: (repo.split("/").pop() || "server").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 32),
          kind: "binary",
          repo,
          github: "https://github.com/" + repo,
          asset: optVal("--asset"),
          find: optVal("--find"),
          args: optVal("--args") ? [optVal("--args")] : [],
          description: "added from GitHub releases",
          installed: false,
          enabled: false
        };
      } else {
        if (arg.includes("/")) srv = await registryLatest(arg);
        else {
          const hits = await registryList(arg, 8);
          if (!hits.length) throw new Error("registry: no match for " + arg);
          srv = hits[0].server;
          console.log("  picked " + srv.name + " (" + (srv.title || "") + ") — pass the full name to choose another");
        }
        entry = fromRegistry(srv);
        const dupR = m.servers.find((s) => s.registryName === srv.name || (s.package && entry.package && s.package === entry.package && s.kind === entry.kind));
        if (dupR) throw new Error("already in manifest as '" + dupR.id + "' (registry: " + srv.name + "); run: latest " + dupR.id + " / update " + dupR.id);
      }
      const dup = m.servers.find((s) => s.id === entry.id);
      if (dup) throw new Error("already in manifest as '" + dup.id + "'; run: install " + dup.id + " to refresh it");
      const latest = entry.kind === "http" ? null : await latestOf(entry);
      if (entry.kind === "npx") entry.version = "latest";
      else if (entry.kind === "pip-venv") entry.version = latest || (srv && (srv.packages || [{}])[0].version) || "latest";
      else if (entry.kind === "binary") entry.version = latest || undefined;
      m.servers.push(entry);
      writeManifest(m);
      console.log("added " + entry.id + " (" + entry.kind + ", " + (entry.package || entry.repo || entry.url) + (entry.version ? "@" + entry.version : "") + ")");
      if (entry.requiredEnv && entry.requiredEnv.length) console.log("  needs env before enabling: " + entry.requiredEnv.join(", "));
      const missing = entry.needsHeaders || [];
      if (missing.length) console.log("  needs header value(s): " + missing.join(", ") + " — add them under servers[].headers in manifest.json, then run: install " + entry.id);
      if (rest.includes("--keep-disabled") || missing.length) { console.log("  left disabled; run: enable " + entry.id + "  (or install " + entry.id + ")"); break; }
      await installServer(entry, m);
      reconcile(m);
      break;
    }
    case "auth": {
      if (!arg) throw new Error("usage: auth <id> <Header>=<value> [...more]  (value may be env:VAR_NAME)");
      const s = m.servers.find((x) => x.id === arg);
      if (!s) throw new Error("no such server: " + arg);
      const parts = [];
      for (const tok of rest) {
        if (tok.includes("=")) parts.push(tok);
        else if (parts.length) parts[parts.length - 1] += " " + tok;
        else throw new Error("bad pair (no '='): " + tok);
      }
      if (!parts.length) throw new Error("usage: auth <id> <Header>=<value>  (value may be env:VAR_NAME)");
      s.headers = s.headers || {};
      for (const kv of parts) {
        const i = kv.indexOf("=");
        const k = kv.slice(0, i).trim();
        let v = kv.slice(i + 1).trim();
        if (!k) throw new Error("empty header name in: " + kv);
        if (v.startsWith("env:")) {
          const ev = v.slice(4).trim();
          const got = process.env[ev];
          if (!got) throw new Error("env var " + ev + " is unset or empty");
          v = got;
          console.log("  " + k + " <- env:" + ev + " (expanded; lands in manifest.json as plain text)");
        }
        s.headers[k] = v;
      }
      s.needsHeaders = (s.needsHeaders || []).filter((n) => !(n in s.headers));
      writeManifest(m);
      console.log("auth set for " + s.id + ": " + Object.keys(s.headers).join(", "));
      if (s.needsHeaders.length) console.log("  still missing: " + s.needsHeaders.join(", "));
      else console.log("next: node dock.mjs install " + s.id);
      break;
    }
    case "probe": {
      // 不写 manifest、不动 patch：只回答一个问题——这个包能不能当 MCP server 用。
      if (!arg) throw new Error("usage: probe <pkg[@version]> [--add] [--json] [--args \"mcp\"] [--timeout <ms>]");
      const add = rest.includes("--add");
      const asJson = rest.includes("--json");
      const tIdx = rest.indexOf("--timeout");
      const timeoutMs = tIdx >= 0 ? Number(rest[tIdx + 1]) || 45000 : 45000;
      const aIdx = rest.indexOf("--args");
      const extraArgs = aIdx >= 0 && rest[aIdx + 1] ? rest[aIdx + 1].split(" ").filter(Boolean) : [];
      // 两种目标：npm 包，或 GitHub release 单文件（含 / 且不是 @scope）
      const isRepo = arg.includes("/") && !arg.startsWith("@");
      const assetIdx = rest.indexOf("--asset");
      const binAsset = assetIdx >= 0 ? rest[assetIdx + 1] : undefined;
      const slug = isRepo ? String(arg).replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/+$/, "") : "";
      const nm = isRepo ? null : probeEntry(arg);
      const pkg = isRepo ? slug : nm.pkg;
      const version = isRepo ? (binAsset || "release") : nm.version;
      const id = isRepo
        ? (slug.split("/").pop() || "probe").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 32)
        : nm.id;
      const s = isRepo
        ? { id: "__probe", kind: "binary", repo: slug, asset: binAsset, args: extraArgs }
        : { id: "__probe", kind: "npx", package: pkg, version, args: extraArgs };
      const t0 = Date.now();
      if (!asJson) process.stdout.write("probe " + pkg + (isRepo ? (binAsset ? " [" + binAsset + "]" : "") : "@" + version) + " ... ");
      let r;
      if (isRepo) {
        try {
          await installBinary(s);
          r = await doctorOne(s, m, timeoutMs);
        } catch (e) {
          r = { verdict: "fail", extra: String((e && e.message) || e) };
        } finally {
          try { fs.rmSync(serverDir("__probe"), { recursive: true, force: true }); } catch (_) {}
        }
      } else {
        r = await doctorOne(s, m, timeoutMs);
      }
      const ms = Date.now() - t0;
      const sec = (ms / 1000).toFixed(1);
      const hint = r.verdict === "ok" ? "" : probeHint(r.extra || "");
      if (asJson) {
        console.log(JSON.stringify({ pkg, version, verdict: r.verdict, extra: r.extra || "", hint, ms }));
        break;
      }
      console.log(r.verdict + (r.extra ? " (" + r.extra + ")" : "") + "  " + sec + "s");
      if (hint) console.log("  reason: " + hint);
      if (r.verdict === "ok" && ms >= 15000) console.log("  slow first run (npx download); cached runs are usually 1-3s");
      if (add) {
        if (r.verdict !== "ok") { console.log("  not added: probe never reached tools/list"); break; }
        if (m.servers.some((x) => x.id === id)) { console.log("  not added: id already in manifest: " + id); break; }
        m.servers.push(isRepo
          ? { id, kind: "binary", repo: slug, github: "https://github.com/" + slug, asset: binAsset, args: extraArgs, description: "added by probe", installed: false, enabled: false }
          : { id, kind: "npx", package: pkg, version, description: "added by probe", installed: false, enabled: false });
        writeManifest(m);
        console.log('  -> added as "' + id + '" (installed=false, enabled=false)');
        console.log("     next: node dock.mjs install " + id + "   then   node dock.mjs enable " + id);
      } else if (r.verdict === "ok") {
        console.log("  -> add it with: node dock.mjs probe " + arg + " --add");
      }
      break;
    }
    case "discover": {
      if (!arg || !arg.includes("/")) throw new Error("usage: discover <owner/repo>");
      const slug = String(arg).replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
      console.log("discover " + slug);
      let entry = null;
      const sj = await ghFile(slug, "server.json");
      if (sj) {
        try {
          const obj = JSON.parse(sj);
          const srv = obj.server || obj;
          if (srv && srv.name && (srv.packages || srv.remotes)) {
            entry = fromRegistry(srv);
            console.log("  source server.json -> " + srv.name + " (" + (srv.packages || []).length + " pkg, " + (srv.remotes || []).length + " remote)");
          }
        } catch (e) { console.log("  server.json unparsable: " + e.message); }
      }
      if (!entry) {
        const mj = await ghFile(slug, ".mcp.json");
        if (mj) {
          try {
            const obj = JSON.parse(mj);
            const map = obj.mcpServers || obj.servers || {};
            const name = Object.keys(map)[0];
            if (name) {
              entry = entryFromMcpJson(slug, name, map[name] || {});
              console.log("  source .mcp.json -> " + name + " (kind " + entry.kind + ")");
            }
          } catch (e) { console.log("  .mcp.json unparsable: " + e.message); }
        }
      }
      if (!entry) { console.log("  nothing importable: no server.json or .mcp.json at repo root"); break; }
      if (!entry.kind) { console.log("  cannot bridge: " + (entry.note || "unsupported launcher") + " - hand-write an entry in manifest.json"); break; }
      const dup = m.servers.find((s) => (entry.registryName && s.registryName === entry.registryName) || s.id === entry.id || (entry.package && s.package === entry.package && s.kind === entry.kind));
      if (dup) { console.log("  already in manifest as '" + dup.id + "'"); break; }
      m.servers.push(entry);
      writeManifest(m);
      console.log("added " + entry.id + " (" + entry.kind + ", " + (entry.package || entry.url) + ") - run: install " + entry.id);
      break;
    }
    case "install": {
      const s = find(arg);
      console.log("install " + s.id + " (" + s.kind + ")");
      await installServer(s, m);
      reconcile(m);
      break;
    }
    case "remove": {
      const s = find(arg);
      s.installed = false;
      const forget = rest.includes("--forget");
      if (forget) {
        const i = m.servers.indexOf(s);
        if (i >= 0) { m.servers.splice(i, 1); m._removed = [s.id]; }
      }
      writeManifest(m);
      reconcile(m);
      if (rest.includes("--purge")) {
        const dir = serverDir(s.id);
        if (fs.existsSync(dir)) { fs.rmSync(dir, { recursive: true, force: true }); console.log("  purged " + dir); }
      }
      console.log("removed " + s.id + (rest.includes("--forget") ? " (forgotten from manifest)" : "") + " (files kept unless --purge)");
      break;
    }
    case "update": {
      const targets = arg ? [find(arg)] : m.servers.filter((x) => x.installed);
      for (const s of targets) { console.log("update " + s.id); await installServer(s, m); }
      reconcile(m);
      break;
    }
    case "rows": {
      console.log(managedBlock(m) || "(no active rows)");
      break;
    }
    case "doctor": {
      const targets = arg ? [find(arg)] : m.servers.filter((x) => x.installed);
      for (const s of targets) {
        process.stdout.write("doctor " + s.id + " ... ");
        const r = await doctorOne(s, m);
        let line = r.verdict + (r.extra ? " (" + r.extra + ")" : "");
        const ps = patchSummary(s);
        if (ps) line += "; patches " + ps.text;
        console.log(line);
        if (ps && ps.level !== "ok") {
          for (const x of ps.detail.filter((y) => y.state === "stale" || y.state === "missing"))
            console.log("    " + x.state.toUpperCase() + " " + x.file);
          console.log("    -> retry with: patch " + s.id);
        }
        const drift = patchVersionDrift(s);
        if (drift) console.log("    !! 版本已从 " + drift.from + " 变为 " + drift.to + "，补丁需复核（patch " + s.id + "）");
      }
      break;
    }
    case "patch": {
      const targets = arg && arg !== "all"
        ? [find(arg)]
        : m.servers.filter((x) => x.installed && SERVER_PATCHES[x.id]);
      if (!targets.length) { console.log("no installed server has patches"); break; }
      for (const s of targets) {
        if (!SERVER_PATCHES[s.id]) { console.log("patch " + s.id + " ... no patches defined"); continue; }
        process.stdout.write("patch " + s.id + " ... ");
        const res = applyServerPatches(s);
        const ok = res.filter((x) => x.state === "already" || x.state === "patched").length;
        const stale = res.filter((x) => x.state === "stale").length;
        console.log(ok + "/" + res.length + " in place" + (stale ? " (STALE — 见上，需人工复核)" : ""));
        s.patched = res;
        s.patchedVersion = installedVersion(s);
        writeManifest(m);
      }
      break;
    }
    case "enable": {
      const s = find(arg);
      await setEnabled(m, s, true);
      console.log("enabled " + s.id + (doctorRow(s) ? "" : " (files missing — run: install " + s.id + ")"));
      break;
    }
    case "disable": {
      const s = find(arg);
      await setEnabled(m, s, false);
      console.log("disabled " + s.id + " (row removed from patch; files kept; use remove --purge to delete)");
      break;
    }
    case "latest": {
      const s = find(arg);
      const v = await latestOf(s);
      console.log(s.id + " pinned=" + (s.version || "latest") + " registry=" + (v || "unknown"));
      break;
    }
    case "outdated": {
      const targets = m.servers.filter((x) => x.installed);
      if (!targets.length) { console.log("nothing installed yet"); break; }
      let behind = 0;
      for (const s of targets) {
        const v = await latestOf(s);
        const pinned = s.version || "latest";
        const stale = v && pinned !== "latest" && v !== pinned;
        if (stale) behind++;
        console.log(
          (s.id + "                    ").slice(0, 20) + " pinned=" + (pinned + "        ").slice(0, 10) +
          " latest=" + (v || "unknown") + (stale ? "  ← needs update" : "")
        );
      }
      console.log(behind ? "\n" + behind + " server(s) behind. run: update   (no id = all)" : "\nall up to date");
      break;
    }
    case "warm": {
      // 预热只负责"把包装进本地缓存"，不起 server：
      // 已启用的 server 此刻正被 DSH 连着，再起一个会抢 data_dir 锁（autoclip 实测挂死）。
      // 依据：40 样本实测里 12/26 首次启动 >20s（纯下载），缓存后 1-3s。
      const targets = (arg && arg !== "all" ? [find(arg)] : m.servers.filter((x) => x.installed && x.enabled !== false))
        .filter((x) => x.kind === "npx" || x.kind === "uvx");
      if (!targets.length) {
        console.log("nothing to warm (warm covers npx / uvx only; pip-venv packages are already on disk)");
        break;
      }
      const npxCli = npxCliPath();
      for (const s of targets) {
        const pin = s.package + "@" + (s.version || "latest");
        process.stdout.write("warm " + s.id + " (" + pin + ") ... ");
        const env = { ...BASE_ENV(), ...(s.env || {}) };
        const t0 = Date.now();
        const r = s.kind === "npx"
          ? spawnSync(
              npxCli ? process.execPath : "npx",
              npxCli
                ? [npxCli, "-y", "-p", pin, "--", process.execPath, "-e", "process.exit(0)"]
                : ["-y", "-p", pin, "--", "node", "-e", "process.exit(0)"],
              { env, windowsHide: true, encoding: "utf8", timeout: 300000, shell: !npxCli }
            )
          : spawnSync("uvx", ["--from", pin, "python", "-c", "pass"],
              { env, windowsHide: true, encoding: "utf8", timeout: 300000, shell: true });
        const sec = ((Date.now() - t0) / 1000).toFixed(1);
        const tail = r.status === 0 ? "" : "  :: " + String((r.stderr || r.error || "").trim().split(/\r?\n/).slice(-2).join(" | ")).slice(0, 200);
        console.log((r.status === 0 ? "ok" : "fail") + "  " + sec + "s" + tail);
      }
      console.log("\nnext boot: cached packages start in 1-3s instead of 20-45s");
      break;
    }
    case "call": {
      const s = find(arg);
      const tool = rest[0];
      if (!tool) throw new Error("usage: call <id> <tool> [jsonArgs]");
      let args = {};
      if (rest[1]) args = JSON.parse(rest[1]);
      process.stdout.write("call " + s.id + "." + tool + " ... ");
      const r = await callTool(s, m, tool, args);
      console.log(r.ok ? "ok" : "fail");
      console.log(JSON.stringify(r.body, null, 2).slice(0, 2000));
      break;
    }
    case "sync": {
      let touched = 0;
      if (m.reconcileUrl) {
        const res = await fetch(m.reconcileUrl);
        if (!res.ok) throw new Error("fetch " + res.status);
        const remote = await res.json();
        const byId = new Map(m.servers.map((s) => [s.id, s]));
        for (const r of remote.servers || []) {
          const cur = byId.get(r.id);
          if (!cur) { m.servers.push(r); touched++; }
          else if (JSON.stringify(cur) !== JSON.stringify({ ...cur, installed: r.installed })) { Object.assign(cur, r, { installed: cur.installed }); touched++; }
        }
        console.log("  catalog " + m.reconcileUrl + ": " + touched + " change(s)");
      }
      const reg = m.servers.filter((s) => s.registryName);
      if (!reg.length && !m.reconcileUrl) { console.log("nothing to sync: no reconcileUrl and no registryName entries"); break; }
      let behind = 0;
      for (const s of reg) {
        try {
          const srv = await registryLatest(s.registryName);
          const pkg = (srv.packages || []).find((p) => transportOf(p) === "stdio");
          let v = s.kind === "npx" ? "latest" : await latestOf(s);
          if (!v && pkg) v = pkg.version;
          if (s.kind === "npx") v = "latest";
          if (!v) { console.log("  " + s.id + ": registry has no newer pin"); continue; }
          if (s.version !== v) { console.log("  " + s.id + ": " + s.version + " -> " + v); s.version = v; behind++; }
          else console.log("  " + s.id + ": up to date (" + v + ")");
        } catch (e) { console.log("  " + s.id + ": skip (" + String(e.message || e) + ")"); }
      }
      writeManifest(m);
      console.log(behind ? "sync: " + behind + " pin(s) updated — run: update to apply" : "sync: registry entries current");
      break;
    }
    case "ui": {
      const port = Number(arg || 7788);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("bad port: " + arg);
      const ppTok = rest.find((t) => t.startsWith("--parent-pid="));
      const parentPid = ppTok ? Number(ppTok.slice("--parent-pid=".length)) : 0;
      await serveUi(port, { parentPid: Number.isInteger(parentPid) && parentPid > 0 ? parentPid : 0 });
      break;
    }
    default:
      console.log("usage: node dock.mjs list | search <keyword> [limit] | add <name|keyword> [--keep-disabled] | probe <pkg[@ver]> [--add] [--json] | install <id> | enable <id> | disable <id> | update [id] | latest <id> | outdated | warm [id|all] | remove <id> [--purge] [--forget] | doctor [id] | call <id> <tool> [json] | auth <id> <Header>=<value> | discover <owner/repo> | rows | sync | ui [port]");
  }
}

main().catch((e) => { console.error("dock error: " + e.message); process.exit(1); });
