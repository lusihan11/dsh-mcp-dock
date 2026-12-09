import { apply } from "../lib/index.js";
import { homedir } from "node:os";

const port = Number(process.env.TEST_PORT || 7799);
const t0 = Date.now();
console.log("HOMEDIR=" + homedir());
apply({ effect: (fn) => { fn(); } }, { port, readyTimeoutMs: 25000, autoStart: true });

let tries = 0;
const timer = setInterval(async () => {
  tries++;
  try {
    const r = await fetch("http://127.0.0.1:" + port + "/api/state");
    const j = await r.json();
    console.log("READY_MS=" + (Date.now() - t0) + " OK=" + j.ok + " SERVERS=" + (Array.isArray(j.servers) ? j.servers.length : -1));
    clearInterval(timer);
    process.exit(0);
  } catch (e) {
    if (tries > 60) {
      console.log("FAIL tries=" + tries + " err=" + (e && e.message || e));
      clearInterval(timer);
      process.exit(1);
    }
  }
}, 250);
