/**
 * Managed browser environment pinning: one child env per workspace scope.
 *
 * These are the values that make sessions isolated and keep a project's
 * `./agent-browser.json` from overriding TBAi's idle/headed/output policy.
 */
import { describe, expect, it } from "bun:test";
import {
  BROWSER_CONFIG_ENV,
  BROWSER_IDLE_TIMEOUT_ENV,
  BROWSER_IDLE_TIMEOUT_MS,
  BROWSER_NAMESPACE_ENV,
  BROWSER_NO_VERSION_CHECK_ENV,
  BROWSER_PROFILE_ENV,
  BROWSER_SESSION_ENV,
  BROWSER_STREAM_MAX_HEIGHT,
  BROWSER_STREAM_MAX_HEIGHT_ENV,
  BROWSER_STREAM_MAX_WIDTH,
  BROWSER_STREAM_MAX_WIDTH_ENV,
  BROWSER_STREAM_QUALITY,
  BROWSER_STREAM_QUALITY_ENV,
  browserSessionEnv,
  resolveBrowserNamespace,
} from "@/services/browser.ts";

const SESSION = {
  sessionName: "tbai_0123456789abcdef0123456789abcdef",
  profileDir: "C:\\data\\browser-profiles\\0123456789abcdef0123456789abcdef",
  configPath: "C:\\data\\browser-profiles\\agent-browser.json",
};

describe("browserSessionEnv", () => {
  it("overrides parent session, profile, config and idle values", () => {
    const env = browserSessionEnv(SESSION, {
      AGENT_BROWSER_SESSION: "default",
      AGENT_BROWSER_PROFILE: "Default",
      AGENT_BROWSER_CONFIG: "C:\\project\\agent-browser.json",
      AGENT_BROWSER_IDLE_TIMEOUT_MS: "0",
      AGENT_BROWSER_HEADED: "1",
    });

    expect(env.AGENT_BROWSER_SESSION).toBe(SESSION.sessionName);
    expect(env.AGENT_BROWSER_PROFILE).toBe(SESSION.profileDir);
    expect(env.AGENT_BROWSER_CONFIG).toBe(SESSION.configPath);
    expect(env.AGENT_BROWSER_IDLE_TIMEOUT_MS).toBe(String(BROWSER_IDLE_TIMEOUT_MS));
    expect(env.AGENT_BROWSER_NO_VERSION_CHECK).toBe("1");
    // Unrelated parent variables are inherited untouched.
    expect(env.AGENT_BROWSER_HEADED).toBe("1");
  });

  it("names the env keys the CLI documents", () => {
    expect(BROWSER_SESSION_ENV).toBe("AGENT_BROWSER_SESSION");
    expect(BROWSER_PROFILE_ENV).toBe("AGENT_BROWSER_PROFILE");
    expect(BROWSER_IDLE_TIMEOUT_ENV).toBe("AGENT_BROWSER_IDLE_TIMEOUT_MS");
    expect(BROWSER_NO_VERSION_CHECK_ENV).toBe("AGENT_BROWSER_NO_VERSION_CHECK");
    expect(BROWSER_CONFIG_ENV).toBe("AGENT_BROWSER_CONFIG");
    expect(BROWSER_IDLE_TIMEOUT_MS).toBe(1_200_000);
  });

  it("pins the stream ceilings over any parent value", () => {
    const env = browserSessionEnv(SESSION, {
      AGENT_BROWSER_STREAM_MAX_WIDTH: "3840",
      AGENT_BROWSER_STREAM_MAX_HEIGHT: "2160",
      AGENT_BROWSER_STREAM_QUALITY: "100",
    });

    expect(env[BROWSER_STREAM_MAX_WIDTH_ENV]).toBe("1440");
    expect(env[BROWSER_STREAM_MAX_HEIGHT_ENV]).toBe("900");
    expect(env[BROWSER_STREAM_QUALITY_ENV]).toBe("80");
    expect(BROWSER_STREAM_MAX_WIDTH).toBe(1440);
    expect(BROWSER_STREAM_MAX_HEIGHT).toBe(900);
    expect(BROWSER_STREAM_QUALITY).toBe(80);
  });

  it("keeps the install namespace: explicit wins, otherwise derived from DATA_DIR", () => {
    expect(
      browserSessionEnv(SESSION, { AGENT_BROWSER_NAMESPACE: "ops-ns" }).AGENT_BROWSER_NAMESPACE,
    ).toBe("ops-ns");
    const derived = browserSessionEnv(SESSION, { DATA_DIR: "D:\\tbai-data" });
    expect(derived[BROWSER_NAMESPACE_ENV]).toBe(
      resolveBrowserNamespace({ DATA_DIR: "D:\\tbai-data" }),
    );
  });
});
