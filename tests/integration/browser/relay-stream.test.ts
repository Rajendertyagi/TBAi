/**
 * The real relay, end to end: TBAi's listener upgrades a renderer-style
 * WebSocket (an `Origin` header on the wire, exactly as a browser sends it),
 * proxies a real Agent Browser stream, forwards acks and input, and never
 * exposes the upstream loopback port.
 *
 * The downstream client is deliberately hand-written on a TCP socket: Bun's
 * WebSocket client accepts connection `headers` at runtime, but its ambient
 * constructor type does not expose that overload in this project, and a cast
 * would hide the very header this test exists to exercise. The client below
 * does a real RFC 6455 handshake and speaks text frames - nothing more.
 *
 * Uses a throwaway Agent Browser namespace and the test sandbox's DATA_DIR, so
 * it never touches a real install's browser state. Skips itself when
 * agent-browser or its Chrome is unavailable (CI without a browser stays
 * green). One real conversation row backs the scope, resolved by the
 * production read-only resolver.
 *
 * Not automated here: the 4+ minute idle probe (manual, see relay.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import net from "node:net";
import type { WorkspaceRef } from "@/shared/workspaceRef.ts";
import { conversationService } from "@/services/storage/conversations.ts";
import { resolveConversationWorkspace } from "@/services/workspace.ts";
import { inspectBrowserInstall } from "@/services/browser/diagnostics.ts";
import { browserSessionManager } from "@/services/browser/sessionManager.ts";
import { BROWSER_RELAY_PATH, resolveBrowserStreamPort } from "@/services/browser/relay.ts";
import {
  bindBootPort,
  getActivePort,
  getActiveServer,
  initListenerFetch,
} from "@/services/server-listener.ts";

const NAMESPACE = `tbai-relay-int-${process.pid}-${Date.now().toString(36)}`;
// The managed browser daemon this suite starts must never join a real
// install's namespace. Set before any spawn.
process.env.AGENT_BROWSER_NAMESPACE = NAMESPACE;

const TEST_PORT = 45_370;
const PAGE_PATH = "/page";
const MESSAGE_TIMEOUT_MS = 20_000;
/** How long we prove the unacked frame holds before releasing it. */
const PACING_HOLD_MS = 800;
const MOUSE_X = 80;
const MOUSE_Y = 60;

const TEST_PAGE = `<!doctype html>
<html>
  <body style="margin:0;background:#1f2937;color:#e5e7eb;font:16px sans-serif">
    <h1 id="heading">relay integration page</h1>
    <div id="marker">none</div>
    <script>
      addEventListener("mousemove", (event) => {
        document.getElementById("marker").textContent =
          Math.round(event.clientX) + "," + Math.round(event.clientY);
      });
    </script>
  </body>
</html>`;

const agentBrowserOnPath = Bun.which("agent-browser") !== null;
const chromeInstalled =
  agentBrowserOnPath &&
  (await inspectBrowserInstall({ doctorArgs: ["doctor", "--offline", "--quick", "--json"] }))
    .state === "ready";

type StreamMessage = { type: string; [key: string]: unknown };

// ── Minimal RFC 6455 text-frame client ───────────────────────────────────────

interface ServerFrame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

/** One server frame, or null when the buffer holds only a partial frame. */
function readServerFrame(buffer: Buffer): { frame: ServerFrame; rest: Buffer } | null {
  if (buffer.length < 2) return null;
  const first = buffer[0]!;
  const second = buffer[1]!;
  const fin = (first & 0x80) !== 0;
  const opcode = first & 0x0f;
  const masked = (second & 0x80) !== 0;
  let length = second & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < offset + 2) return null;
    length = buffer.readUInt16BE(offset);
    offset += 2;
  } else if (length === 127) {
    if (buffer.length < offset + 8) return null;
    length = Number(buffer.readBigUInt64BE(offset));
    offset += 8;
  }
  let mask: Buffer | null = null;
  if (masked) {
    if (buffer.length < offset + 4) return null;
    mask = buffer.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buffer.length < offset + length) return null;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  if (mask) {
    for (let index = 0; index < payload.length; index++) {
      payload[index] = payload[index]! ^ mask[index % 4]!;
    }
  }
  return { frame: { fin, opcode, payload }, rest: buffer.subarray(offset + length) };
}

/** One masked client frame (RFC 6455 requires client frames to be masked). */
function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
  const mask = crypto.getRandomValues(new Uint8Array(4));
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | length]);
  } else if (length < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  const masked = Buffer.alloc(length);
  for (let index = 0; index < length; index++) {
    masked[index] = payload[index]! ^ mask[index % 4]!;
  }
  return Buffer.concat([header, Buffer.from(mask), masked]);
}

