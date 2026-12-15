import { useState, useEffect, useCallback, useRef } from "react";
import {
  listConversations,
  deleteConversation,
} from "@/lib/database/chat-history.action";
import {
  DOWNLOAD_SUCCESS_DISPLAY_MS,
  CONVERSATION_RENAMED_KEY,
} from "@/lib/chat-constants";
import { conversationToMarkdown } from "@/lib/functions/conversation-markdown.function";
import { ChatConversation, ConversationListItem, TitleSource } from "@/types/completion";

export type UseHistoryType = ReturnType<typeof useHistory>;

export interface UseHistoryReturn {
  // State
  conversations: ConversationListItem[];
  selectedConversationId: string | null;
  viewingConversation: ChatConversation | null;
  downloadedConversations: Set<string>;
  deleteConfirm: string | null;
  isDownloaded: boolean;
  isAttached: boolean;

  // Actions
  handleViewConversation: (conversation: ChatConversation) => void;
  handleDownloadConversation: (
    conversation: ChatConversation,
    e: React.MouseEvent
  ) => void;
  handleDeleteConfirm: (conversationId: string) => void;
  confirmDelete: () => void;
  cancelDelete: () => void;
  handleAttachToOverlay: (conversationId: string) => void;
  handleDownload: (
    conversation: ChatConversation | null,
    e: React.MouseEvent
  ) => void;
  search: string;
  setSearch: React.Dispatch<React.SetStateAction<string>>;
  // Utilities
  refreshConversations: () => void;
  reloadConversations: () => Promise<ConversationListItem[] | null>;
  isLoading: boolean;
}

