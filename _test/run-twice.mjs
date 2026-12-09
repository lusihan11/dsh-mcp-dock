import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function runOnce(home) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(here, "runner.mjs")], {
      env: { ...process.env, USERPROFILE: home, HOME: home, TEST_PORT: "7799" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("exit", (code) => resolve({ code, out }));
  });
}

const home = mkdtempSync(join(tmpdir(), "dock-twice-"));
const a = await runOnce(home);
const b = await runOnce(home);
const dock = join(home, ".dsh", "mcp-dock");
const files = readdirSync(dock);
const bak = files.filter((f) => f.includes(".bak-"));
console.log("first_code=" + a.code);
console.log("second_code=" + b.code);
console.log("second_adopted=" + /adopt running service/.test(b.out));
console.log("bak_files=" + JSON.stringify(bak));
console.log("second_out=" + b.out.trim().replace(/\n/g, " | ").slice(0, 400));
const ok = a.code === 0 && b.code === 0 && bak.length === 0;
console.log("RESULT=" + (ok ? "PASS" : "FAIL"));
process.exit(ok ? 0 : 1);
