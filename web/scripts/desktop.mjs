import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const windows = process.platform === "win32";
const suffix = windows ? ".exe" : "";
const command = process.argv[2];

function run(executable, args) {
  return execFileSync(executable, args, { cwd: root, encoding: "utf8", windowsHide: true });
}

function running(executable, args = "") {
  if (windows) {
    const name = path.basename(executable);
    const result = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `Get-CimInstance Win32_Process -Filter "Name = '${name}'" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`]);
    const processes = result.trim() ? [JSON.parse(result)].flat() : [];
    return processes.filter((process) => {
      return process.ExecutablePath?.toLowerCase() === executable.toLowerCase() &&
        (!args || process.CommandLine?.trimEnd().endsWith(` ${args}`));
    }).map((process) => process.ProcessId);
  }

  const expected = args ? `${executable} ${args}` : executable;
  return run("ps", ["-axww", "-o", "pid=", "-o", "command="]).split("\n").flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(.+)$/);
    return match?.[2] === expected ? [Number(match[1])] : [];
  });
}

async function start(desktop, server) {
  if (running(desktop).length) {
    console.log("Boggled Set Studio is already running.");
    return;
  }
  if (![desktop, server, path.join(root, "web", "dist", "index.html")].every(existsSync)) {
    throw new Error("Run just build before just start.");
  }

  const log = path.join(path.dirname(desktop), "boggled-desktop.log");
  const output = openSync(log, "w");
  let child;
  try {
    child = spawn(desktop, [], { cwd: root, detached: true, stdio: ["ignore", output, output] });
  } finally {
    closeSync(output);
  }
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  await delay(750);
  if (child.exitCode !== null || child.signalCode !== null) {
    throw new Error(`Boggled Set Studio exited during launch. See ${log}`);
  }
  child.unref();
  console.log(`Started Boggled Set Studio (PID ${child.pid}).`);
}

async function stop(executable, args) {
  let pids = running(executable, args);
  if (!pids.length) return false;
  for (const pid of pids) {
    try {
      if (windows) {
        run("taskkill.exe", ["/PID", String(pid), "/T", "/F"]);
      } else {
        process.kill(pid, "SIGTERM");
      }
    } catch (error) {
      if (running(executable, args).includes(pid)) throw error;
    }
  }
  for (let attempt = 0; attempt < 20 && pids.length; attempt += 1) {
    await delay(100);
    pids = running(executable, args);
  }
  if (pids.length) throw new Error(`Could not stop ${path.basename(executable)} (PID ${pids.join(", ")}).`);
  return true;
}

try {
  const metadata = JSON.parse(run("cargo", ["metadata", "--no-deps", "--format-version", "1"]));
  const debug = path.join(metadata.target_directory, "debug");
  const desktop = path.join(debug, `boggled-desktop${suffix}`);
  const server = path.join(debug, `boggled${suffix}`);
  if (command === "start") {
    await start(desktop, server);
  } else if (command === "stop") {
    const closedDesktop = await stop(desktop);
    const closedServer = await stop(server, "serve");
    console.log(closedDesktop || closedServer ? "Stopped Boggled Set Studio." : "Boggled Set Studio is already stopped.");
  } else {
    throw new Error("Use just start or just stop.");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
