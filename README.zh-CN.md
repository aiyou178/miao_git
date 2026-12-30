<img src="public/branding/logo-192.png" alt="喵叽 · MiaoGit" width="128" height="128" />

# 喵叽 · MiaoGit

[English](README.md) | [简体中文](README.zh-CN.md)

## 产品功能

喵叽（MiaoGit）是一款用于在本地审查 GitLab 与 GitHub 代码的桌面应用。

- 连接 GitHub.com、GitLab.com 和自托管 GitLab 实例，支持多个账号。
- 在本地审查 PR、合并请求和提交，支持并排／统一 Diff、语法高亮、文件树、搜索和上下文展开。
- 在渲染后的 Markdown 中比较改动、评论变更区块，或缩放、平移 Mermaid 图表。
- 并排预览图片与 Git LFS 图片改动，支持适应窗口、原图大小、缩放和平移；SVG 可切换图片与源码视图。
- 刷新审查时检查远端版本；版本未变则复用本地 Diff，保留阅读位置。
- 发表代码评论、回复讨论、@ 用户，支持 GitLab 附件。
- 提交审查，管理合并请求、流水线和 GitHub Actions。
- 通过系统浏览器为原生审查授权（OAuth），凭据保存在系统凭据库中。
- 支持跟随系统、浅色和深色主题，以及键盘导航。

喵叽保留两种工作区：网页标签用于真实的 GitLab/GitHub 网站，聚合审查用于跨站点的原生审查数据、操作和通知。进入支持的 Changes/Files changed 路由时可以打开共享本地 Diff，并返回原来的网页标签。

在 macOS 上，登录 GitHub 网页标签后即可使用与 GitLab 相同的本地 Diff 工作区：浏览文件树、搜索、展开上下文、比较渲染后的 Markdown、标记已读，也可选中行范围，使用现有网页登录态内联评论或加入待提交 Review。若无法取得完整差异，标签会保留在 GitHub 的 Files changed 页面；完整的原生审查管理仍使用 OAuth。

## DSH 桌面插件

运行 `npm run pack:dsh` 生成可发布的 `@aiyou178/dsh-miaogit` Host 包。先构建正式桌面二进制，再用 `npm run pack:dsh -- --target macos-arm64 --native /path/to/release/miaogit` 生成配套原生归档，目标按实际构建选择 macOS 或 Linux 的 arm64、x64。产物写入 `artifacts/dsh/`，命令不上传。参见[插件契约](dsh-plugin/README.md)及[网站转交](docs/website-review.md#dsh-handoff)。

推送 `dsh-vX.Y.Z` 标签（需与 `package.json`、`dsh-plugin/package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 版本一致）会触发 `.github/workflows/dsh-release.yml`，自动构建 npm 包、四平台原生归档、`SHA256SUMS.txt` 与 `miaogit-dsh-<version>-assets.json`，并发布到对应标签的 GitHub Release。

## 参与开发

请先安装 Node.js 和 Rust，然后运行：

```sh
npm ci
npm run build
npm test
npm run test:backend
npm run tauri:dev
```

## 许可证

采用 [MIT 许可证](LICENSE)。代码来源说明见 [NOTICE.md](NOTICE.md)。
