/**
 * Host half of the MCP dock UI（MCP 拓展坞的宿主侧）。
 *
 * 目标：DSH 每次启动后，「MCP 拓展坞」面板开箱可用，用户不需要开终端手动跑 `dock.mjs ui`。
 *
 * 运行时策略（probe → adopt / spawn）：
 *   1. 探测 http://127.0.0.1:<port>/api/state
 *      通  → 复用已在跑的服务。DSH 重启时旧服务通常还在，所以启动瞬间面板就能用。
 *      不通 → 以 detached 方式拉起 `dock.mjs ui`，stdout/stderr 落到 dock 目录的 ui-host.log。
 *   2. 拉起后轮询到 ready（默认 20s），成功/失败都只写日志——绝不让宿主启动失败。
 *   3. 若 pid 文件记录的服务活着但 /api/state 不响应（僵死），先杀再拉。
 *
 * 纪律：
 *   - apply 不 await 任何网络/进程操作，宿主启动不因拓展坞变慢。
 *   - 任何异常都被吞掉并写日志：宿主侧最坏结果是「面板提示连不上」，不是 DSH 起不来。
 *   - globalThis 单例：HMR 重复 apply 不会拉起第二个服务。
 */
import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const name = "dsh-mcp-dock-ui";

const DEFAULTS = {
  autoStart: true,
  port: 7788,
  dockDir: "",
  probeTimeoutMs: 800,
  readyTimeoutMs: 20000,
};

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = dirname(HERE);

/**
 * dock.mjs / ui.html 的落盘版本。以 package.json 为唯一数据源——手写常量会漂移
 * （0.1.3 的包曾仍写着 0.1.2，导致每次启动都白重写一次运行时文件）。
 */
function readBundledVersion() {
  try {
    const v = JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf8")).version;
    return typeof v === "string" && v ? v : "0.0.0";
  } catch { return "0.0.0"; }
}
const BUNDLED_VERSION = readBundledVersion();

const state = (globalThis.__dshMcpDockUi ??= {
  starting: null,
  child: null,
  mode: null,
  exitHooked: false,
});

function resolveDockDir(cfg) {
  if (typeof cfg.dockDir === "string" && cfg.dockDir.trim()) return cfg.dockDir.trim();
  return join(homedir(), ".dsh", "mcp-dock");
}

/**
 * 把包内自带的运行时落到 dockDir，让插件真正自包含：
 *   - dock.mjs / ui.html：版本不符或缺失就覆盖（旧文件先备份）
 *   - manifest.json：只在缺失时用模板创建，用户数据永不覆盖
 * 返回人类可读的动作列表，由调用方写日志。
 */
function bootstrap(dir) {
  const notes = [];
  try {
    mkdirSync(dir, { recursive: true });
    const marker = join(dir, ".dock-version");
    let current = "";
    try { current = readFileSync(marker, "utf8").trim(); } catch { /* 首次安装，或外部手工版 */ }

    for (const name of ["dock.mjs", "ui.html"]) {
      const from = join(PKG_ROOT, "lib", name);
      const target = join(dir, name);
      if (!existsSync(from)) { notes.push("package missing " + name); continue; }
      if (current === BUNDLED_VERSION && existsSync(target)) continue;
      if (existsSync(target)) {
        const bak = target + ".bak-" + Date.now();
        try { copyFileSync(target, bak); notes.push("backup " + name); } catch { /* 备份失败不阻断安装 */ }
      }
      copyFileSync(from, target);
      notes.push("install " + name);
    }
    try { writeFileSync(marker, BUNDLED_VERSION + "\n", "utf8"); } catch { /* 只影响下次重复安装 */ }

    const mf = join(dir, "manifest.json");
    if (!existsSync(mf)) {
      const tpl = join(PKG_ROOT, "templates", "manifest.json");
      if (existsSync(tpl)) { copyFileSync(tpl, mf); notes.push("create manifest.json"); }
      else {
        writeFileSync(mf, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), indexUrl: "https://mirrors.aliyun.com/pypi/simple/", servers: [] }, null, 2) + "\n");
        notes.push("create empty manifest.json");
      }
    }
  } catch (e) {
    notes.push("bootstrap failed: " + (e && e.message || e));
  }
  return notes;
}

function logPath(dir) { return join(dir, "ui-host.log"); }

function log(dir, line) {
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(logPath(dir), "[" + new Date().toISOString() + "] " + line + "\n", "utf8");
  } catch { /* 日志写不了也不能影响宿主 */ }
}

function pidPath(dir) { return join(dir, "ui.pid"); }

function readPid(dir) {
  try {
    const j = JSON.parse(readFileSync(pidPath(dir), "utf8"));
    return j && Number.isInteger(j.pid) && j.pid > 0 ? j : null;
  } catch { return null; }
}

function clearPid(dir) { try { unlinkSync(pidPath(dir)); } catch { /* ignore */ } }

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === "EPERM"; }
}

