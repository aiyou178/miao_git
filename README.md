# MiaoGit

An independent GitLab browser and local Git review desktop application.

## Features

- Persistent embedded browser tabs and GitLab login, including self-hosted instances and automatic site discovery.
- Open MR Changes and repository commit links in a complete local Git diff; return to the original web tab.
- Split/unified diffs, file tree, images, context expansion, whitespace filtering, find and latest-MR refresh.
- Inline and review comments, replies, user mentions, attachments, approvals, pipelines and MR management.
- System/light/dark appearance, tab rename/restore and keyboard navigation.

Built with Tauri, React and SQLite. GitLab and your system Git configuration provide authentication; no other application account or runtime is required.

## Development

Requires Node.js 22+, a current Rust toolchain (1.95+), Git and the [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run tauri:dev
```

```sh
npm run build
npm test
npm run test:backend
npm run tauri:build
```

On macOS the release command produces `src-tauri/target/release/bundle/macos/MiaoGit.app`.

## GitLab setup

Add your GitLab URL in Connections and sign in inside the embedded browser. On macOS the native cookie bridge supports API requests using that browser session. Alternatively provide a GitLab personal access token with the permissions needed for your actions (`read_api` / `read_repository`, and `api` for writes). Tokens are stored in the operating system credential store, never the application database.

Local diffs use Git objects fetched into an app-owned cache. HTTPS token fetch and your existing system Git SSH configuration are supported. Browser cookies are not written to Git credential files. Browser-session-only local diffs may need working Git SSH access to the repository. System Git credentials and host trust remain under your control.

## Storage

MiaoGit starts with a fresh profile under its own application identity, `app.aiyou178.miaogit`.

- `miaogit.sqlite`: connections, browser store bindings/last URLs, MR/discussion cache, read/viewed state, watches and comment outbox. SQLite WAL and transactions preserve comment dispatch/recovery boundaries; an interrupted send is marked ambiguous instead of automatically posted again.
- OS credential store: optional GitLab access tokens under the MiaoGit service name.
- Native WebView profile: browser cookies and website storage.
- `cache/gitlab/`: disposable Git object caches.
- Main WebView local storage: tab names/order, theme, filters and local editor preferences.

SQLite contains source metadata and comment contents, so protect the application data directory as you would a repository. There is no model/account synchronization or background upload service. Removing an application connection does not log you out of shared native cookie stores used by other tabs.

## License and provenance

AGPL-3.0-or-later. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md). Architecture, validation and platform limitations are recorded in [docs/architecture.md](docs/architecture.md).
