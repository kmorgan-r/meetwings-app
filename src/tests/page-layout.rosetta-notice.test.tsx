import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

// Header calls useNavigate() and Promote calls useApp(); neither is under test.
vi.mock("@/components", () => ({
  Header: () => null,
  ScrollArea: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/Promote", () => ({ default: () => null }));
vi.mock("@/components/RosettaNotice", () => ({
  RosettaNotice: () => <div data-testid="rosetta-notice" />,
}));

import { PageLayout } from "@/layouts/PageLayout";

describe("PageLayout", () => {
  it("puts the Rosetta notice above the page content on every dashboard page", () => {
    render(
      <PageLayout title="Settings" description="Manage your settings">
        <p>page body</p>
      </PageLayout>
    );
    const notice = screen.getByTestId("rosetta-notice");
    const body = screen.getByText("page body");
    expect(notice.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
