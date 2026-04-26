# Wuthering Waves Manager

跨平台 Electron GUI 管理工具，使用 Node.js 重写核心逻辑，不依赖参考项目的 Python 代码或 `ww` CLI。

## 功能

- 记录并管理游戏安装目录
- 识别当前服务器和版本
- 下载官服、B 服、国际服完整客户端
- 校验并修复本地文件，支持 MD5 强校验
- 官服与 B 服差异文件快速切换
- 预下载资源下载与合并
- 从 `Client.log` 提取抽卡记录链接

## 开发

```bash
npm install
npm start
```

## 打包

```bash
npm run dist
```

产物会输出到 `release/`。Windows、Linux、macOS 都由 `electron-builder` 配置支持；实际打包平台取决于当前系统和可用工具链。

## Arch Linux 安装

```bash
cd packaging/arch
makepkg -si
```

安装后可从桌面菜单启动“鸣潮助手”，也可以直接运行：

```bash
wuwa-launcher
```

PKGBUILD 使用系统 `electron` 包运行应用，程序文件安装到 `/opt/wuwa-launcher`。

## 说明

本项目只复用公开 launcher 接口和业务规则，核心实现位于 `src/main/manager.js`，全部为 Node.js 标准库实现。
