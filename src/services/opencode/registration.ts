import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { Service, type Endpoint, type Info } from "@opencode/client/service";
import { OPENCODE_CONFIG, type OpenCodeConfig } from "../../config/opencode";
import { assertLoopbackOrigin, canonicalizeOpenCodeOrigin } from "./connectionState";
import {
  isStableReleaseVersion,
  isSupportedOpenCodeVersion,
  parseOpenCodeVersion,
} from "./runtime";

/**
 * The registration read (§2.2–§2.7, P3).
 *
 * Adopted discovery goes through the official `Service.discover()` (D1,
 * reversing B1): the installed client is the only authority for endpoint,
 * readiness, version, and pid semantics, and TBAi's duplicate parser is
 * deleted. `ensure()`/`stop()` are never called here — an adopted service
 * is somebody else's process and discovery is read-only (R3). TBAi keeps
 * only its policy layer (D4): metadata-only `lstat` pre-checks, the narrow
 * security gate below, a stable-release + version-floor predicate passed
 * to `discover()`, and post-discovery checks on the returned endpoint
 * (canonical loopback origin, non-blank credential). No error message
 * contains the password.
 *
 * The gate is a security gate, not a second parse authority: it reads the
 * file once under the size cap and extracts only `url` (plus raw `pid`/`id`
 * for managed-cleanup ownership), refusing anything that is not a loopback
 * http(s) origin BEFORE `discover()` can probe it — a credential is never
 * sent to a non-loopback origin. It validates no endpoint, readiness,
 * version, or pid semantics. Residuals, documented not hidden:
 * `discover()` reads the file without a byte bound of its own (the `lstat`
 * and gate caps bound the file as observed before its read; growth between
 * those checks and the client's read is not bounded), and a file swapped
 * between the gate read and the client's read cannot be fully excluded:
 * the post-discovery check constrains the endpoint to a canonical loopback
 * origin but cannot prove it is the same origin the gate saw.
 *
 * The former `registration_malformed` refusal is removed: malformed input
 * now maps to `registration_invalid_shape` at the gate.
 * `registration_read_timeout` bounds the gate read (see
 * `registrationReadTimeoutMs`).
 */

/** Every way one registration read can be refused. */
export type OpenCodeRegistrationRefusalCode =
  | "registration_missing"
  | "registration_not_regular"
  | "registration_read_failed"
  | "registration_too_large"
  | "registration_read_timeout"
  | "registration_not_discovered"
  | "registration_invalid_shape"
  | "registration_invalid_url"
  | "registration_non_loopback"
  | "registration_invalid_pid"
  | "missing_credential"
  | "registration_unsupported_version";

/** A typed refusal from the registration read. Never carries the password. */
export class OpenCodeRegistrationRefusalError extends Error {
  readonly code = "OPENCODE_REGISTRATION_REFUSED";

  constructor(
    readonly refusal: OpenCodeRegistrationRefusalCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "OpenCodeRegistrationRefusalError";
  }
}

/**
 * The managed publish record, derived from the official `Info` shape
 * (`@opencode/client/service`, P2) instead of a parallel ad-hoc shape.
 *
 * `origin` is the canonical form of `Info.url` (`scheme://host:port`, §8.1);
 * the raw `url` is not retained, so nothing downstream can send a credential
 * to an uncanonicalized destination. TBAi policy narrows the official
 * optional fields: `password` and `version` are required here (a record
 * without a usable credential or a parseable stable version is refused
 * before publication), while `id` stays optional exactly as in `Info`.
 * Adopted discovery returns {@link OpenCodeAdoptedRegistrationRecord}
 * instead; this shape is what TBAi itself writes and reads back through
 * the publish path.
 */
export type OpenCodeRegistrationRecord = Readonly<{
  readonly path: string;
  readonly origin: Info["url"];
  readonly pid: Info["pid"];
  readonly password: NonNullable<Info["password"]>;
  readonly version: NonNullable<Info["version"]>;
  readonly id?: NonNullable<Info["id"]>;
}>;