async function probeState(origin, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(origin + "/api/state", { signal: ac.signal });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.ok ? body : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

/** DSH 随包安装的 Node 运行时——宿主 execPath 不可用时的兜底。 */
function bundledNode() {
  const candidates = [
    join(homedir(), ".dsh", "dsh-runtimes", "dsh-primary-runtime", "dependencies", "node", "bin", "node.exe"),
    join(homedir(), ".dsh", "dsh-runtimes", "dsh-primary-runtime", "dependencies", "node", "node.exe"),
  ];
  for (const p of candidates) if (existsSync(p)) return p;
  return null;
}

function spawnNode(dockDir, port, entry, dir, execPath, extraEnv) {
  const env = { ...process.env, MCP_DOCK_HOME: dir, ...(extraEnv || {}) };
  // The host is Electron and its PATH often has no node bin, so the UI service
  // could not see npx/uvx and reported every npx server as "MISSING".
  // Prepend the bundled node bin dir (which also ships npx.cmd) when we have it.
  const nodeExe = bundledNode();
  if (nodeExe) {
    const nodeDir = dirname(nodeExe);
    const sep = process.platform === "win32" ? ";" : ":";
    const current = env.PATH || env.Path || "";
    env.PATH = nodeDir + sep + current;
    env.Path = env.PATH;
  }
  const out = openSync(logPath(dir), "a");
  let child;
  try {
    child = spawn(execPath, [entry, "ui", String(port)], {
      cwd: dockDir,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", out, out],
      env,
    });
  } finally {
    try { closeSync(out); } catch { /* ignore */ }
  }
  child.on("error", (e) => log(dir, "spawn error: " + (e && e.message || e)));
  child.unref();
  return child;
}

function stopOwned(dir, child) {
  if (!child || !Number.isInteger(child.pid)) return;
  try { process.kill(child.pid, "SIGTERM"); } catch { /* 已退出 */ }
  log(dir, "stopped ui service pid=" + child.pid + " (host exiting)");
  clearPid(dir);
}

function hookExit(dir) {
  if (state.exitHooked) return;
  state.exitHooked = true;
  process.once("exit", () => {
    if (state.mode === "owned" && state.child) stopOwned(dir, state.child);
  });
}

async function ensureService(cfg) {
  const dir = resolveDockDir(cfg);
  // 自包含：包内运行时先落到 dockDir，别人的机器上装完即用。
  const boot = bootstrap(dir);
  if (boot.length) log(dir, "bootstrap: " + boot.join("; "));
  const entry = join(dir, "dock.mjs");
  const origin = "http://127.0.0.1:" + cfg.port;

  if (!existsSync(entry)) {
    log(dir, "skip: " + entry + " not found");
    return { ok: false, reason: "dock.mjs missing" };
  }

  const existing = await probeState(origin, cfg.probeTimeoutMs);
  if (existing) {
    // 已在跑：记录一次就够，避免每次 HMR 刷屏。
    if (state.mode !== "adopted") log(dir, "adopt running service at " + origin + " (" + (existing.servers || []).length + " servers)");
    state.mode = "adopted";
    return { ok: true, mode: "adopted", origin };
  }

  const stale = readPid(dir);
  if (stale && alive(stale.pid)) {
    log(dir, "pid " + stale.pid + " alive but /api/state unresponsive; killing before restart");
    try { process.kill(stale.pid, "SIGTERM"); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  clearPid(dir);

  // 两个候选运行时：先宿主自己的 execPath（Electron 下靠 ELECTRON_RUN_AS_NODE 退化成 Node），
  // 再 DSH 随包安装的 node.exe。任一成功即停——宿主环境的 execPath 形态不能靠猜。
  const candidates = [];
  const hostEnv = (process.versions && process.versions.electron) ? { ELECTRON_RUN_AS_NODE: "1" } : {};
  candidates.push({ label: "host runtime", exec: process.execPath, env: hostEnv });
  const bundled = bundledNode();
  if (bundled && bundled !== process.execPath) candidates.push({ label: "bundled node", exec: bundled, env: {} });

  let lastReason = "not attempted";
  for (const cand of candidates) {
    log(dir, "spawning ui service via " + cand.label + ": " + cand.exec + " " + entry + " ui " + cfg.port);
    const child = spawnNode(dir, cfg.port, entry, dir, cand.exec, cand.env);
    state.child = child;
    state.mode = "owned";
    hookExit(dir);

    const deadline = Date.now() + cfg.readyTimeoutMs;
    let ready = null;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300));
      const up = await probeState(origin, cfg.probeTimeoutMs);
      if (up) { ready = up; break; }
      if (child.exitCode !== null) {
        lastReason = cand.label + " exited code " + child.exitCode;
        log(dir, lastReason);
        break;
      }
    }
    if (ready) {
      // ui.pid 由 dock.mjs 在 listen 成功后自己写：谁监听谁落盘，宿主侧只读不写。
      log(dir, "ready via " + cand.label + " pid=" + child.pid + " origin=" + origin);
      return { ok: true, mode: "spawned", origin, pid: child.pid, via: cand.label };
    }
    if (child.exitCode === null) {
      lastReason = cand.label + " not ready within " + cfg.readyTimeoutMs + "ms";
      log(dir, lastReason + "; killing before fallback");
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
    }
  }

  state.mode = "failed";
  clearPid(dir);
  log(dir, "all runtimes failed: " + lastReason);
  return { ok: false, reason: lastReason };
}

/**
 * @param ctx Cordis 插件上下文（可能带 effect）
 * @param config 来自 profile patch 的插件配置
 */
export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...(config && typeof config === "object" ? config : {}) };
  if (cfg.autoStart === false) return;

  const start = () => {
    if (state.starting) return state.starting;
    state.starting = ensureService(cfg).catch((e) => {
      const dir = resolveDockDir(cfg);
      log(dir, "ensureService failed: " + (e && e.stack || e));
      return { ok: false, reason: String(e && e.message || e) };
    });
    return state.starting;
  };

  const dispose = () => {
    // 服务是 detached 的，宿主正常退出时主动收掉，避免每次开 DSH 之前残留一个孤儿；
    // 崩溃退出时进程会留下，下次 apply 探测到直接复用，不会重复拉起。
    state.starting = null;
  };

  if (ctx && typeof ctx.effect === "function") {
    try {
      ctx.effect(() => {
        start();
        return dispose;
      }, "mcp-dock: ui service");
      return;
    } catch (e) {
      log(resolveDockDir(cfg), "ctx.effect failed, falling back: " + (e && e.message || e));
    }
  }
  start();
  dispose();
}
