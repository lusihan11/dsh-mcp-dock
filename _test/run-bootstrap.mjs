import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const home = mkdtempSync(join(tmpdir(), "dock-home-"));
console.log("TMP_HOME=" + home);

const child = spawn(process.execPath, [join(here, "runner.mjs")], {
  env: { ...process.env, USERPROFILE: home, HOME: home, TEST_PORT: "7799" },
  stdio: ["ignore", "pipe", "pipe"],
});

let out = "", err = "";
child.stdout.on("data", (d) => { out += d; process.stdout.write(d); });
child.stderr.on("data", (d) => { err += d; process.stderr.write(d); });

child.on("exit", (code) => {
  const dock = join(home, ".dsh", "mcp-dock");
  const files = existsSync(dock) ? readdirSync(dock).sort() : [];
  console.log("--- VERIFY ---");
  console.log("code=" + code);
  console.log("dockDir=" + dock);
  console.log("files=" + JSON.stringify(files));
  for (const f of ["dock.mjs", "ui.html", "manifest.json", ".dock-version"]) {
    console.log("has_" + f + "=" + existsSync(join(dock, f)));
  }
  let vv = "";
  try { vv = readFileSync(join(dock, ".dock-version"), "utf8").trim(); } catch {}
  console.log("version_file=" + vv);
  if (err.trim()) console.log("stderr_tail=" + err.trim().split("\n").slice(-3).join(" | "));
  const ok = code === 0 && existsSync(join(dock, "dock.mjs")) && existsSync(join(dock, "ui.html")) && existsSync(join(dock, "manifest.json"));
  console.log("RESULT=" + (ok ? "PASS" : "FAIL"));
  process.exit(ok ? 0 : 1);
});
