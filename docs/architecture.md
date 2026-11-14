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

## Diff fetching and freshness

Opening a merge-request diff or using Refresh (Cmd/Ctrl+R) reads GitLab's current MR refs and latest diff-version refs. The base/start/head SHAs identify the snapshot; inconsistent responses are rejected instead of mixing revisions. New commits, force pushes and changed comparison bases produce a new snapshot and file list. Discussions and other MR metadata refresh separately, so a new comment does not invalidate unchanged code. There is no background diff polling.

Git objects are fetched into a bare repository only when the required commits are absent. File patches, context expansion, search and image previews use the displayed snapshot's exact SHAs and need no additional GitLab metadata requests while its objects remain cached. An unchanged refresh retains the current diff, selected file, expanded context and scroll position. Historical versions and commit-only comparisons remain pinned until the user chooses another comparison or refreshes to Latest.

Derived file lists, patches and image previews persist under each repository's `miaogit-diffs-v1/` directory. Keys include the GitLab origin, immutable comparison SHAs, paths and relevant whitespace/context options. Concurrent computations of the same entry share one result; repository fetches are serialized. Each repository's derived cache is limited to 64 MiB, with entries capped at 8 MiB and older accesses evicted first. Corrupt entries or cache-write failures fall back to recomputation. Existing repository pruning includes this data in its 5 GiB budget, and deleting a connection or changing its GitLab origin removes its repository caches.

## Building and packaging

The root npm scripts build and test the frontend and invoke Cargo/Tauri for native work. `npm run tauri:build` produces an app bundle on macOS and uses Tauri's default bundle targets elsewhere. Pull requests and pushes to `main` run frontend checks and native tests on Intel and Apple Silicon. License and source notices are included in the desktop bundle. Generated icon assets are checked in, so ordinary builds do not require the icon generator's Python tools. See [branding.md](branding.md) for regeneration.
