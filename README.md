<img src="public/branding/logo-192.png" alt="MiaoGit · 喵叽" width="128" height="128" />

# MiaoGit · 喵叽

[English](README.md) | [简体中文](README.zh-CN.md)

## Features

MiaoGit (喵叽) is a desktop app for browsing GitLab and reviewing code locally. It keeps the real GitLab website available in embedded tabs while providing a native review workspace for focused code review.

- Browse GitLab.com and self-hosted instances across multiple connections and persistent tabs.
- Review merge requests and commits with split or unified diffs, syntax highlighting, a file tree, search and expandable context.
- Render Markdown changes as block-level diffs, including Mermaid diagrams with zoom and pan gestures.
- Prepare Markdown comparisons and Git objects in Rust, cache immutable snapshots and file previews, and revalidate remote SHAs before fetching new diff data.
- Comment on code, reply to discussions, mention users and attach files.
- Approve reviews and manage merge requests and pipelines.
- Sign in through the embedded browser or use an access token stored in the OS credential store.
- Choose system, light or dark appearance and navigate with the keyboard.

## Contributing

Install Node.js and Rust, then run:

```sh
npm install
npm run build
npm test
npm run test:backend
npm run tauri:dev
```

Pull requests and pushes to `main` run the frontend build/tests and native Rust checks on Intel and Apple Silicon macOS runners.

## License

Licensed under the [MIT License](LICENSE). See [NOTICE.md](NOTICE.md) for source credits.
