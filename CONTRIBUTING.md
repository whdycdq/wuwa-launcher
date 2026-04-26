# Contributing

感谢你考虑为 Wuthering Waves Manager 贡献代码。

## 开发环境

需要 Node.js 与 npm。安装依赖后启动应用：

```bash
npm install
npm start
```

提交前请运行：

```bash
npm run check
```

## 提交规范

- 保持改动聚焦，一个 PR 只解决一个问题或实现一个功能。
- 不要提交 `node_modules/`、`release/`、`packaging/arch/pkg/`、`packaging/arch/src/` 等生成产物。
- 涉及下载、校验、文件修复、服务器切换等行为时，请在 PR 中说明测试方式。
- UI 文案和用户可见错误信息请尽量使用中文。

## Issue 与 PR

提交 bug 时请附上系统版本、安装方式、复现步骤和相关日志。提交 PR 时请说明改动内容、验证命令以及是否影响现有配置文件。