/**
 * What adopted discovery returns (P3). Derived from the official `Endpoint`
 * result of `Service.discover()`, narrowed by TBAi policy: `origin` is the
 * canonical loopback form of `Endpoint.url`, `password` is required and
 * non-blank, and `version` is the live service version captured through the
 * predicate passed to `discover()`. The official endpoint carries no `pid`
 * or `id`, so neither is present here; the managed publish record above
 * keeps them because TBAi itself wrote them.
 */
export type OpenCodeAdoptedRegistrationRecord = Readonly<{
  readonly path: string;
  readonly origin: Info["url"];
  readonly password: NonNullable<Info["password"]>;
  readonly version: NonNullable<Info["version"]>;
}>;

export interface OpenCodeRegistrationReadOptions {
  /** Explicit record path; otherwise resolved from `channel`/`env`/`homeDir`. */
  readonly path?: string;
  /**
   * Channel used for the filename selection only. TBAi does not detect a
   * channel from the record — it carries none (§2.2).
   */
  readonly channel?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  /**
   * Observed before the metadata check and before discovery; a supersede or
   * shutdown abort. It cannot cancel the official probe already in flight.
   */
  readonly signal?: AbortSignal;
  readonly config?: OpenCodeConfig;
}

/** The client's `filename(channel)` selection, reproduced rather than guessed (§2.2). */
export function registrationFilenameForChannel(
  channel: string = "latest",
  config: OpenCodeConfig = OPENCODE_CONFIG,
): string {
  if (channel === "latest" || channel === "beta" || channel === "next") {
    return config.registrationDefaultFilename;
  }
  const sanitized = channel.replace(/[^a-zA-Z0-9._-]/g, "-");
  return `${config.registrationChannelFilenamePrefix}${sanitized}.json`;
}

/** The client's own fallback path: `XDG_STATE_HOME` (or `~/.local/state`) + `opencode/`. */
export function resolveRegistrationPath(
  options: {
    readonly channel?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly homeDir?: string;
    readonly config?: OpenCodeConfig;
  } = {},
): string {
  const config = options.config ?? OPENCODE_CONFIG;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? homedir();
  const stateRoot =
    env[config.registrationStateHomeEnvVar] ??
    path.join(home, ...config.registrationFallbackStateSegments);
  return path.join(
    stateRoot,
    config.registrationStateDirName,
    registrationFilenameForChannel(options.channel, config),
  );
}

function refuse(
  refusal: OpenCodeRegistrationRefusalCode,
  message: string,
  options?: ErrorOptions,
): never {
  throw new OpenCodeRegistrationRefusalError(refusal, message, options);
}

