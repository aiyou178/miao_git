# MiaoGit Agent Guide

MiaoGit (喵叽) is a Tauri desktop application for browsing GitLab and reviewing Git changes locally.

## Source Layout

- `src-tauri/src/`: Rust application logic, Tauri commands, GitLab requests, embedded WebViews, Git operations, SQLite, credentials, caching and native window behavior.
- `src/app/`: React application shell and appearance controls.
- `src/features/gitlab/`: GitLab review UI, typed Tauri client, models and frontend tests.
- `src/styles/`: Theme tokens and application/review styles.
- `src/test/`: Shared frontend test setup and in-memory GitLab fixtures.
- `scripts/`: Local build and asset-generation helpers.
- `docs/`: Architecture and asset documentation.

## Architecture Rules

- Keep most product logic in Rust for performance, correctness and reuse across UI flows. Rust is the source of truth for network access, authentication, Git, persistence, caching, diff fetching and native integrations.
- Keep React/TypeScript as a thin interaction layer: render state, collect user input, manage view-local state and invoke typed commands through `src/features/gitlab/client.ts`.
- Do not add a provider, platform or second service abstraction layer. Components use the typed GitLab client directly.
- Keep credentials and private repository data in the existing OS credential store, native WebView stores and SQLite boundaries. Do not log secrets or move them into frontend storage.
- When behavior belongs to the native layer, add or update a Tauri command and its Rust tests instead of duplicating the logic in the frontend.

## Development

```sh
npm ci
npm run build
npm test
npm run test:backend
npm run tauri:build
```

Use `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` for Rust formatting checks. `npm run tauri:build` produces a macOS app bundle locally; pass explicit Tauri bundle arguments when packaging another target.

## Working Rules

- Implement the complete requested change before starting tests or debugging.
- Run focused tests first, then the relevant full frontend and backend checks.
- Do not add explanatory prose to the product UI unless the request explicitly requires it.
- Preserve the existing MiaoGit application identity and stored user session when deploying locally.
- Do not use SSH for hosts other than GitHub/GitLab Git remotes.
- Keep generated icon assets and lockfiles consistent when changing their sources or dependencies.
- Update `docs/architecture.md` when a source-layout or responsibility boundary changes.
