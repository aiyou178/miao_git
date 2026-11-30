# Website-first review

This is the navigation specification for MiaoGit on GitLab.com, self-managed GitLab and GitHub.com. MiaoGit keeps **both** of its original workspaces: a website workspace with the real site in persistent tabs, and a native aggregate workspace for cross-site review data. GitHub support extends the same two-mode behavior; it does not replace the earlier GitLab website path.

## The reviewer's path

1. On launch, restore the active website tab and its browser profile. For a new connection, open the site's own page. Browsing, signing in on the site and using its features require no OAuth client ID or successful native API check.
2. Use the workspace rail to choose **Web tabs** or **Aggregated reviews**. Web tabs are the original website-first mode. Its expanded panel lists named tabs; collapsing it retains numbered, clickable compact tabs directly below the Web tabs icon. Command+1 through Command+9 select tabs by their displayed order, including from embedded websites and local diffs. Aggregated reviews combines GitLab and GitHub requests, notifications, CI, cached data and native actions in one typed review UI. Switching modes does not close tabs or discard native review state.
   In Aggregated reviews, use the toolbar's list toggle to hide or show the request list. Hiding it gives the detail view the full width and retains the list's scroll position, selected request and width. Visibility and width are remembered. Drag the divider beside the list to resize it; double-click restores the default width. The focused divider also supports Left/Right and Home/End. Resizing the window preserves room for request details without overwriting the saved width.
3. In Web tabs, follow the site's links as usual. Repositories, issues, MR/PR conversations, approval and merge controls, CI, settings and Web IDEs use the pages served by the site. In Aggregated reviews, selecting an item opens the same request in the native overview and action panels; its **Open website** action returns to the real site.
4. Enter **Changes** on GitLab or **Files changed** on GitHub. For a supported comparison, open the shared local diff inside the website content area and keep the originating tab alive. The workspace rail and expanded or compact tab panel stay visible and clickable. Switching tabs retains each local diff's reading position and unsent editor state; inactive diffs do not handle keyboard shortcuts. A standalone commit can open the same viewer in read-only mode. Existing source/Markdown diffs, Mermaid, commenting and snapshot caching remain available under the same capability rules.
5. **Back to website** reveals the originating tab, with its session, history and scroll position intact. **View on website** opens the exact intercepted URL in that tab, including its query and fragment. If native review cannot open that comparison (for example, private-repo API access is missing), take the latter path automatically. That page and its reloads must remain on the website; a later deliberate diff navigation can intercept again.

## What to intercept

Classify the top-level destination against the tab's connection, including its exact origin and any GitLab installation subpath. The address bar, normal links and in-page navigation use the same rules. Examples below omit the installation prefix.

| Destination | Where it opens |
| --- | --- |
| GitLab `/<group>/<project>/-/merge_requests/42`, or GitHub `/owner/repo/pull/42` | Website in Web tabs; native overview in Aggregated reviews when selected there. The website overview is never an implicit request for a local diff. |
| GitLab `/<group>/<project>/-/merge_requests/42/diffs` or `/changes` on that MR | Local MR diff. Accept nested namespaces; retain `diff_id` and `commit_id` when present. |
| GitHub `/owner/repo/pull/42/files` or its `/pull/42/changes` equivalent | Local PR diff for the comparison selected on the website. |
| GitLab `/<group>/<project>/-/commit/<sha>` or GitHub `/owner/repo/commit/<sha>` | Local commit diff, pinned to that commit and read-only. Preserve the GitLab MR commit selection when opened in its MR context. |
| Commit **lists**, trees, blobs, CI/Actions, Web IDEs (including `github.dev`), unsupported comparisons and other site URLs | Website. No native diff fetch. |

On macOS, a GitHub website tab without native credentials can display a read-only PR patch. WebKit reads the website diff in that same tab; Rust checks file count, change totals and complete hunk lengths before rendering. Unsupported or incomplete patches stay on the website. Commenting and full-file context require the website or an authorized native connection.

A route matches only if the adapter can identify the project, request or commit **and the requested revision**. A range, historical revision, file or line link the viewer cannot reproduce stays on the website rather than silently showing the latest diff or losing the anchor. Recognizing a URL pasted into the optional native review list is not permission to intercept every URL that resolver accepts.

## Browser, identity and native boundaries

