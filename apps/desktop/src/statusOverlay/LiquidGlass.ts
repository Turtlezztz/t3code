import type * as Electron from "electron";

/** Native Liquid Glass behind a window's web contents; see native/liquid-glass. */
export interface LiquidGlass {
  /** False when this macOS has no Liquid Glass or the call failed; use vibrancy then. */
  readonly attach: (window: Electron.BrowserWindow, cornerRadius: number) => boolean;
  readonly setCornerRadius: (window: Electron.BrowserWindow, cornerRadius: number) => void;
}

const LIBRARY = "t3-liquid-glass";

function windowHandle(window: Electron.BrowserWindow): bigint {
  // An NSView pointer on macOS.
  return BigInt.asIntN(64, window.getNativeWindowHandle().readBigUInt64LE(0));
}

/**
 * Loads the library, or resolves null where it cannot help: off macOS, before
 * macOS 26 (Darwin 25), or in a build without it.
 */
export async function loadLiquidGlass(input: {
  readonly platform: NodeJS.Platform;
  readonly kernelRelease: string;
  readonly libraryPath: string;
}): Promise<LiquidGlass | null> {
  if (input.platform !== "darwin" || Number.parseInt(input.kernelRelease, 10) < 25) return null;
  // A build without the library fails `open`, which lands in the catch below.
  try {
    const { DataType, load, open } = await import("ffi-rs");
    open({ library: LIBRARY, path: input.libraryPath });
    const call = (funcName: string, window: Electron.BrowserWindow, cornerRadius: number) =>
      load({
        library: LIBRARY,
        funcName,
        retType: DataType.I32,
        paramsType: [DataType.BigInt, DataType.Double],
        paramsValue: [windowHandle(window), cornerRadius],
      });
    return {
      attach: (window, cornerRadius) => {
        try {
          return call("t3_liquid_glass_attach", window, cornerRadius) === 1;
        } catch {
          return false;
        }
      },
      setCornerRadius: (window, cornerRadius) => {
        try {
          call("t3_liquid_glass_set_corner_radius", window, cornerRadius);
        } catch {
          // The window keeps its last shape.
        }
      },
    };
  } catch {
    return null;
  }
}
