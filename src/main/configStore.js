"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { app } = require("electron");

const CONFIG_NAME = "config.json";

function configPath() {
  return path.join(app.getPath("userData"), CONFIG_NAME);
}

async function loadConfig() {
  try {
    const raw = await fs.readFile(configPath(), "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function saveConfig(config) {
  const file = configPath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(config, null, 2), "utf8");
}

module.exports = {
  configPath,
  loadConfig,
  saveConfig,
};
