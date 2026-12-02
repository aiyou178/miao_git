# MiaoGit (喵叽) architecture

MiaoGit is a Tauri desktop app for GitLab and GitHub.com. Its [navigation specification](website-review.md) preserves two workspaces: persistent tabs showing the real websites, and a native aggregate review workspace. The native viewer takes over supported diff and commit routes from either workspace. System-browser OAuth authorizes native API access independently of website sign-in.

**Implementation status:** the dual-forge shell now has separate Web tabs and Aggregated reviews surfaces. The GitLab embedded navigation handler and session stores are retained, and the same tab/diff interception contract is shared with GitHub. Native aggregation remains available rather than being folded into the website surface.

## Boundaries

`forge/` contains the shared connection/review orchestration, typed command protocol, OAuth lifecycle and GitHub adapter. Small repository/review/CI contracts isolate host-specific requests and identity conversion. The existing GitLab service also owns the original child WebView navigation policy and persistent browser-store bindings. Reuse these for website navigation; do not move route policy or credentials into React. New OAuth-authenticated review paths use the shared `git/` engine; legacy sessions keep their existing fetch behavior while migrating.

`git/` owns bare repositories, immutable file lists, patches, images, object restoration and derived cache. `review/markdown.rs` owns Markdown block parsing/matching and source coordinates. Both hosts use these modules; remote file-list truncation cannot truncate the local review. Mermaid SVG generation, syntax highlighting, scrolling and zoom remain in the WebView. All image reads share Rust MIME/size validation for PNG, JPEG, GIF, WebP, BMP, ICO, AVIF and static SVG. SVG previews use image elements with active/external content rejected, while source diffs remain available. Each old/new image loads independently; the shared viewer supports fit, actual pixels, zoom gestures and dragging.

`src/features/review/` contains shared diff, Markdown, file tree and comment components, the Aggregated reviews controller, separate connection/review-action/CI components, models and one typed native client. `src/app/WebsiteWorkspace.tsx` owns the Web tabs surface and switches into the shared diff view when Rust emits a supported route. Rust returns capabilities for the resource and user. GitLab-only actions are not issued on GitHub.

## Authentication

GitHub.com uses a MiaoGit OAuth App with device authorization (`repo read:org offline_access`). Build with public `MIAOGIT_GITHUB_CLIENT_ID` or enter a client ID in the connection dialog. No client secret is shipped.

GitLab.com and each self-managed GitLab instance require their own public OAuth application with `api read_repository`. The device flow is preferred; an explicitly unsupported device endpoint falls back to PKCE S256 and the registered callback `miaogit://oauth/gitlab/callback`. Configure `MIAOGIT_GITLAB_CLIENT_ID` for gitlab.com or enter an instance-specific client ID. Invalid client IDs, transport failures and denied permission do not trigger a flow fallback. Register applications in the site's application settings before live sign-in.

Rust validates the verification origin and PKCE state, opens the default browser, manages expiry/cancellation and verifies `/user` before replacing an account's authentication. Reconnecting an existing account cannot switch its user identity. The keychain stores OAuth access/refresh token bundles. Refresh is serialized per connection and rotates tokens together. Frontend status contains only an authorization code, verification URL and progress/error state.

OAuth API authentication uses Bearer, while GitLab PAT compatibility retains its prior authentication. Git HTTPS requests use native credentials. The system browser and embedded site use separate sessions. Changing native API credentials must not clear or reassign a website profile; website cookies are neither exported to the system browser nor substituted for OAuth tokens.

For a GitHub PR without native OAuth, WebKit downloads the website’s text patch through the active macOS tab’s profile. An isolated script reads comparison identity and website sign-in state. Rust validates the active tab, URL, hunk lengths and independent page totals before displaying the shared Changes component. Rust keeps bounded per-tab patch/blob data, checks Git blob IDs for full-file previews and prepares Markdown, whitespace and context on demand. Website comments reuse the inline composer; Rust pins their path, side and range to the verified patch, refreshes the remote identity, and suppresses duplicate/uncertain sends. An isolated WebKit transport posts to GitHub's own first-party website endpoint with the profile's existing login; cookies and the fetch nonce remain in WebKit. Immediate posting cannot silently submit another pending review. Historical website snapshots remain read-only. The OAuth adapter continues to provide complete API discussion and review management independently.

## Storage and migration

The bundle ID remains `app.aiyou178.miaogit`. SQLite uses WAL and transactions. A version-1 database is backed up to `miaogit.pre-forge-v1.sqlite` using SQLite's consistent `VACUUM INTO` before upgrading.

`storage/` owns WebKit LocalStorage disk monitoring and checkpoint maintenance. Before opening remote profiles, at five-second intervals, and during normal quit it scans only the app's LocalStorage SQLite files without following symlinks. It uses SQLite's `wal_checkpoint(TRUNCATE)` with a zero busy timeout; it never deletes or directly truncates database/WAL/SHM files. A held reader leaves data intact and is retried. Session cookies are persisted before child views and retained data stores are released during shutdown. A busy checkpoint can remain until the next launch.

The macOS Quit menu/Command-Q uses a normal menu action routed through Tauri's cancellable exit event; the predefined native Quit item otherwise terminates AppKit without that event. Closing the main window uses the same deferred shutdown. The final Exit event also makes a non-waiting checkpoint attempt for Dock/system termination; if a WebKit reader is still present, launch maintenance completes it later.

Deferred shutdown has a ten-second deadline and catches cleanup-task panics; either result still reaches application exit. A second explicit quit can bypass a stalled cleanup. The single bounded `storage-shutdown.json` records phase/outcome only, without private website state.

