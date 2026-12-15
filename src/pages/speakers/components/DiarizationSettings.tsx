import { useState, useEffect } from "react";
import { Header } from "@/components";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { InfoIcon, UsersIcon, DollarSignIcon, KeyIcon } from "lucide-react";
import { toast } from "sonner";
import { STORAGE_KEYS } from "@/config";
import { useApp } from "@/contexts";
import { safeLocalStorage } from "@/lib";
import { readAssemblyAIKey, saveAssemblyAIKey } from "@/lib/storage/assemblyai-key.storage";

export function DiarizationSettings() {
  const { selectedSttProvider, onSetSelectedSttProvider } = useApp();
  const [diarizationEnabled, setDiarizationEnabled] = useState(() => {
    return safeLocalStorage.getItem(STORAGE_KEYS.SPEAKER_DIARIZATION_ENABLED) === "true";
  });

  // The same AssemblyAI key as API Setup: editing it here edits it there.
  const [assemblyAIKey, setAssemblyAIKey] = useState("");
  const liveKey = selectedSttProvider.variables?.api_key ?? selectedSttProvider.variables?.API_KEY;

  useEffect(() => {
    let cancelled = false;
    readAssemblyAIKey(selectedSttProvider)
      .then((key) => {
        if (!cancelled) setAssemblyAIKey(key);
      })
      .catch((error) => {
        console.error("[DiarizationSettings] Failed to load AssemblyAI key:", error);
        toast.error("Failed to load API key", {
          description: "Secure storage error. Please restart the application.",
        });
      });
    return () => {
      cancelled = true;
    };
    // Re-read when the provider or its live key changes, not on every new object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSttProvider.provider, liveKey]);

  useEffect(() => {
    safeLocalStorage.setItem(
      STORAGE_KEYS.SPEAKER_DIARIZATION_ENABLED,
      String(diarizationEnabled)
    );
  }, [diarizationEnabled]);

  const onKeyChange = (value: string) => {
    setAssemblyAIKey(value);
    saveAssemblyAIKey(value, selectedSttProvider, onSetSelectedSttProvider).catch((error) => {
      console.error("[DiarizationSettings] CRITICAL: Failed to save AssemblyAI key:", error);
      toast.error("Failed to save API key", {
        description: "Secure storage error. Your API key was not saved. Please try again or restart the application.",
      });
    });
  };

  return (
    <div className="space-y-4">
      <Header
        title="Speaker Diarization"
        description="Automatically identify who is speaking in your meetings."
      />

      <div className="p-4 border rounded-lg space-y-4">
        {/* Enable/Disable Toggle */}
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <Label htmlFor="diarization-toggle" className="font-medium">
              Enable Speaker Diarization
            </Label>
            <p className="text-xs text-muted-foreground">
              Identify different speakers in meeting transcripts
            </p>
          </div>
          <Switch
            id="diarization-toggle"
            checked={diarizationEnabled}
            onCheckedChange={setDiarizationEnabled}
          />
        </div>

        {diarizationEnabled && (
          <>
            <div className="h-px bg-border" />

            {/* API Key Configuration */}
            <div className="space-y-2">
              <Label htmlFor="assemblyai-key" className="font-medium flex items-center gap-2">
                <KeyIcon className="h-4 w-4" />
                AssemblyAI API Key
              </Label>
              <Input
                id="assemblyai-key"
                type="password"
                placeholder="Enter your AssemblyAI API key..."
                value={assemblyAIKey}
                onChange={(e) => onKeyChange(e.target.value)}
                className="font-mono text-sm"
              />
              <p className="text-xs text-muted-foreground">
                Same key as AssemblyAI in API Setup. Changing it here changes it there too.
                Get one from{" "}
                <a
                  href="https://www.assemblyai.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  assemblyai.com
                </a>
              </p>
              {!assemblyAIKey && (
                <p className="text-xs text-orange-600">
                  ⚠️ API key required for diarization to work
                </p>
              )}
            </div>

            <div className="h-px bg-border" />

            {/* Requirements Info */}
            <div className="space-y-2">
              <div className="flex items-start gap-2 text-xs">
                <InfoIcon className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-medium">Requirements</p>
                  <p className="text-muted-foreground">
                    Speaker diarization requires AssemblyAI as your STT provider.
                    Select "AssemblyAI (with Speaker Diarization)" in STT Providers above.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2 text-xs">
                <DollarSignIcon className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-medium">Pricing</p>
                  <p className="text-muted-foreground">
                    AssemblyAI Universal with Speaker Labels: $0.17/hr ($0.00283/min)
                  </p>
                  <p className="text-muted-foreground">
                    This includes the base transcription + speaker diarization addon.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2 text-xs">
                <UsersIcon className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-medium">How it works</p>
                  <ul className="text-muted-foreground space-y-0.5 list-disc list-inside">
                    <li>Your microphone audio is labeled as "You"</li>
                    <li>System audio (guests) is analyzed every 30 seconds</li>
                    <li>Voice pitch is analyzed to automatically identify speakers</li>
                    <li>Unknown speakers are auto-created as "Speaker N (Unnamed)"</li>
                    <li>Name them in the Speakers page for persistent recognition</li>
                    <li>Once named, they'll be recognized automatically in future meetings</li>
                  </ul>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
