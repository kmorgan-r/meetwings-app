import { useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";

import {
  ARM64_DMG_URL,
  cachedRosettaNotice,
  dismissRosettaNotice,
  shouldShowRosettaNotice,
} from "@/lib/rosetta-notice";

import { Button, Card, CardContent, CardDescription, CardTitle } from "./ui";

export const ROSETTA_NOTICE_TITLE = "You're running the Intel version of Meetwings";
export const ROSETTA_NOTICE_BODY =
  "This Mac has Apple Silicon, so macOS has to translate this copy with Rosetta, and updates keep it on the Intel version. Download the Apple Silicon version and drag it into Applications to replace this one. Your settings and meetings stay; macOS may ask for microphone and audio access again.";

/**
 * Shown at the top of every dashboard page (PageLayout, like <Promote />) when
 * an Intel build runs under Rosetta on Apple Silicon, until dismissed.
 */
export const RosettaNotice = () => {
  const [visible, setVisible] = useState(() => cachedRosettaNotice() === true);

  useEffect(() => {
    let live = true;
    void shouldShowRosettaNotice().then((show) => {
      if (live) setVisible(show);
    });
    return () => {
      live = false;
    };
  }, []);

  const handleDismiss = useCallback(() => {
    dismissRosettaNotice();
    setVisible(false);
  }, []);

  const handleDownload = useCallback(() => {
    openUrl(ARM64_DMG_URL).catch((error) => {
      console.error("Could not open the Apple Silicon download:", error);
    });
  }, []);

  if (!visible) return null;

  return (
    <Card className="relative w-full">
      <CardContent className="flex flex-col gap-4 p-4 py-0 md:flex-row md:items-center md:justify-between">
        <div className="space-y-2 md:max-w-[70%]">
          <CardTitle className="text-xs lg:text-sm">{ROSETTA_NOTICE_TITLE}</CardTitle>
          <CardDescription className="text-[10px] lg:text-xs">
            {ROSETTA_NOTICE_BODY}
          </CardDescription>
        </div>
        <Button
          className="w-full md:w-auto text-[10px] lg:text-xs"
          onClick={handleDownload}
        >
          Download for Apple Silicon
        </Button>
      </CardContent>
      <button
        aria-label="Dismiss Apple Silicon notice"
        className="absolute -right-1 -top-2 rounded-full border border-transparent bg-primary/10 p-1 transition hover:border-primary/20 hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        onClick={handleDismiss}
        type="button"
      >
        <X className="size-3 lg:size-4 text-primary" />
      </button>
    </Card>
  );
};
