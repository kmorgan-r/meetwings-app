import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { installMemoryLocalStorage } from "./memory-local-storage";

const invoke = vi.fn(async (_cmd?: unknown): Promise<unknown> => false);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: Parameters<typeof invoke>) => invoke(...a),
}));

const openUrl = vi.fn(async (_url: string) => {});
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: (url: string) => openUrl(url),
}));

let mac = true;
vi.mock("@/lib/platform", () => ({ isMacOS: () => mac }));

import { STORAGE_KEYS } from "@/config/constants";
import { RosettaNotice, ROSETTA_NOTICE_TITLE } from "@/components/RosettaNotice";
import { ARM64_DMG_URL, resetRosettaNoticeForTests } from "@/lib/rosetta-notice";

let store: Map<string, string>;

// Lets the backend answer and React apply it.
const settle = () => act(async () => {});

beforeEach(() => {
  store = installMemoryLocalStorage();
  invoke.mockReset();
  invoke.mockResolvedValue(false);
  openUrl.mockClear();
  mac = true;
  resetRosettaNoticeForTests();
});

describe("RosettaNotice", () => {
  it("shows the notice when the Intel build runs under Rosetta", async () => {
    invoke.mockResolvedValue(true);
    render(<RosettaNotice />);
    await settle();
    expect(screen.getByText(ROSETTA_NOTICE_TITLE)).toBeInTheDocument();
  });

  it("opens the arm64 download from its button", async () => {
    invoke.mockResolvedValue(true);
    render(<RosettaNotice />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Download for Apple Silicon" }));
    expect(openUrl).toHaveBeenCalledWith(ARM64_DMG_URL);
  });

  it("renders nothing when the app runs natively", async () => {
    invoke.mockResolvedValue(false);
    const { container } = render(<RosettaNotice />);
    await settle();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing on Windows and Linux", async () => {
    mac = false;
    invoke.mockResolvedValue(true);
    const { container } = render(<RosettaNotice />);
    await settle();
    expect(container).toBeEmptyDOMElement();
  });

  it("hides on dismiss and stays hidden on the next page", async () => {
    invoke.mockResolvedValue(true);
    const first = render(<RosettaNotice />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss Apple Silicon notice" }));
    expect(screen.queryByText(ROSETTA_NOTICE_TITLE)).not.toBeInTheDocument();
    expect(store.get(STORAGE_KEYS.ROSETTA_NOTICE_DISMISSED)).toBe("true");

    first.unmount();
    const next = render(<RosettaNotice />);
    await settle();
    expect(next.container).toBeEmptyDOMElement();
  });

  it("is there on the first render of the next page, with no flash", async () => {
    invoke.mockResolvedValue(true);
    const first = render(<RosettaNotice />);
    await settle();
    first.unmount();

    render(<RosettaNotice />);
    // No settle: PageLayout remounts on every dashboard page change.
    expect(screen.getByText(ROSETTA_NOTICE_TITLE)).toBeInTheDocument();
  });

  it("does not open the download when the opener fails, and stays up", async () => {
    invoke.mockResolvedValue(true);
    openUrl.mockRejectedValueOnce(new Error("blocked"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<RosettaNotice />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Download for Apple Silicon" }));
    await settle();
    expect(screen.getByText(ROSETTA_NOTICE_TITLE)).toBeInTheDocument();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
