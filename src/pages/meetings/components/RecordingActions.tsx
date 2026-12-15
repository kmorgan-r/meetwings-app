import { memo, useState } from "react";
import type { MouseEvent } from "react";
import { Badge, Button } from "@/components";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { NotionBadge } from "@/hooks/useNotionQueue";
import { cn } from "@/lib/utils";

/**
 * The badge's copy, keyed by the status `resolveBadge` picked.
 *
 * Written from the READER's side, not the column's: `unassigned` is a queue
 * status but "Odoo unassigned" is not a sentence anyone acts on, and `held` and
 * `pending` are two mechanisms for the same fact - the meeting has not left yet.
 * `cancelled` and `deleted` are absent because `resolveBadge` never returns
 * them; both are meetings the user deliberately removed.
 */
const BADGE_COPY: Record<string, string> = {
  failed: "Odoo send failed",
  unassigned: "Needs a contact",
  sending: "Sending to Odoo",
  pending: "Waiting for Odoo",
  held: "Waiting for Odoo",
  sent: "Sent to Odoo",
};

export interface RecordingActionsProps {
  id: string;
  /** See `ConversationRowProps.badgeStatus`. */
  badgeStatus: string | null;
  badgeCount: number;
  whoLabel: string | null;
  onSendToOdoo: ((id: string) => Promise<string | null>) | null;
  notionLabel: string | null;
  notionUrl: string | null;
  notionTone: NotionBadge["tone"] | null;
  onSendToNotion: ((id: string) => Promise<string | null>) | null;
}

/** The Odoo / Notion badges and send buttons of one recording, primitives only. */
function RecordingActionsInner({
  id,
  badgeStatus,
  badgeCount,
  whoLabel,
  onSendToOdoo,
  notionLabel,
  notionUrl,
  notionTone,
  onSendToNotion,
}: RecordingActionsProps) {
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendingNotion, setSendingNotion] = useState(false);
  const [notionError, setNotionError] = useState<string | null>(null);

  const sendToOdoo = async (e: MouseEvent) => {
    e.stopPropagation(); // the card's own onClick navigates
    if (sending || !onSendToOdoo) return;
    setSending(true);
    setSendError(null);
    try {
      setSendError(await onSendToOdoo(id));
    } finally {
      setSending(false);
    }
  };

  const sendToNotion = async (e: MouseEvent) => {
    e.stopPropagation(); // the card's own onClick navigates
    if (sendingNotion || !onSendToNotion) return;
    setSendingNotion(true);
    setNotionError(null);
    try {
      setNotionError(await onSendToNotion(id));
    } finally {
      setSendingNotion(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1">
        {badgeStatus !== null && (
          <Badge data-badge-status={badgeStatus} variant="outline" className="text-xs">
            {BADGE_COPY[badgeStatus] ?? badgeStatus}
            {badgeCount > 1 ? ` (${badgeCount})` : ""}
            {whoLabel !== null ? ` · ${whoLabel}` : ""}
          </Badge>
        )}
        {badgeStatus === null && onSendToOdoo && (
          <Button size="sm" variant="outline" disabled={sending} onClick={sendToOdoo}>
            {sending ? "Sending…" : "Send to Odoo"}
          </Button>
        )}
        {notionLabel !== null && (
          <Badge
            data-notion-tone={notionTone ?? undefined}
            variant="outline"
            className={cn(
              "text-xs",
              notionTone === "attention" && "text-destructive",
              notionTone === "waiting" && "text-muted-foreground",
            )}
          >
            {notionUrl !== null ? (
              <a
                href={notionUrl}
                className="underline"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation(); // the card's own onClick navigates
                  void openUrl(notionUrl);
                }}
              >
                {notionLabel}
              </a>
            ) : (
              notionLabel
            )}
          </Badge>
        )}
        {notionLabel === null && onSendToNotion && !id.startsWith("sysaudio_conv_") && (
          <Button size="sm" variant="outline" disabled={sendingNotion} onClick={sendToNotion}>
            {sendingNotion ? "Sending…" : "Send to Notion"}
          </Button>
        )}
      </div>
      {sendError !== null && (
        <p className="text-xs text-destructive" onClick={(e) => e.stopPropagation()}>
          {sendError}
        </p>
      )}
      {notionError !== null && (
        <p className="text-xs text-destructive" onClick={(e) => e.stopPropagation()}>
          {notionError}
        </p>
      )}
    </div>
  );
}

export const RecordingActions = memo(RecordingActionsInner);
