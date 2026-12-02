import type { ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { collectLowUsage, describeOverlayRequest } from "./statusOverlayFeed";

const provider = (
  displayName: string,
  windows: ReadonlyArray<{ kind: string; usedPercent: number; label?: string }>,
  enabled = true,
) =>
  ({
    instanceId: displayName,
    driver: "claudeAgent",
    displayName,
    enabled,
    usageLimits: {
      checkedAt: "2026-12-02T00:00:00.000Z",
      windows: windows.map((window, index) => ({
        id: `w${index}`,
        label: window.label ?? window.kind,
        kind: window.kind,
        usedPercent: window.usedPercent,
      })),
    },
  }) as unknown as ServerProvider;

describe("collectLowUsage", () => {
  it("warns about session and weekly windows under 15% left, lowest first", () => {
    const limits = collectLowUsage([
      [
        provider("Claude", [
          { kind: "session", usedPercent: 90 },
          { kind: "weekly", usedPercent: 50 },
          { kind: "monthly", usedPercent: 99 },
        ]),
        provider("Codex", [{ kind: "weekly", usedPercent: 97 }]),
      ],
    ]);
    expect(limits.map((limit) => [limit.provider, limit.window, limit.leftPercent])).toEqual([
      ["Codex", "weekly", 3],
      ["Claude", "session", 10],
    ]);
  });

  it("does not warn at exactly 15% left, for disabled providers, or twice for one account", () => {
    const claude = provider("Claude", [{ kind: "session", usedPercent: 92 }]);
    expect(
      collectLowUsage([
        [provider("Edge", [{ kind: "session", usedPercent: 85 }])],
        [provider("Off", [{ kind: "session", usedPercent: 99 }], false)],
        [claude],
        [claude],
      ]),
    ).toHaveLength(1);
  });
});

describe("describeOverlayRequest", () => {
  it("lets a live approval be answered and shows its command", () => {
    const request = describeOverlayRequest("approval", {
      approvals: [
        {
          requestId: "r1" as never,
          requestKind: "command",
          createdAt: "2026-12-02T00:00:00.000Z",
          detail: "git push",
          responseCapability: "live",
        },
      ],
      userInputs: [],
    });
    expect(request).toMatchObject({
      kind: "approval",
      requestId: "r1",
      detail: "git push",
      canRespond: true,
    });
  });

  it("shows the first question with its options, and only opens the thread", () => {
    const request = describeOverlayRequest("input", {
      approvals: [],
      userInputs: [
        {
          requestId: "r2" as never,
          createdAt: "2026-12-02T00:00:00.000Z",
          responseCapability: "live",
          dismissible: false,
          questions: [
            {
              id: "q",
              header: "Library",
              question: "Which library?",
              multiSelect: false,
              options: [
                { label: "A", description: "a" },
                { label: "B", description: "b" },
              ],
            },
          ],
        },
      ],
    });
    expect(request).toMatchObject({ text: "Which library?", detail: "A · B", canRespond: false });
  });

  it("falls back to a generic line for a subagent's request", () => {
    expect(describeOverlayRequest("approval", null)).toMatchObject({ canRespond: false });
  });
});
