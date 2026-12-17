/**
 * P0 spike for the project-aware workspace plan (items 4 + 5): the
 * agent-browser stream relay.
 *
 * Proves, against the real installed agent-browser CLI + Chrome:
 * - the backend can read the session's stream port from `stream status --json`;
 * - a `Bun.serve` WebSocket endpoint upgrades only behind a capability token
 *   and an Origin allowlist, connects upstream with a server-side WebSocket
 *   client (no Origin header), relays frames/status/url downstream and
 *   forwards the client's acks upstream;
 * - under `?pacing=ack&maxFps=10` no newer frame arrives while an ack is
 *   outstanding, and one does after the ack - so the ack round trip is real;
 * - a relayed mouse move reaches the real page;
 * - the upstream loopback port never appears in any downstream message.
 *
 * Skips itself when agent-browser or its Chrome is unavailable, so CI without
 * a browser stays green. Not proven here: the packaged Tauri webview origin
 * (no packaged build in this spike) and tab-ref reconciliation across a daemon
 * restart (out of scope for this bounded spike).
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const AGENT_BROWSER_BIN = "agent-browser";
const SPIKE_NAMESPACE = "tbai-p0-ws-spike";
/** web/vite.config.ts pins the plain-browser dev server to 5173. */
const WEB_DEV_ORIGIN = "http://localhost:5173";
const FOREIGN_ORIGIN = "http://evil.example";
const COMMAND_TIMEOUT_MS = 60_000;
const MESSAGE_TIMEOUT_MS = 20_000;
/** How long we wait to prove that NO frame arrives while an ack is outstanding. */
const PACING_HOLD_MS = 1_500;
const INPUT_MARKER_TIMEOUT_MS = 10_000;
const MOUSE_X = 80;
const MOUSE_Y = 60;
/** A per-run token; the renderer would hold a short-lived one in production. */
const CAPABILITY_TOKEN = `p0-capability-${crypto.randomUUID()}`;
const SESSION_NAME = `p0relay_${process.pid}_${Date.now().toString(36)}`;
/** Tests may not write outside the repo casually; the runner may point this at an approved temp dir. */
const TMP_ROOT = process.env.TBAI_P0_SPIKE_TMP ?? os.tmpdir();

const TEST_PAGE = `<!doctype html>
<html>
  <body style="margin:0;background:#1f2937;color:#e5e7eb;font:16px sans-serif">
    <h1 id="heading">p0 relay page</h1>
    <div id="marker">none</div>
    <script>
      addEventListener("mousemove", (event) => {
        document.getElementById("marker").textContent =
          Math.round(event.clientX) + "," + Math.round(event.clientY);
      });
    </script>
  </body>
</html>`;

type CliResult = { exitCode: number | null; stdout: string; stderr: string };

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env.AGENT_BROWSER_NAMESPACE = SPIKE_NAMESPACE;
  // Keep the CLI from doing a Chrome-CVE web check inside a test.
  env.AGENT_BROWSER_NO_VERSION_CHECK = "1";
  return env;
}

function streamText(
  stream: ReadableStream<Uint8Array<ArrayBufferLike>> | number | undefined,
): Promise<string> {
  return typeof stream === "number" || stream === undefined
    ? Promise.resolve("")
    : new Response(stream).text();
}

