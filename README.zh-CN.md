<img src="public/branding/logo-192.png" alt="喵叽 · MiaoGit" width="128" height="128" />

# 喵叽 · MiaoGit

[English](README.md) | [简体中文](README.zh-CN.md)

## 产品功能

喵叽（MiaoGit）是一款用于浏览 GitLab 和本地代码审查的桌面应用。真实 GitLab 网页会继续保留在内嵌标签页中，同时提供原生审查工作区。

- 浏览 GitLab.com 和自建 GitLab，支持多个连接与标签页恢复。
- 在本地审查合并请求和提交，支持并排／统一 Diff、语法高亮、文件树、搜索和上下文展开。
- 将 Markdown 改动按区块渲染为 Diff，支持 Mermaid 图表以及缩放、拖拽手势。
- 在 Rust 中准备 Markdown 比对和 Git 对象，缓存不可变快照与文件预览；刷新时先重新校验远端 SHA，只有发现新版本才重新获取 Diff。
- 发表代码评论、回复讨论、@ 用户和添加附件。
- 批准审查，管理合并请求和流水线。
- 通过内置浏览器登录，或使用保存在系统凭据库中的访问令牌。
- 支持跟随系统、浅色和深色主题，以及键盘导航。

## 参与开发

请先安装 Node.js 和 Rust，然后运行：

```sh
npm install
npm run build
npm test
npm run test:backend
npm run tauri:dev
```

Pull request 和推送到 `main` 会在 Intel 及 Apple Silicon macOS runner 上执行前端构建、测试和 Rust 原生检查。

## 许可证

采用 [MIT 许可证](LICENSE)。代码来源说明见 [NOTICE.md](NOTICE.md)。
