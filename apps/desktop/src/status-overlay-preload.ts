import { contextBridge, ipcRenderer } from "electron";

import {
  STATUS_OVERLAY_ACTION_CHANNEL,
  STATUS_OVERLAY_MOVE_CHANNEL,
  STATUS_OVERLAY_RESIZE_CHANNEL,
  STATUS_OVERLAY_SNAPSHOT_CHANNEL,
} from "./ipc/channels.ts";

// The overlay page is an inline data URL with no app code; this is all it can reach.
contextBridge.exposeInMainWorld("statusOverlay", {
  onSnapshot: (listener: (snapshot: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: unknown) => listener(snapshot);
    ipcRenderer.on(STATUS_OVERLAY_SNAPSHOT_CHANNEL, wrapped);
    return () => ipcRenderer.removeListener(STATUS_OVERLAY_SNAPSHOT_CHANNEL, wrapped);
  },
  resize: (size: { width: number; height: number; expanded: boolean }) =>
    ipcRenderer.send(STATUS_OVERLAY_RESIZE_CHANNEL, size),
  move: (delta: { dx: number; dy: number }) => ipcRenderer.send(STATUS_OVERLAY_MOVE_CHANNEL, delta),
  act: (action: unknown) => ipcRenderer.send(STATUS_OVERLAY_ACTION_CHANNEL, action),
});
