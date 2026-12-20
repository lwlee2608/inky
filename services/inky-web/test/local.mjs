import { spawn } from "node:child_process";
import { once } from "node:events";

const [port, backendPort, provider] = process.argv.slice(2);
const origin = `http://localhost:${port}`;
const dev = spawn(process.execPath, ["dev.mjs"], {
  env: { ...process.env, PORT: port, BACKEND_PORT: backendPort },
  timeout: process.argv[1].endsWith("/remote.mjs") ? 220000 : process.env.INKY_TEST_HOME ? 105000 : 60000,
  killSignal: "SIGKILL",
});
let logs = "";
const ready = new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error("Web startup timed out")), 20000);
  dev.stdout.on("data", (chunk) => {
    logs += chunk;
    if (logs.includes(`Ready on ${origin}`)) {
      clearTimeout(timeout);
      resolve();
    }
  });
  dev.stderr.on("data", (chunk) => { logs += chunk; });
  dev.on("exit", () => {
    clearTimeout(timeout);
    reject(new Error("Web server stopped"));
  });
});

async function stop() {
  if (dev.exitCode === null && dev.signalCode === null) {
    dev.kill("SIGKILL");
    await once(dev, "exit");
  }
}

export { origin, provider, ready, logs, stop };