function isNotFound(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Identity fields the security gate extracts; `pid`/`id` stay raw (unvalidated). */
interface RegistrationGateRecord {
  readonly url: string;
  readonly pid: unknown;
  readonly id: unknown;
}

const GATE_CHUNK_BYTES = 8_192;

/**
 * The narrow security gate. Reads the registration file once through an
 * opened handle under the size cap and extracts only `url` (plus raw
 * `pid`/`id` for managed-cleanup ownership). Fails closed: anything from
 * which a url cannot be determined is refused here, before any probe.
 * Validates nothing else — see the module header.
 *
 * The opened handle is `fstat`-checked regular before any read (a path
 * swapped between `lstat` and open, or a FIFO/device, is refused rather
 * than read), and the read loop is bounded by
 * `registrationReadTimeoutMs` (`open` and `fstat` are not raced): the
 * deadline is checked between reads and each in-flight read is raced against
 * the remaining budget, with the handle closed in `finally` on every path. Cancellation is likewise
 * observed between reads; neither mechanism interrupts a read already in
 * flight at the OS level, but the race bounds the overall wait.
 *
 * @throws {OpenCodeRegistrationRefusalError} for every refusal.
 */
async function readRegistrationGate(
  file: string,
  config: OpenCodeConfig,
  signal: AbortSignal | undefined,
): Promise<RegistrationGateRecord> {
  const maxBytes = config.registrationFileMaxBytes;
  const startedAt = Date.now();
  const deadlineAt = startedAt + config.registrationReadTimeoutMs;
  const timeoutToken = Symbol("registrationGateTimeout");
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(file, "r");
  } catch (error) {
    if (isNotFound(error)) refuse("registration_missing", "no OpenCode registration was found");
    refuse("registration_read_failed", "the OpenCode registration could not be opened", {
      cause: error,
    });
  }

  let bytes: Uint8Array | null = null;
  let closeError: unknown = null;
  try {
    let openedStats: Awaited<ReturnType<typeof handle.stat>>;
    try {
      openedStats = await handle.stat();
    } catch (error) {
      refuse("registration_read_failed", "the OpenCode registration could not be inspected", {
        cause: error,
      });
    }
    if (!openedStats.isFile()) {
      refuse("registration_not_regular", "the opened OpenCode registration is not a regular file");
    }

    const chunk = Buffer.alloc(Math.min(GATE_CHUNK_BYTES, maxBytes + 1));
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      if (signal?.aborted) {
        refuse("registration_read_failed", "registration read was cancelled");
      }
      if (Date.now() - startedAt >= config.registrationReadTimeoutMs) {
        refuse("registration_read_timeout", "the OpenCode registration read exceeded its deadline");
      }
      const remaining = maxBytes + 1 - total;
      if (remaining <= 0) {
        refuse("registration_too_large", "the OpenCode registration exceeds the size limit");
      }
      let bytesRead: number;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(timeoutToken), Math.max(0, deadlineAt - Date.now()));
      });
      try {
        ({ bytesRead } = await Promise.race([
          handle.read(chunk, 0, Math.min(chunk.length, remaining), total),
          timeoutPromise,
        ]));
      } catch (error) {
        if (error === timeoutToken) {
          refuse(
            "registration_read_timeout",
            "the OpenCode registration read exceeded its deadline",
          );
        }
        refuse("registration_read_failed", "the OpenCode registration could not be read", {
          cause: error,
        });
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (bytesRead === 0) break;
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
      total += bytesRead;
      if (total > maxBytes) {
        refuse("registration_too_large", "the OpenCode registration exceeds the size limit");
      }
    }
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const part of chunks) {
      joined.set(part, offset);
      offset += part.length;
    }
    bytes = joined;
  } finally {
    try {
      await handle.close();
    } catch (error) {
      closeError = error;
    }
  }
  if (closeError !== null || bytes === null) {
    refuse("registration_read_failed", "the OpenCode registration handle could not be closed", {
      cause: closeError,
    });
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    refuse("registration_invalid_shape", "the OpenCode registration url cannot be determined");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    refuse("registration_invalid_shape", "the OpenCode registration url cannot be determined");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    refuse("registration_invalid_shape", "the OpenCode registration url cannot be determined");
  }
  const record = parsed as Record<string, unknown>;
  const url = record.url;
  if (typeof url !== "string" || url === "") {
    refuse("registration_invalid_shape", "the OpenCode registration url cannot be determined");
  }
  return { url, pid: record.pid, id: record.id };
}

/**
 * Discovers and returns one adopted registration record (P3).
 *
 * Metadata-only `lstat` pre-checks first (missing / not-regular / size cap),
 * then the narrow security gate refuses any non-loopback origin, and only
 * then does the official `Service.discover()` run as the sole authority for
 * endpoint, readiness, version, and pid semantics. The version predicate
 * enforces TBAi's
 * stable-release + floor policy on the live version and captures it for the
 * returned record. Post-discovery policy refuses a non-canonical or
 * non-loopback origin and a missing/blank credential before the endpoint is
 * handed out. `ensure()`/`stop()` are never called: adopted discovery is
 * read-only (R3).
 *
 * @throws {OpenCodeRegistrationRefusalError} for every refusal.
 */
