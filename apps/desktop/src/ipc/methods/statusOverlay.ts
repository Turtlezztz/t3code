import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { StatusOverlayAction, StatusOverlaySnapshot } from "@t3tools/contracts";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { m } from "../../i18n/messages.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { loadLiquidGlass } from "../../statusOverlay/LiquidGlass.ts";
import { buildStatusOverlayDataUrl } from "../../statusOverlay/StatusOverlayPage.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import {
  STATUS_OVERLAY_ACTION_CHANNEL,
  STATUS_OVERLAY_MOVE_CHANNEL,
  STATUS_OVERLAY_PUBLISH_CHANNEL,
  STATUS_OVERLAY_RESIZE_CHANNEL,
  STATUS_OVERLAY_SNAPSHOT_CHANNEL,
} from "../channels.ts";

const TOP_MARGIN = 8;
const MAX_WIDTH = 380;
const MAX_HEIGHT = 620;

const ResizeRequest = Schema.Struct({
  width: Schema.Number,
  height: Schema.Number,
  expanded: Schema.Boolean,
});
const decodeResize = Schema.decodeUnknownOption(ResizeRequest);
const decodeMove = Schema.decodeUnknownOption(
  Schema.Struct({ dx: Schema.Number, dy: Schema.Number }),
);
const decodeAction = Schema.decodeUnknownOption(StatusOverlayAction);

function overlayCopy() {
  return {
    noChats: m(msg("No active chats")),
    needsApproval: m(msg("Needs approval")),
    needsAnswer: m(msg("Needs answer")),
    working: m(msg("Working")),
    waiting: m(msg("Waiting")),
    failed: m(msg("Failed")),
    limited: m(msg("Out of usage")),
    done: m(msg("Done")),
    allow: m(msg("Allow")),
    deny: m(msg("Deny")),
    open: m(msg("Open")),
    chats: m(msg("Chats")),
    limits: m(msg("Usage running low")),
    session: m(msg("session")),
    weekly: m(msg("weekly")),
    left: m(msg("left")),
    resets: m(msg("resets in")),
    hide: m(msg("Hide overlay")),
    more: m(msg("{count} more"), { count: "{count}" }),
    needYou: m(msg("{count} waiting on you"), { count: "{count}" }),
  };
}

/**
 * A floating pill the main window's renderer feeds with every chat's status, so
 * approvals and low usage are visible while T3 Code is behind other apps.
 */
