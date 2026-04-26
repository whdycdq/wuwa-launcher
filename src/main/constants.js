"use strict";

const SERVER_CONFIGS = {
  cn: {
    label: "官服",
    apiUrl:
      "https://prod-cn-alicdn-gamestarter.kurogame.com/launcher/game/G152/10003_Y8xXrXk65DqFHEDgApn3cpK5lfczpFx5/index.json",
    appId: "10003",
  },
  bilibili: {
    label: "Bilibili",
    apiUrl:
      "https://prod-cn-alicdn-gamestarter.kurogame.com/launcher/game/G152/10004_j5GWFuUFlb8N31Wi2uS3ZAVHcb7ZGN7y/index.json",
    appId: "10004",
  },
  global: {
    label: "国际服",
    apiUrl:
      "https://prod-alicdn-gamestarter.kurogame.com/launcher/game/G153/50004_obOHXFrFanqsaIEOmuKroCcbZkQRBC7c/index.json",
    appId: "50004",
  },
};

const APP_ID_TO_SERVER = Object.fromEntries(
  Object.entries(SERVER_CONFIGS).map(([server, config]) => [config.appId, server]),
);

const SERVER_DIFF_FILES = {
  cn: [
    "Client/Binaries/Win64/kuro_login.dll",
    "Client/Content/Paks/pakchunk1-Kuro-Win64-Shipping.pak",
  ],
  bilibili: [
    "Client/Binaries/Win64/bilibili_sdk.dll",
    "Client/Content/Paks/pakchunk1-Bilibili-Win64-Shipping.pak",
  ],
  global: [
    "Client/Binaries/Win64/kuro_login.dll",
    "Client/Content/Paks/pakchunk1-Kuro-Win64-Shipping.pak",
  ],
};

module.exports = {
  APP_ID_TO_SERVER,
  SERVER_CONFIGS,
  SERVER_DIFF_FILES,
};