export async function readOpenCodeRegistration(
  options: OpenCodeRegistrationReadOptions = {},
): Promise<OpenCodeAdoptedRegistrationRecord> {
  const config = options.config ?? OPENCODE_CONFIG;
  const signal = options.signal;
  const file = options.path ?? resolveRegistrationPath(options);
  const maxBytes = config.registrationFileMaxBytes;

  if (signal?.aborted) refuse("registration_read_failed", "registration read was cancelled");

  let hint: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    hint = await fs.lstat(file);
  } catch (error) {
    if (isNotFound(error)) refuse("registration_missing", "no OpenCode registration was found");
    refuse("registration_read_failed", "the OpenCode registration could not be inspected", {
      cause: error,
    });
  }
  if (!hint.isFile()) {
    refuse("registration_not_regular", "the OpenCode registration is not a regular file");
  }
  if (hint.size > maxBytes) {
    refuse("registration_too_large", "the OpenCode registration exceeds the size limit");
  }

  if (signal?.aborted) refuse("registration_read_failed", "registration read was cancelled");

  // Security gate: refuse any non-loopback origin before discover() probes it.
  const gate = await readRegistrationGate(file, config, signal);
  parseRegistrationOrigin(gate.url);

  let capturedVersion: string | undefined;
  let versionRejected = false;
  const version = (candidate: string): boolean => {
    capturedVersion = candidate;
    const supported = isSupportedOpenCodeVersion(candidate, config);
    if (!supported) versionRejected = true;
    return supported;
  };

  let endpoint: Endpoint | undefined;
  try {
    endpoint = await Service.discover({ file, version });
  } catch {
    // The official probe throws on records it cannot address (missing or
    // non-string url, non-object record). The cause is not attached: no
    // downstream log may carry file-derived text.
    refuse(
      "registration_invalid_shape",
      "the OpenCode registration is not a usable service record",
    );
  }
  if (endpoint === undefined) {
    if (versionRejected) {
      refuse(
        "registration_unsupported_version",
        "the discovered OpenCode service is not a supported stable release",
      );
    }
    refuse(
      "registration_not_discovered",
      "no healthy compatible OpenCode service was discovered at the registration",
    );
  }

  const origin = parseRegistrationOrigin(endpoint.url);
  const password = endpoint.auth?.password;
  if (typeof password !== "string" || password.trim() === "") {
    refuse("missing_credential", "the OpenCode registration carries no usable credential");
  }
  if (capturedVersion === undefined) {
    refuse(
      "registration_unsupported_version",
      "the discovered OpenCode service is not a supported stable release",
    );
  }
  return Object.freeze({ path: file, origin, password, version: capturedVersion });
}

/**
 * An origin with no userinfo, path, query or fragment, on a loopback host.
 * A trailing `/` is the URL parser's representation of "no path" and is
 * accepted; anything else is refused (§2.3, §8.3).
 */