export const installStatusOverlay = Effect.fn("desktop.ipc.installStatusOverlay")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const platform = environment.platform;
  const kernelRelease = yield* HostProcess.KernelRelease;
  const preloadPath = environment.path.join(environment.dirname, "status-overlay-preload.cjs");
  const glass = yield* Effect.promise(() =>
    loadLiquidGlass({
      platform,
      kernelRelease,
      libraryPath: environment.isPackaged
        ? environment.path.join(
            environment.resourcesPath,
            "liquid-glass",
            "libt3-liquid-glass.dylib",
          )
        : environment.path.join(
            environment.rootDir,
            "native",
            "liquid-glass",
            "build",
            environment.processArch,
            "libt3-liquid-glass.dylib",
          ),
    }),
  );

  let overlay: Electron.BrowserWindow | null = null;
  let loaded = false;
  let latest: StatusOverlaySnapshot | null = null;
  let feeder: Electron.WebContents | null = null;

  // The top center of the overlay; it grows around this point and the user can drag it.
  let anchor: Electron.Point | null = null;
  let size = { width: 60, height: 26 };

  const anchorBounds = (width: number, height: number): Electron.Rectangle => {
    const w = Math.round(Math.min(MAX_WIDTH, Math.max(40, width)));
    const h = Math.round(Math.min(MAX_HEIGHT, Math.max(20, height)));
    const primary = Electron.screen.getPrimaryDisplay().workArea;
    const point = anchor ?? {
      x: Math.round(primary.x + primary.width / 2),
      y: primary.y + TOP_MARGIN,
    };
    // Grown near an edge, the overlay shifts to stay on the display rather than moving its anchor.
    const area = Electron.screen.getDisplayNearestPoint(point).workArea;
    const clamp = (value: number, min: number, max: number) =>
      Math.round(Math.min(Math.max(value, min), Math.max(min, max)));
    return {
      x: clamp(point.x - w / 2, area.x, area.x + area.width - w),
      y: clamp(point.y, area.y, area.y + area.height - h),
      width: w,
      height: h,
    };
  };

  const destroy = () => {
    const window = overlay;
    overlay = null;
    loaded = false;
    if (window !== null && !window.isDestroyed()) window.destroy();
  };

  const ensureOverlay = (): Electron.BrowserWindow => {
    if (overlay !== null && !overlay.isDestroyed()) return overlay;
    const window = new Electron.BrowserWindow({
      ...anchorBounds(size.width, size.height),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      ...(platform === "darwin"
        ? {
            type: "panel" as const,
            // Liquid Glass replaces vibrancy when the native library attaches below.
            ...(glass === null ? { vibrancy: "popover" as const } : {}),
            visualEffectState: "active" as const,
            roundedCorners: true,
          }
        : {}),
      ...(platform === "win32" ? { backgroundMaterial: "acrylic" as const } : {}),
      webPreferences: {
        preload: preloadPath,
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    window.setAlwaysOnTop(true, platform === "darwin" ? "floating" : "normal");
    const nativeGlass = glass !== null && glass.attach(window, 17);
    if (glass !== null && !nativeGlass) window.setVibrancy("popover");
    if (platform === "darwin") {
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        // Electron's temporary UIElement transformation would remove the app from the Dock.
        skipTransformProcessType: true,
      });
    }
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.once("did-finish-load", () => {
      loaded = true;
      if (latest !== null) window.webContents.send(STATUS_OVERLAY_SNAPSHOT_CHANNEL, latest);
    });
    window.once("closed", () => {
      if (overlay === window) {
        overlay = null;
        loaded = false;
      }
    });
    void window.loadURL(buildStatusOverlayDataUrl(overlayCopy(), { nativeGlass }));
    overlay = window;
    return window;
  };

  const isOverlaySender = (event: Electron.IpcMainEvent) =>
    overlay !== null && !overlay.isDestroyed() && event.sender.id === overlay.webContents.id;

  const onResize = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!isOverlaySender(event) || overlay === null) return;
    const request = Option.getOrNull(decodeResize(raw));
    if (request === null) return;
    size = { width: request.width, height: request.height };
    const bounds = anchorBounds(size.width, size.height);
    // A capsule when collapsed, a rounded card when open, matching the page.
    glass?.setCornerRadius(overlay, request.expanded ? 18 : bounds.height / 2);
    overlay.setBounds(bounds, platform === "darwin");
    if (!overlay.isVisible()) overlay.showInactive();
  };

  const onMove = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!isOverlaySender(event) || overlay === null) return;
    const delta = Option.getOrNull(decodeMove(raw));
    if (delta === null) return;
    const current = overlay.getBounds();
    anchor = {
      x: Math.round(current.x + current.width / 2 + delta.dx),
      y: Math.round(current.y + delta.dy),
    };
    const bounds = anchorBounds(size.width, size.height);
    // Dragging into an edge stops at it, so dragging back moves at once.
    anchor = { x: Math.round(bounds.x + bounds.width / 2), y: bounds.y };
    overlay.setBounds(bounds, false);
  };

  const onAction = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (!isOverlaySender(event)) return;
    const action = Option.getOrNull(decodeAction(raw));
    if (action === null) return;
    // The renderer that feeds the overlay owns threads, settings and navigation.
    if (feeder !== null && !feeder.isDestroyed())
      feeder.send(STATUS_OVERLAY_ACTION_CHANNEL, action);
  };

  Electron.ipcMain.on(STATUS_OVERLAY_RESIZE_CHANNEL, onResize);
  Electron.ipcMain.on(STATUS_OVERLAY_MOVE_CHANNEL, onMove);
  Electron.ipcMain.on(STATUS_OVERLAY_ACTION_CHANNEL, onAction);

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: STATUS_OVERLAY_PUBLISH_CHANNEL,
      payload: Schema.NullOr(StatusOverlaySnapshot),
      result: Schema.Void,
      handler: (snapshot) =>
        Effect.flatMap(electronWindow.main, (main) =>
          Effect.sync(() => {
            latest = snapshot;
            if (snapshot === null) {
              destroy();
              return;
            }
            // A reload or closed main window stops the feed, so the overlay must not go stale.
            const contents = Option.isSome(main) ? main.value.webContents : null;
            if (contents !== null && contents !== feeder) {
              feeder = contents;
              const stop = () => {
                if (feeder === contents) {
                  feeder = null;
                  latest = null;
                  destroy();
                }
              };
              contents.once("destroyed", stop);
              contents.once("did-start-navigation", (details) => {
                if (details.isMainFrame && !details.isSameDocument) stop();
              });
            }
            const window = ensureOverlay();
            if (loaded) window.webContents.send(STATUS_OVERLAY_SNAPSHOT_CHANNEL, snapshot);
          }),
        ),
    }),
  );

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      Electron.ipcMain.removeListener(STATUS_OVERLAY_RESIZE_CHANNEL, onResize);
      Electron.ipcMain.removeListener(STATUS_OVERLAY_MOVE_CHANNEL, onMove);
      Electron.ipcMain.removeListener(STATUS_OVERLAY_ACTION_CHANNEL, onAction);
      destroy();
    }),
  );
});
