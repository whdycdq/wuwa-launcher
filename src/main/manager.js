"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { shell } = require("electron");
const { APP_ID_TO_SERVER, SERVER_CONFIGS, SERVER_DIFF_FILES } = require("./constants");

class WWError extends Error {}

class CancelledError extends WWError {
  constructor() {
    super("任务已停止，可重新开始以继续未完成的下载");
    this.name = "CancelledError";
  }
}

function toPosixPath(value) {
  return value.split(path.sep).join("/");
}

function joinUrl(base, suffix) {
  return new URL(suffix.replace(/^\/+/, ""), base.endsWith("/") ? base : `${base}/`).toString();
}

function quoteUrl(value) {
  const parsed = new URL(value);
  parsed.pathname = parsed.pathname
    .split("/")
    .map((part) => encodeURIComponent(decodeURIComponent(part)))
    .join("/");
  return parsed.toString();
}

async function pathExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(await fsp.readFile(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
}

async function parallelMap(items, workerCount, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(workerCount, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function md5File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("md5");
    const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

class Md5Cache {
  constructor(gameRoot) {
    this.gameRoot = gameRoot;
    this.cachePath = path.join(gameRoot, "wwm_md5_cache.json");
    this.cache = {};
    this.updated = false;
  }

  async load() {
    this.cache = (await readJson(this.cachePath, {})) || {};
  }

  async save() {
    if (this.updated) {
      await writeJson(this.cachePath, this.cache);
    }
  }

  clear(filePath) {
    const rel = toPosixPath(path.relative(this.gameRoot, filePath));
    delete this.cache[rel];
    this.updated = true;
  }

  async get(filePath) {
    if (!(await pathExists(filePath))) return null;
    const rel = toPosixPath(path.relative(this.gameRoot, filePath));
    const stat = await fsp.stat(filePath);
    const cached = this.cache[rel];
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.md5;
    }
    const md5 = await md5File(filePath);
    this.cache[rel] = { mtimeMs: stat.mtimeMs, size: stat.size, md5 };
    this.updated = true;
    return md5;
  }
}

class WuwaManager {
  constructor(gameFolder, serverType, emit = () => {}) {
    if (!SERVER_CONFIGS[serverType]) {
      throw new WWError(`无效服务器: ${serverType}`);
    }
    this.gameFolder = path.resolve(gameFolder);
    this.serverType = serverType;
    this.config = SERVER_CONFIGS[serverType];
    this.emit = emit;
    this.cache = new Md5Cache(this.gameFolder);
    this.launcherInfoValue = null;
    this.cdnNodeValue = null;
    this.gameIndexValue = null;
    this.abortController = new AbortController();
  }

  cancel() {
    this.abortController.abort();
  }

  throwIfCancelled() {
    if (this.abortController.signal.aborted) {
      throw new CancelledError();
    }
  }

  log(message, level = "info") {
    this.emit({ type: "log", level, message });
  }

  progress(payload) {
    this.emit({ type: "progress", ...payload });
  }

  async launcherInfo() {
    if (!this.launcherInfoValue) {
      this.log(`正在获取 ${this.config.label} 配置`);
      this.launcherInfoValue = await this.httpJson(this.config.apiUrl);
    }
    return this.launcherInfoValue;
  }

  async cdnNode() {
    if (!this.cdnNodeValue) {
      const info = await this.launcherInfo();
      const nodes = info.default?.cdnList || [];
      const valid = nodes.filter((node) => node.K1 === 1 && node.K2 === 1);
      if (!valid.length) throw new WWError("没有可用 CDN 节点");
      valid.sort((a, b) => Number(b.P || 0) - Number(a.P || 0));
      this.cdnNodeValue = valid[0].url;
      this.log(`使用 CDN: ${this.cdnNodeValue}`);
    }
    return this.cdnNodeValue;
  }

  async gameIndex() {
    if (!this.gameIndexValue) {
      const info = await this.launcherInfo();
      const cdn = await this.cdnNode();
      const indexFile = info.default?.config?.indexFile;
      if (!indexFile) throw new WWError("启动器配置缺少 indexFile");
      this.log("正在下载文件清单");
      this.gameIndexValue = await this.httpJson(joinUrl(cdn, indexFile));
    }
    return this.gameIndexValue;
  }

  async predownloadIndex() {
    const info = await this.launcherInfo();
    const indexFile = info.predownload?.config?.indexFile;
    if (!indexFile) return null;
    return this.httpJson(joinUrl(await this.cdnNode(), indexFile));
  }

  async httpJson(url) {
    this.throwIfCancelled();
    let response;
    try {
      response = await fetch(url, {
        signal: this.abortController.signal,
        headers: {
          "accept-encoding": "gzip",
          "user-agent": "Wuwa-Launcher-Manager/0.1",
        },
      });
    } catch (error) {
      if (this.abortController.signal.aborted || error.name === "AbortError") {
        throw new CancelledError();
      }
      throw error;
    }
    if (!response.ok) throw new WWError(`HTTP ${response.status}: ${url}`);
    return response.json();
  }

  async buildDownloadTasks(resourceList, resourceBase, targetRoot, forceMd5) {
    let checked = 0;
    const cdn = await this.cdnNode();

    const results = await parallelMap(resourceList, 8, async (item) => {
      this.throwIfCancelled();
      const dest = path.join(targetRoot, item.dest);
      const expectedSize = Number(item.size);
      let needsDownload = false;

      if (!(await pathExists(dest))) {
        needsDownload = true;
      } else {
        const stat = await fsp.stat(dest);
        if (forceMd5) {
          needsDownload = (await this.cache.get(dest)) !== item.md5;
        } else {
          needsDownload = stat.size !== expectedSize;
        }
      }

      let task = null;
      if (needsDownload) {
        task = {
          url: quoteUrl(joinUrl(cdn, `${resourceBase}/${item.dest}`)),
          dest,
          size: expectedSize,
        };
      }

      checked += 1;
      if (checked % 25 === 0 || checked === resourceList.length) {
        this.progress({
          phase: "verify",
          current: checked,
          total: resourceList.length,
          message: `校验 ${checked}/${resourceList.length}`,
        });
      }
      return task;
    });

    return results.filter(Boolean);
  }

  async downloadFile(task, onBytes) {
    this.throwIfCancelled();
    await fsp.mkdir(path.dirname(task.dest), { recursive: true });
    const temp = `${task.dest}.temp`;
    let resumeAt = 0;
    if (await pathExists(temp)) {
      resumeAt = (await fsp.stat(temp)).size;
      if (resumeAt > task.size) {
        await fsp.rm(temp, { force: true });
        resumeAt = 0;
      }
    }
    if (resumeAt === task.size) {
      await fsp.rename(temp, task.dest);
      onBytes(0);
      return;
    }

    const headers = { "user-agent": "Wuwa-Launcher-Manager/0.1" };
    if (resumeAt > 0) headers.range = `bytes=${resumeAt}-`;
    const response = await fetch(task.url, { headers, signal: this.abortController.signal });
    if (![200, 206].includes(response.status)) {
      throw new WWError(`下载失败 HTTP ${response.status}: ${task.url}`);
    }

    const stream = fs.createWriteStream(temp, { flags: resumeAt > 0 ? "a" : "w" });
    let written = resumeAt;
    try {
      for await (const chunk of response.body) {
        this.throwIfCancelled();
        written += chunk.length;
        stream.write(chunk);
        onBytes(chunk.length);
      }
    } catch (error) {
      stream.destroy();
      if (this.abortController.signal.aborted || error.name === "AbortError") {
        throw new CancelledError();
      }
      throw error;
    }
    await new Promise((resolve, reject) => {
      stream.end(resolve);
      stream.on("error", reject);
    });

    const finalSize = (await fsp.stat(temp)).size;
    if (finalSize !== task.size) {
      throw new WWError(`文件大小不匹配: ${path.basename(task.dest)}`);
    }
    await fsp.rename(temp, task.dest);
    this.cache.clear(task.dest);
  }

  async batchDownload(tasks) {
    if (!tasks.length) {
      this.log("没有需要下载的文件");
      return;
    }

    const resumeSizes = new Map();
    for (const task of tasks) {
      const temp = `${task.dest}.temp`;
      let resumeAt = 0;
      if (await pathExists(temp)) {
        resumeAt = Math.min((await fsp.stat(temp)).size, task.size);
      }
      resumeSizes.set(task.dest, resumeAt);
    }

    const totalBytes = tasks.reduce((sum, item) => sum + item.size, 0);
    let completedBytes = Array.from(resumeSizes.values()).reduce((sum, size) => sum + size, 0);
    let completedFiles = 0;
    this.progress({
      phase: "download",
      current: completedFiles,
      total: tasks.length,
      bytes: completedBytes,
      totalBytes,
      message:
        completedBytes > 0
          ? `已恢复 ${Math.round((completedBytes / totalBytes) * 100)}%`
          : "准备下载",
    });
    let cursor = 0;
    const workers = Array.from({ length: Math.min(8, tasks.length) }, async () => {
      while (cursor < tasks.length) {
        this.throwIfCancelled();
        const task = tasks[cursor];
        cursor += 1;
        this.progress({
          phase: "download",
          current: completedFiles,
          total: tasks.length,
          bytes: completedBytes,
          totalBytes,
          message: `下载 ${path.basename(task.dest)}`,
        });
        await this.downloadFile(task, (bytes) => {
          completedBytes += bytes;
          this.progress({
            phase: "download",
            current: completedFiles,
            total: tasks.length,
            bytes: completedBytes,
            totalBytes,
            message: `下载中 ${Math.round((completedBytes / totalBytes) * 100)}%`,
          });
        });
        completedFiles += 1;
        this.progress({
          phase: "download",
          current: completedFiles,
          total: tasks.length,
          bytes: completedBytes,
          totalBytes,
          message: `已完成 ${completedFiles}/${tasks.length}`,
        });
      }
    });

    await Promise.all(workers);
  }

  async syncFiles(forceMd5 = true) {
    this.throwIfCancelled();
    await this.cache.load();
    const info = await this.launcherInfo();
    const index = await this.gameIndex();
    const resourceBase = info.default?.resourcesBasePath;
    const resources = index.resource || [];
    if (!resourceBase || !resources.length) throw new WWError("文件清单为空");

    this.log(`开始校验 ${resources.length} 个文件`);
    const tasks = await this.buildDownloadTasks(resources, resourceBase, this.gameFolder, forceMd5);
    this.log(`需要下载或修复 ${tasks.length} 个文件`);
    await this.batchDownload(tasks);
    await this.cache.save();
    await this.updateLocalConfig();
  }

  async downloadFull() {
    await fsp.mkdir(this.gameFolder, { recursive: true });
    await this.syncFiles(false);
    this.log("下载完成，开始本地 MD5 校验");
    await this.syncFiles(true);
  }

  async downloadPredownload() {
    this.throwIfCancelled();
    await this.cache.load();
    const info = await this.launcherInfo();
    const index = await this.predownloadIndex();
    if (!index) throw new WWError("当前服务器未开放预下载");

    const preInfo = info.predownload || {};
    const resourceBase = preInfo.config?.resourcesBasePath;
    const resources = index.resource || [];
    if (!resourceBase || !resources.length) throw new WWError("预下载清单为空");

    const root = path.join(this.gameFolder, ".predownload");
    await fsp.mkdir(root, { recursive: true });
    await writeJson(path.join(root, "predownload_version.json"), {
      version: preInfo.version || "unknown",
      server: this.serverType,
    });

    const tasks = await this.buildDownloadTasks(resources, resourceBase, root, false);
    await this.batchDownload(tasks);
    this.log("预下载完成，开始校验预下载文件");
    await this.verifyResourceFiles(resources, root, true, "predownload-verify");
  }

  async verifyResourceFiles(resourceList, targetRoot, forceMd5, phase = "verify-local") {
    await this.cache.load();
    let checked = 0;
    const failures = [];
    await parallelMap(resourceList, 8, async (item) => {
      this.throwIfCancelled();
      const filePath = path.join(targetRoot, item.dest);
      const expectedSize = Number(item.size);
      if (!(await pathExists(filePath))) {
        failures.push(`${item.dest}: 文件缺失`);
      } else {
        const stat = await fsp.stat(filePath);
        if (stat.size !== expectedSize) {
          failures.push(`${item.dest}: 大小不匹配`);
        } else if (forceMd5 && item.md5) {
          const actualMd5 = await this.cache.get(filePath);
          if (actualMd5 !== item.md5) {
            failures.push(`${item.dest}: MD5 不匹配`);
          }
        }
      }

      checked += 1;
      if (checked % 25 === 0 || checked === resourceList.length) {
        this.progress({
          phase,
          current: checked,
          total: resourceList.length,
          message: `本地校验 ${checked}/${resourceList.length}`,
        });
      }
    });
    await this.cache.save();
    if (failures.length) {
      throw new WWError(`本地校验失败，共 ${failures.length} 个文件异常。首个异常: ${failures[0]}`);
    }
    this.log(`本地校验通过，共 ${resourceList.length} 个文件`);
  }

  async applyPredownload() {
    this.throwIfCancelled();
    await this.cache.load();
    const root = path.join(this.gameFolder, ".predownload");
    const versionFile = path.join(root, "predownload_version.json");
    const meta = await readJson(versionFile);
    if (!meta) throw new WWError("未找到有效预下载内容");
    if (meta.server !== this.serverType) {
      throw new WWError(`预下载服务器为 ${meta.server}，当前选择为 ${this.serverType}`);
    }

    const files = await this.walkFiles(root);
    let moved = 0;
    const movableFiles = files.filter((file) => path.basename(file) !== "predownload_version.json");
    await parallelMap(movableFiles, 8, async (file) => {
      this.throwIfCancelled();
      const rel = path.relative(root, file);
      const dest = path.join(this.gameFolder, rel);
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.rename(file, dest);
      this.cache.clear(dest);
      moved += 1;
      if (moved % 25 === 0 || moved === movableFiles.length) {
        this.progress({
          phase: "apply",
          current: moved,
          total: movableFiles.length,
          message: `合并预下载 ${moved}/${movableFiles.length}`,
        });
      }
    });
    await fsp.rm(root, { recursive: true, force: true });
    await this.cache.save();

    const cfgPath = path.join(this.gameFolder, "launcherDownloadConfig.json");
    const cfg = (await readJson(cfgPath, {})) || {};
    cfg.version = meta.version;
    await writeJson(cfgPath, cfg);

    this.log(`已合并 ${moved} 个预下载文件，开始最终校验`);
    this.launcherInfoValue = null;
    this.gameIndexValue = null;
    await this.syncFiles(false);
  }

  async checkout(targetServer, forceSync = false) {
    this.throwIfCancelled();
    await this.cache.load();
    const totalFiles =
      Object.values(SERVER_DIFF_FILES).reduce((sum, files) => sum + files.length, 0) +
      (SERVER_DIFF_FILES[targetServer]?.length || 0);
    let processedFiles = 0;
    for (const files of Object.values(SERVER_DIFF_FILES)) {
      for (const rel of files) {
        this.throwIfCancelled();
        const file = path.join(this.gameFolder, rel);
        const backup = `${file}.bak`;
        if (await pathExists(file)) {
          await fsp.mkdir(path.dirname(backup), { recursive: true });
          await fsp.rename(file, backup);
          this.cache.clear(file);
        }
        processedFiles += 1;
        this.progress({
          phase: "checkout",
          current: processedFiles,
          total: totalFiles,
          message: `切换差异文件 ${processedFiles}/${totalFiles}`,
        });
      }
    }

    let missing = false;
    for (const rel of SERVER_DIFF_FILES[targetServer] || []) {
      this.throwIfCancelled();
      const file = path.join(this.gameFolder, rel);
      const backup = `${file}.bak`;
      if (await pathExists(backup)) {
        await fsp.rename(backup, file);
        this.cache.clear(file);
      } else if (!(await pathExists(file))) {
        missing = true;
      }
      processedFiles += 1;
      this.progress({
        phase: "checkout",
        current: processedFiles,
        total: totalFiles,
        message: `启用目标文件 ${processedFiles}/${totalFiles}`,
      });
    }

    this.serverType = targetServer;
    this.config = SERVER_CONFIGS[targetServer];
    this.launcherInfoValue = null;
    this.cdnNodeValue = null;
    this.gameIndexValue = null;
    await this.updateLocalConfig();
    await this.cache.save();

    if (missing || forceSync) {
      await this.syncFiles(true);
    }
  }

  async updateLocalConfig() {
    const info = await this.launcherInfo();
    const version = info.default?.version || "unknown";
    await writeJson(path.join(this.gameFolder, "launcherDownloadConfig.json"), {
      version,
      appId: this.config.appId,
      group: "default",
    });
  }

  async walkFiles(root) {
    const output = [];
    if (!(await pathExists(root))) return output;
    const entries = await fsp.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(root, entry.name);
      if (entry.isDirectory()) {
        output.push(...(await this.walkFiles(full)));
      } else if (entry.isFile()) {
        output.push(full);
      }
    }
    return output;
  }
}

async function getStatus(gameFolder) {
  if (!gameFolder) {
    return { ok: false, message: "未设置游戏目录" };
  }
  const cfg = await readJson(path.join(gameFolder, "launcherDownloadConfig.json"));
  if (!cfg) {
    return { ok: false, path: gameFolder, message: "未找到 launcherDownloadConfig.json" };
  }
  const server = APP_ID_TO_SERVER[cfg.appId] || "unknown";
  return {
    ok: true,
    path: gameFolder,
    server,
    serverLabel: SERVER_CONFIGS[server]?.label || "未知",
    version: cfg.version || "unknown",
    appId: cfg.appId || "unknown",
  };
}

function emitProgress(emit, payload) {
  emit({ type: "progress", ...payload });
}

async function extractLogUrl(gameFolder, openBrowser = false, emit = () => {}) {
  const logFile = path.join(gameFolder, "Client", "Saved", "Logs", "Client.log");
  if (!(await pathExists(logFile))) {
    throw new WWError("未找到 Client.log");
  }
  emitProgress(emit, {
    phase: "log",
    current: 0,
    total: 1,
    message: "读取 Client.log",
  });
  const content = await fsp.readFile(logFile, "utf8");
  const lines = content.split(/\r?\n/);
  const regex = /https?:\/\/[^"\s]+/g;
  let found = null;
  let scanned = 0;
  for (const line of lines) {
    scanned += 1;
    if (!line.includes("aki-gm-resources.aki-game.com")) {
      if (scanned % 200 === 0 || scanned === lines.length) {
        emitProgress(emit, {
          phase: "log",
          current: scanned,
          total: lines.length,
          message: `扫描日志 ${scanned}/${lines.length}`,
        });
      }
      continue;
    }
    const matches = line.match(regex);
    if (matches?.length) found = matches[0];
    if (scanned % 200 === 0 || scanned === lines.length) {
      emitProgress(emit, {
        phase: "log",
        current: scanned,
        total: lines.length,
        message: `扫描日志 ${scanned}/${lines.length}`,
      });
    }
  }
  emitProgress(emit, {
    phase: "log",
    current: lines.length,
    total: lines.length,
    message: "日志扫描完成",
  });
  if (!found) throw new WWError("未找到抽卡记录链接，请先在游戏内打开唤取记录");
  if (openBrowser) await shell.openExternal(found);
  return found;
}

async function repairLinuxIssue(gameFolder, emit = () => {}) {
  const configFile = path.join(
    gameFolder,
    "Client",
    "Binaries",
    "Win64",
    "ThirdParty",
    "KrPcSdk_Mainland",
    "KRSDKRes",
    "KRSDKConfig.json",
  );

  emitProgress(emit, {
    phase: "repair",
    current: 0,
    total: 3,
    message: "读取 KRSDKConfig.json",
  });
  const config = await readJson(configFile);
  if (!config) {
    throw new WWError("未找到或无法读取 KRSDKConfig.json");
  }

  const current = config.KR_ChannelId;
  emitProgress(emit, {
    phase: "repair",
    current: 1,
    total: 3,
    message: `当前 KR_ChannelId: ${JSON.stringify(current)}`,
  });
  if (current === "205") {
    emitProgress(emit, {
      phase: "repair",
      current: 3,
      total: 3,
      message: "无需修复",
    });
    return {
      changed: false,
      current,
      file: configFile,
      message: 'KR_ChannelId 当前为 "205"，未修改',
    };
  }

  config.KR_ChannelId = "205";
  emitProgress(emit, {
    phase: "repair",
    current: 2,
    total: 3,
    message: '写入 KR_ChannelId: "205"',
  });
  await writeJson(configFile, config);
  emitProgress(emit, {
    phase: "repair",
    current: 3,
    total: 3,
    message: "Linux 问题修复完成",
  });
  return {
    changed: true,
    previous: current,
    current: config.KR_ChannelId,
    file: configFile,
    message: `KR_ChannelId 已从 ${JSON.stringify(current)} 修改为 "205"`,
  };
}

function executablePath(gameFolder) {
  return path.join(gameFolder, "Client", "Binaries", "Win64", "Client-Win64-Shipping.exe");
}

async function openGameFolder(gameFolder) {
  await shell.openPath(gameFolder);
}

async function revealGameExecutable(gameFolder) {
  const exe = executablePath(gameFolder);
  if (await pathExists(exe)) {
    shell.showItemInFolder(exe);
    return exe;
  }
  await shell.openExternal(pathToFileURL(path.dirname(exe)).toString());
  return exe;
}

module.exports = {
  CancelledError,
  SERVER_CONFIGS,
  WWError,
  WuwaManager,
  executablePath,
  extractLogUrl,
  getStatus,
  openGameFolder,
  repairLinuxIssue,
  revealGameExecutable,
};