export function parseRegistrationOrigin(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch (error) {
    refuse("registration_invalid_url", "the OpenCode registration url is not absolute", {
      cause: error,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    refuse("registration_invalid_url", "the OpenCode registration url is not HTTP(S)");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    refuse("registration_invalid_url", "the OpenCode registration url carries user information");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    refuse("registration_invalid_url", "the OpenCode registration url carries a query or fragment");
  }
  if (parsed.pathname !== "" && parsed.pathname !== "/") {
    refuse("registration_invalid_url", "the OpenCode registration url carries a path");
  }

  const origin = canonicalizeOpenCodeOrigin(raw);
  try {
    assertLoopbackOrigin(origin);
  } catch (error) {
    refuse("registration_non_loopback", "the OpenCode registration url is not on a loopback host", {
      cause: error,
    });
  }
  return origin;
}

/**
 * The record a TBAi-managed server publishes for discovery by other
 * instances. Field types derive from the official `Info` shape (P2);
 * `origin` is the value written as `Info.url`, and TBAi policy requires
 * `password` and `version` to be present and usable.
 */
export type OpenCodeRegistrationPublishRecord = Readonly<{
  readonly origin: Info["url"];
  readonly pid: Info["pid"];
  readonly password: NonNullable<Info["password"]>;
  readonly version: NonNullable<Info["version"]>;
  readonly id?: NonNullable<Info["id"]>;
}>;

export interface OpenCodeRegistrationWriteOptions {
  readonly path?: string;
  readonly channel?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly config?: OpenCodeConfig;
}

function validatePublishRecord(
  record: OpenCodeRegistrationPublishRecord,
  config: OpenCodeConfig,
): Omit<OpenCodeRegistrationRecord, "path"> {
  const origin = parseRegistrationOrigin(record.origin);
  if (!Number.isInteger(record.pid) || record.pid <= 0) {
    refuse("registration_invalid_pid", "the OpenCode registration has no usable pid");
  }
  if (typeof record.password !== "string" || record.password.trim() === "") {
    refuse("missing_credential", "the OpenCode registration carries no usable credential");
  }
  if (
    typeof record.version !== "string" ||
    parseOpenCodeVersion(record.version) === null ||
    !isStableReleaseVersion(record.version)
  ) {
    refuse(
      "registration_unsupported_version",
      "the OpenCode registration does not carry a parseable stable version",
    );
  }
  const id =
    typeof record.id === "string" && record.id.trim().length > 0 ? record.id.trim() : undefined;
  const info: Info & { readonly password: string; readonly version: string } = {
    url: origin,
    pid: record.pid,
    password: record.password,
    version: record.version,
    ...(id ? { id } : {}),
  };
  const validated = {
    origin: info.url,
    pid: info.pid,
    password: info.password,
    version: info.version,
    ...(info.id ? { id: info.id } : {}),
  };
  const serialized = JSON.stringify(info);
  if (Buffer.byteLength(serialized, "utf8") > config.registrationFileMaxBytes) {
    refuse("registration_too_large", "the OpenCode registration exceeds the size limit");
  }
  return validated;
}

/**
 * Atomically publishes a validated registration record for a TBAi-managed server.
 *
 * The record is written to a temp file in the same directory and renamed into
 * place so readers never observe a partial file. The password is never logged.
 */
export async function writeOpenCodeRegistration(
  record: OpenCodeRegistrationPublishRecord,
  options: OpenCodeRegistrationWriteOptions = {},
): Promise<OpenCodeRegistrationRecord> {
  const config = options.config ?? OPENCODE_CONFIG;
  const file = options.path ?? resolveRegistrationPath(options);
  const validated = validatePublishRecord(record, config);
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  const info: Info = {
    url: validated.origin,
    pid: validated.pid,
    password: validated.password,
    version: validated.version,
    ...(validated.id ? { id: validated.id } : {}),
  };
  const payload = JSON.stringify(info);
  try {
    await fs.writeFile(tmp, payload, { encoding: "utf8", mode: 0o600 });
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
  return Object.freeze({ path: file, ...validated });
}

/** Identity of a registration this process published and may safely remove. */
export type OpenCodeRegistrationOwnership = Readonly<{
  readonly path: string;
  readonly pid: number;
  readonly origin?: string;
  readonly id?: string;
}>;

/**
 * Removes a registration file only when it still identifies the expected owner.
 *
 * Ownership is decided from information TBAi already owns plus the narrow
 * gate read: the caller passes the pid of the child it spawned (held in
 * memory by serverManager), and the gate extracts the file's raw pid/origin.
 * The file is removed only when its origin matches the expected origin AND
 * its pid equals the owned pid — whether that child is still alive or
 * already dead (a dead owned pid means the file is stale but TBAi-written).
 * A file naming any other pid — a foreign service, alive or dead, even at
 * the same origin — is left untouched. No liveness probe is consulted: the
 * gate read is liveness-independent, and pid equality alone decides every
 * row. Residual: origin+pid can theoretically match a reused pid; the
 * origin and optional id checks narrow that window. Missing, unreadable,
 * or non-matching records are left untouched so a stale/crashed publisher
 * cannot delete another instance's registration.
 */
export async function removeOpenCodeRegistrationIfOwned(
  expected: OpenCodeRegistrationOwnership,
  options: OpenCodeRegistrationReadOptions = {},
): Promise<boolean> {
  const config = options.config ?? OPENCODE_CONFIG;
  const file = expected.path;
  const matches = async (): Promise<boolean> => {
    let gate: RegistrationGateRecord;
    try {
      gate = await readRegistrationGate(file, config, options.signal);
    } catch {
      return false;
    }
    if (typeof gate.pid !== "number" || !Number.isInteger(gate.pid) || gate.pid <= 0) {
      return false;
    }
    if (gate.pid !== expected.pid) return false;
    let origin: string;
    try {
      origin = parseRegistrationOrigin(gate.url);
    } catch {
      return false;
    }
    if (expected.origin && origin !== expected.origin) return false;
    if (expected.id && (typeof gate.id !== "string" || gate.id.trim() !== expected.id)) {
      return false;
    }
    return true;
  };
  if (!(await matches())) return false;
  try {
    // Re-check identity immediately before unlink is not atomic on all platforms,
    // but the pid/origin guard prevents deleting a clearly different owner.
    if (!(await matches())) return false;
    await fs.unlink(file);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}
