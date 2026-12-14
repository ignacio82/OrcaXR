#!/usr/bin/env node
/**
 * OrcaXR Android MCP Bridge (stdio <-> Android Streamable HTTP POST /mcp)
 *
 * Connects AI desktop agents (Antigravity, Claude Desktop, Codex CLI, Cursor)
 * to the OrcaXR Android MCP server over USB/Wi-Fi ADB or local network.
 *
 * Usage with Antigravity / Claude Desktop:
 * {
 *   "mcpServers": {
 *     "orcaxr-android": {
 *       "command": "node",
 *       "args": ["/path/to/OrcaXR/tools/mcp/adb-mcp-bridge.mjs"],
 *       "env": {
 *         "ORCAXR_BEARER_TOKEN": "<token-from-orcaxr-mcp-settings>"
 *       }
 *     }
 *   }
 * }
 *
 * Optional environment variables:
 * - ORCAXR_MCP_PORT: Device MCP server port (default: 8765)
 * - ORCAXR_LOCAL_PORT: Explicit local loopback port for ADB forward (default: auto-selected free port)
 * - ORCAXR_DEVICE_SERIAL: Specific ADB device serial (USB or IP:port)
 * - ORCAXR_BEARER_TOKEN: Explicit Bearer token (falls back to ADB run-as auto-discovery on debug builds)
 * - ORCAXR_HOST: Explicit device LAN IP (skips ADB forwarding; requires "Allow LAN connections" in OrcaXR)
 */

import { execFileSync } from "node:child_process";
import readline from "node:readline";

const REMOTE_PORT = parseInt(process.env.ORCAXR_MCP_PORT || "8765", 10);
const EXPLICIT_LOCAL_PORT = process.env.ORCAXR_LOCAL_PORT ? parseInt(process.env.ORCAXR_LOCAL_PORT, 10) : 0;
const EXPLICIT_HOST = (process.env.ORCAXR_HOST || "").trim();
let SERIAL = (process.env.ORCAXR_DEVICE_SERIAL || "").trim();
let TOKEN = (process.env.ORCAXR_BEARER_TOKEN || "").trim();

let targetHost = "127.0.0.1";
let targetPort = REMOTE_PORT;
let createdForwardPort = null;

function log(msg) {
  // Stdout is reserved strictly for JSON-RPC 2.0 messages; all logging goes to stderr.
  process.stderr.write(`[orcaxr-mcp-bridge] ${msg}\n`);
}

