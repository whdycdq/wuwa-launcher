"use strict";

const state = {
  config: {},
  busy: false,
  activeTask: null,
  progressMemory: {
    main: { percent: 0, message: "等待操作" },
    download: { percent: 0, message: "等待下载" },
    sync: { percent: 0, message: "等待修复" },
    predownload: { percent: 0, message: "等待预下载" },
  },
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

function setBusy(value) {
  state.busy = value;
  $$("button, select, input").forEach((node) => {
    if (node.id === "clearLogBtn" || node.id === "stopTaskBtn") return;
    node.disabled = value;
  });
  $("#stopTaskBtn").disabled = !value;
}

function addLog(message, level = "info") {
  const row = document.createElement("div");
  row.className = `log-entry ${level}`;
  const time = new Date().toLocaleTimeString();
  row.textContent = `[${time}] ${message}`;
  $("#logList").appendChild(row);
  $("#logList").scrollTop = $("#logList").scrollHeight;
}

function setProgress(percent, message) {
  if (Number.isFinite(percent)) {
    const safe = Math.max(0, Math.min(100, percent));
    $("#progressBar").style.width = `${safe}%`;
    state.progressMemory.main.percent = safe;
  }
  if (message) state.progressMemory.main.message = message;
  $("#progressText").textContent = message || state.progressMemory.main.message || "等待操作";
}

function setActionProgress(target, percent, message) {
  const bar = $(`#${target}ProgressBar`);
  const text = $(`#${target}ProgressText`);
  if (!bar || !text) return;
  if (Number.isFinite(percent)) {
    const safe = Math.max(0, Math.min(100, percent));
    bar.style.width = `${safe}%`;
    state.progressMemory[target].percent = safe;
  }
  if (message) state.progressMemory[target].message = message;
  text.textContent = message || state.progressMemory[target].message || "";
}

function resetActionProgress(target, message) {
  state.progressMemory[target] = { percent: 0, message };
  setActionProgress(target, 0, message);
}

function actionTargetForTask(taskName) {
  if (!taskName) return null;
  if (taskName.startsWith("download:")) return "download";
  if (taskName === "sync") return "sync";
  if (taskName === "predownload" || taskName === "applyPredownload") return "predownload";
  return null;
}

function actionTargetForProgress(event) {
  if (event.phase === "verify" && state.activeTask === "sync") return "sync";
  if (event.phase === "verify" && state.activeTask?.startsWith("download:")) return "download";
  if (event.phase === "verify" && state.activeTask === "predownload") return "predownload";
  if (event.phase === "download" && state.activeTask?.startsWith("download:")) return "download";
  if (event.phase === "download" && state.activeTask === "sync") return "sync";
  if (event.phase === "download" && state.activeTask === "predownload") return "predownload";
  if (event.phase === "verify-local" && state.activeTask?.startsWith("download:")) return "download";
  if (event.phase === "predownload-verify") return "predownload";
  if (event.phase === "apply") return "predownload";
  return actionTargetForTask(state.activeTask);
}

function setTaskState(text) {
  $("#taskState").textContent = text;
  $("#taskStateMirror").textContent = text;
}

function renderStatus(status) {
  $("#pathText").textContent = state.config.gamePath || "未选择";
  if (!status?.ok) {
    $("#serverText").textContent = "未知";
    $("#versionText").textContent = "未知";
    $("#appIdText").textContent = "未知";
    if (status?.message) addLog(status.message, "warn");
    return;
  }
  $("#serverText").textContent = status.serverLabel || status.server || "未知";
  $("#versionText").textContent = status.version || "未知";
  $("#appIdText").textContent = status.appId || "未知";
}

async function refreshStatus() {
  const status = await window.wuwa.getStatus();
  renderStatus(status);
}

async function handleTask(promise) {
  const response = await promise;
  if (!response.ok) {
    addLog(response.error || "任务失败", "error");
    return;
  }
  if (response.result?.url) {
    $("#logUrlOutput").value = response.result.url;
  } else if (typeof response.result === "string") {
    $("#logUrlOutput").value = response.result;
  } else if (response.result?.message && !response.result.server && !response.result.appId) {
    addLog(response.result.message, response.result.changed === false ? "warn" : "info");
  } else if (response.result) {
    renderStatus(response.result);
  }
  await refreshStatus();
}

function wireNavigation() {
  $("#viewTitle").textContent = "主页";
}

function wireActions() {
  $("#choosePathBtn").addEventListener("click", async () => {
    const result = await window.wuwa.chooseGamePath();
    if (result.ok) {
      state.config = result.config;
      renderStatus(result.status);
      addLog(`游戏目录已设置: ${result.config.gamePath}`);
    }
  });

  $("#openFolderBtn").addEventListener("click", () => handleTask(window.wuwa.openFolder()));
  $("#stopTaskBtn").addEventListener("click", async () => {
    $("#stopTaskBtn").disabled = true;
    setProgress(undefined, "正在停止任务，已下载的临时文件会保留");
    const result = await window.wuwa.stopTask();
    if (!result.ok) addLog(result.error || "停止失败", "warn");
  });
  $("#downloadBtn").addEventListener("click", () => {
    handleTask(window.wuwa.download($("#downloadServer").value));
  });
  $("#syncBtn").addEventListener("click", () => {
    handleTask(window.wuwa.sync($("#forceMd5Input").checked));
  });
  $("#predownloadBtn").addEventListener("click", () => handleTask(window.wuwa.predownload()));
  $("#applyPredownloadBtn").addEventListener("click", () => {
    const ok = confirm("确定合并预下载资源？这会覆盖当前游戏文件。");
    if (ok) handleTask(window.wuwa.applyPredownload());
  });
  $$(".server-button").forEach((button) => {
    button.addEventListener("click", () => {
      handleTask(window.wuwa.checkout(button.dataset.server, $("#forceSyncInput").checked));
    });
  });
  $("#extractLogBtn").addEventListener("click", () => {
    handleTask(window.wuwa.extractLog($("#openLogInput").checked));
  });
  $("#revealExeBtn").addEventListener("click", () => handleTask(window.wuwa.revealExe()));
  $("#repairLinuxBtn").addEventListener("click", () => {
    const ok = confirm("确定执行 Linux 问题修复？这会修改 KRSDKConfig.json。");
    if (ok) handleTask(window.wuwa.repairLinuxIssue());
  });
  $("#clearLogBtn").addEventListener("click", () => {
    $("#logList").textContent = "";
  });
}

function wireTaskEvents() {
  window.wuwa.onTaskEvent((event) => {
    if (event.type === "task") {
      if (event.state === "started") {
        state.activeTask = event.name;
        setBusy(true);
        setTaskState("运行中");
        setProgress(state.progressMemory.main.percent, `开始任务: ${event.name}`);
        const target = actionTargetForTask(event.name);
        if (target) setActionProgress(target, state.progressMemory[target].percent, "准备中");
      } else {
        setBusy(false);
        const stateText =
          event.state === "finished" ? "完成" : event.state === "stopped" ? "已停止" : "失败";
        setTaskState(stateText);
        if (event.state === "finished") setProgress(100, "任务完成");
        if (event.state === "stopped") setProgress(undefined, "已停止，可重新开始继续下载");
        const target = actionTargetForTask(event.name || state.activeTask);
        if (target) {
          const targetPercent =
            event.state === "finished" ? 100 : state.progressMemory[target].percent;
          const targetText =
            event.state === "finished" ? "完成" : event.state === "stopped" ? "已停止，可继续" : "失败";
          setActionProgress(target, targetPercent, targetText);
        }
        state.activeTask = null;
      }
      return;
    }

    if (event.type === "log") {
      addLog(event.message, event.level);
      return;
    }

    if (event.type === "progress") {
      let percent = 0;
      if (event.totalBytes) {
        percent = (event.bytes / event.totalBytes) * 100;
      } else if (event.total) {
        percent = (event.current / event.total) * 100;
      }
      setProgress(percent, event.message);
      const target = actionTargetForProgress(event);
      if (target) setActionProgress(target, percent, event.message);
    }
  });
}

async function init() {
  wireNavigation();
  wireActions();
  wireTaskEvents();
  const data = await window.wuwa.init();
  state.config = data.config || {};
  renderStatus(data.status);
  resetActionProgress("download", "等待下载");
  resetActionProgress("sync", "等待修复");
  resetActionProgress("predownload", "等待预下载");
  addLog("应用已启动");
}

init().catch((error) => addLog(error.message || String(error), "error"));