const OPCODE_TEXT = 0x1;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;
const OPCODE_CONTINUATION = 0x0;

/** A tiny downstream WebSocket client that can present an Origin header. */
class RawRelayClient {
  readonly messages: StreamMessage[] = [];
  private buffer: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentOpcode = 0;
  private closed = false;

  private constructor(private readonly socket: net.Socket) {}

  /**
   * Perform the handshake against the relay and resolve once it is 101.
   * Rejects with the HTTP status line for a refused upgrade.
   */
  static connect(options: {
    port: number;
    path: string;
    origin: string | null;
  }): Promise<RawRelayClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host: "127.0.0.1", port: options.port });
      const client = new RawRelayClient(socket);
      let handshake = "";
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("timed out during the WebSocket handshake"));
      }, 5_000);
      const onData = (chunk: Buffer) => {
        handshake += chunk.toString("latin1");
        const end = handshake.indexOf("\r\n\r\n");
        if (end === -1) return;
        clearTimeout(timer);
        socket.off("data", onData);
        const statusLine = handshake.split("\r\n")[0] ?? "";
        if (!statusLine.includes(" 101 ")) {
          socket.destroy();
          reject(new Error(`upgrade refused: ${statusLine}`));
          return;
        }
        // latin1 keeps 1 char = 1 byte, so the slice index is a byte offset.
        client.attach(Buffer.from(handshake.slice(end + 4), "latin1"));
        resolve(client);
      };
      socket.on("data", onData);
      socket.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      const key = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
      const lines = [
        `GET ${options.path} HTTP/1.1`,
        `Host: 127.0.0.1:${options.port}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Version: 13",
        `Sec-WebSocket-Key: ${key}`,
      ];
      if (options.origin !== null) lines.push(`Origin: ${options.origin}`);
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
  }

  private attach(rest: Buffer): void {
    this.socket.on("data", (chunk: Buffer) => this.onData(chunk));
    this.socket.on("close", () => {
      this.closed = true;
    });
    this.onData(rest);
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const read = readServerFrame(this.buffer);
      if (!read) return;
      this.buffer = read.rest;
      this.handleFrame(read.frame);
    }
  }

  private handleFrame(frame: ServerFrame): void {
    if (frame.opcode === OPCODE_PING) {
      this.socket.write(encodeClientFrame(OPCODE_PONG, frame.payload));
      return;
    }
    if (frame.opcode === OPCODE_CLOSE) {
      this.socket.end();
      return;
    }
    if (frame.opcode !== OPCODE_CONTINUATION) {
      this.fragmentOpcode = frame.opcode;
      this.fragments = [frame.payload];
    } else {
      this.fragments.push(frame.payload);
    }
    if (!frame.fin) return;
    const payload = Buffer.concat(this.fragments);
    this.fragments = [];
    if (this.fragmentOpcode === OPCODE_TEXT) {
      this.messages.push(JSON.parse(payload.toString("utf8")) as StreamMessage);
    }
  }

  sendText(text: string): void {
    if (this.closed) return;
    this.socket.write(encodeClientFrame(OPCODE_TEXT, Buffer.from(text, "utf8")));
  }

  close(): void {
    if (this.closed) return;
    try {
      this.socket.write(encodeClientFrame(OPCODE_CLOSE, Buffer.from([0x03, 0xe8])));
    } catch {
      // Teardown only.
    }
    this.socket.end();
  }

  ofType(type: string): StreamMessage[] {
    return this.messages.filter((message) => message.type === type);
  }

  latestGeneration(): number {
    const announced = this.ofType("relay_generation");
    const last = announced[announced.length - 1];
    return typeof last?.generation === "number" ? last.generation : 0;
  }

  async waitFor(
    predicate: (message: StreamMessage) => boolean,
    timeoutMs = MESSAGE_TIMEOUT_MS,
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

// ── Suite ───────────────────────────────────────────────────────────────────

describe.skipIf(!chromeInstalled)("browser relay over a real Agent Browser stream", () => {
  let ref: WorkspaceRef | null = null;
  let upstreamPort = 0;
  let downstream: RawRelayClient | null = null;

  /** The scope fixture created in beforeAll; helpers fail loudly if it is absent. */
  function requireRef(): WorkspaceRef {
    if (!ref) throw new Error("scope is not ready");
    return ref;
  }

  /** The page origin the downstream WebSocket presents (the real listener). */
  function pageOrigin(): string {
    return `http://127.0.0.1:${getActivePort()}`;
  }

  function relayPath(): string {
    const scope = requireRef();
    if (scope.kind !== "conversation") throw new Error("fixture is a simple chat");
    return `${BROWSER_RELAY_PATH}?scopeKey=${encodeURIComponent(`conversation:${scope.conversationId}`)}`;
  }

  async function waitForMarker(expected: string): Promise<string> {
    const scope = requireRef();
    const deadline = Date.now() + 10_000;
    let last = "";
    while (Date.now() < deadline) {
      const result = await browserSessionManager.runCommand(scope, ["get", "text", "#marker"]);
      last = result.stdout.trim();
      if (last.includes(expected)) return last;
      await Bun.sleep(150);
    }
    return last;
  }

  beforeAll(async () => {
    const conversation = await conversationService.create({
      title: "relay integration fixture",
      providerId: "",
      workspaceMode: "simple",
    });
    ref = { kind: "conversation", conversationId: conversation.id };
    await resolveConversationWorkspace(conversation.id);

    // The listener serves a stub app; only the relay path is under test.
    initListenerFetch((request) => {
      const url = new URL(request.url);
      if (url.pathname === PAGE_PATH) {
        return new Response(TEST_PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      return new Response("not found", { status: 404 });
    });
    bindBootPort(TEST_PORT);

    const open = await browserSessionManager.runCommand(requireRef(), [
      "open",
      `${pageOrigin()}${PAGE_PATH}`,
    ]);
    if (open.exitCode !== 0) {
      throw new Error(`agent-browser open failed (${open.exitCode}): ${open.stderr}`);
    }
    upstreamPort = await resolveBrowserStreamPort(requireRef());
  }, 180_000);

  afterAll(async () => {
    try {
      downstream?.close();
    } catch {
      // Teardown only.
    }
    await browserSessionManager.shutdownAll();
    getActiveServer()?.stop(true);
  }, 60_000);

  it("refuses a relay upgrade with no Origin on the real listener", async () => {
    await expect(
      RawRelayClient.connect({ port: getActivePort(), path: relayPath(), origin: null }),
    ).rejects.toThrow(" 403 ");
  });

  it("relays frames, forwards acks and input, and keeps the upstream port private", async () => {
    const client = await RawRelayClient.connect({
      port: getActivePort(),
      path: relayPath(),
      origin: pageOrigin(),
    });
    downstream = client;
    try {
      await client.waitFor((message) => message.type === "relay_generation");

      const firstFrame = await client.waitFor((message) => message.type === "frame");
      const firstSeq = firstFrame.seq as number;
      expect(firstSeq).toBeGreaterThan(0);
      const metadata = firstFrame.metadata as { deviceWidth?: number; deviceHeight?: number };
      expect(metadata.deviceWidth).toBeGreaterThan(0);
      expect(metadata.deviceHeight).toBeGreaterThan(0);
      expect(firstFrame.generation).toBe(client.latestGeneration());

      // Navigate WITHOUT acking: ack pacing must hold the replaced frame.
      const navigation = await browserSessionManager.runCommand(ref, [
        "open",
        `${pageOrigin()}${PAGE_PATH}?n=1`,
      ]);
      expect(navigation.exitCode).toBe(0);
      await client.waitFor(
        (message) => message.type === "url" && String(message.url).includes("n=1"),
      );

      await Bun.sleep(PACING_HOLD_MS);
      expect(client.ofType("frame").length).toBe(1);

      // The ack crosses the relay and releases the newer frame.
      client.sendText(
        JSON.stringify({ type: "ack", seq: firstSeq, generation: client.latestGeneration() }),
      );
      const secondFrame = await client.waitFor(
        (message) => message.type === "frame" && (message.seq as number) > firstSeq,
      );
      expect(secondFrame.seq as number).toBeGreaterThan(firstSeq);
      client.sendText(
        JSON.stringify({
          type: "ack",
          seq: secondFrame.seq,
          generation: client.latestGeneration(),
        }),
      );

      // Input crosses the relay and reaches the real page.
      client.sendText(
        JSON.stringify({
          type: "input_mouse",
          eventType: "mouseMoved",
          x: MOUSE_X,
          y: MOUSE_Y,
          generation: client.latestGeneration(),
        }),
      );
      const marker = await waitForMarker(`${MOUSE_X},${MOUSE_Y}`);
      expect(marker).toContain(`${MOUSE_X},${MOUSE_Y}`);

      // The private upstream port never appears in any downstream message.
      expect(upstreamPort).toBeGreaterThan(0);
      expect(upstreamPort).not.toBe(getActivePort());
      assertNoUpstreamPortLeak(client.messages, upstreamPort);
    } finally {
      client.close();
      downstream = null;
    }
  }, 120_000);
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
