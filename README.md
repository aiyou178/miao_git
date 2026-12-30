<img src="public/branding/logo-192.png" alt="MiaoGit · 喵叽" width="128" height="128" />

# MiaoGit · 喵叽

[English](README.md) | [简体中文](README.zh-CN.md)

## Features

MiaoGit (喵叽) is a desktop app for reviewing GitLab and GitHub code locally.

- Connect to GitHub.com, GitLab.com and self-hosted GitLab instances.
- Review pull requests, merge requests and commits with split or unified diffs, syntax highlighting, a file tree, search and expandable context.
- Review rendered Markdown changes, comment on changed blocks and zoom or pan Mermaid diagrams.
- Preview image changes, including Git LFS images, side by side with fit, actual size, zoom and pan. Switch SVG files between image and source views.
- Refresh a review to check the remote revision. If it is unchanged, reuse the cached diff and keep your place.
- Comment on code, reply to discussions, mention users and add GitLab attachments.
- Submit reviews and manage requests, pipelines and GitHub Actions.
- Authorize native review through your system browser with OAuth; credentials stay in the OS credential store.
- Choose system, light or dark appearance and navigate with the keyboard.

MiaoGit keeps two workspaces: Web tabs for the real GitLab/GitHub websites and Aggregated reviews for cross-site native review data, actions and notifications. Supported Changes/Files changed routes can open the shared local diff and return to the originating tab.

On macOS, signing in to the GitHub tab is enough to use the same local diff workspace as GitLab: browse the file tree, search, expand context, compare rendered Markdown and mark files viewed. Select lines to write inline comments or add them to a review using the website login. If GitHub cannot provide the full comparison, the tab stays on Files changed. Full native review management still uses OAuth.

## DSH desktop plugin

`npm run pack:dsh` builds the publishable `@aiyou178/dsh-miaogit` Host bundle. For the native companion, first build the production desktop binary, then run
`npm run pack:dsh -- --target macos-arm64 --native /path/to/release/miaogit` (or the matching macOS/Linux x64 or arm64 target). Both artifacts are written under `artifacts/dsh/`. Packaging does not upload them. See the [integration contract](dsh-plugin/README.md) and [website handoff](docs/website-review.md#dsh-handoff).

Pushing a `dsh-vX.Y.Z` tag (matching the version across `package.json`, `dsh-plugin/package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`) triggers `.github/workflows/dsh-release.yml` to build the npm tarball, all four macOS/Linux native archives, `SHA256SUMS.txt`, and `miaogit-dsh-<version>-assets.json`, and attach them to the GitHub Release for that tag.

## Contributing

Install Node.js and Rust, then run:

```sh
npm ci
npm run build
npm test
npm run test:backend
npm run tauri:dev
```

## License

Licensed under the [MIT License](LICENSE). See [NOTICE.md](NOTICE.md) for source credits.
