import { GripVerticalIcon } from "lucide-react";
import { Button } from "@/components";
import { markWindowDrag } from "@/hooks/useWindow";

export const DragButton = () => {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={`-ml-[2px] w-fit`}
      data-tauri-drag-region
      // React's root listener runs before Tauri's document-level drag script.
      onMouseDown={markWindowDrag}
    >
      <GripVerticalIcon className="h-4 w-4" />
    </Button>
  );
};
