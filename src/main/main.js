"use strict";

const path = require("node:path");
const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { loadConfig, saveConfig } = require("./configStore");
const {
  CancelledError,
  SERVER_CONFIGS,
  WuwaManager,
  extractLogUrl,
  getStatus,
  openGameFolder,
  repairLinuxIssue,
  revealGameExecutable,
} = require("./manager");

let mainWindow = null;
let busy = false;
let currentCancellable = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 960,
    minHeight: 640,
    title: "Wuthering Waves Manager",
    backgroundColor: "#101418",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
}

async function currentGamePath() {
  const config = await loadConfig();
  return config.gamePath || "";
}

function sendEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("task:event", payload);
  }
}

async function runTask(name, fn) {
  if (busy) {
    throw new Error("已有任务正在运行");
  }
  busy = true;
  currentCancellable = null;
  sendEvent({ type: "task", state: "started", name });
  try {
    const result = await fn((cancellable) => {
      currentCancellable = cancellable;
    });
    sendEvent({ type: "task", state: "finished", name });
    return { ok: true, result };
  } catch (error) {
    if (error instanceof CancelledError || error.name === "CancelledError") {
      sendEvent({ type: "log", level: "warn", message: error.message });
      sendEvent({ type: "task", state: "stopped", name });
      return { ok: false, stopped: true, error: error.message };
    }
    sendEvent({
      type: "log",
      level: "error",
      message: error.message || String(error),
    });
    sendEvent({ type: "task", state: "failed", name });
    return { ok: false, error: error.message || String(error) };
  } finally {
    busy = false;
    currentCancellable = null;
  }
}

async function managerFor(server) {
  const gamePath = await currentGamePath();
  if (!gamePath) throw new Error("请先选择游戏目录");
  return new WuwaManager(gamePath, server, sendEvent);
}

ipcMain.handle("app:init", async () => {
  const config = await loadConfig();
  return {
    config,
    servers: SERVER_CONFIGS,
    status: await getStatus(config.gamePath),
  };
});

ipcMain.handle("config:setGamePath", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "选择鸣潮游戏安装目录",
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false };
  const config = await loadConfig();
  config.gamePath = result.filePaths[0];
  await saveConfig(config);
  return {
    ok: true,
    config,
    status: await getStatus(config.gamePath),
  };
});

ipcMain.handle("config:save", async (_event, patch) => {
  const config = { ...(await loadConfig()), ...patch };
  await saveConfig(config);
  return { ok: true, config };
});

ipcMain.handle("status:get", async () => {
  return getStatus(await currentGamePath());
});

ipcMain.handle("game:openFolder", async () => {
  const gamePath = await currentGamePath();
  if (!gamePath) return { ok: false, error: "未设置游戏目录" };
  await openGameFolder(gamePath);
  return { ok: true };
});

ipcMain.handle("game:revealExe", async () => {
  const gamePath = await currentGamePath();
  if (!gamePath) return { ok: false, error: "未设置游戏目录" };
  const exe = await revealGameExecutable(gamePath);
  return { ok: true, exe };
});

ipcMain.handle("task:stop", async () => {
  if (!busy || !currentCancellable) {
    return { ok: false, error: "当前没有可停止的任务" };
  }
  currentCancellable.cancel();
  return { ok: true };
});

ipcMain.handle("task:download", async (_event, server) => {
  return runTask(`download:${server}`, async (setCancellable) => {
    const manager = await managerFor(server);
    setCancellable(manager);
    await manager.downloadFull();
    return getStatus(await currentGamePath());
  });
});

ipcMain.handle("task:sync", async (_event, forceMd5) => {
  return runTask("sync", async (setCancellable) => {
    const status = await getStatus(await currentGamePath());
    const manager = await managerFor(status.server || "cn");
    setCancellable(manager);
    await manager.syncFiles(Boolean(forceMd5));
    return getStatus(await currentGamePath());
  });
});

ipcMain.handle("task:checkout", async (_event, server, forceSync) => {
  return runTask(`checkout:${server}`, async (setCancellable) => {
    const manager = await managerFor(server);
    setCancellable(manager);
    await manager.checkout(server, Boolean(forceSync));
    return getStatus(await currentGamePath());
  });
});

ipcMain.handle("task:predownload", async () => {
  return runTask("predownload", async (setCancellable) => {
    const status = await getStatus(await currentGamePath());
    const manager = await managerFor(status.server || "cn");
    setCancellable(manager);
    await manager.downloadPredownload();
    return getStatus(await currentGamePath());
  });
});

ipcMain.handle("task:applyPredownload", async () => {
  return runTask("applyPredownload", async (setCancellable) => {
    const status = await getStatus(await currentGamePath());
    const manager = await managerFor(status.server || "cn");
    setCancellable(manager);
    await manager.applyPredownload();
    return getStatus(await currentGamePath());
  });
});

ipcMain.handle("log:extract", async (_event, openBrowser) => {
  return runTask("extractLog", async () => {
    return extractLogUrl(await currentGamePath(), Boolean(openBrowser), sendEvent);
  });
});

ipcMain.handle("task:repairLinuxIssue", async () => {
  return runTask("repairLinuxIssue", async () => {
    const gamePath = await currentGamePath();
    if (!gamePath) throw new Error("请先选择游戏目录");
    return repairLinuxIssue(gamePath, sendEvent);
  });
});

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
