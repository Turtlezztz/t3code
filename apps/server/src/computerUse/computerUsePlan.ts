import * as Schema from "effect/Schema";

// Claude and GPT models downscale larger images, which would shift the coordinates they read off it.
const MAX_IMAGE_LONG_EDGE = 1280;
const MAX_IMAGE_SHORT_EDGE = 800;
const MAX_TEXT_CHUNK = 20;
const DRAG_STEPS = 30;

const Rect = { x: Schema.Number, y: Schema.Number, width: Schema.Number, height: Schema.Number };

export const MacInspection = Schema.Struct({
  screenRecording: Schema.Boolean,
  displays: Schema.Array(Schema.Struct({ name: Schema.String, ...Rect })),
  apps: Schema.Array(
    Schema.Struct({
      pid: Schema.Number,
      name: Schema.String,
      bundleId: Schema.String,
      active: Schema.Boolean,
    }),
  ),
  windows: Schema.Array(
    Schema.Struct({ id: Schema.Number, pid: Schema.Number, title: Schema.String, ...Rect }),
  ),
});
export type MacInspection = typeof MacInspection.Type;

export interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type CaptureTarget =
  | { readonly kind: "display"; readonly label: string; readonly bounds: ScreenRect }
  | {
      readonly kind: "window";
      readonly label: string;
      readonly windowId: number;
      readonly bounds: ScreenRect;
    };

/** Where the last screenshot came from, so its pixel coordinates map back to the screen. */
export interface CaptureGeometry {
  readonly label: string;
  readonly bounds: ScreenRect;
  readonly imageWidth: number;
  readonly imageHeight: number;
}

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export type InputStep =
  | { readonly type: "wait"; readonly seconds: number }
  | {
      readonly type: "mouse";
      readonly event: "move" | "down" | "up" | "drag";
      readonly button: "left" | "right";
      readonly x: number;
      readonly y: number;
      readonly clickState?: number;
    }
  | {
      readonly type: "key";
      readonly keyCode: number;
      readonly down: boolean;
      readonly flags: number;
    }
  | { readonly type: "text"; readonly text: string };

export type ComputerAction =
  | { readonly action: "click" | "double_click" | "right_click"; readonly at: ScreenPoint }
  | { readonly action: "drag"; readonly from: ScreenPoint; readonly to: ScreenPoint }
  | { readonly action: "type"; readonly text: string }
  | { readonly action: "key"; readonly key: string };

const listNames = (names: ReadonlyArray<string>) => {
  const unique = [...new Set(names.filter((name) => name.trim() !== ""))].sort();
  return unique.length === 0 ? "none" : unique.join(", ");
};

export function resolveCaptureTarget(
  inspection: MacInspection,
  input: { readonly app?: string | undefined; readonly display?: number | undefined },
): CaptureTarget | string {
  if (input.app === undefined) {
    const index = input.display ?? 1;
    const display = inspection.displays[index - 1];
    if (display === undefined) {
      return `No display ${index}. This Mac has ${inspection.displays.length} display${inspection.displays.length === 1 ? "" : "s"}.`;
    }
    const { name, ...bounds } = display;
    return { kind: "display", label: `display ${index} (${name})`, bounds };
  }
  const query = input.app.trim().toLowerCase();
  const exact = inspection.apps.filter(
    (app) => app.name.toLowerCase() === query || app.bundleId.toLowerCase() === query,
  );
  const matches =
    exact.length > 0
      ? exact
      : inspection.apps.filter((app) => app.name.toLowerCase().includes(query));
  if (matches.length === 0) {
    return `No running app named ${input.app}. Running apps: ${listNames(inspection.apps.map((app) => app.name))}.`;
  }
  const names = new Set(matches.map((app) => app.name));
  if (names.size > 1) {
    return `Several running apps match ${input.app}: ${listNames([...names])}. Pass the full name.`;
  }
  const pids = new Set(matches.map((app) => app.pid));
  // The window list is front to back, so the first is the app's frontmost window.
  const window = inspection.windows.find(
    (candidate) => pids.has(candidate.pid) && candidate.width > 1 && candidate.height > 1,
  );
  const name = matches[0]!.name;
  if (window === undefined) {
    return `${name} is running but has no window on screen. Open or unminimize one, or capture a display instead.`;
  }
  const { id, pid: _pid, title, ...bounds } = window;
  return {
    kind: "window",
    label: title === "" ? `${name} window` : `${name} window "${title}"`,
    windowId: id,
    bounds,
  };
}

/** Pixel size to send, at most the captured size and within the model limits. */
export function fitImageSize(width: number, height: number) {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  const scale = Math.min(1, MAX_IMAGE_LONG_EDGE / long, MAX_IMAGE_SHORT_EDGE / short);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((byte, index) => bytes[index] !== byte)) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** Maps a pixel in the last screenshot to global display points, or says why it cannot. */
export function toScreenPoint(
  geometry: CaptureGeometry,
  point: { readonly x: number; readonly y: number },
  name = "x, y",
): ScreenPoint | string {
  if (
    point.x < 0 ||
    point.y < 0 ||
    point.x > geometry.imageWidth ||
    point.y > geometry.imageHeight
  ) {
    return `${name} (${point.x}, ${point.y}) is outside the last screenshot, which is ${geometry.imageWidth}x${geometry.imageHeight} pixels of ${geometry.label}.`;
  }
  return {
    x: geometry.bounds.x + (point.x * geometry.bounds.width) / geometry.imageWidth,
    y: geometry.bounds.y + (point.y * geometry.bounds.height) / geometry.imageHeight,
  };
}

