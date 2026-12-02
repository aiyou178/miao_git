# MiaoGit Agent Guide

MiaoGit (喵叽) is a Tauri desktop application for working on the real GitLab and GitHub.com websites, with a shared native diff viewer.

## Source layout

- `src-tauri/src/forge/`: GitLab/GitHub boundaries, typed native commands, capabilities and browser OAuth.
- `src-tauri/src/git/` and `src-tauri/src/review/`: shared Git objects, diff/cache and Markdown preparation.
- `src-tauri/src/gitlab/`: existing GitLab API and legacy-session compatibility; retain GitLab-specific operations.
- `src-tauri/src/db/`: shared SQLite persistence and transactional migration; `db.rs` retains compatibility operations.
- `src-tauri/src/storage/`: website LocalStorage write budgets and lock-aware WAL monitoring/maintenance. Never unlink live WebKit databases or sidecars.
- `src/features/review/`: shared review UI, typed native client and view-local interaction.
- `src/app/` and `src/styles/`: app shell, appearance and styles.
- `src/test/`: all TypeScript tests, helpers, mocks, fixtures and Vitest configuration.
- `src-tauri/src/test/`: all Rust tests, test helpers and fixtures.

## Architecture

- Keep most product logic in Rust: authentication, network access, Git, persistence, caching, diff coordinates and native integrations.
- Use small Rust repository/review/CI contracts with GitLab/GitHub adapters. Keep the shared review engine independent of remote API payloads.
- Keep React/TypeScript thin: render typed state, collect input, keep view-local state and invoke the shared native client. Do not add frontend provider injection or a platform/service-selection layer.
- Treat remote identifiers as opaque strings outside each adapter. Resolve permissions and unsupported features in Rust and expose capabilities.
- Follow the [two-workspace navigation specification](docs/website-review.md). Keep the actual website in persistent child WebView tabs and keep the Aggregated reviews workspace for cross-site native data and actions. Only supported diff and commit routes switch from a website tab to native review; preserve the originating tab and a way to open the exact web diff without re-interception.
- Use the system browser for native API OAuth and explicitly requested external navigation. Keep embedded website sessions independent of OAuth. Keep access/refresh tokens in the OS credential store, out of pages, frontend storage, logs and URLs. Preserve existing GitLab credentials until OAuth identity verification succeeds.
- Keep application identity `app.aiyou178.miaogit` and existing stored account/review state.

## Tests and distribution

- Put every test implementation, mock, fixture and test-only helper in its language's `src/test/`. Never embed tests in production files or place adjacent `.test` files beside production modules.
- Rust production files may declare external modules behind `#[cfg(test)]`; test bodies live in `src/test/`. Keep private access through logical child modules instead of expanding public APIs for tests.
- Production TypeScript excludes the test directory and test globals. Typecheck tests separately. Production builds must reject imports of tests, Vitest or Testing Library.
- Keep Tauri resources on an explicit whitelist. Test directories and development dependencies must not enter app/DMG/distribution artifacts.
- Preserve existing assertions when moving tests. Cover embedded website navigation and system-browser OAuth separately, including return to the original tab and fallback when native authorization is unavailable.

## Development

```sh
npm ci
npm run check:layout
npm run check:storage
npm run typecheck:test
npm run build
npm test
npm run test:backend -- --locked
npm run tauri:build
npm run check:package -- dist "src-tauri/target/release/bundle/macos/MiaoGit.app"
```

Use `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` for Rust formatting.

## Working rules

- Implement the complete requested change before starting tests/debugging; then run focused and full relevant checks.
- Do not add explanatory prose to the UI unless requested.
- Do not use SSH for hosts other than GitHub/GitLab Git remotes.
- Do not post live test comments/reviews to business MR/PRs. Live OAuth/write acceptance needs a designated test repository and account.
- Update architecture documentation when responsibilities or layout change.
