import { useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components";
import { toggleToolbar } from "@/hooks/useWindow";
import { getToolbarOpen, subscribeToToolbarOpen } from "@/lib/overlay-capsule.store";

export function ToolbarToggle() {
  const open = useSyncExternalStore(subscribeToToolbarOpen, getToolbarOpen);
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      aria-label={open ? "Close tools" : "More tools"}
      title={open ? "Close tools" : "More tools"}
      aria-expanded={open}
      onClick={toggleToolbar}
    >
      {open ? <ChevronLeft /> : <ChevronRight />}
    </Button>
  );
}
