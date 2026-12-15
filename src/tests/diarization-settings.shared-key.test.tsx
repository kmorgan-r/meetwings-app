import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const GROQ = { provider: "groq", variables: { api_key: "G" } };
const onSetSelectedSttProvider = vi.fn(async () => {});

vi.mock("@/contexts", () => ({
  useApp: () => ({ selectedSttProvider: GROQ, onSetSelectedSttProvider }),
}));

const keyModule = vi.hoisted(() => ({
  readAssemblyAIKey: vi.fn(async () => "SAVED"),
  saveAssemblyAIKey: vi.fn(async () => {}),
}));
vi.mock("@/lib/storage/assemblyai-key.storage", () => keyModule);

const secure = vi.hoisted(() => ({
  secureGet: vi.fn(async () => null as string | null),
  secureSet: vi.fn(async () => {}),
  secureDelete: vi.fn(async () => {}),
  migrateFromLocalStorage: vi.fn(async () => {}),
}));
vi.mock("@/lib/secure-storage", () => secure);

import { DiarizationSettings } from "@/pages/speakers/components/DiarizationSettings";

const { readAssemblyAIKey, saveAssemblyAIKey } = keyModule;
const renderPage = () =>
  render(
    <MemoryRouter>
      <DiarizationSettings />
    </MemoryRouter>
  );

beforeEach(() => {
  vi.clearAllMocks();
  readAssemblyAIKey.mockResolvedValue("SAVED");
  // The key box only renders with diarization switched on.
  vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
    key === "speaker_diarization_enabled" ? "true" : null
  );
});

describe("DiarizationSettings shares API Setup's AssemblyAI key", () => {
  it("shows the API Setup key and saves edits to it", async () => {
    renderPage();
    const box = await screen.findByLabelText(/AssemblyAI API Key/i);
    await waitFor(() => expect(box).toHaveValue("SAVED"));
    expect(readAssemblyAIKey).toHaveBeenCalledWith(GROQ);

    fireEvent.change(box, { target: { value: "NEW" } });
    await waitFor(() =>
      expect(saveAssemblyAIKey).toHaveBeenCalledWith("NEW", GROQ, onSetSelectedSttProvider)
    );
    expect(screen.getByText(/same key as AssemblyAI in API Setup/i)).toBeInTheDocument();
  });

  it("never writes the legacy key", async () => {
    renderPage();
    const box = await screen.findByLabelText(/AssemblyAI API Key/i);
    await waitFor(() => expect(box).toHaveValue("SAVED"));
    fireEvent.change(box, { target: { value: "X" } });
    await waitFor(() => expect(saveAssemblyAIKey).toHaveBeenCalled());
    expect(secure.secureSet).not.toHaveBeenCalledWith("assemblyai_api_key", expect.anything());
  });
});
