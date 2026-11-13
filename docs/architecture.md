# MiaoGit architecture

Date: 2026-11-13.

MiaoGit is an independent desktop application with a fresh application identity and profile. It does not import or migrate another application's data. See `NOTICE.md` for source provenance.

## Boundaries

Retained: GitLab service/API, native embedded browser and discovery/navigation/find hooks, MR and commit review, comment outbox, notifications, themes and native title-bar behavior.

The application contains only GitLab browsing, review and management. There is no Dispatcher integration, agent runtime, model configuration, DuckDB, application account synchronization or sidecar process.

Storage uses a fresh versioned SQLite schema for MiaoGit only. Tokens use the `app.aiyou178.miaogit` OS credential-store service. Native cookie store identifiers, browser navigation markers, Git cache references, comment reconciliation markers and local preference keys use the MiaoGit namespace. No user database, tokens, cookies, SSH keys or browser profile are copied into the repository.

## Platform scope

The authenticated browser cookie bridge is implemented for macOS. Other Tauri targets can use a GitLab token for API operations; persistent browser and packaging behavior must be qualified on each platform. Browser login and repository Git authentication are independent.

## Validation

Validated on macOS arm64 on 2026-11-13:

- TypeScript and production frontend build passed.
- 173 frontend tests passed across 13 suites, including native browser routing, MR/commit diffs, refresh/find, mentions, file navigation, themes and the standalone shell.
- 58 Rust tests passed, including SQLite reopen, exact timestamp preservation, per-connection cleanup and interrupted comment recovery. No tests were ignored.
- Rust formatting and staged whitespace checks passed.
- Tauri release built `MiaoGit.app` (22.63 MiB); bundle display name, executable and identity match the new application.
- Launched the release with a fresh profile. The welcome screen, connection dialog and token/web-login choices worked. SQLite initialized at schema version 1 with zero saved connections; its integrity check passed.

Automated tests use temporary local repositories, SQLite databases and loopback HTTP fixtures. The private deployment's destructive live integration fixture is excluded from this application. No live GitLab login, credential-store write, review comment or remote management action was performed during this extraction; those flows and non-macOS packaging still need qualification in MiaoGit. Existing Aipal installations and user data were not migrated or replaced.
