import { CONVERSATION_RENAMED_KEY } from "@/lib/chat-constants";
import { safeLocalStorage } from "@/lib/storage/helper";
import type { TitleSource } from "@/types/completion";

export interface TitleAnnouncement {
  id: string;
  title: string;
  titleSource: TitleSource;
}

/**
 * Both channels: the window event repaints this webview; the localStorage key
 * reaches the overlay webview. The timestamp is a nonce, since `storage` does
 * not fire on a byte-identical write.
 */
export function announceConversationTitle(payload: TitleAnnouncement): void {
  window.dispatchEvent(new CustomEvent("conversation-title-updated", { detail: payload }));
  safeLocalStorage.setItem(
    CONVERSATION_RENAMED_KEY,
    JSON.stringify({ ...payload, timestamp: Date.now() })
  );
}
