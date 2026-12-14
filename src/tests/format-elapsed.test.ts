import { describe, expect, it } from "vitest";
import { formatElapsed } from "@/lib/format-elapsed";

const T = 1_000_000;
describe("formatElapsed", () => {
  it("formats m:ss and h:mm:ss, clamping a future start", () => {
    expect(formatElapsed(T, T)).toBe("0:00");
    expect(formatElapsed(T, T + 3_000)).toBe("0:03");
    expect(formatElapsed(T, T + 59 * 60_000 + 59_000)).toBe("59:59");
    expect(formatElapsed(T, T + 3_600_000)).toBe("1:00:00");
    expect(formatElapsed(T, T + 3_600_000 + 2 * 60_000 + 4_000)).toBe("1:02:04");
    expect(formatElapsed(T + 5_000, T)).toBe("0:00");
  });
});
