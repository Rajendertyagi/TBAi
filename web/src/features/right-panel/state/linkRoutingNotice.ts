/**
 * The one-time link-routing notice.
 *
 * The first time a chat http(s) link opens in the built-in Browser, a
 * dismissible toast explains the routing (and the Ctrl/Cmd+Click escape
 * hatch). It is shown once per install: a device-local flag records that it
 * was seen, written BEFORE the toast so a dismissed - or failed - notice can
 * never nag twice.
 *
 * Owner: right-panel link routing (`openChatLink` is the router; this is its
 * notice). Persisted in localStorage like the other device-local UI flags, not
 * in SQLite: it is about this install's Browser, not about a conversation.
 */

import { toast } from "sonner";
import { rightPanelConfig } from "../config";

const copy = rightPanelConfig.copy;

/** Storage key of the "notice already shown" flag. */
export const LINK_ROUTING_NOTICE_KEY = "tbai:linkRoutingNoticeSeen";

/** The tiny storage surface the notice needs (`localStorage` satisfies it). */
export interface LinkRoutingNoticeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface LinkRoutingNoticeOptions {
  /** Defaults to `localStorage` (null when absent). Tests inject a fake. */
  storage?: LinkRoutingNoticeStorage | null;
  /** Defaults to a dismissible sonner toast. Tests observe it. */
  notify?: (title: string, description: string) => void;
}

/**
 * Show the link-routing notice once, ever.
 *
 * A storage that throws (private mode, quota) counts as "cannot remember", and
 * the notice is skipped rather than shown on every click.
 *
 * @returns Whether this call showed the notice.
 */
export function maybeShowLinkRoutingNotice(options: LinkRoutingNoticeOptions = {}): boolean {
  const storage =
    options.storage === undefined
      ? typeof localStorage === "undefined"
        ? null
        : localStorage
      : options.storage;
  if (storage === null) return false;
  try {
    if (storage.getItem(LINK_ROUTING_NOTICE_KEY) !== null) return false;
    storage.setItem(LINK_ROUTING_NOTICE_KEY, "1");
  } catch {
    return false;
  }
  const notify =
    options.notify ??
    ((title: string, description: string) => {
      // The action closes its own toast; the id is available only after the
      // call, so the handler reads it through a closure.
      let toastId: string | number | undefined;
      toastId = toast(title, {
        description,
        action: {
          label: copy.linkRoutingDismiss,
          onClick: () => {
            if (toastId !== undefined) toast.dismiss(toastId);
          },
        },
      });
    });
  notify(copy.linkRoutingTitle, copy.linkRoutingDescription);
  return true;
}
