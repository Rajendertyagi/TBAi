/**
 * This window's identity.
 *
 * One id per browser window (per JS context), kept in `sessionStorage`:
 * a reload of the same window reuses it, a new window gets a new one, and an
 * app restart starts fresh. It is UI identity only - never a secret, never
 * sent anywhere except as an opaque concurrency token on preference writes
 * and as the scope segment of window-local layout keys.
 */
const KEY = "tbai:window-id";

function read(): string {
  if (typeof window === "undefined") return "server";
  try {
    const existing = window.sessionStorage.getItem(KEY);
    if (existing) return existing;
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `w_${Math.random().toString(36).slice(2)}`;
    window.sessionStorage.setItem(KEY, id);
    return id;
  } catch {
    return `w_${Math.random().toString(36).slice(2)}`;
  }
}

export const originWindowId = read();