/** Runs one bounded agent-browser CLI command in the throwaway namespace. */
async function runAgentBrowser(args: string[], timeoutMs = COMMAND_TIMEOUT_MS): Promise<CliResult> {
  const process = Bun.spawn([AGENT_BROWSER_BIN, ...args], {
    env: childEnv(),
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => process.kill("SIGKILL"), timeoutMs);
  const [stdout, stderr, exitCode] = await Promise.all([
    streamText(process.stdout),
    streamText(process.stderr),
    process.exited,
  ]);
  clearTimeout(timer);
  return { exitCode, stdout, stderr };
}

type StreamStatus = {
  enabled?: boolean;
  port?: number;
  connected?: boolean;
  screencasting?: boolean;
};

async function readStreamStatus(): Promise<StreamStatus> {
  const result = await runAgentBrowser(["--session", SESSION_NAME, "stream", "status", "--json"]);
  const parsed = JSON.parse(result.stdout) as {
    success?: boolean;
    data?: StreamStatus;
    error?: unknown;
  };
  if (!parsed.success) {
    throw new Error(`stream status failed: ${result.stdout}${result.stderr}`);
  }
  return parsed.data ?? {};
}

/** Resolves the stream port, exercising the `stream enable` fallback when 0.45.1 did not auto-start it. */
async function resolveStreamPort(): Promise<number> {
  let status = await readStreamStatus();
  if (!status.enabled || !status.port) {
    const enable = await runAgentBrowser(["--session", SESSION_NAME, "stream", "enable"]);
    if (enable.exitCode !== 0) {
      throw new Error(
        `stream enable failed (${enable.exitCode}): ${enable.stderr || enable.stdout}`,
      );
    }
    status = await readStreamStatus();
  }
  if (!status.port) throw new Error("agent-browser reported no stream port");
  return status.port;
}

/** Availability preflight: skip (not fail) where the binary or its Chrome is missing. */
async function detectChrome(): Promise<boolean> {
  const result = await runAgentBrowser(["doctor", "--json"]);
  if (result.exitCode !== 0) return false;
  const report = JSON.parse(result.stdout) as { checks?: Array<{ id?: string; status?: string }> };
  return (report.checks ?? []).some(
    (check) => check.id === "chrome.installed" && check.status === "pass",
  );
}

const agentBrowserOnPath = Bun.which(AGENT_BROWSER_BIN) !== null;
const chromeInstalled = agentBrowserOnPath ? await detectChrome() : false;
const spikeAvailable = agentBrowserOnPath && chromeInstalled;

type StreamMessage = { type: string; [key: string]: unknown };

/** Collects downstream messages and offers bounded waits over them. */
class DownstreamLog {
  readonly messages: StreamMessage[] = [];

  push(raw: string): void {
    this.messages.push(JSON.parse(raw) as StreamMessage);
  }

  frames(): StreamMessage[] {
    return this.messages.filter((message) => message.type === "frame");
  }

  async waitFor(
    predicate: (message: StreamMessage) => boolean,
    timeoutMs: number,
  ): Promise<StreamMessage> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const match = this.messages.find(predicate);
      if (match) return match;
      if (Date.now() >= deadline) {
        const seen = this.messages.map((message) => message.type).join(", ") || "none";
        throw new Error(
          `timed out after ${timeoutMs}ms waiting for a stream message; saw: ${seen}`,
        );
      }
      await Bun.sleep(25);
    }
  }
}

async function connectDownstream(url: string): Promise<{ socket: WebSocket; log: DownstreamLog }> {
  const log = new DownstreamLog();
  const socket = new WebSocket(url);
  socket.onmessage = (event) => {
    if (typeof event.data === "string") log.push(event.data);
  };
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("timed out opening the downstream WebSocket")),
      MESSAGE_TIMEOUT_MS,
    );
    socket.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.onclose = () => {
      clearTimeout(timer);
      reject(new Error("downstream WebSocket closed before it opened"));
    };
    socket.onerror = () => {
      // An HTTP error response surfaces as error followed by close; the
      // promise settles through close (or the timeout).
    };
  });
  return { socket, log };
}

/**
 * Sends a raw WebSocket upgrade request and resolves its HTTP status line.
 * No WS framing is needed: the relay's answer to an upgrade attempt is the
 * assertion (401/403 for a rejected caller, 101 for an allowed one).
 */
function rawUpgradeStatus(port: number, pathName: string, origin?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      const lines = [
        `GET ${pathName} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      ];
      if (origin !== undefined) lines.push(`Origin: ${origin}`);
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("timed out waiting for the upgrade response"));
    }, 5_000);
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const statusLine = buffer.split("\r\n")[0] ?? "";
      if (statusLine.startsWith("HTTP/1.1")) {
        clearTimeout(timer);
        socket.destroy();
        resolve(statusLine);
      }
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

type RelaySocketData = { role: "downstream" };
type RelayPair = { upstream: WebSocket; pending: string[] };

const relayPairs = new Map<Bun.ServerWebSocket<RelaySocketData>, RelayPair>();

/**
 * The TBAi-owned relay: one downstream WebSocket endpoint in front of the
 * upstream agent-browser stream. It holds no browser state of its own.
 */
function startRelay(upstreamPort: number): Bun.Server<RelaySocketData> {
  return Bun.serve<RelaySocketData>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/page") {
        return new Response(TEST_PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      if (url.pathname !== "/ws") {
        return new Response("not found", { status: 404 });
      }
      if (url.searchParams.get("token") !== CAPABILITY_TOKEN) {
        return new Response("invalid capability token", { status: 401 });
      }
      const origin = request.headers.get("origin");
      // Browser callers must come from an allowed frontend origin. A
      // server-side client sends no Origin; the token is its auth. The
      // packaged Tauri origin is not observed yet (recorded as unproven).
      if (origin !== null && origin !== WEB_DEV_ORIGIN) {
        return new Response("origin not allowed", { status: 403 });
      }
      const upgraded = server.upgrade(request, { data: { role: "downstream" } });
      return upgraded ? undefined : new Response("upgrade failed", { status: 400 });
    },
    websocket: {
      open(downstream) {
        // Server-side client: no Origin header, so the upstream accepts it.
        const upstream = new WebSocket(`ws://127.0.0.1:${upstreamPort}/?pacing=ack&maxFps=10`);
        const pair: RelayPair = { upstream, pending: [] };
        relayPairs.set(downstream, pair);
        upstream.onopen = () => {
          for (const message of pair.pending) upstream.send(message);
          pair.pending.length = 0;
        };
        upstream.onmessage = (event) => {
          downstream.send(typeof event.data === "string" ? event.data : String(event.data));
        };
        upstream.onclose = () => {
          relayPairs.delete(downstream);
          if (downstream.readyState === WebSocket.OPEN) downstream.close();
        };
        upstream.onerror = () => {
          // onclose follows; the downstream client sees its socket close.
        };
      },
      message(downstream, message) {
        const pair = relayPairs.get(downstream);
        if (!pair) return;
        const payload = typeof message === "string" ? message : message.toString("utf8");
        if (pair.upstream.readyState === WebSocket.OPEN) pair.upstream.send(payload);
        else pair.pending.push(payload);
      },
      close(downstream) {
        const pair = relayPairs.get(downstream);
        relayPairs.delete(downstream);
        pair?.upstream.close();
      },
    },
  });
}

