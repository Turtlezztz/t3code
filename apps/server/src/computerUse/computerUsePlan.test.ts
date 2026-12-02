import { describe, expect, it } from "vite-plus/test";

import {
  type CaptureGeometry,
  chunkText,
  fitImageSize,
  inputSteps,
  type MacInspection,
  parseKeyCombo,
  pngSize,
  fromScreenPoint,
  resolveCaptureTarget,
  toScreenPoint,
} from "./computerUsePlan.ts";

const inspection: MacInspection = {
  screenRecording: true,
  displays: [
    { name: "Built-in", x: 0, y: 0, width: 1512, height: 982 },
    { name: "Studio Display", x: 1512, y: -200, width: 2560, height: 1440 },
  ],
  apps: [
    { pid: 10, name: "Safari", bundleId: "com.apple.Safari", active: true },
    { pid: 11, name: "Notes", bundleId: "com.apple.Notes", active: false },
    { pid: 12, name: "Safari Technology Preview", bundleId: "com.apple.SafariTP", active: false },
    { pid: 13, name: "Music", bundleId: "com.apple.Music", active: false },
  ],
  windows: [
    { id: 90, pid: 11, title: "", x: 0, y: 0, width: 1, height: 1 },
    { id: 91, pid: 11, title: "Groceries", x: 100, y: 80, width: 800, height: 600 },
    { id: 92, pid: 11, title: "Older note", x: 120, y: 90, width: 800, height: 600 },
    { id: 93, pid: 10, title: "", x: 0, y: 25, width: 1512, height: 957 },
  ],
};

describe("resolveCaptureTarget", () => {
  it("picks displays by number and an app's frontmost real window by name or bundle id", () => {
    expect(resolveCaptureTarget(inspection, {})).toEqual({
      kind: "display",
      label: "display 1 (Built-in)",
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
    });
    expect(resolveCaptureTarget(inspection, { display: 2 })).toMatchObject({
      bounds: { x: 1512, y: -200 },
    });
    expect(resolveCaptureTarget(inspection, { app: "com.apple.notes" })).toEqual({
      kind: "window",
      label: 'Notes window "Groceries"',
      windowId: 91,
      bounds: { x: 100, y: 80, width: 800, height: 600 },
    });
    // An exact name wins over a longer name that contains it.
    expect(resolveCaptureTarget(inspection, { app: "safari" })).toMatchObject({ windowId: 93 });
  });

  it("explains what to pass instead", () => {
    expect(resolveCaptureTarget(inspection, { display: 3 })).toBe(
      "No display 3. This Mac has 2 displays.",
    );
    expect(resolveCaptureTarget(inspection, { app: "Figma" })).toBe(
      "No running app named Figma. Running apps: Music, Notes, Safari, Safari Technology Preview.",
    );
    expect(resolveCaptureTarget(inspection, { app: "Music" })).toBe(
      "Music is running but has no window on screen. Open or unminimize one, or capture a display instead.",
    );
    expect(
      resolveCaptureTarget(
        { ...inspection, apps: inspection.apps.filter((app) => app.name !== "Safari") },
        { app: "saf" },
      ),
    ).toBe(
      "Safari Technology Preview is running but has no window on screen. Open or unminimize one, or capture a display instead.",
    );
  });
});

describe("screenshot geometry", () => {
  it("fits Retina captures inside the model limits without upscaling", () => {
    expect(fitImageSize(3024, 1964)).toEqual({ width: 1232, height: 800 });
    expect(fitImageSize(5120, 1440)).toEqual({ width: 1280, height: 360 });
    expect(fitImageSize(640, 480)).toEqual({ width: 640, height: 480 });
  });

  it("reads PNG dimensions and rejects other bytes", () => {
    const header = new Uint8Array(24);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(header.buffer).setUint32(16, 1232);
    new DataView(header.buffer).setUint32(20, 800);
    expect(pngSize(header)).toEqual({ width: 1232, height: 800 });
    expect(pngSize(new TextEncoder().encode("GIF89a-not-a-png-at-all"))).toBeUndefined();
  });

  it("maps screenshot pixels to global display points", () => {
    const secondDisplay: CaptureGeometry = {
      label: "display 2 (Studio Display)",
      bounds: { x: 1512, y: -200, width: 2560, height: 1440 },
      imageWidth: 1280,
      imageHeight: 720,
    };
    expect(toScreenPoint(secondDisplay, { x: 640, y: 360 })).toEqual({ x: 2792, y: 520 });
    expect(toScreenPoint(secondDisplay, { x: 1281, y: 10 })).toBe(
      "x, y (1281, 10) is outside the last screenshot, which is 1280x720 pixels of display 2 (Studio Display).",
    );
  });

  it("maps a user's click back to screenshot pixels only when it lands inside it", () => {
    const secondDisplay: CaptureGeometry = {
      label: "display 2 (Studio Display)",
      bounds: { x: 1512, y: -200, width: 2560, height: 1440 },
      imageWidth: 1280,
      imageHeight: 720,
    };
    expect(fromScreenPoint(secondDisplay, { x: 2792, y: 520 })).toEqual({ x: 640, y: 360 });
    expect(fromScreenPoint(secondDisplay, { x: 700, y: 400 })).toBeUndefined();
  });
});

describe("parseKeyCombo", () => {
  it.each([
    ["return", { keyCode: 36, flags: 0 }],
    ["Cmd+Shift+T", { keyCode: 17, flags: 0x120000 }],
    ["ctrl + alt + left", { keyCode: 123, flags: 0xc0000 }],
  ])("parses %s", (combo, expected) => {
    expect(parseKeyCombo(combo)).toEqual(expected);
  });

  it("names the unknown part", () => {
    expect(parseKeyCombo("hyper+a")).toBe(
      "Unknown modifier hyper in hyper+a. Use cmd, shift, alt or ctrl.",
    );
    expect(parseKeyCombo("cmd+é")).toMatch(/^Unknown key é\./);
  });
});

describe("inputSteps", () => {
  it("types long text in chunks, keeps emoji whole and presses Return for newlines", () => {
    expect(chunkText(`${"a".repeat(19)}😀b`)).toEqual(["a".repeat(19), "😀b"]);
    const steps = inputSteps({ action: "type", text: "hi\r\nthere" });
    expect(steps.filter((step) => step.type !== "wait")).toEqual([
      { type: "text", text: "hi" },
      { type: "key", keyCode: 36, down: true, flags: 0 },
      { type: "key", keyCode: 36, down: false, flags: 0 },
      { type: "text", text: "there" },
    ]);
  });

  it("double-clicks with a second click count and drags through the path to its end", () => {
    const double = inputSteps({ action: "double_click", at: { x: 5, y: 6 } });
    expect(
      double.flatMap((step) =>
        step.type === "mouse" && step.event === "down" ? [step.clickState] : [],
      ),
    ).toEqual([1, 2]);

    const drag = inputSteps({ action: "drag", from: { x: 0, y: 0 }, to: { x: 100, y: 50 } });
    const mouse = drag.filter((step) => step.type === "mouse");
    expect(mouse[1]).toMatchObject({ event: "down", x: 0, y: 0 });
    expect(mouse.at(-2)).toMatchObject({ event: "drag", x: 100, y: 50 });
    expect(mouse.at(-1)).toMatchObject({ event: "up", x: 100, y: 50 });
  });
});