export function useHistory(): UseHistoryReturn {
  const [isLoading, setIsLoading] = useState(false);
  const [conversations, setConversations] = useState<ConversationListItem[]>([]);
  const [search, setSearch] = useState("");
  const [selectedConversationId, setSelectedConversationId] = useState<
    string | null
  >(null);
  const [viewingConversation, setViewingConversation] =
    useState<ChatConversation | null>(null);

  const [downloadedConversations, setDownloadedConversations] = useState<
    Set<string>
  >(new Set());

  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [isDownloaded, setIsDownloaded] = useState(false);
  const [isAttached, setIsAttached] = useState(false);

  // Latest wins: every load takes a token and only the newest may set state.
  const loadSeq = useRef(0);

  const refreshConversations = useCallback(async () => {
    const token = ++loadSeq.current;
    try {
      setIsLoading(true);
      const loaded = await listConversations();
      if (token === loadSeq.current) setConversations(loaded);
    } catch (error) {
      console.error("Failed to load conversations:", error);
      if (token === loadSeq.current) setConversations([]);
    } finally {
      if (token === loadSeq.current) setIsLoading(false);
    }
  }, []);

  // Non-destructive: a failed or superseded read keeps the list and resolves null.
  const reloadConversations = useCallback(async () => {
    const token = ++loadSeq.current;
    try {
      const loaded = await listConversations();
      if (token !== loadSeq.current) return null;
      setConversations(loaded);
      return loaded;
    } catch (error) {
      console.error("Failed to reload conversations:", error);
      return null;
    } finally {
      // The latest load owns isLoading, even when it superseded a refresh.
      if (token === loadSeq.current) setIsLoading(false);
    }
  }, []);

  // Load conversations when component mounts or popover opens
  useEffect(() => {
    refreshConversations();
  }, [refreshConversations]);

  // AI titles are generated in the background and written straight to the
  // database, so a list rendered before one lands would keep showing the
  // fallback title until the next full refresh.
  useEffect(() => {
    const patchTitle = (detail: {
      id?: string;
      title?: unknown;
      titleSource?: TitleSource;
    }) => {
      const { id, title, titleSource } = detail || {};
      if (!id || typeof title !== "string") return;

      // The AI titler sends no titleSource: leave the row's own untouched.
      setConversations((prev) =>
        prev.map((conversation) =>
          conversation.id === id
            ? { ...conversation, title, ...(titleSource && { titleSource }) }
            : conversation
        )
      );
      setViewingConversation((prev) =>
        prev && prev.id === id ? { ...prev, title } : prev
      );
    };

    const handleTitleUpdated = (event: Event) =>
      patchTitle((event as CustomEvent).detail);

    // The other webview announces renames through localStorage.
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== CONVERSATION_RENAMED_KEY || !event.newValue) return;
      try {
        patchTitle(JSON.parse(event.newValue));
      } catch {
        // malformed payload: ignore
      }
    };

    window.addEventListener("conversation-title-updated", handleTitleUpdated);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(
        "conversation-title-updated",
        handleTitleUpdated
      );
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  const handleViewConversation = (conversation: ChatConversation) => {
    setViewingConversation(conversation);
  };

  const handleDownloadConversation = (
    conversation: ChatConversation,
    e: React.MouseEvent
  ) => {
    e.stopPropagation();

    // Show download success state
    setDownloadedConversations((prev) => new Set(prev).add(conversation.id));

    try {
      // Convert conversation to markdown format
      const markdown = conversationToMarkdown(conversation);

      // Create and download the file
      const blob = new Blob([markdown], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = generateFilename(conversation.title);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error("Failed to download conversation:", error);
      // Remove from success state if download failed
      setDownloadedConversations((prev) => {
        const newSet = new Set(prev);
        newSet.delete(conversation.id);
        return newSet;
      });
      return;
    }

    // Clear success state after display timeout
    setTimeout(() => {
      setDownloadedConversations((prev) => {
        const newSet = new Set(prev);
        newSet.delete(conversation.id);
        return newSet;
      });
    }, DOWNLOAD_SUCCESS_DISPLAY_MS);
  };

  const handleDeleteConfirm = (conversationId: string) => {
    setDeleteConfirm(conversationId);
  };

  const confirmDelete = async () => {
    if (!deleteConfirm) return;

    try {
      setSelectedConversationId(null);
      setViewingConversation(null);
      await deleteConversation(deleteConfirm);
      setConversations((prev) => prev.filter((c) => c.id !== deleteConfirm));

      // Emit event to notify other components about deletion
      window.dispatchEvent(
        new CustomEvent("conversationDeleted", {
          detail: deleteConfirm,
        })
      );
    } catch (error) {
      console.error("Failed to delete conversation:", error);
    } finally {
      setDeleteConfirm(null);
    }
  };

  const cancelDelete = () => {
    setDeleteConfirm(null);
  };

  const handleAttachToOverlay = (conversationId: string) => {
    // Use localStorage to communicate between windows
    localStorage.setItem(
      "meetwings-conversation-selected",
      JSON.stringify({ id: conversationId, timestamp: Date.now() })
    );
    setIsAttached(true);
    setTimeout(() => {
      setIsAttached(false);
    }, DOWNLOAD_SUCCESS_DISPLAY_MS);
  };

  const handleDownload = (
    conversation: ChatConversation | null,
    e: React.MouseEvent
  ) => {
    if (conversation) {
      handleDownloadConversation(conversation, e);
      setIsDownloaded(true);
      setTimeout(() => {
        setIsDownloaded(false);
      }, DOWNLOAD_SUCCESS_DISPLAY_MS);
    }
  };

  // Helper functions
  const generateFilename = (title: string): string => {
    const sanitizedTitle = title.replace(/[^a-z0-9]/gi, "_").toLowerCase();
    return `${sanitizedTitle.substring(0, 16)}.md`;
  };

  return {
    // State
    conversations,
    selectedConversationId,
    viewingConversation,
    downloadedConversations,
    deleteConfirm,
    isDownloaded,
    isAttached,

    // Actions
    handleViewConversation,
    handleDownloadConversation,
    handleDeleteConfirm,
    confirmDelete,
    cancelDelete,
    handleAttachToOverlay,
    handleDownload,
    // Utilities
    refreshConversations,
    reloadConversations,
    search,
    setSearch,
    isLoading,
  };
}