describe.skipIf(!spikeAvailable)("P0 browser relay spike (real agent-browser + Chrome)", () => {
  let relay: Bun.Server<RelaySocketData> | null = null;
  let relayPort = 0;
  let upstreamPort = 0;
  let profileDir = "";

  function relayWsUrl(pathname: string): string {
    if (relay === null || relay.port === undefined) throw new Error("relay server is not running");
    return `ws://127.0.0.1:${relay.port}${pathname}`;
  }

  function relayHttpUrl(pathname: string): string {
    if (relay === null || relay.port === undefined) throw new Error("relay server is not running");
    return `http://127.0.0.1:${relay.port}${pathname}`;
  }

  async function waitForMarker(expected: string): Promise<string> {
    const deadline = Date.now() + INPUT_MARKER_TIMEOUT_MS;
    let last = "";
    while (Date.now() < deadline) {
      const result = await runAgentBrowser(["--session", SESSION_NAME, "get", "text", "#marker"]);
      last = result.stdout.trim();
      if (last.includes(expected)) return last;
      await Bun.sleep(150);
    }
    return last;
  }

  beforeAll(async () => {
    profileDir = mkdtempSync(path.join(TMP_ROOT, "tbai-p0-ws-profile-"));
    const launch = await runAgentBrowser([
      "--session",
      SESSION_NAME,
      "--profile",
      profileDir,
      "open",
      "about:blank",
    ]);
    if (launch.exitCode !== 0) {
      throw new Error(
        `agent-browser open failed (${launch.exitCode}): ${launch.stderr || launch.stdout}`,
      );
    }
    upstreamPort = await resolveStreamPort();
    relay = startRelay(upstreamPort);
    relayPort = relay.port ?? 0;
    if (!relayPort) throw new Error("relay server has no port");
  }, 180_000);

  afterAll(async () => {
    for (const pair of relayPairs.values()) pair.upstream.close();
    relayPairs.clear();
    relay?.stop(true);
    relay = null;
    // Teardown only: the daemon would also idle out on its own, and a close
    // failure must not mask the test's real result.
    await runAgentBrowser(["--session", SESSION_NAME, "close"]);
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      // Chrome can hold files briefly after close on Windows; a leftover temp
      // profile is harmless and unique per run.
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY") throw error;
    }
  }, 180_000);

  it("relays frames, status and url; forwards acks; keeps the upstream port private", async () => {
    const clientUrl = relayWsUrl(`/ws?token=${CAPABILITY_TOKEN}`);
    expect(new URL(clientUrl).port).toBe(String(relayPort));
    expect(new URL(clientUrl).port).not.toBe(String(upstreamPort));

    const { socket, log } = await connectDownstream(clientUrl);
    try {
      const status = await log.waitFor((message) => message.type === "status", MESSAGE_TIMEOUT_MS);
      expect(status.connected).toBe(true);

      const tabs = await log.waitFor((message) => message.type === "tabs", MESSAGE_TIMEOUT_MS);
      const tabList = tabs.tabs as Array<{ tabId?: string; targetId?: string }> | undefined;
      expect(tabList?.length).toBeGreaterThan(0);
      expect(tabList?.[0]?.tabId).toMatch(/^t\d+$/);
      expect(typeof tabList?.[0]?.targetId).toBe("string");

      const firstFrame = await log.waitFor(
        (message) => message.type === "frame",
        MESSAGE_TIMEOUT_MS,
      );
      const firstSeq = firstFrame.seq as number;
      expect(firstSeq).toBeGreaterThan(0);
      const firstMeta = firstFrame.metadata as { deviceWidth?: number; deviceHeight?: number };
      expect(firstMeta.deviceWidth).toBeGreaterThan(0);
      expect(firstMeta.deviceHeight).toBeGreaterThan(0);
      expect(typeof firstFrame.data).toBe("string");
      expect((firstFrame.data as string).startsWith("/9j/")).toBe(true);

      // Navigate WITHOUT acking: ack pacing must hold the newer frame.
      const pageUrl = relayHttpUrl("/page?n=1");
      const navigation = await runAgentBrowser(["--session", SESSION_NAME, "open", pageUrl]);
      expect(navigation.exitCode).toBe(0);

      // The url message rides the separate ordered channel, so it arrives
      // even while the frame channel is held by the outstanding ack.
      const urlMessage = await log.waitFor(
        (message) => message.type === "url" && String(message.url).startsWith(pageUrl),
        MESSAGE_TIMEOUT_MS,
      );
      expect(String(urlMessage.url)).toStartWith(pageUrl);

      await Bun.sleep(PACING_HOLD_MS);
      expect(log.frames().length).toBe(1);

      // Ack: the frame that was replaced while unacked now arrives.
      socket.send(JSON.stringify({ type: "ack", seq: firstSeq }));
      const secondFrame = await log.waitFor(
        (message) => message.type === "frame" && (message.seq as number) > firstSeq,
        MESSAGE_TIMEOUT_MS,
      );
      expect(secondFrame.seq as number).toBeGreaterThan(firstSeq);
      socket.send(JSON.stringify({ type: "ack", seq: secondFrame.seq }));

      // Mouse input through the relay reaches the real page.
      socket.send(
        JSON.stringify({ type: "input_mouse", eventType: "mouseMoved", x: MOUSE_X, y: MOUSE_Y }),
      );
      const marker = await waitForMarker(`${MOUSE_X},${MOUSE_Y}`);
      expect(marker).toContain(`${MOUSE_X},${MOUSE_Y}`);

      // seq is monotonic across everything received.
      const seqs = log.frames().map((message) => message.seq as number);
      expect(seqs.length).toBeGreaterThanOrEqual(2);
      for (let index = 1; index < seqs.length; index++) {
        expect(seqs[index]).toBeGreaterThan(seqs[index - 1]);
      }

      // The upstream loopback port never crosses to the downstream client.
      assertNoUpstreamPortLeak(log.messages, upstreamPort);
    } finally {
      socket.close();
    }
  }, 120_000);

  it("rejects a downstream upgrade without the capability token", async () => {
    expect(await rawUpgradeStatus(relayPort, "/ws", WEB_DEV_ORIGIN)).toContain(" 401 ");
  }, 15_000);

  it("rejects a downstream upgrade from a foreign Origin even with a valid token", async () => {
    expect(
      await rawUpgradeStatus(relayPort, `/ws?token=${CAPABILITY_TOKEN}`, FOREIGN_ORIGIN),
    ).toContain(" 403 ");
  }, 15_000);

  it("accepts a downstream upgrade from the allowed dev Origin (positive control)", async () => {
    expect(
      await rawUpgradeStatus(relayPort, `/ws?token=${CAPABILITY_TOKEN}`, WEB_DEV_ORIGIN),
    ).toContain(" 101 ");
  }, 15_000);
});

/**
 * Checks every downstream message for the upstream loopback authority. The
 * frame image and its capture timestamp are redacted first: they are opaque
 * payload, and a random digit run in base64 is not a leaked address.
 */
function assertNoUpstreamPortLeak(messages: StreamMessage[], port: number): void {
  const needles = [`:${port}`, `127.0.0.1:${port}`];
  for (const message of messages) {
    const view: Record<string, unknown> = { ...message };
    if (typeof view.data === "string") view.data = `<${view.data.length} base64 chars>`;
    if (view.metadata && typeof view.metadata === "object") {
      const metadata = { ...(view.metadata as Record<string, unknown>) };
      delete metadata.timestamp;
      view.metadata = metadata;
    }
    const text = JSON.stringify(view);
    for (const needle of needles) {
      if (text.includes(needle)) {
        throw new Error(
          `downstream message leaked the upstream port (${needle}): ${text.slice(0, 300)}`,
        );
      }
    }
  }
}
