# MiaoGit (喵叽) architecture

MiaoGit is a Tauri desktop app. React renders the application shell and native review views; Rust owns GitLab requests, embedded WebViews, Git processes, SQLite and the OS credential store.

## Source layout

```text
src/
  app/                    App entry, shell, appearance and their tests
  features/gitlab/        GitLab UI, typed Tauri client, models and tests
  styles/                 Theme tokens, base rules, controls and review styles
  test/                   In-memory GitLab fixtures and shared test setup
src-tauri/
  src/gitlab/             GitLab service and embedded-browser scripts
  src/                    Commands, database, credentials and native window setup
  capabilities/           Tauri permissions
  icons/                  Generated desktop icons
assets/branding/          Original approved artwork
public/branding/          Generated browser and header assets
scripts/                  Local app builds and icon generation
.github/workflows/        PR and main-branch checks
```

Components call `src/features/gitlab/client.ts` directly. That client invokes Tauri commands and subscribes to native events. There is one desktop runtime, with no provider or platform-selection layer. Frontend tests mock the client module with in-memory GitLab fixtures; backend tests use temporary databases, Git repositories and loopback HTTP fixtures.

Styles have one entry point, `src/styles/index.css`. `theme.css` defines appearance and diff colors, `base.css` defines document defaults, `components.css` contains reusable controls, and `gitlab.css` contains browser/review-specific layout and syntax highlighting.

## Authentication

Each saved connection belongs to a GitLab origin. Users can sign in inside the app or provide a personal access token. The embedded browser uses its own persistent cookie store; the operating system's default browser has a separate session.

On macOS, the cookie bridge lets native GitLab requests use the embedded browser session. Write requests also obtain GitLab's CSRF token. API token authentication does not sign in embedded web pages. Local Git fetches use HTTPS token authentication or the user's existing Git SSH configuration; website cookies are not exported to Git credentials.

The cookie bridge and packaged app have been validated on macOS. Other desktop targets require native qualification. Live sign-in and remote review operations require a user-provided GitLab instance and credentials.

## Storage

The application identity is `app.aiyou178.miaogit`. It uses its own application data directory and does not migrate another application's profile.

- `miaogit.sqlite` stores connections, WebView store bindings, review caches, notifications, viewed state and the comment outbox. SQLite uses WAL, foreign keys and transactions. A send interrupted in flight is marked ambiguous to avoid silently posting it twice.
- Access tokens live in the OS credential store under the MiaoGit service name.
- Native WebView stores contain cookies and website data.
- `cache/gitlab/` holds disposable Git objects.
- Main-window local storage contains tab state, theme and editor preferences.

The database contains private repository metadata and comment text. Deleting a connection removes its application records and saved token; it does not necessarily log out a browser store shared by surviving tabs.

## Building and packaging

The root npm scripts build and test the frontend and invoke Cargo/Tauri for native work. `npm run tauri:build` produces an app bundle on macOS and uses Tauri's default bundle targets elsewhere. Pull requests and pushes to `main` run frontend checks and native tests on Intel and Apple Silicon. License and source notices are included in the desktop bundle. Generated icon assets are checked in, so ordinary builds do not require the icon generator's Python tools. See [branding.md](branding.md) for regeneration.