/** Maps global display points back to a pixel in the last screenshot, if it falls inside it. */
export function fromScreenPoint(
  geometry: CaptureGeometry,
  point: ScreenPoint,
): ScreenPoint | undefined {
  const { bounds } = geometry;
  if (
    point.x < bounds.x ||
    point.y < bounds.y ||
    point.x > bounds.x + bounds.width ||
    point.y > bounds.y + bounds.height
  ) {
    return undefined;
  }
  return {
    x: ((point.x - bounds.x) * geometry.imageWidth) / bounds.width,
    y: ((point.y - bounds.y) * geometry.imageHeight) / bounds.height,
  };
}

const MODIFIER_FLAGS: Readonly<Record<string, number>> = {
  cmd: 0x100000,
  command: 0x100000,
  meta: 0x100000,
  shift: 0x20000,
  alt: 0x80000,
  option: 0x80000,
  opt: 0x80000,
  ctrl: 0x40000,
  control: 0x40000,
};

// macOS virtual key codes (Carbon kVK_*); letters and symbols are ANSI key positions.
const KEY_CODES: Readonly<Record<string, number>> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  "1": 18,
  "2": 19,
  "3": 20,
  "4": 21,
  "6": 22,
  "5": 23,
  "=": 24,
  "9": 25,
  "7": 26,
  "-": 27,
  "8": 28,
  "0": 29,
  "]": 30,
  o: 31,
  u: 32,
  "[": 33,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  "'": 39,
  k: 40,
  ";": 41,
  "\\": 42,
  ",": 43,
  "/": 44,
  n: 45,
  m: 46,
  ".": 47,
  "`": 50,
  return: 36,
  enter: 36,
  tab: 48,
  space: 49,
  backspace: 51,
  delete: 51,
  escape: 53,
  esc: 53,
  forwarddelete: 117,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
};

export function parseKeyCombo(combo: string): { keyCode: number; flags: number } | string {
  const parts = combo
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  const keyName = parts.pop() ?? "";
  let flags = 0;
  for (const part of parts) {
    const flag = MODIFIER_FLAGS[part];
    if (flag === undefined) {
      return `Unknown modifier ${part} in ${combo}. Use cmd, shift, alt or ctrl.`;
    }
    flags |= flag;
  }
  const keyCode = KEY_CODES[keyName];
  if (keyCode === undefined) {
    return `Unknown key ${keyName === "" ? combo : keyName}. Use a letter, digit, return, tab, space, backspace, escape, an arrow (left, right, up, down), home, end, pageup, pagedown or f1 to f12. To enter text, use type.`;
  }
  return { keyCode, flags };
}

/** Splits text into chunks apps accept in one event, keeping surrogate pairs together. */
export function chunkText(text: string): ReadonlyArray<string> {
  const chunks: Array<string> = [];
  let current = "";
  for (const character of text) {
    if (current.length + character.length > MAX_TEXT_CHUNK) {
      chunks.push(current);
      current = "";
    }
    current += character;
  }
  if (current !== "") chunks.push(current);
  return chunks;
}

const pause = (seconds: number): InputStep => ({ type: "wait", seconds });

const keyPress = (keyCode: number, flags: number): ReadonlyArray<InputStep> => [
  { type: "key", keyCode, down: true, flags },
  { type: "key", keyCode, down: false, flags },
];

const RETURN_KEY = 36;

export function inputSteps(action: ComputerAction): ReadonlyArray<InputStep> {
  switch (action.action) {
    case "click":
    case "right_click": {
      const button = action.action === "click" ? "left" : "right";
      const { x, y } = action.at;
      return [
        { type: "mouse", event: "move", button, x, y },
        pause(0.05),
        { type: "mouse", event: "down", button, x, y, clickState: 1 },
        { type: "mouse", event: "up", button, x, y, clickState: 1 },
      ];
    }
    case "double_click": {
      const { x, y } = action.at;
      return [
        { type: "mouse", event: "move", button: "left", x, y },
        pause(0.05),
        { type: "mouse", event: "down", button: "left", x, y, clickState: 1 },
        { type: "mouse", event: "up", button: "left", x, y, clickState: 1 },
        { type: "mouse", event: "down", button: "left", x, y, clickState: 2 },
        { type: "mouse", event: "up", button: "left", x, y, clickState: 2 },
      ];
    }
    case "drag": {
      const { from, to } = action;
      const moves: Array<InputStep> = [];
      for (let step = 1; step <= DRAG_STEPS; step++) {
        const t = step / DRAG_STEPS;
        moves.push(
          {
            type: "mouse",
            event: "drag",
            button: "left",
            x: from.x + (to.x - from.x) * t,
            y: from.y + (to.y - from.y) * t,
          },
          pause(1 / 60),
        );
      }
      return [
        { type: "mouse", event: "move", button: "left", x: from.x, y: from.y },
        pause(0.05),
        { type: "mouse", event: "down", button: "left", x: from.x, y: from.y, clickState: 1 },
        pause(0.1),
        ...moves,
        pause(0.05),
        { type: "mouse", event: "up", button: "left", x: to.x, y: to.y, clickState: 1 },
      ];
    }
    case "type": {
      // A newline in a Unicode key event is not Return in most apps.
      const steps: Array<InputStep> = [];
      action.text.split(/\r\n|\r|\n/).forEach((line, index) => {
        if (index > 0) steps.push(...keyPress(RETURN_KEY, 0), pause(0.01));
        for (const chunk of chunkText(line)) steps.push({ type: "text", text: chunk }, pause(0.01));
      });
      return steps;
    }
    case "key": {
      const parsed = parseKeyCombo(action.key);
      return typeof parsed === "string" ? [] : keyPress(parsed.keyCode, parsed.flags);
    }
  }
}