Runtime checkpoints start at 16 MiB of WAL. A profile whose WAL still exceeds 64 MiB pauses LocalStorage writes and new website navigation until checkpointing succeeds; 256 MiB across profiles or an incomplete bounded scan pauses all profiles. These are sampled backstops, not filesystem quotas: in-flight writes between samples can exceed the threshold. The document-start website guard also bounds write rate to an 8 MiB burst replenished over a minute, caps one value at 4 MiB, skips identical writes, and covers method and named-property writes. A quota rejection leaves the previous value intact; it does not clear drafts or authentication data. Existing pages are retained rather than reloaded for maintenance.

The confirmed November 30 incident involved GitLab's `gl-snowplow-pseudonymized-urls`, about 14,700 entries with repeated original URLs, and a WebKit-owned persistent WAL reader with no backfill progress. GitLab's public tracking code prepends a timestamped entry and rewrites its complete 24-hour list without a count/byte cap or duplicate suppression. This accounts for write amplification; the precise WebKit reason for the pinned reader is not established. The website guard bounds only this disposable telemetry cache to 64 unique URLs/64 KiB and suppresses timestamp-only rewrites within a minute. It preserves other website values. The upstream references are [GitLab tracking](https://gitlab.com/gitlab-org/gitlab/-/blob/master/app/assets/javascripts/tracking/utils.js), [WebKit storage](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/NetworkProcess/storage/SQLiteStorageArea.cpp) and [SQLite WAL/checkpoint starvation](https://www.sqlite.org/wal.html).

The shell's view preferences share a 1 MiB budget, a 4 KiB entry limit (512 KiB for all saved tabs), deduplication and throttled scroll persistence. Tabs retain at most 16 owners and 32 pages per owner. Native tab URLs also retain at most 32 records per connection and unchanged URLs do not rewrite timestamps. Review data stays in the native stores. The app SQLite connection uses a 4 MiB journal-size limit and 256-page automatic checkpoint, plus idle/quit checkpoints; a journal-size limit alone does not cap a WAL pinned by readers.

`storage-health.json` is one atomically replaced, bounded diagnostic snapshot containing byte counts, checkpoint outcomes and opaque profile IDs. It includes no URLs, LocalStorage values, cookie contents or tokens. `npm run check:storage` rejects new shell LocalStorage write sites outside the bounded writer; frontend stress tests and native held-reader/path-boundary tests run in the existing CI jobs.

Version 2 introduces shared connections, request/thread/snapshot caches, viewed/read state, favorites, notifications, comment outbox and conditional HTTP cache. It imports existing GitLab IDs and state transactionally. Original GitLab tables remain for compatibility and GitLab-only data; normal review results and legacy comment outcomes are mirrored to shared storage. Interrupted sends become ambiguous and are never blindly replayed.

GitHub repository identities are `owner/name` strings, distinct from issue/PR numbers and REST/GraphQL comment identities. GitLab numeric conversion is confined to its adapter. A comment outbox records a stable marker before submission; refreshing threads reconciles ambiguous GitHub writes using that marker.

## Snapshots and limits

Opening or refreshing checks exact refs; unchanged code reuses the snapshot while discussion/CI metadata refresh separately. There is no background diff polling. GitHub PR comparisons pin target/head SHAs and merge base; fetches use the upstream PR ref so fork objects are available. Force pushes and target changes create another snapshot. Historical GitHub snapshots are only the revisions actually observed locally, and historical/commit previews are read-only.

File patches, images and Markdown use the displayed immutable SHAs. Missing objects are restored for those exact SHAs rather than substituted with the newest revision. Comment coordinates are prepared in Rust; GitHub comments additionally must fall within PR diff hunks. A changed head rejects stale submissions and retains the frontend draft.

Each repository's derived cache has a 64 MiB budget and 8 MiB per-entry cap; repository storage shares a 5 GiB pruning budget. Metadata caching is bounded to 64 MiB per connection. Corrupt/disposable derived entries are recomputed. GitHub REST uses API version `2026-03-10`, ETags and server rate-limit waiting periods. Mutation requests are not automatically retried, and credentials are not forwarded through cross-origin artifact redirects.

Git LFS image pointers are parsed in Rust with an 8 MiB preview limit. Native GitHub uses the repository's LFS download batch API; GitLab resolves the pinned raw-file API with `lfs=true`. Website-only GitHub uses its originating WebKit profile and exact repository/ref/path redirects, without exporting credentials. Resolved image bodies must match both the pointer's SHA-256 and size before preview or caching; a moved branch cannot silently replace the reviewed image. Download credentials stay scoped to their origin.

Markdown supports at most 1 MiB per source, 4,096 output blocks and 4 MiB of rendered source. Native preparation has a global two-worker bound. React defers offscreen blocks and preserves one comment editor through selection changes.

## Tests and packaging

All TypeScript tests/helpers/fixtures live under `src/test/`; all Rust test bodies and helpers live under `src-tauri/src/test/`. Rust test files retain logical child-module access behind `cfg(test)`. Frontend production and test typechecking configurations are separate. The production module graph rejects test/runner imports.

PR/main checks validate layout, test types, builds, frontend tests and Rust tests on Intel/Apple Silicon, then inspect app/distribution contents. Tauri resources explicitly include only LICENSE and NOTICE in addition to the production frontend. No test source or fixtures are copied into application artifacts. Test sources remain in Git for contributors.

`npm run check:package -- <targets...>` checks application/frontend directories, ZIP/tar distribution archives and, on macOS, verified read-only mounted DMGs. Regression tests inject a forbidden test file into temporary packages and an indirect test import into a temporary production build to verify both boundaries.

Live identity, private-repository access and remote review writes need registered OAuth client IDs and a designated test account/PR; loopback API fixtures and temporary real Git repositories provide repeatable offline regression coverage.
