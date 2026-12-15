import { useCallback, useMemo, useRef, useState, useEffect } from "react";
import { toast } from "sonner";
import { AutoSpeechVAD } from "./AutoSpeechVad";
import { UseCompletionReturn } from "@/types";
import { useApp } from "@/contexts";
import { useMeetingAudio, useTranslation, useSpeakerDiarization } from "@/hooks";
import { STORAGE_KEYS } from "@/config";
import { readAssemblyAIKey } from "@/lib/storage/assemblyai-key.storage";

export const Audio = ({
  enableVAD,
  setEnableVAD,
  submit,
  setState,
  meetingAssistMode,
  addMeetingTranscript,
  addSystemAudioTranscript,
  updateTranscriptTranslation,
  updateEntrySpeaker,
  meetingTranscript,
}: UseCompletionReturn) => {
  const { selectedSttProvider, allSttProviders, meetwingsApiEnabled, selectedAudioDevices, sttLanguage } =
    useApp();
  const { translate, isEnabled: translationEnabled } = useTranslation();

  // Phase 3: Check if diarization is enabled
  const diarizationEnabled = useMemo(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem(STORAGE_KEYS.SPEAKER_DIARIZATION_ENABLED) === "true";
  }, []);

  // Diarization uses API Setup's AssemblyAI key. Re-read when recording starts
  // (enableVAD), so a key edited on the Speakers page (another window) is picked
  // up even when another STT provider is selected.
  const [assemblyAIKey, setAssemblyAIKey] = useState("");
  const liveKey = selectedSttProvider.variables?.api_key ?? selectedSttProvider.variables?.API_KEY;

  useEffect(() => {
    let cancelled = false;
    readAssemblyAIKey(selectedSttProvider)
      .then((key) => {
        if (!cancelled) setAssemblyAIKey(key);
      })
      .catch((error) => {
        console.error("[Audio] Failed to load AssemblyAI key:", error);
        toast.error("Failed to load AssemblyAI API key", {
          description: "Secure storage error. Speaker diarization may not work. Please restart the application.",
        });
        if (!cancelled) setAssemblyAIKey("");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSttProvider.provider, liveKey, enableVAD]);

  // Keep meetingTranscript in a ref for the getTranscriptEntries callback
  const meetingTranscriptRef = useRef(meetingTranscript);
  meetingTranscriptRef.current = meetingTranscript;

  // Phase 3: Speaker diarization hook
  // Note: resetRegistry is available for future use when meeting ends
  const { createAudioBuffer } = useSpeakerDiarization({
    apiKey: assemblyAIKey,
    language: sttLanguage,
    updateEntrySpeaker,
    getTranscriptEntries: useCallback(() => meetingTranscriptRef.current, []),
    onBatchProcessed: (batchId, speakerCount) => {
      console.log(`[Audio] Diarization batch ${batchId} processed with ${speakerCount} speakers`);
    },
    onError: (error) => {
      // Security: Sanitize error before logging (never expose API keys)
      const sanitizedMessage = error instanceof Error ? error.message : String(error);
      console.error("[Audio] Diarization error:", sanitizedMessage);
      // Don't show error to user - diarization is a background feature
    },
  });

  // Phase 3: Create audio buffer for diarization (only when conditions are met)
  const audioBuffer = useMemo(() => {
    if (meetingAssistMode && enableVAD && diarizationEnabled && assemblyAIKey) {
      return createAudioBuffer();
    }
    return null;
  }, [meetingAssistMode, enableVAD, diarizationEnabled, assemblyAIKey, createAudioBuffer]);

  // Get STT provider config for system audio
  const sttProviderConfig = allSttProviders.find(
    (p) => p.id === selectedSttProvider.provider
  );

  // Handler for system audio transcripts with translation support
  const handleSystemAudioTranscript = useCallback(
    (text: string, timestamp: number) => {
      addSystemAudioTranscript(text, timestamp);

      // Translate in background if enabled
      if (translationEnabled) {
        translate(text).then((result) => {
          if (result.success && result.translation) {
            updateTranscriptTranslation(timestamp, result.translation);
          } else if (result.error) {
            updateTranscriptTranslation(timestamp, undefined, result.error);
          }
        });
      }
    },
    [addSystemAudioTranscript, translationEnabled, translate, updateTranscriptTranslation]
  );

  // System audio capture for Meeting Assist Mode
  // Only enabled when both meetingAssistMode and enableVAD are true
  // Phase 3: Pass audioBuffer for diarization when enabled
  useMeetingAudio({
    enabled: meetingAssistMode && enableVAD,
    onSystemAudioTranscript: handleSystemAudioTranscript,
    onError: (error) => {
      // Show toast notification for audio capture failures
      console.error('[Audio] System audio capture error:', error.message);
      toast.error("Audio Capture Failed", {
        description: error.message,
        duration: 5000,
      });
    },
    sttProvider: sttProviderConfig,
    selectedSttProvider,
    sttLanguage,
    outputDeviceId: selectedAudioDevices.output,
    audioBuffer, // Phase 3: Buffer for batch diarization
  });

  const speechProviderStatus = selectedSttProvider.provider;
  const canUseVoice = meetwingsApiEnabled || speechProviderStatus;

  if (!(canUseVoice && enableVAD)) return null;

  return (
    <AutoSpeechVAD
      key={selectedAudioDevices.input}
      submit={submit}
      setState={setState}
      setEnableVAD={setEnableVAD}
      microphoneDeviceId={selectedAudioDevices.input}
      meetingAssistMode={meetingAssistMode}
      addMeetingTranscript={addMeetingTranscript}
      updateTranscriptTranslation={updateTranscriptTranslation}
      sttLanguage={sttLanguage}
    />
  );
};
