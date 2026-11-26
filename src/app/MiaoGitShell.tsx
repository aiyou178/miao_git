import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Check,
  GitMerge,
  Plus,
  Search,
  Settings,
  X,
  PanelsTopLeft,
  ArrowLeft,
  ArrowRight,
  Copy,
  Pencil,
} from "lucide-react";
import { gitlabClient } from "../features/gitlab/client";
import type {
  GitLabConnection,
  GitLabLocalDiffRequest,
  GitLabWebPageOpenRequest,
  GitLabWebPanelBounds,
} from "../features/gitlab/types";
import { ThemeControl, useTheme } from "./ThemeControl";
import type { GitLabPanelRouteResult } from "../features/gitlab/GitLabPanel";
import {
  isGitLabCommitRoute,
  isGitLabMergeRequestDiffRoute,
} from "../features/gitlab/gitlabCommitRoute";
const GitLabCommitDiffPanel = lazy(() =>
  import("../features/gitlab/GitLabCommitDiffPanel").then((m) => ({
    default: m.GitLabCommitDiffPanel,
  })),
);
const GitLabPanel = lazy(() =>
  import("../features/gitlab/GitLabPanel").then((m) => ({
    default: m.GitLabPanel,
  })),
);
type ReviewSurface = "workspace" | "web";
const GITLAB_WEB_PAGES_STORAGE_KEY = "miaogit.web-pages";
const GITLAB_BROWSER_OWNER_STORAGE_KEY = "miaogit.browser-owner";
const GITLAB_PAGE_RAIL_COLLAPSED_WIDTH = 48;
interface GitLabWebPage {
  id: string;
  initialUrl?: string;
  title?: string;
}
export function MiaoGitShell() {
  const [surface, setReviewSurface] = useState<ReviewSurface>("web");
  const [gitlabConnection, setGitlabConnection] =
    useState<GitLabConnection | null>(null);
  // A tab's persistent profile belongs to its original browser owner, not to
  // whichever GitLab instance happens to be open in that tab right now.
  const [gitlabBrowserConnection, setGitlabBrowserConnection] =
    useState<GitLabConnection | null>(null);
  const [preferredGitlabConnection, setPreferredGitlabConnection] =
    useState<GitLabConnection | null>(null);
  const [gitlabConnectionRevision, setGitlabConnectionRevision] = useState(0);
  const gitlabKnownConnections = useRef<Record<string, GitLabConnection>>({});
  const gitlabPageSites = useRef<Record<string, GitLabConnection>>({});
  const gitlabWebUrlsRef = useRef<Record<string, string>>({});
  const gitlabNavigationEpoch = useRef(0);
  const restoredDiffRoutesTriggered = useRef(new Set<string>());
  const [gitlabRouteRequest, setGitlabRouteRequest] =
    useState<GitLabLocalDiffRequest | null>(null);
  const [gitlabLocalDiffStatus, setGitlabLocalDiffStatus] = useState<{
    requestId: string;
    state: "loading" | "ready" | "error";
    error?: string;
  } | null>(null);
  const gitlabCommitRoute =
    gitlabRouteRequest && isGitLabCommitRoute(gitlabRouteRequest.url)
      ? gitlabRouteRequest
      : null;
  const [failedGitlabDiffRequest, setFailedGitlabDiffRequest] =
    useState<GitLabLocalDiffRequest | null>(null);
  const [gitlabSurfaceNotice, setGitlabSurfaceNotice] = useState<string | null>(
    null,
  );
  const [gitlabWebPages, setGitlabWebPages] = useState<GitLabWebPage[]>([
    { id: "main" },
  ]);
  const [activeGitLabWebPageId, setActiveGitLabWebPageId] = useState("main");
  const [gitlabWebLoading, setGitlabWebLoading] = useState<
    Record<string, boolean>
  >({});
  const [gitlabWebUrls, setGitlabWebUrls] = useState<Record<string, string>>(
    {},
  );
  const [gitlabLocalDiffUrls, setGitlabLocalDiffUrls] = useState<
    Record<string, string>
  >({});
  const [gitlabBackState, setGitlabBackState] = useState({
    key: "",
    available: false,
  });
  const [gitlabBackPending, setGitlabBackPending] = useState(false);
  const [gitlabPagesReadyConnectionId, setGitlabPagesReadyConnectionId] =
    useState<string | null>(null);
  const gitlabWebPagesRef = useRef(gitlabWebPages);
  gitlabWebPagesRef.current = gitlabWebPages;
  const [gitlabPageRailExpanded, setGitlabPageRailExpanded] = useState(false);
  const [gitlabSidebarMode, setGitlabSidebarMode] = useState<"tabs" | "mrs">(
    "tabs",
  );
  const [gitlabOverlayOpen, setGitlabOverlayOpen] = useState(false);
  const gitlabSidebarWidth = gitlabPageRailExpanded
    ? gitlabSidebarMode === "mrs"
      ? 320
      : 224
    : 0;
  const [gitlabUnread, setGitlabUnread] = useState(0);
  const gitlabUnreadRef = useRef(0);
  const { preference: themePreference, setPreference: setThemePreference } =
    useTheme();
  const gitlabPanelHost = useRef<HTMLElement | null>(null);
  const gitlabPageConnectionId = useRef<string | null>(null);

  const handleGitLabConnectionChange = useCallback(
    (connection: GitLabConnection | null, connections: GitLabConnection[]) => {
      for (const item of connections)
        gitlabKnownConnections.current[item.id] = item;
      setGitlabConnection((current) =>
        sameGitLabConnection(current, connection) ? current : connection,
      );
      setGitlabBrowserConnection((current) => {
        if (current) {
          const updated = connections.find((item) => item.id === current.id);
          if (updated)
            return sameGitLabConnection(current, updated) ? current : updated;
          // Deleting a saved connection is explicit. Choose a remaining owner
          // only in that case; ordinary detected-site selection never does this.
          if (!connection || !connections.length) return current;
        }
        const savedOwner = localStorage.getItem(
          GITLAB_BROWSER_OWNER_STORAGE_KEY,
        );
        const owner =
          connections.find((item) => item.id === savedOwner) ?? connection;
        if (owner)
          localStorage.setItem(GITLAB_BROWSER_OWNER_STORAGE_KEY, owner.id);
        return owner;
      });
    },
    [],
  );

  const updateGitLabUnread = useCallback((value: number) => {
    gitlabUnreadRef.current = value;
    setGitlabUnread(value);
  }, []);

  const clearGitLabUnread = useCallback(() => {
    if (gitlabUnreadRef.current <= 0) return;
    updateGitLabUnread(0);
    void gitlabClient.markGitLabNotificationsRead().catch(() => undefined);
  }, [updateGitLabUnread]);

  useEffect(() => {
    let stopped = false;
    let unlisten: (() => void) | undefined;
    void gitlabClient
      .onGitLabWebPageOpenRequest((request: GitLabWebPageOpenRequest) => {
        if (stopped || request.connectionId !== gitlabBrowserConnection?.id)
          return;
        if (
          !gitlabWebPagesRef.current.some(
            (page) => page.id === request.sourcePageId,
          )
        )
          return;
        const url = validatedStoredWebUrl(request.url);
        if (!url) return;
        const pageId = `page-${request.requestId}`;
        if (!/^[A-Za-z0-9_-]{1,96}$/.test(pageId)) return;
        gitlabNavigationEpoch.current += 1;
        setGitlabWebPages((pages) =>
          pages.some((page) => page.id === pageId)
            ? pages
            : [...pages, { id: pageId, initialUrl: url }],
        );
        setActiveGitLabWebPageId(pageId);
        setGitlabRouteRequest(null);
        setGitlabLocalDiffStatus(null);
        setFailedGitlabDiffRequest(null);
        setGitlabSurfaceNotice(null);
        setReviewSurface("web");
      })
      .then((value) => {
        if (stopped) value();
        else unlisten = value;
      });
    return () => {
      stopped = true;
      unlisten?.();
    };
  }, [gitlabBrowserConnection?.id]);

  useEffect(() => {
    const connectionId = gitlabBrowserConnection?.id ?? null;
    if (connectionId === gitlabPageConnectionId.current) return;
    gitlabPageConnectionId.current = connectionId;
    setGitlabPagesReadyConnectionId(null);
    const restored = gitlabBrowserConnection
      ? readGitLabWebPageSession(gitlabBrowserConnection)
      : { pages: [{ id: "main" }], activePageId: "main" };
    setGitlabWebPages(restored.pages);
    setActiveGitLabWebPageId(restored.activePageId);
    setGitlabPageRailExpanded(false);
    setGitlabPagesReadyConnectionId(connectionId);
  }, [gitlabBrowserConnection?.id]);

  useEffect(() => {
    const connectionId = gitlabBrowserConnection?.id;
    if (!connectionId || gitlabPagesReadyConnectionId !== connectionId) return;
    persistGitLabWebPageSession(
      connectionId,
      gitlabWebPages.map((page) => ({
        ...page,
        initialUrl:
          gitlabWebUrls[JSON.stringify([connectionId, page.id])] ??
          page.initialUrl,
      })),
      activeGitLabWebPageId,
    );
  }, [
    activeGitLabWebPageId,
    gitlabBrowserConnection?.id,
    gitlabPagesReadyConnectionId,
    gitlabWebPages,
    gitlabWebUrls,
  ]);

  useEffect(() => {
    let stopped = false;
    let unlisten: (() => void) | undefined;
    void gitlabClient
      .getGitLabUnreadCount()
      .then((value) => {
        if (!stopped) updateGitLabUnread(value);
      })
      .catch(() => undefined);
    void gitlabClient
      .onGitLabNotification((event) => {
        if (!stopped) updateGitLabUnread(event.unreadCount);
      })
      .then((value) => {
        if (stopped) value();
        else unlisten = value;
      });
    return () => {
      stopped = true;
      unlisten?.();
    };
  }, [updateGitLabUnread]);

  useEffect(() => {
    let stopped = false;
    let unlisten: (() => void) | undefined;
    void gitlabClient
      .onGitLabLocalDiffRequest((request) => {
        if (stopped) return;
        const ownerId = request.browserConnectionId ?? request.connectionId;
        if (
          ownerId !== gitlabBrowserConnection?.id ||
          !gitlabWebPagesRef.current.some((page) => page.id === request.pageId)
        )
          return;
        const epoch = ++gitlabNavigationEpoch.current;
        void (async () => {
          let connection = gitlabKnownConnections.current[request.connectionId];
          const needsCatalogRefresh = !connection;
          if (!connection) {
            const connections = await gitlabClient
              .listGitLabConnections()
              .catch(() => []);
            for (const item of connections)
              gitlabKnownConnections.current[item.id] = item;
            connection = gitlabKnownConnections.current[request.connectionId];
          }
          const url =
            connection && validatedStoredGitLabUrl(request.url, connection);
          if (
            stopped ||
            epoch !== gitlabNavigationEpoch.current ||
            !connection ||
            !url ||
            !gitlabWebPagesRef.current.some(
              (page) => page.id === request.pageId,
            )
          )
            return;
          const key = JSON.stringify([ownerId, request.pageId]);
          gitlabPageSites.current[key] = connection;
          setPreferredGitlabConnection((current) =>
            sameGitLabConnection(current, connection) ? current : connection,
          );
          if (needsCatalogRefresh)
            setGitlabConnectionRevision((value) => value + 1);
          setGitlabLocalDiffUrls((urls) => ({ ...urls, [key]: url }));
          setActiveGitLabWebPageId(request.pageId);
          setGitlabSurfaceNotice(null);
          setFailedGitlabDiffRequest(null);
          setGitlabLocalDiffStatus({
            requestId: request.requestId,
            state: "loading",
          });
          setGitlabRouteRequest(request);
          setReviewSurface("workspace");
        })();
      })
      .then((value) => {
        if (stopped) value();
        else unlisten = value;
      });
    return () => {
      stopped = true;
      unlisten?.();
    };
  }, [gitlabBrowserConnection?.id]);

  const gitlabWebEligible = Boolean(gitlabBrowserConnection);
  const webPanelSuppressed = gitlabOverlayOpen;
  const gitlabWebPanelContext = useRef({
    connectionId: gitlabBrowserConnection?.id,
    activeGitLabWebPageId,
    surface,
    webPanelSuppressed,
  });
  gitlabWebPanelContext.current = {
    connectionId: gitlabBrowserConnection?.id,
    activeGitLabWebPageId,
    surface,
    webPanelSuppressed,
  };

  const reloadGitLabWebPage = useCallback(
    (connectionId: string, pageId: string) => {
      void gitlabClient
        .reloadGitLabWebPanel(connectionId, pageId)
        .catch((reason) => {
          setGitlabSurfaceNotice(
            `GitLab refresh failed: ${formatError(reason)}`,
          );
        });
    },
    [],
  );

  const gitlabHistoryKey = JSON.stringify([
    gitlabBrowserConnection?.id,
    activeGitLabWebPageId,
  ]);
  useEffect(() => {
    const connectionId = gitlabBrowserConnection?.id;
    if (!connectionId || surface !== "web" || webPanelSuppressed) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = async () => {
      const available = await gitlabClient
        .gitLabWebPanelHistory(connectionId, activeGitLabWebPageId, false)
        .catch(() => false);
      if (stopped) return;
      setGitlabBackState({ key: gitlabHistoryKey, available });
      // Native history also captures GitLab's same-document SPA navigation.
      timer = setTimeout(() => void update(), 1000);
    };
    void update();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [
    gitlabBrowserConnection?.id,
    activeGitLabWebPageId,
    gitlabHistoryKey,
    surface,
    webPanelSuppressed,
  ]);

  const goBackGitLabWebPage = async () => {
    if (!gitlabBrowserConnection || gitlabBackPending) return;
    setGitlabBackPending(true);
    setGitlabSurfaceNotice(null);
    try {
      await gitlabClient.gitLabWebPanelHistory(
        gitlabBrowserConnection.id,
        activeGitLabWebPageId,
        true,
      );
    } catch (reason) {
      setGitlabSurfaceNotice(
        `GitLab back navigation failed: ${formatError(reason)}`,
      );
    } finally {
      setGitlabBackPending(false);
    }
  };

  useEffect(() => {
    let stopped = false;
    let unlisten: (() => void) | undefined;
    void gitlabClient
      .onGitLabWebPanelEvent((event) => {
        if (stopped) return;
        const current = gitlabWebPanelContext.current;
        if (
          event.connectionId !== current.connectionId ||
          !gitlabWebPagesRef.current.some((page) => page.id === event.pageId)
        )
          return;
        if (event.kind === "loading") {
          const key = JSON.stringify([event.connectionId, event.pageId]);
          setGitlabWebLoading((current) => ({
            ...current,
            [key]: event.loading,
          }));
        } else if (event.kind === "location") {
          const url = validatedStoredWebUrl(event.url);
          if (!url) return;
          const key = JSON.stringify([event.connectionId, event.pageId]);
          if (gitlabWebUrlsRef.current[key] !== url)
            gitlabNavigationEpoch.current += 1;
          gitlabWebUrlsRef.current[key] = url;
          const site = findGitLabConnectionForUrl(
            url,
            Object.values(gitlabKnownConnections.current),
          );
          if (site) gitlabPageSites.current[key] = site;
          else delete gitlabPageSites.current[key];
          if (site && event.pageId === current.activeGitLabWebPageId)
            setPreferredGitlabConnection((previous) =>
              sameGitLabConnection(previous, site) ? previous : site,
            );
          setGitlabWebUrls((urls) =>
            urls[key] === url ? urls : { ...urls, [key]: url },
          );
        } else if (event.kind === "instance") {
          const key = JSON.stringify([event.connectionId, event.pageId]);
          const url = validatedStoredGitLabUrl(event.url, event.connection);
          const page = gitlabWebPagesRef.current.find(
            (item) => item.id === event.pageId,
          );
          const trackedUrl = gitlabWebUrlsRef.current[key] ?? page?.initialUrl;
          // Native discovery is bound to the current top document. A late result
          // from a previous navigation must not change the selected site's auth.
          if (!url || !trackedUrl || validatedStoredWebUrl(trackedUrl) !== url)
            return;
          const changed = !sameGitLabConnection(
            gitlabKnownConnections.current[event.connection.id],
            event.connection,
          );
          gitlabKnownConnections.current[event.connection.id] =
            event.connection;
          gitlabPageSites.current[key] = event.connection;
          if (changed) setGitlabConnectionRevision((value) => value + 1);
          if (event.pageId === current.activeGitLabWebPageId)
            setPreferredGitlabConnection((previous) =>
              sameGitLabConnection(previous, event.connection)
                ? previous
                : event.connection,
            );
        } else if (
          event.connectionId === current.connectionId &&
          event.pageId === current.activeGitLabWebPageId &&
          current.surface === "web" &&
          !current.webPanelSuppressed
        ) {
          reloadGitLabWebPage(event.connectionId, event.pageId);
        }
      })
      .then((value) => {
        if (stopped) value();
        else unlisten = value;
      });
    return () => {
      stopped = true;
      unlisten?.();
    };
  }, [reloadGitLabWebPage]);

  const selectGitLabWebPageShortcut = useCallback((shortcutNumber: number) => {
    const page = gitlabWebPagesRef.current[shortcutNumber - 1];
    if (!page) return false;
    gitlabNavigationEpoch.current += 1;
    setGitlabRouteRequest(null);
    setGitlabLocalDiffStatus(null);
    setFailedGitlabDiffRequest(null);
    setGitlabSurfaceNotice(null);
    setActiveGitLabWebPageId(page.id);
    setReviewSurface("web");
    return true;
  }, []);

  useEffect(() => {
    let stopped = false;
    let unlisten: (() => void) | undefined;
    void gitlabClient
      .onGitLabWebPageShortcutRequest((request) => {
        if (stopped || request.connectionId !== gitlabBrowserConnection?.id)
          return;
        selectGitLabWebPageShortcut(request.shortcutNumber);
      })
      .then((value) => {
        if (stopped) value();
        else unlisten = value;
      });
    return () => {
      stopped = true;
      unlisten?.();
    };
  }, [gitlabBrowserConnection?.id, selectGitLabWebPageShortcut]);

  useEffect(() => {
    if (!gitlabBrowserConnection) return;
    const key = JSON.stringify([
      gitlabBrowserConnection.id,
      activeGitLabWebPageId,
    ]);
    const url =
      gitlabWebUrls[key] ??
      gitlabWebPages.find((page) => page.id === activeGitLabWebPageId)
        ?.initialUrl ??
      gitlabBrowserConnection.baseUrl;
    const site =
      gitlabPageSites.current[key] ??
      findGitLabConnectionForUrl(
        url,
        Object.values(gitlabKnownConnections.current),
      );
    if (site && validatedStoredGitLabUrl(url, site))
      setPreferredGitlabConnection((previous) =>
        sameGitLabConnection(previous, site) ? previous : site,
      );
  }, [
    activeGitLabWebPageId,
    gitlabBrowserConnection,
    gitlabWebPages,
    gitlabWebUrls,
  ]);

  const currentGitLabWebPanelBounds = useCallback(
    (includeRail = false): GitLabWebPanelBounds | null => {
      const bounds = gitlabPanelHost.current?.getBoundingClientRect();
      if (!bounds || bounds.width < 1 || bounds.height < 1) return null;
      const railWidth = includeRail
        ? GITLAB_PAGE_RAIL_COLLAPSED_WIDTH + gitlabSidebarWidth
        : 0;
      return {
        x: bounds.x + railWidth,
        y: bounds.y,
        width: Math.max(1, bounds.width - railWidth),
        height: bounds.height,
      };
    },
    [gitlabSidebarWidth],
  );

  const showGitLabWebUrl = useCallback(
    async (
      connectionId: string,
      url?: string,
      allowDiffNavigation = false,
      pageId = activeGitLabWebPageId,
    ) => {
      const bounds = currentGitLabWebPanelBounds(true);
      if (!bounds) throw new Error("GitLab web panel is not ready yet.");
      // Choose the surface before dispatch: native navigation can synchronously
      // intercept a diff route and open the local workspace while we await it.
      gitlabNavigationEpoch.current += 1;
      setReviewSurface("web");
      await gitlabClient.showGitLabWebPanel(connectionId, pageId, bounds);
      if (url) {
        await gitlabClient.navigateGitLabWebPanel(
          connectionId,
          pageId,
          url,
          allowDiffNavigation,
        );
      }
    },
    [activeGitLabWebPageId, currentGitLabWebPanelBounds],
  );

  const openGitLabWebUrl = useCallback(
    async (connectionId: string, url: string) => {
      setGitlabRouteRequest(null);
      setGitlabLocalDiffStatus(null);
      setFailedGitlabDiffRequest(null);
      setGitlabSurfaceNotice(null);
      setReviewSurface("web");
      const site = gitlabKnownConnections.current[connectionId];
      if (site && validatedStoredGitLabUrl(url, site))
        setPreferredGitlabConnection(site);
      try {
        await showGitLabWebUrl(
          gitlabBrowserConnection?.id ?? connectionId,
          url,
        );
      } catch (reason) {
        setGitlabSurfaceNotice(formatError(reason));
      }
    },
    [gitlabBrowserConnection?.id, showGitLabWebUrl],
  );

  const activeGitLabUrl = gitlabBrowserConnection
    ? ((surface === "workspace"
        ? gitlabLocalDiffUrls[
            JSON.stringify([gitlabBrowserConnection.id, activeGitLabWebPageId])
          ]
        : undefined) ??
      gitlabWebUrls[
        JSON.stringify([gitlabBrowserConnection.id, activeGitLabWebPageId])
      ] ??
      gitlabWebPages.find((page) => page.id === activeGitLabWebPageId)
        ?.initialUrl ??
      gitlabBrowserConnection.baseUrl)
    : null;

  const navigateGitLabAddress = useCallback(
    async (value: string) => {
      if (!gitlabBrowserConnection)
        throw new Error("Select a GitLab connection before navigating.");
      const input = value.trim();
      let candidate = input;
      if (input.startsWith("/")) {
        try {
          candidate = new URL(
            input,
            activeGitLabUrl ?? gitlabBrowserConnection.baseUrl,
          ).toString();
        } catch {
          candidate = "";
        }
      } else if (input && !/^[a-z][a-z\d+.-]*:/i.test(input)) {
        candidate = `https://${input}`;
      }
      const url = validatedStoredWebUrl(candidate);
      if (!url)
        throw new Error(
          "Enter a valid HTTP or HTTPS URL without embedded credentials.",
        );
      setGitlabRouteRequest(null);
      setGitlabLocalDiffStatus(null);
      setFailedGitlabDiffRequest(null);
      setGitlabSurfaceNotice(null);
      setReviewSurface("web");
      await showGitLabWebUrl(gitlabBrowserConnection.id, url);
    },
    [activeGitLabUrl, gitlabBrowserConnection, showGitLabWebUrl],
  );

  const handleGitLabWebLoginRequired = useCallback(
    (connection: GitLabConnection) => {
      setGitlabRouteRequest(null);
      setGitlabLocalDiffStatus(null);
      setFailedGitlabDiffRequest(null);
      setGitlabSurfaceNotice(
        "Sign in to GitLab to load the aggregate workspace.",
      );
      void showGitLabWebUrl(
        gitlabBrowserConnection?.id ?? connection.id,
        connection.baseUrl,
      ).catch((reason) => {
        setGitlabSurfaceNotice(
          `GitLab sign-in could not be opened: ${formatError(reason)}`,
        );
      });
    },
    [gitlabBrowserConnection?.id, showGitLabWebUrl],
  );

  const handleGitLabRouteResult = useCallback(
    (result: GitLabPanelRouteResult) => {
      setGitlabRouteRequest((current) =>
        current?.requestId === result.request.requestId &&
        !(result.ok && isGitLabCommitRoute(current.url))
          ? null
          : current,
      );
      if (result.ok) {
        setGitlabLocalDiffStatus({ requestId: result.request.requestId, state: "ready" });
        setFailedGitlabDiffRequest(null);
        setGitlabSurfaceNotice(null);
        return;
      }
      setGitlabLocalDiffStatus({
        requestId: result.request.requestId,
        state: "error",
        error: result.error ?? "The local diff could not be loaded.",
      });
      setFailedGitlabDiffRequest(result.request);
      setGitlabSurfaceNotice(
        "Local diff unavailable. Opening GitLab; you can retry the local diff.",
      );
      void showGitLabWebUrl(
        result.request.browserConnectionId ?? result.request.connectionId,
        result.request.url,
        true,
        result.request.pageId,
      ).catch((reason) => {
        setGitlabSurfaceNotice(
          `Local diff and GitLab web fallback failed: ${formatError(reason)}`,
        );
        setReviewSurface("web");
      });
    },
    [showGitLabWebUrl],
  );

  const retryGitLabLocalDiff = () => {
    if (!failedGitlabDiffRequest) return;
    gitlabNavigationEpoch.current += 1;
    const request = {
      ...failedGitlabDiffRequest,
      requestId: crypto.randomUUID(),
    };
    setFailedGitlabDiffRequest(null);
    setGitlabLocalDiffStatus({ requestId: request.requestId, state: "loading" });
    setGitlabSurfaceNotice(null);
    setActiveGitLabWebPageId(request.pageId);
    setGitlabRouteRequest(request);
    setReviewSurface("workspace");
  };

  const handleLocalDiffUrlChange = useCallback(
    (connectionId: string, value: string) => {
      if (connectionId !== gitlabConnection?.id) return;
      const url = validatedStoredGitLabUrl(value, gitlabConnection);
      if (!url) return;
      if (!gitlabBrowserConnection) return;
      const key = JSON.stringify([
        gitlabBrowserConnection.id,
        activeGitLabWebPageId,
      ]);
      setGitlabLocalDiffUrls((urls) =>
        urls[key] === url ? urls : { ...urls, [key]: url },
      );
    },
    [activeGitLabWebPageId, gitlabBrowserConnection, gitlabConnection],
  );

  const activeGitLabInitialUrl = gitlabWebPages.find(
    (page) => page.id === activeGitLabWebPageId,
  )?.initialUrl;

  useEffect(() => {
    if (
      surface !== "web" ||
      !gitlabBrowserConnection ||
      !activeGitLabUrl ||
      !isGitLabMergeRequestDiffRoute(activeGitLabUrl)
    )
      return;
    let target: URL;
    let base: URL;
    try {
      target = new URL(activeGitLabUrl);
      base = new URL(gitlabBrowserConnection.baseUrl);
    } catch {
      return;
    }
    if (target.origin !== base.origin) return;
    const key = JSON.stringify([
      gitlabBrowserConnection.id,
      activeGitLabWebPageId,
      target.toString(),
    ]);
    if (restoredDiffRoutesTriggered.current.has(key)) return;
    restoredDiffRoutesTriggered.current.add(key);
    const request: GitLabLocalDiffRequest = {
      requestId: crypto.randomUUID(),
      connectionId: gitlabBrowserConnection.id,
      browserConnectionId: gitlabBrowserConnection.id,
      pageId: activeGitLabWebPageId,
      url: target.toString(),
      versionId: target.searchParams.get("diff_id"),
    };
    void gitlabClient
      .hideGitLabWebPanel(gitlabBrowserConnection.id, activeGitLabWebPageId)
      .catch(() => undefined);
    setGitlabLocalDiffStatus({ requestId: request.requestId, state: "loading" });
    setGitlabRouteRequest(request);
    setReviewSurface("workspace");
  }, [
    activeGitLabUrl,
    activeGitLabWebPageId,
    gitlabBrowserConnection,
    surface,
  ]);

  useEffect(() => {
    const shouldShow =
      surface === "web" &&
      gitlabWebEligible &&
      gitlabBrowserConnection &&
      gitlabPagesReadyConnectionId === gitlabBrowserConnection.id &&
      !webPanelSuppressed;
    if (!shouldShow) {
      void gitlabClient.hideGitLabWebPanel().catch(() => undefined);
      return;
    }
    const connectionId = gitlabBrowserConnection.id;
    const pageId = activeGitLabWebPageId;
    const host = gitlabPanelHost.current;
    if (!host) return;
    let stopped = false;
    const syncBounds = (show: boolean) => {
      const bounds = currentGitLabWebPanelBounds(true);
      if (!bounds || stopped) return;
      const operation = show
        ? gitlabClient.showGitLabWebPanel(
            connectionId,
            pageId,
            bounds,
            activeGitLabInitialUrl,
          )
        : gitlabClient.resizeGitLabWebPanel(connectionId, pageId, bounds);
      void operation.catch((reason) => {
        if (stopped) return;
        setGitlabSurfaceNotice(formatError(reason));
      });
    };
    const frame = window.requestAnimationFrame(() => syncBounds(true));
    const observer = new ResizeObserver(() => syncBounds(false));
    const onResize = () => syncBounds(false);
    observer.observe(host);
    window.addEventListener("resize", onResize);
    return () => {
      stopped = true;
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", onResize);
      void gitlabClient
        .hideGitLabWebPanel(connectionId, pageId)
        .catch(() => undefined);
    };
  }, [
    currentGitLabWebPanelBounds,
    surface,
    gitlabBrowserConnection,
    activeGitLabInitialUrl,
    activeGitLabWebPageId,
    gitlabWebEligible,
    gitlabPagesReadyConnectionId,
    webPanelSuppressed,
  ]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey)
        return;
      if (/^[1-9]$/.test(event.key)) {
        event.preventDefault();
        selectGitLabWebPageShortcut(Number(event.key));
      } else if (
        event.key.toLowerCase() === "r" &&
        surface === "web" &&
        gitlabBrowserConnection &&
        !webPanelSuppressed
      ) {
        event.preventDefault();
        reloadGitLabWebPage(gitlabBrowserConnection.id, activeGitLabWebPageId);
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [
    selectGitLabWebPageShortcut,
    surface,
    gitlabBrowserConnection,
    activeGitLabWebPageId,
    webPanelSuppressed,
    reloadGitLabWebPage,
  ]);

  return (
    <div className="app-shell">
      <main
        className="flex min-w-0 flex-1 flex-col"
        onPointerDownCapture={clearGitLabUnread}
      >
        <header className="relative z-[70] flex h-14 shrink-0 items-center gap-2 border-b bg-card px-3">
          <img
            className="h-8 w-8 shrink-0"
            src="/branding/logo-96.png"
            srcSet="/branding/logo-96.png 3x, /branding/logo-192.png 6x"
            width={32}
            height={32}
            alt=""
            draggable={false}
          />
          <span className="mr-2 text-sm font-semibold">MiaoGit</span>
          {surface === "web" && gitlabWebEligible && (
            <button
              className="icon-button h-8 w-8 disabled:opacity-35"
              aria-label="Go back"
              disabled={
                webPanelSuppressed ||
                gitlabBackPending ||
                gitlabBackState.key !== gitlabHistoryKey ||
                !gitlabBackState.available
              }
              onClick={() => void goBackGitLabWebPage()}
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          )}
          {surface === "workspace" && (
            <button
              className="secondary-button h-8 text-xs"
              onClick={() => {
                setGitlabRouteRequest(null);
                setGitlabLocalDiffStatus(null);
                setReviewSurface("web");
              }}
            >
              <ArrowLeft className="h-4 w-4" />
              Back to GitLab
            </button>
          )}
          {activeGitLabUrl ? (
            <GitLabAddressBar
              key={gitlabHistoryKey}
              url={activeGitLabUrl}
              onNavigate={navigateGitLabAddress}
            />
          ) : (
            <span className="flex-1" />
          )}
          {gitlabSurfaceNotice && (
            <span
              className="max-w-[30vw] truncate text-xs text-amber-600"
              role="status"
              title={gitlabSurfaceNotice}
            >
              {gitlabSurfaceNotice}
            </span>
          )}
          {surface === "web" &&
            gitlabWebLoading[
              JSON.stringify([
                gitlabBrowserConnection?.id,
                activeGitLabWebPageId,
              ])
            ] && (
              <span className="text-xs text-muted-foreground" role="status">
                Loading GitLab…
              </span>
            )}
          {gitlabLocalDiffStatus?.state === "error" && (
            <span
              className="max-w-[30vw] truncate text-xs text-destructive"
              role="alert"
              title={gitlabLocalDiffStatus.error}
            >
              Local diff failed: {gitlabLocalDiffStatus.error}
            </span>
          )}
          {failedGitlabDiffRequest && surface === "web" && (
            <button
              className="secondary-button h-8 text-xs"
              onClick={retryGitLabLocalDiff}
            >
              Retry local diff
            </button>
          )}
          <ThemeControl
            preference={themePreference}
            onPreferenceChange={setThemePreference}
          />
          {surface === "web" &&
            gitlabWebEligible &&
            !webPanelSuppressed &&
            gitlabWebLoading[
              JSON.stringify([
                gitlabBrowserConnection?.id,
                activeGitLabWebPageId,
              ])
            ] && (
              <div
                className="gitlab-loading-progress"
                style={{
                  left: GITLAB_PAGE_RAIL_COLLAPSED_WIDTH + gitlabSidebarWidth,
                }}
                role="progressbar"
                aria-label="Loading GitLab page"
              >
                <span />
              </div>
            )}
        </header>
        <section
          ref={gitlabPanelHost}
          className="relative min-h-0 flex-1"
          data-testid="gitlab-web-panel-host"
        >
          <div
            className="absolute inset-y-0 right-0 h-full"
            style={{ left: GITLAB_PAGE_RAIL_COLLAPSED_WIDTH }}
          >
            {surface === "workspace" &&
              !gitlabCommitRoute &&
              gitlabLocalDiffStatus?.state === "loading" && (
                <div
                  className="absolute inset-0 z-30 grid place-items-center bg-[color:var(--diff-background)] text-sm text-[color:var(--diff-muted)]"
                  role="status"
                >
                  Loading local diff…
                </div>
              )}
            <Suspense
              fallback={
                <div className="grid h-full place-items-center">
                  Loading GitLab…
                </div>
              }
            >
              <GitLabPanel
                unreadCount={gitlabUnread}
                routeRequest={gitlabCommitRoute ? null : gitlabRouteRequest}
                preferredConnection={preferredGitlabConnection}
                connectionRevision={gitlabConnectionRevision}
                onConnectionChange={handleGitLabConnectionChange}
                onRouteHandled={handleGitLabRouteResult}
                onLocalDiffUrlChange={handleLocalDiffUrlChange}
                onOpenWebUrl={openGitLabWebUrl}
                onWebLoginRequired={handleGitLabWebLoginRequired}
                onOverlayChange={setGitlabOverlayOpen}
                onExitLocalDiff={() => {
                  setGitlabRouteRequest(null);
                  setGitlabLocalDiffStatus(null);
                  setReviewSurface("web");
                }}
                webLayout={{
                  listVisible:
                    gitlabPageRailExpanded && gitlabSidebarMode === "mrs",
                  localDiffVisible:
                    surface === "workspace" && !gitlabCommitRoute,
                  listWidth: gitlabSidebarWidth,
                }}
              />
              {surface === "workspace" && gitlabCommitRoute && (
                <GitLabCommitDiffPanel
                  key={gitlabCommitRoute.requestId}
                  request={gitlabCommitRoute}
                  onRouteHandled={handleGitLabRouteResult}
                  onExit={() => {
                    setGitlabRouteRequest(null);
                    setGitlabLocalDiffStatus(null);
                    setReviewSurface("web");
                  }}
                />
              )}
            </Suspense>
          </div>
          <GitLabPageRail
            pages={gitlabWebPages.map((page) => ({
              ...page,
              initialUrl:
                gitlabWebUrls[
                  JSON.stringify([gitlabBrowserConnection?.id, page.id])
                ] ?? page.initialUrl,
            }))}
            activePageId={activeGitLabWebPageId}
            connection={gitlabBrowserConnection}
            sidebarMode={gitlabSidebarMode}
            onModeChange={(next) => {
              setGitlabPageRailExpanded((expanded) =>
                next === gitlabSidebarMode ? !expanded : true,
              );
              setGitlabSidebarMode(next);
            }}
            expanded={gitlabPageRailExpanded}
            onSelect={(pageId) => {
              gitlabNavigationEpoch.current += 1;
              setActiveGitLabWebPageId(pageId);
              setGitlabRouteRequest(null);
              setGitlabLocalDiffStatus(null);
              setFailedGitlabDiffRequest(null);
              setReviewSurface("web");
            }}
            onAdd={() => {
              const id = `page-${crypto.randomUUID()}`;
              if (!gitlabBrowserConnection) return;
              gitlabNavigationEpoch.current += 1;
              setGitlabWebPages((pages) => [
                ...pages,
                {
                  id,
                  initialUrl:
                    preferredGitlabConnection?.baseUrl ??
                    gitlabBrowserConnection.baseUrl,
                },
              ]);
              setActiveGitLabWebPageId(id);
              setReviewSurface("web");
            }}
            onRename={(pageId, title) => {
              const name = title.trim().slice(0, 120);
              setGitlabWebPages((pages) =>
                pages.map((page) =>
                  page.id === pageId
                    ? { ...page, title: name || undefined }
                    : page,
                ),
              );
            }}
            onClose={(pageId) => {
              if (gitlabWebPages.length <= 1) return;
              gitlabNavigationEpoch.current += 1;
              const index = gitlabWebPages.findIndex(
                (page) => page.id === pageId,
              );
              const nextPages = gitlabWebPages.filter(
                (page) => page.id !== pageId,
              );
              setGitlabWebPages(nextPages);
              if (activeGitLabWebPageId === pageId) {
                setActiveGitLabWebPageId(
                  nextPages[Math.min(index, nextPages.length - 1)]?.id ??
                    "main",
                );
              }
              const key = JSON.stringify([gitlabBrowserConnection!.id, pageId]);
              delete gitlabPageSites.current[key];
              delete gitlabWebUrlsRef.current[key];
              void gitlabClient
                .closeGitLabWebPanel(gitlabBrowserConnection!.id, pageId)
                .catch((reason) => {
                  setGitlabSurfaceNotice(formatError(reason));
                });
            }}
          />
        </section>
      </main>
    </div>
  );
}

function GitLabAddressBar({
  url,
  onNavigate,
}: {
  url: string;
  onNavigate: (value: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const composing = useRef(false);
  const mounted = useRef(true);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const currentUrl = useRef(url);
  currentUrl.current = url;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => setCopyState("idle"), [url]);
  useEffect(() => {
    if (copyState === "idle") return;
    const timer = setTimeout(() => setCopyState("idle"), 2_000);
    return () => clearTimeout(timer);
  }, [copyState]);
  const navigate = async () => {
    if (inFlight.current || composing.current) return;
    inFlight.current = true;
    setPending(true);
    setNavigationError(null);
    try {
      await onNavigate(draft ?? url);
      if (mounted.current) setDraft(null);
    } catch (reason) {
      if (mounted.current) setNavigationError(formatError(reason));
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      if (mounted.current && currentUrl.current === url) setCopyState("copied");
    } catch {
      if (mounted.current && currentUrl.current === url) setCopyState("failed");
    }
  };
  return (
    <form
      className="flex min-w-0 flex-1 items-center rounded-md border bg-background/70 pl-2 focus-within:ring-2 focus-within:ring-ring"
      aria-label="GitLab address"
      aria-busy={pending}
      onSubmit={(event) => {
        event.preventDefault();
        void navigate();
      }}
    >
      <input
        className="h-8 w-0 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
        aria-label="Current GitLab URL"
        aria-invalid={Boolean(navigationError)}
        aria-describedby={navigationError ? "gitlab-address-error" : undefined}
        title={url}
        inputMode="url"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={4_096}
        readOnly={pending}
        value={draft ?? url}
        onChange={(event) => {
          setDraft(event.target.value);
          setNavigationError(null);
        }}
        onFocus={(event) => event.currentTarget.select()}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={(event) => {
          if (
            composing.current ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          ) {
            if (event.key === "Enter") event.preventDefault();
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setDraft(null);
            setNavigationError(null);
          }
        }}
      />
      {navigationError && (
        <span
          id="gitlab-address-error"
          className="max-w-[30vw] truncate px-1 text-xs text-destructive"
          title={navigationError}
          role="alert"
        >
          {navigationError}
        </span>
      )}
      <button
        type="submit"
        className="icon-button h-8 w-8 shrink-0 disabled:opacity-40"
        aria-label="Go to URL"
        title="Go to URL"
        disabled={pending}
      >
        <ArrowRight className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        className="icon-button h-8 w-8 shrink-0"
        aria-label="Copy URL"
        title={
          copyState === "copied"
            ? "URL copied"
            : copyState === "failed"
              ? "Copy failed; select the URL to copy it"
              : "Copy URL"
        }
        onClick={() => void copy()}
      >
        {copyState === "copied" ? (
          <Check className="h-3.5 w-3.5" />
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
      </button>
      <span className="sr-only" role="status">
        {copyState === "copied"
          ? "URL copied"
          : copyState === "failed"
            ? "Could not copy URL. Select the URL and copy it manually."
            : ""}
      </span>
    </form>
  );
}

function GitLabPageRail({
  pages,
  activePageId,
  connection,
  expanded,
  sidebarMode,
  onModeChange,
  onSelect,
  onAdd,
  onClose,
  onRename,
}: {
  pages: GitLabWebPage[];
  activePageId: string;
  connection: GitLabConnection | null;
  expanded: boolean;
  sidebarMode: "tabs" | "mrs";
  onModeChange: (mode: "tabs" | "mrs") => void;
  onSelect: (pageId: string) => void;
  onAdd: () => void;
  onClose: (pageId: string) => void;
  onRename: (pageId: string, title: string) => void;
}) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const renameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (renamingId) renameInput.current?.select();
  }, [renamingId]);
  const startRename = (page: GitLabWebPage, label: string) => {
    setDraftTitle(page.title ?? label);
    setRenamingId(page.id);
  };
  const finishRename = () => {
    if (renamingId) onRename(renamingId, draftTitle);
    setRenamingId(null);
  };
  return (
    <nav
      className="absolute inset-y-0 left-0 z-20 flex overflow-hidden border-r bg-card shadow-sm"
      style={{
        width:
          GITLAB_PAGE_RAIL_COLLAPSED_WIDTH +
          (expanded && sidebarMode === "tabs" ? 224 : 0),
      }}
      aria-label="GitLab pages"
      aria-expanded={expanded}
    >
      <div className="flex w-12 flex-shrink-0 flex-col items-center gap-2 border-r py-2">
        <button
          className={`icon-button ${expanded && sidebarMode === "tabs" ? "bg-accent" : ""}`}
          aria-label="Web tabs"
          aria-pressed={expanded && sidebarMode === "tabs"}
          aria-expanded={expanded && sidebarMode === "tabs"}
          title="Web tabs"
          onClick={() => onModeChange("tabs")}
        >
          <PanelsTopLeft className="h-4 w-4" />
        </button>
        <button
          className={`icon-button ${expanded && sidebarMode === "mrs" ? "bg-accent" : ""}`}
          aria-label="Merge request list"
          aria-pressed={expanded && sidebarMode === "mrs"}
          aria-expanded={expanded && sidebarMode === "mrs"}
          title="Merge requests"
          onClick={() => onModeChange("mrs")}
        >
          <GitMerge className="h-4 w-4" />
        </button>
        {!expanded && connection && (
          <button
            className="icon-button"
            aria-label="New GitLab page"
            title="New GitLab page"
            onClick={onAdd}
          >
            <Plus className="h-4 w-4" />
          </button>
        )}
      </div>
      {expanded && sidebarMode === "tabs" && (
        <div
          data-testid="gitlab-page-rail-content"
          className="flex h-full min-w-0 flex-1 flex-col"
        >
          <div className="flex h-11 flex-shrink-0 items-center justify-center border-b">
            <span className="flex-1 px-3 text-xs font-semibold">Web tabs</span>
            <button
              className="icon-button mr-2 h-8 w-8 flex-shrink-0"
              disabled={!connection}
              aria-label="New GitLab page"
              title="New GitLab page"
              onClick={onAdd}
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
          <div
            className="scrollbar-thin min-h-0 flex-1 overflow-y-auto py-1"
            role="tablist"
            aria-orientation="vertical"
          >
            {connection &&
              pages.map((page, index) => {
                const label = gitlabWebPageLabel(page, index, connection);
                const active = page.id === activePageId;
                const shortcut = index < 9 ? `⌘${index + 1}` : null;
                return (
                  <div key={page.id} className="group relative mx-1 h-10">
                    {renamingId === page.id ? (
                      <form
                        className="flex h-10 items-center gap-1 px-1"
                        onSubmit={(event) => {
                          event.preventDefault();
                          finishRename();
                        }}
                      >
                        <input
                          ref={renameInput}
                          autoFocus
                          className="field h-8 min-w-0 flex-1 px-2 py-1 text-xs"
                          aria-label="Tab name"
                          maxLength={120}
                          value={draftTitle}
                          onChange={(event) =>
                            setDraftTitle(event.target.value)
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.preventDefault();
                              event.stopPropagation();
                              setRenamingId(null);
                            }
                          }}
                        />
                        <button
                          className="icon-button h-7 w-7"
                          type="submit"
                          aria-label="Save tab name"
                          title="Save tab name"
                        >
                          <Check className="h-3 w-3" />
                        </button>
                        <button
                          className="icon-button h-7 w-7"
                          type="button"
                          aria-label="Cancel rename"
                          title="Cancel rename"
                          onClick={() => setRenamingId(null)}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          className={`flex h-10 w-full items-center gap-2 rounded-md px-2 pr-14 text-left text-xs ${active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
                          role="tab"
                          aria-selected={active}
                          aria-label={label}
                          aria-keyshortcuts={
                            shortcut
                              ? `Meta+${index + 1} Control+${index + 1}`
                              : undefined
                          }
                          title={`${label}${shortcut ? ` — ${shortcut}` : ""} — ${page.initialUrl ?? connection.baseUrl}`}
                          onClick={() => onSelect(page.id)}
                          onDoubleClick={() => startRename(page, label)}
                          onContextMenu={(event) => {
                            event.preventDefault();
                            startRename(page, label);
                          }}
                        >
                          <span className="grid h-6 w-6 place-items-center rounded-md border bg-background text-[10px] font-semibold tabular-nums">
                            {index + 1}
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            {label}
                          </span>
                        </button>
                        <button
                          className="icon-button absolute right-6 top-2 h-6 w-6 text-muted-foreground hover:text-foreground"
                          aria-label={`Rename ${label}`}
                          title="Rename tab"
                          onClick={() => startRename(page, label)}
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        {expanded && pages.length > 1 && (
                          <button
                            className="icon-button absolute right-0 top-2 h-6 w-6 text-muted-foreground hover:text-foreground"
                            aria-label={`Close ${label}`}
                            title={`Close ${label}`}
                            onClick={() => onClose(page.id)}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      )}
    </nav>
  );
}

function gitlabWebPageLabel(
  page: GitLabWebPage,
  index: number,
  connection: GitLabConnection,
) {
  if (page.title) return page.title;
  if (page.id === "main") return connection.displayName || "GitLab";
  if (!page.initialUrl) return `Page ${index + 1}`;
  try {
    const url = new URL(page.initialUrl);
    const path = url.pathname.replace(/\/$/, "").split("/").filter(Boolean);
    return path.slice(-2).join(" / ") || `Page ${index + 1}`;
  } catch {
    return `Page ${index + 1}`;
  }
}

function formatError(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
function readGitLabWebPageSession(connection: GitLabConnection): {
  pages: GitLabWebPage[];
  activePageId: string;
} {
  try {
    const allSessions = JSON.parse(
      localStorage.getItem(GITLAB_WEB_PAGES_STORAGE_KEY) ?? "{}",
    ) as Record<string, unknown>;
    const stored = allSessions[connection.id];
    if (!stored || typeof stored !== "object")
      throw new Error("missing session");
    const value = stored as { pages?: unknown; activePageId?: unknown };
    if (!Array.isArray(value.pages)) throw new Error("invalid pages");
    const seen = new Set<string>();
    const pages = value.pages
      .slice(0, 32)
      .flatMap((candidate): GitLabWebPage[] => {
        if (!candidate || typeof candidate !== "object") return [];
        const page = candidate as {
          id?: unknown;
          initialUrl?: unknown;
          title?: unknown;
        };
        if (
          typeof page.id !== "string" ||
          !/^[A-Za-z0-9_-]{1,96}$/.test(page.id) ||
          seen.has(page.id)
        )
          return [];
        seen.add(page.id);
        const initialUrl = validatedStoredWebUrl(page.initialUrl);
        const title =
          typeof page.title === "string"
            ? page.title.trim().slice(0, 120)
            : undefined;
        return [
          {
            id: page.id,
            ...(initialUrl ? { initialUrl } : {}),
            ...(title ? { title } : {}),
          },
        ];
      });
    if (!pages.length) throw new Error("empty pages");
    const activePageId =
      typeof value.activePageId === "string" && seen.has(value.activePageId)
        ? value.activePageId
        : pages[0].id;
    return { pages, activePageId };
  } catch {
    return { pages: [{ id: "main" }], activePageId: "main" };
  }
}

function persistGitLabWebPageSession(
  connectionId: string,
  pages: GitLabWebPage[],
  activePageId: string,
) {
  let allSessions: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(
      localStorage.getItem(GITLAB_WEB_PAGES_STORAGE_KEY) ?? "{}",
    );
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      allSessions = parsed;
  } catch {
    // Replace malformed local state with the current validated session.
  }
  allSessions[connectionId] = { pages, activePageId };
  localStorage.setItem(
    GITLAB_WEB_PAGES_STORAGE_KEY,
    JSON.stringify(allSessions),
  );
}

function validatedStoredWebUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 4_096) return undefined;
  try {
    const target = new URL(value);
    const host = target.hostname.toLowerCase().replace(/\.+$/, "");
    if (
      !["http:", "https:"].includes(target.protocol) ||
      !host ||
      target.username ||
      target.password ||
      ["tauri.localhost", "ipc.localhost", "asset.localhost"].includes(host) ||
      new URLSearchParams(target.hash.slice(1)).has("__miaogit_gitlab_location")
    )
      return undefined;
    return target.toString();
  } catch {
    return undefined;
  }
}

function validatedStoredGitLabUrl(
  value: unknown,
  connection: GitLabConnection,
): string | undefined {
  const url = validatedStoredWebUrl(value);
  if (!url) return undefined;
  try {
    const base = new URL(connection.baseUrl);
    const target = new URL(url);
    const basePath = base.pathname.replace(/\/+$/, "");
    if (
      target.origin !== base.origin ||
      (basePath &&
        target.pathname !== basePath &&
        !target.pathname.startsWith(`${basePath}/`))
    )
      return undefined;
    return target.toString();
  } catch {
    return undefined;
  }
}

function findGitLabConnectionForUrl(
  url: string,
  connections: GitLabConnection[],
): GitLabConnection | undefined {
  // A self-hosted instance may live below a subpath. Prefer the narrowest
  // matching saved instance, never a hostname-only suffix match.
  return connections
    .filter((connection) => validatedStoredGitLabUrl(url, connection))
    .sort((left, right) => right.baseUrl.length - left.baseUrl.length)[0];
}

function sameGitLabConnection(
  left: GitLabConnection | null | undefined,
  right: GitLabConnection | null | undefined,
): boolean {
  if (!left || !right) return left === right;
  // Native history polls may update health timestamps every second. Those do
  // not change site identity/auth and must not hide/show or refocus the view.
  return (
    left.id === right.id &&
    left.baseUrl === right.baseUrl &&
    left.apiBaseUrl === right.apiBaseUrl &&
    left.normalizedOrigin === right.normalizedOrigin &&
    left.displayName === right.displayName &&
    left.authState === right.authState &&
    left.enabled === right.enabled &&
    left.hasToken === right.hasToken &&
    left.remoteUserId === right.remoteUserId &&
    left.remoteUsername === right.remoteUsername &&
    left.lastErrorCode === right.lastErrorCode
  );
}
