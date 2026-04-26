"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("wuwa", {
  init: () => ipcRenderer.invoke("app:init"),
  chooseGamePath: () => ipcRenderer.invoke("config:setGamePath"),
  saveConfig: (patch) => ipcRenderer.invoke("config:save", patch),
  getStatus: () => ipcRenderer.invoke("status:get"),
  openFolder: () => ipcRenderer.invoke("game:openFolder"),
  revealExe: () => ipcRenderer.invoke("game:revealExe"),
  stopTask: () => ipcRenderer.invoke("task:stop"),
  download: (server) => ipcRenderer.invoke("task:download", server),
  sync: (forceMd5) => ipcRenderer.invoke("task:sync", forceMd5),
  checkout: (server, forceSync) => ipcRenderer.invoke("task:checkout", server, forceSync),
  predownload: () => ipcRenderer.invoke("task:predownload"),
  applyPredownload: () => ipcRenderer.invoke("task:applyPredownload"),
  repairLinuxIssue: () => ipcRenderer.invoke("task:repairLinuxIssue"),
  extractLog: (openBrowser) => ipcRenderer.invoke("log:extract", openBrowser),
  onTaskEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("task:event", listener);
    return () => ipcRenderer.removeListener("task:event", listener);
  },
});
