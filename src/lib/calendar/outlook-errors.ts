import type { GraphErrorCode } from "@/types";

export const OUTLOOK_COPY: Record<GraphErrorCode, string> = {
  GRAPH_NOT_CONNECTED: "Outlook is not connected.",
  GRAPH_CONSENT_REQUIRED: "Outlook needs permission again. Reconnect it in Settings.",
  GRAPH_AUTH_CANCELLED: "Outlook sign-in was cancelled.",
  GRAPH_AUTH_EXPIRED: "Outlook sign-in expired. Reconnect it in Settings.",
  GRAPH_AUTH_REJECTED: "Outlook rejected the stored sign-in. Reconnect it in Settings.",
  GRAPH_BAD_RESPONSE: "Outlook sent a response Meetwings could not read.",
  GRAPH_THROTTLED: "Outlook is limiting requests. Try again in a minute.",
  GRAPH_NETWORK: "Could not reach Outlook. Check your connection.",
  GRAPH_NO_KEYCHAIN: "The system keychain is unavailable, so Outlook cannot sign in.",
};