function adbExec(args) {
  const fullArgs = SERIAL ? ["-s", SERIAL, ...args] : args;
  return execFileSync("adb", fullArgs, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function findDevice() {
  try {
    const devicesOutput = execFileSync("adb", ["devices"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const lines = devicesOutput
      .split("\n")
      .slice(1)
      .map((l) => l.trim())
      .filter((l) => l.includes("\tdevice"));
    if (lines.length === 0) {
      log("Warning: No authorized ADB devices found. Ensure device is connected and ADB debugging is enabled.");
      return false;
    }
    if (!SERIAL) {
      SERIAL = lines[0].split("\t")[0].trim();
    }
    log(`Found ADB device(s): ${lines.map((l) => l.split("\t")[0]).join(", ")} (using ${SERIAL})`);
    return true;
  } catch (err) {
    log(`Warning: Failed to list ADB devices: ${err.message}`);
    return false;
  }
}

function findExistingForward() {
  try {
    const out = execFileSync("adb", ["forward", "--list"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (!out) return null;
    for (const line of out.split("\n")) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 3) continue;
      const [serial, localSpec, remoteSpec] = parts;
      if (SERIAL && serial !== SERIAL) continue;
      if (remoteSpec !== `tcp:${REMOTE_PORT}`) continue;
      const match = localSpec.match(/^tcp:(\d+)$/);
      if (match) {
        return parseInt(match[1], 10);
      }
    }
  } catch (_ignore) {}
  return null;
}

function setupConnection() {
  if (EXPLICIT_HOST && EXPLICIT_HOST !== "127.0.0.1" && EXPLICIT_HOST !== "localhost") {
    targetHost = EXPLICIT_HOST;
    targetPort = REMOTE_PORT;
    log(`Using explicit host ${targetHost}:${targetPort}`);
    return;
  }

  const hasDevice = findDevice();
  if (!hasDevice) {
    targetHost = "127.0.0.1";
    targetPort = EXPLICIT_LOCAL_PORT || REMOTE_PORT;
    log(`No ADB device detected; falling back to ${targetHost}:${targetPort}`);
    return;
  }

  // Reuse an existing ADB forward to tcp:<REMOTE_PORT> unless a specific local port was requested.
  if (!EXPLICIT_LOCAL_PORT) {
    const existingPort = findExistingForward();
    if (existingPort) {
      targetHost = "127.0.0.1";
      targetPort = existingPort;
      log(`Reusing existing ADB forward 127.0.0.1:${targetPort} -> ${SERIAL} tcp:${REMOTE_PORT}`);
      return;
    }
  }

  // Forward via ADB (works for both USB ADB and Wi-Fi ADB even when OrcaXR binds loopback-only).
  try {
    const requested = EXPLICIT_LOCAL_PORT > 0 ? EXPLICIT_LOCAL_PORT : 0;
    const result = adbExec(["forward", `tcp:${requested}`, `tcp:${REMOTE_PORT}`]);
    const assignedPort = requested > 0 ? requested : parseInt(result, 10);
    if (Number.isInteger(assignedPort) && assignedPort > 0) {
      targetHost = "127.0.0.1";
      targetPort = assignedPort;
      if (requested === 0) {
        createdForwardPort = assignedPort;
      }
      log(`Forwarded 127.0.0.1:${targetPort} -> ${SERIAL} tcp:${REMOTE_PORT}`);
      return;
    }
  } catch (err) {
    log(`ADB forward failed: ${err.message}`);
  }

  // Fallback for Wi-Fi ADB when LAN connections are enabled in OrcaXR
  if (SERIAL && SERIAL.includes(":")) {
    const candidate = SERIAL.split(":")[0].trim();
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(candidate)) {
      targetHost = candidate;
      targetPort = REMOTE_PORT;
      log(`Falling back to direct Wi-Fi device IP ${targetHost}:${targetPort}`);
      return;
    }
  }

  targetHost = "127.0.0.1";
  targetPort = EXPLICIT_LOCAL_PORT || REMOTE_PORT;
}

function discoverBearerToken() {
  if (TOKEN) return TOKEN;
  try {
    const xml = adbExec([
      "shell",
      "run-as",
      "dev.orcaxr.nativeapp",
      "cat",
      "/data/data/dev.orcaxr.nativeapp/shared_prefs/orcaxr_mcp_prefs.xml",
    ]);
    const match = xml.match(/<string name="bearer_token">([a-f0-9]{64})<\/string>/);
    if (match && match[1]) {
      TOKEN = match[1];
      log("Auto-discovered Bearer token from device debug preferences.");
      return TOKEN;
    }
  } catch (err) {
    log(`Could not auto-read token via ADB run-as: ${err.message}`);
    log("Set ORCAXR_BEARER_TOKEN with the token from OrcaXR MCP Server settings.");
  }
  return "";
}

function cleanupForward() {
  if (!createdForwardPort) return;
  const portToRemove = createdForwardPort;
  createdForwardPort = null;
  try {
    adbExec(["forward", "--remove", `tcp:${portToRemove}`]);
  } catch (_ignore) {}
}

function parseJsonId(rawLine) {
  try {
    const parsed = JSON.parse(rawLine);
    return parsed && Object.prototype.hasOwnProperty.call(parsed, "id") ? parsed.id : undefined;
  } catch {
    return undefined;
  }
}

async function sendRpc(line, attempt = 0) {
  const endpoint = `http://${targetHost}:${targetPort}/mcp`;
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (TOKEN) {
    headers.Authorization = `Bearer ${TOKEN}`;
  }

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: line,
    });

    if (res.status === 204 || res.status === 202) {
      return;
    }

    const text = await res.text();
    if (!res.ok) {
      const id = parseJsonId(line);
      if (id !== undefined) {
        const errResp = {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32000,
            message: `OrcaXR Android MCP HTTP ${res.status}: ${text.trim() || res.statusText}`,
          },
        };
        process.stdout.write(JSON.stringify(errResp) + "\n");
      } else {
        log(`HTTP ${res.status} on notification: ${text.trim()}`);
      }
      return;
    }

    const trimmed = text.trim();
    if (trimmed) {
      process.stdout.write(trimmed + "\n");
    }
  } catch (err) {
    if (attempt === 0) {
      log(`Request to ${endpoint} failed (${err.message}); refreshing ADB connection and retrying...`);
      setupConnection();
      discoverBearerToken();
      return sendRpc(line, 1);
    }
    const id = parseJsonId(line);
    if (id !== undefined) {
      const errResp = {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32001,
          message: `Cannot reach OrcaXR Android MCP server at ${endpoint}: ${err.message}`,
        },
      };
      process.stdout.write(JSON.stringify(errResp) + "\n");
    } else {
      log(`Transport error on notification: ${err.message}`);
    }
  }
}

setupConnection();
discoverBearerToken();
log(`Ready (Streamable HTTP bridge -> http://${targetHost}:${targetPort}/mcp)`);

let chain = Promise.resolve();
let stdinClosed = false;

const rl = readline.createInterface({
  input: process.stdin,
  terminal: false,
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  chain = chain.then(() => sendRpc(trimmed));
});

rl.on("close", () => {
  stdinClosed = true;
  chain.finally(() => {
    cleanupForward();
    process.exit(0);
  });
});

process.on("SIGINT", () => {
  cleanupForward();
  process.exit(0);
});

process.on("SIGTERM", () => {
  cleanupForward();
  process.exit(0);
});

process.on("exit", () => {
  if (stdinClosed) cleanupForward();
});
