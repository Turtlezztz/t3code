import type { ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import {
  type CaptureGeometry,
  type ComputerAction,
  fitImageSize,
  inputSteps,
  MacInspection,
  parseKeyCombo,
  pngSize,
  resolveCaptureTarget,
  type ScreenPoint,
  toScreenPoint,
} from "./computerUsePlan.ts";
import { MAC_INPUT_SCRIPT, MAC_INSPECT_SCRIPT, MAC_POINTER_SCRIPT } from "./macScripts.ts";

const OSASCRIPT = "/usr/bin/osascript";
const SCREENCAPTURE = "/usr/sbin/screencapture";
const SIPS = "/usr/bin/sips";
const POINTER_SECONDS = 4;
// A point soon after another glides from it, so the user can follow the pointer.
const POINTER_GLIDE_WINDOW_MS = 10_000;
const MAX_REMEMBERED_THREADS = 256;

export class ComputerUseError extends Schema.TaggedError<ComputerUseError>()("ComputerUseError", {
  reason: Schema.Literals(["unsupported", "permission", "invalid", "failed"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const SCREEN_RECORDING_DENIED =
  "macOS has not let T3 Code see the screen. Ask the user to allow T3 Code in System Settings → Privacy & Security → Screen & System Audio Recording, then quit and reopen T3 Code.";
const ACCESSIBILITY_DENIED =
  "macOS has not let T3 Code control the mouse and keyboard. Ask the user to allow T3 Code in System Settings → Privacy & Security → Accessibility, then try again.";
const NO_SCREENSHOT =
  "Call computer_screenshot first. Coordinates are pixels in the last screenshot of this thread.";

export interface ComputerScreenshotInput {
  readonly threadId: ThreadId;
  /** App name or bundle id; captures its frontmost window. */
  readonly app?: string | undefined;
  /** 1-based display number. Ignored with `app`. */
  readonly display?: number | undefined;
}

export interface ComputerScreenshot {
  readonly target: string;
  readonly displayCount: number;
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** Coordinates are pixels in this thread's last screenshot. */
export interface ComputerActInput {
  readonly threadId: ThreadId;
  readonly action: "click" | "double_click" | "right_click" | "drag" | "type" | "key";
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly toX?: number | undefined;
  readonly toY?: number | undefined;
  readonly text?: string | undefined;
  readonly key?: string | undefined;
}

export interface ComputerPointInput {
  readonly threadId: ThreadId;
  readonly x: number;
  readonly y: number;
  readonly label?: string | undefined;
}

export class ComputerUse extends Context.Service<
  ComputerUse,
  {
    readonly screenshot: (
      input: ComputerScreenshotInput,
    ) => Effect.Effect<ComputerScreenshot, ComputerUseError>;
    readonly act: (input: ComputerActInput) => Effect.Effect<string, ComputerUseError>;
    readonly point: (input: ComputerPointInput) => Effect.Effect<string, ComputerUseError>;
  }
>()("t3/computerUse/ComputerUse") {}

const invalid = (detail: string) => new ComputerUseError({ reason: "invalid", detail });
const failed = (detail: string) => new ComputerUseError({ reason: "failed", detail });
const decodeInspection = Schema.decodeUnknownEffect(Schema.fromJsonString(MacInspection));

const formatPoint = (x: number, y: number) => `(${Math.round(x)}, ${Math.round(y)})`;

const make = Effect.fn("ComputerUse.make")(function* () {
  const platform = yield* HostProcess.Platform;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pointer = yield* FiberHandle.make<void, never>();
  const geometries = new Map<ThreadId, CaptureGeometry>();
  let lastPoint: (ScreenPoint & { readonly at: number }) | undefined;

  const requireMac =
    platform === "darwin"
      ? Effect.void
      : Effect.fail(
          new ComputerUseError({
            reason: "unsupported",
            detail: "Computer use works only when T3 Code's server runs on macOS.",
          }),
        );

  const run = (command: string, args: ReadonlyArray<string>, timeout: Duration.Input) =>
    processRunner.run({ command, args, timeout }).pipe(
      Effect.mapError((error) => failed(`${path.basename(command)} failed: ${error.message}`)),
      Effect.flatMap((output) =>
        output.code === 0
          ? Effect.succeed(output.stdout.trim())
          : Effect.fail(
              failed(
                `${path.basename(command)} exited with ${String(output.code)}: ${output.stderr.trim().slice(0, 500)}`,
              ),
            ),
      ),
    );

  const osascript = (script: string, input: unknown, timeout: Duration.Input = "15 seconds") =>
    run(OSASCRIPT, ["-l", "JavaScript", "-e", script, JSON.stringify(input)], timeout);

  const remember = (threadId: ThreadId, geometry: CaptureGeometry) => {
    geometries.delete(threadId);
    geometries.set(threadId, geometry);
    if (geometries.size > MAX_REMEMBERED_THREADS) {
      geometries.delete(geometries.keys().next().value!);
    }
  };

  const geometryOf = (threadId: ThreadId) => {
    const geometry = geometries.get(threadId);
    return geometry === undefined ? Effect.fail(invalid(NO_SCREENSHOT)) : Effect.succeed(geometry);
  };

  const screenPoint = (
    geometry: CaptureGeometry,
    point: { readonly x?: number | undefined; readonly y?: number | undefined },
    name: string,
  ) => {
    if (point.x === undefined || point.y === undefined) {
      return Effect.fail(invalid(`Pass ${name}.`));
    }
    const mapped = toScreenPoint(geometry, { x: point.x, y: point.y }, name);
    return typeof mapped === "string" ? Effect.fail(invalid(mapped)) : Effect.succeed(mapped);
  };

  const screenshot = Effect.fn("ComputerUse.screenshot")(function* (
    input: ComputerScreenshotInput,
  ) {
    yield* requireMac;
    const inspection = yield* osascript(MAC_INSPECT_SCRIPT, {
      windows: input.app !== undefined,
    }).pipe(
      Effect.flatMap(decodeInspection),
      Effect.mapError((error) =>
        error._tag === "ComputerUseError"
          ? error
          : failed(`macOS returned an unreadable screen list: ${error.message}`),
      ),
    );
    if (!inspection.screenRecording) {
      return yield* new ComputerUseError({ reason: "permission", detail: SCREEN_RECORDING_DENIED });
    }
    const target = resolveCaptureTarget(inspection, input);
    if (typeof target === "string") return yield* invalid(target);

    return yield* Effect.gen(function* () {
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-computer-" });
      const captured = path.join(directory, "capture.png");
      const { x, y, width, height } = target.bounds;
      yield* run(
        SCREENCAPTURE,
        target.kind === "window"
          ? ["-x", "-o", "-l", String(target.windowId), "-t", "png", captured]
          : ["-x", "-R", `${x},${y},${width},${height}`, "-t", "png", captured],
        "15 seconds",
      );
      let png = yield* fileSystem.readFile(captured);
      let size = pngSize(png);
      if (size === undefined) return yield* failed("screencapture did not write a PNG.");
      const fitted = fitImageSize(size.width, size.height);
      if (fitted.width !== size.width || fitted.height !== size.height) {
        const resized = path.join(directory, "resized.png");
        yield* run(
          SIPS,
          [
            "--resampleHeightWidth",
            String(fitted.height),
            String(fitted.width),
            captured,
            "--out",
            resized,
          ],
          "15 seconds",
        );
        png = yield* fileSystem.readFile(resized);
        size = pngSize(png);
        if (size === undefined) return yield* failed("sips did not write a PNG.");
      }
      remember(input.threadId, {
        label: target.label,
        bounds: target.bounds,
        imageWidth: size.width,
        imageHeight: size.height,
      });
      return {
        target: target.label,
        displayCount: inspection.displays.length,
        png,
        width: size.width,
        height: size.height,
      } satisfies ComputerScreenshot;
    }).pipe(
      Effect.scoped,
      Effect.catchTags({
        PlatformError: (error) =>
          Effect.fail(failed(`Could not read the screenshot: ${error.message}`)),
      }),
    );
  });

  const act = Effect.fn("ComputerUse.act")(function* (input: ComputerActInput) {
    yield* requireMac;
    let action: ComputerAction;
    let done: string;
    switch (input.action) {
      case "click":
      case "double_click":
      case "right_click": {
        const geometry = yield* geometryOf(input.threadId);
        const at = yield* screenPoint(geometry, input, "x and y");
        action = { action: input.action, at };
        const verb = {
          click: "Clicked",
          double_click: "Double-clicked",
          right_click: "Right-clicked",
        };
        done = `${verb[input.action]} ${formatPoint(input.x!, input.y!)} on ${geometry.label}.`;
        break;
      }
      case "drag": {
        const geometry = yield* geometryOf(input.threadId);
        const from = yield* screenPoint(geometry, input, "x and y");
        const to = yield* screenPoint(geometry, { x: input.toX, y: input.toY }, "toX and toY");
        action = { action: "drag", from, to };
        done = `Dragged from ${formatPoint(input.x!, input.y!)} to ${formatPoint(input.toX!, input.toY!)} on ${geometry.label}.`;
        break;
      }
      case "type": {
        if (input.text === undefined || input.text === "") return yield* invalid("Pass text.");
        action = { action: "type", text: input.text };
        done = `Typed ${input.text.length} characters.`;
        break;
      }
      case "key": {
        if (input.key === undefined) return yield* invalid("Pass key, such as return or cmd+s.");
        const parsed = parseKeyCombo(input.key);
        if (typeof parsed === "string") return yield* invalid(parsed);
        action = { action: "key", key: input.key };
        done = `Pressed ${input.key}.`;
        break;
      }
    }
    const steps = inputSteps(action);
    const result = yield* osascript(
      MAC_INPUT_SCRIPT,
      steps,
      `${15 + Math.ceil(steps.length / 50)} seconds` as const,
    );
    if (result === "permission") {
      return yield* new ComputerUseError({ reason: "permission", detail: ACCESSIBILITY_DENIED });
    }
    return `${done} Take a screenshot to see the result.`;
  });

  const point = Effect.fn("ComputerUse.point")(function* (input: ComputerPointInput) {
    yield* requireMac;
    const geometry = yield* geometryOf(input.threadId);
    const at = yield* screenPoint(geometry, input, "x and y");
    const now = yield* Clock.currentTimeMillis;
    const from =
      lastPoint !== undefined && now - lastPoint.at < POINTER_GLIDE_WINDOW_MS
        ? { fromX: lastPoint.x, fromY: lastPoint.y }
        : {};
    lastPoint = { ...at, at: now };
    // The handle interrupts the previous pointer, which stops its osascript.
    yield* FiberHandle.run(
      pointer,
      osascript(
        MAC_POINTER_SCRIPT,
        { x: at.x, y: at.y, label: input.label, seconds: POINTER_SECONDS, ...from },
        `${POINTER_SECONDS + 10} seconds` as const,
      ).pipe(
        Effect.asVoid,
        Effect.catch((error) => Effect.logWarning("computer use pointer failed", { error })),
      ),
    );
    return `Pointing at ${formatPoint(input.x, input.y)} on ${geometry.label} for ${POINTER_SECONDS} seconds.`;
  });

  return ComputerUse.of({ screenshot, act, point });
});

export const layer = Layer.effect(ComputerUse, make()).pipe(Layer.provide(ProcessRunner.layer));