- Reuse the persistent child WebView and navigation-policy approach from the GitLab shell. Observe full and same-document navigation (including history changes); handle new-tab links in their originating profile. A click and a subsequent location report must not open two viewers. A delayed result from a closed or switched tab must not steal focus.
- When the active website is hidden for native review, Rust returns keyboard focus to the main WebView. The split diff virtualizes source rows and discussions while keeping its active comment editor in a stable DOM slot outside those lists; scrolling, lazy file expansion and background view updates must preserve its draft, caret and composition state. Comment inputs recover an unexpected blur to the document after layout/native focus changes, preserving the selection and textarea scroll position. Recovery is suspended while the app is unfocused and never overrides deliberate pointer, Tab, shortcut or another control's focus; hidden or removed editors cannot reclaim focus.
- On macOS, a window-scoped Rust keyboard monitor consumes Command+number once and sends a typed tab-selection event to the trusted shell. This works independently of the focused child WebView or website origin; remote pages cannot inspect native credentials. Other platforms retain the scoped website shortcut bridge and trusted-shell keyboard fallback.
- Rust owns origin validation, route classification, comparison selection and the decision to stay on the web or start a local diff. The trusted shell switches views for that tab using the existing typed review client. Remote pages and subframes have no Tauri command access. An iframe, redirect from an unrelated site or lookalike hostname cannot initiate a credentialed native review.
- Website sign-in, SSO and cookies belong to the embedded browser profile. Preserve existing GitLab tabs, physical store bindings, connection IDs and saved sessions on upgrade. Resolve native credentials for the matching account and site only; when the account is ambiguous, stay on the website.
- Keep system-browser OAuth for **native API authorization**. Completing OAuth does not sign the embedded website in, and signing in to GitHub's website does not grant its cookies to the native GitHub adapter. Preserve the existing GitLab PAT and origin-scoped session/CSRF compatibility paths. Never inject an API token into a page or transfer cookies to the system browser.
- **Open in system browser** remains an explicit action in both modes, also available for a site or identity provider that requires it. Ordinary website and Web IDE navigation does not invoke the system browser automatically.

## Acceptance

| Exercise | Expected result |
| --- | --- |
| Restart with a saved GitLab tab; add a GitHub connection without configuring OAuth. | The GitLab tab retains its site login. GitHub's real page opens and allows website sign-in. The aggregate workspace remains separately available and is not required for website browsing. |
| From a self-managed GitLab under `/gitlab`, open an MR overview, its Changes tab at a specific version, then Back. | The overview is the site's own page; only the requested comparison opens locally. Back reveals the same tab at its previous position. |
| On GitHub, go from PR conversation to Checks, then Files changed, then View on website and reload. | Only Files changed opens a local diff. Choosing the website shows GitHub's actual diff and reload does not bounce back to native. |
| Repeat via a pasted URL, a same-document transition and a new tab. Switch tabs while a diff is loading. | Each supported navigation opens once, in its own account/tab. An old completion cannot replace the active page. |
| Visit a private PR using a website login but no native authorization, or open a deep link the local viewer cannot represent. | A verified website patch opens in the shared Changes workspace on macOS. Otherwise the full original web URL remains usable. |
| Visit a lookalike host, load a diff URL in an iframe, or use two profiles for the same host. | No untrusted navigation starts a native fetch and one profile never borrows another account's credentials. |
| Switch Web tabs → Aggregated reviews → Web tabs. | The website tab/session returns unchanged; the aggregate selection and native state remain available when that workspace is selected again. |

Navigation regressions belong in `src/test/` (shell transitions) and `src-tauri/src/test/` (matching, isolation and fallback). Live checks use designated test MR/PRs and separate profiles; a real business discussion is not a test target.

The macOS website snapshot opens the same continuous Changes workspace as an authenticated review: file tree/list and filters, viewed flags scoped to the browser profile and patch digest, split/unified layouts, whitespace handling and cross-file find. Context, binary image previews and rendered Markdown use the originating tab and Git blob identities. An unavailable or changed blob never substitutes a different revision. Signed-in GitHub tabs can write inline comments or add comments to a pending review from source and rendered Markdown. Rust verifies the selected side/range against the original patch and revalidates the remote snapshot before each write. The originating WebKit profile uses GitHub's own same-origin website comment transport; its nonce and cookies never enter the frontend or native API adapter. An immediate comment never submits unrelated pending review drafts. Uncertain delivery is retained by request ID and is not automatically retried. Native API posting and complete discussion/review management remain separately available through OAuth.

Refreshing an unchanged website comparison keeps the reading position and per-file state. Only snapshots actually observed in this session appear in the revision selector; the native cache retains the four most recent across tabs. Older versions are read-only.
