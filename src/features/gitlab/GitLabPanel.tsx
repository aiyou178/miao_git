import { GitLabCommentTextarea } from "./GitLabCommentTextarea";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Activity,
  AlertCircle,
  Bell,
  BellOff,
  Bold,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  Copy,
  Eye,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitMerge,
  Italic,
  ImageOff,
  Link2,
  List,
  ListFilter,
  ListOrdered,
  LogIn,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Paperclip,
  Pencil,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Strikethrough,
  Trash2,
  UserPlus,
  Users,
  X,
  XCircle,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { gitlabClient } from "./client";
import type {
  GitLabApprovalState,
  GitLabApprovalRuleInput,
  GitLabAwardEmoji,
  GitLabCommit,
  GitLabConnection,
  GitLabDiff,
  GitLabDiffBlob,
  GitLabDiffFile,
  GitLabDiffSelection,
  GitLabDiffVersionSummary,
  GitLabDeploymentSummary,
  GitLabDiscussion,
  GitLabJob,
  GitLabLabel,
  GitLabLocalDiffRequest,
  GitLabMergeRequest,
  GitLabMergeRequestCreateInput,
  GitLabMergeRequestOperationInput,
  GitLabMergeRequestOperation,
  GitLabMergeRequestOrder,
  GitLabMergeRequestQuery,
  GitLabMergeRequestScope,
  GitLabMergeRequestUpdateInput,
  GitLabMilestone,
  GitLabOutboxItem,
  GitLabNotificationPreferences,
  GitLabPageInfo,
  GitLabPipeline,
  GitLabPipelineReport,
  GitLabProject,
  GitLabRelationshipSummary,
  GitLabTimeStats,
  GitLabTodoState,
  GitLabUser,
} from "./types";
import { GitLabFileTree, orderedDiffFiles } from "./GitLabFileTree";
import {
  isMarkdownDiffFile,
  MarkdownRenderedDiff,
  RenderedMarkdownToggle,
  type RenderedMarkdownSide,
} from "./GitLabMarkdownDiff";
import {
  diffFileLabel,
  FileChangeBadge,
  isUnchangedRename,
  RenameNotice,
} from "./gitlabFileChange";
import {
  diffFindFileKey,
  findTextMatchStarts,
  readDiffFindContext,
  type GitLabDiffFindAnchor,
  type GitLabDiffFindMatch,
} from "./gitlabDiffFind";
import {
  GitLabSplitDiff,
  parseUnifiedDiff,
  type SplitDiffInlineThread,
  type SplitDiffLinePoint,
  type SplitDiffLineSelection,
} from "./GitLabSplitDiff";

type DetailTab =
  | "overview"
  | "commits"
  | "pipelines"
  | "changes"
  | "discussions";
type MergeRequestListState = "opened" | "draft" | "merged" | "closed";
const DEFAULT_DIFF_CONTEXT_LINES = 3;
const DIFF_CONTEXT_STEP = 20;
const MAX_DIFF_CONTEXT_LINES = 10_000;
const OPERATION_NOTICE_TIMEOUT_MS = 5_000;
const OPERATION_ERROR_TIMEOUT_MS = 5_000;
const ACTIVE_PIPELINE_REFRESH_MS = 10_000;
const CANCELING_PIPELINE_REFRESH_MS = 1_500;
const MERGE_REQUEST_STATE_FILTER_KEY =
  "miaogit.gitlab.visible-merge-request-states";
const MERGE_REQUEST_SCOPE_FILTER_KEY =
  "miaogit.gitlab.visible-merge-request-scopes";
const GITLAB_WORKSPACE_LOCATION_KEY = "miaogit.gitlab.workspace-location.v1";

interface GitLabWorkspaceLocation {
  connectionId: string;
  mergeRequestKey?: string;
  tab: DetailTab;
  listScrollTop: number;
}
const GITLAB_DIFF_VIEW_MODE_KEY = "miaogit.gitlab.diff-view-mode";
const GITLAB_DIFF_FILE_BROWSER_WIDTH_KEY =
  "miaogit.gitlab.diff-file-browser-width";
const DEFAULT_DIFF_FILE_BROWSER_WIDTH = 240;
const MIN_DIFF_FILE_BROWSER_WIDTH = 176;
const MAX_DIFF_FILE_BROWSER_WIDTH = 560;
const MIN_DIFF_CONTENT_WIDTH = 420;
const GITLAB_ACTIVITY_FILTER_KEY = "miaogit.gitlab.activity-filter";
type GitLabActivityFilter =
  | "all"
  | "comments"
  | "commits"
  | "history"
  | "unresolved";
const MERGE_REQUEST_LIST_STATES: Array<{
  value: MergeRequestListState;
  label: string;
  colors: string;
}> = [
  {
    value: "opened",
    label: "Open",
    colors:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  {
    value: "draft",
    label: "Draft",
    colors:
      "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  {
    value: "merged",
    label: "Merged",
    colors:
      "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  },
  {
    value: "closed",
    label: "Closed",
    colors: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300",
  },
];
const DEFAULT_VISIBLE_MERGE_REQUEST_STATES: MergeRequestListState[] = [
  "opened",
  "draft",
];
const MERGE_REQUEST_SCOPES: Array<{
  value: GitLabMergeRequestScope;
  label: string;
  description: string;
}> = [
  {
    value: "created_by_me",
    label: "Created by me",
    description: "Merge requests you opened",
  },
  {
    value: "assigned_to_me",
    label: "Assigned to me",
    description: "Merge requests assigned to you",
  },
  {
    value: "all",
    label: "All merge requests",
    description: "Every merge request visible to this token",
  },
];
const DEFAULT_VISIBLE_MERGE_REQUEST_SCOPES: GitLabMergeRequestScope[] = [
  "created_by_me",
  "assigned_to_me",
];
const gitLabAvatarCache = new Map<string, Promise<string>>();

export interface GitLabPanelRouteResult {
  request: GitLabLocalDiffRequest;
  ok: boolean;
  error?: string;
}

export function GitLabPanel({
  unreadCount,
  routeRequest,
  onConnectionChange,
  preferredConnection,
  connectionRevision,
  onRouteHandled,
  onLocalDiffUrlChange,
  onOpenWebUrl,
  onWebLoginRequired,
  webLayout,
  onOverlayChange,
  onExitLocalDiff,
}: {
  unreadCount?: number;
  routeRequest?: GitLabLocalDiffRequest | null;
  onConnectionChange?: (
    connection: GitLabConnection | null,
    connections: GitLabConnection[],
  ) => void;
  preferredConnection?: GitLabConnection | null;
  connectionRevision?: number;
  onRouteHandled?: (result: GitLabPanelRouteResult) => void;
  onLocalDiffUrlChange?: (connectionId: string, url: string) => void;
  onOpenWebUrl?: (connectionId: string, url: string) => Promise<void> | void;
  onWebLoginRequired?: (connection: GitLabConnection) => Promise<void> | void;
  webLayout?: {
    listVisible: boolean;
    localDiffVisible: boolean;
    listWidth: number;
  };
  onOverlayChange?: (open: boolean) => void;
  onExitLocalDiff?: () => void;
}) {
  const restoredWorkspaceLocation = useRef(
    readGitLabWorkspaceLocation(),
  ).current;
  const routeHandled = useRef(onRouteHandled);
  routeHandled.current = onRouteHandled;
  const localDiffActive = useRef(Boolean(webLayout?.localDiffVisible));
  localDiffActive.current = Boolean(webLayout?.localDiffVisible);
  const [connections, setConnections] = useState<GitLabConnection[]>([]);
  const [connectionId, setConnectionId] = useState(
    restoredWorkspaceLocation?.connectionId ?? "",
  );
  const [mergeRequests, setMergeRequests] = useState<GitLabMergeRequest[]>([]);
  const [pageInfo, setPageInfo] = useState<GitLabPageInfo>({
    page: 1,
    perPage: 50,
  });
  const [listFreshness, setListFreshness] = useState<
    "live" | "cached" | "offline"
  >("cached");
  const [visibleScopes, setVisibleScopes] = useState<GitLabMergeRequestScope[]>(
    readVisibleMergeRequestScopes,
  );
  const [orderBy, setOrderBy] = useState<GitLabMergeRequestOrder>("updated_at");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [selectedKey, setSelectedKey] = useState<string | null>(
    restoredWorkspaceLocation?.mergeRequestKey ?? null,
  );
  const [directKey, setDirectKey] = useState<string | null>(
    restoredWorkspaceLocation?.mergeRequestKey ?? null,
  );
  // An intercepted MR can be merged, outside the selected scopes, or beyond
  // the current list page. Its identity must survive background list refreshes.
  const [directMergeRequest, setDirectMergeRequest] =
    useState<GitLabMergeRequest | null>(null);
  const [routeRevision, setRouteRevision] = useState(0);
  const [diffExpansionRequestId, setDiffExpansionRequestId] = useState<
    string | null
  >(null);
  const [detail, setDetail] = useState<GitLabMergeRequest | null>(null);
  const [diff, setDiff] = useState<GitLabDiff | null>(null);
  const [commits, setCommits] = useState<GitLabCommit[]>([]);
  const [contextCommits, setContextCommits] = useState<
    GitLabCommit[] | null | undefined
  >(undefined);
  const [versions, setVersions] = useState<GitLabDiffVersionSummary[]>([]);
  const [pipelines, setPipelines] = useState<GitLabPipeline[]>([]);
  const [pipelineJobs, setPipelineJobs] = useState<Record<string, GitLabJob[]>>(
    {},
  );
  const [pipelineReports, setPipelineReports] = useState<
    Record<string, GitLabPipelineReport>
  >({});
  const [diffSelection, setDiffSelection] = useState<GitLabDiffSelection>({
    mode: "target",
  });
  const [discussions, setDiscussions] = useState<GitLabDiscussion[]>([]);
  const [approval, setApproval] = useState<GitLabApprovalState | null>(null);
  const [selectedFile, setSelectedFile] = useState<GitLabDiffFile | null>(null);
  const [patch, setPatch] = useState("");
  const [patchCache, setPatchCache] = useState<Record<string, string>>({});
  const diffLoadGeneration = useRef(0);
  const diffMetadataGeneration = useRef(0);
  const diffRefreshRequest = useRef<number | null>(null);
  const [diffRefreshing, setDiffRefreshing] = useState(false);
  const [diffRefreshError, setDiffRefreshError] = useState<string | null>(null);
  const [patchContextLines, setPatchContextLines] = useState(
    DEFAULT_DIFF_CONTEXT_LINES,
  );
  const [tab, setTab] = useState<DetailTab>(
    restoredWorkspaceLocation?.tab ?? "overview",
  );
  const [busy, setBusy] = useState<string | null>("startup");
  const [error, setError] = useState<string | null>(null);
  const [loginRequiredConnectionId, setLoginRequiredConnectionId] = useState<
    string | null
  >(null);
  const [connectionEditor, setConnectionEditor] = useState<
    GitLabConnection | "new" | null
  >(null);
  const [preferences, setPreferences] =
    useState<GitLabNotificationPreferences | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const displayedUnread = unreadCount ?? unread;
  const [searchQuery, setSearchQuery] = useState("");
  const [visibleStates, setVisibleStates] = useState<MergeRequestListState[]>(
    readVisibleMergeRequestStates,
  );
  const [operationNotice, setOperationNotice] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [newMergeRequestOpen, setNewMergeRequestOpen] = useState(false);
  const [relationships, setRelationships] =
    useState<GitLabRelationshipSummary | null>(null);
  const [deploymentSummary, setDeploymentSummary] =
    useState<GitLabDeploymentSummary | null>(null);
  const [timeStats, setTimeStats] = useState<GitLabTimeStats | null>(null);
  const [mergeTrains, setMergeTrains] = useState<Array<
    Record<string, unknown>
  > | null>(null);
  const [todoState, setTodoState] = useState<GitLabTodoState | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [bulkSelected, setBulkSelected] = useState<Set<string>>(new Set());
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  useEffect(() => {
    onOverlayChange?.(
      Boolean(
        connectionEditor ||
          settingsOpen ||
          editOpen ||
          newMergeRequestOpen ||
          bulkEditOpen,
      ),
    );
    return () => onOverlayChange?.(false);
  }, [
    connectionEditor,
    settingsOpen,
    editOpen,
    newMergeRequestOpen,
    bulkEditOpen,
    onOverlayChange,
  ]);
  const [statusCounts, setStatusCounts] = useState<
    Partial<Record<MergeRequestListState, number>>
  >({});
  const pendingRoute = useRef<{
    request: GitLabLocalDiffRequest;
    mergeRequestKey: string;
    selection: GitLabDiffSelection;
  } | null>(null);
  const latestRouteRequestId = useRef<string | null>(null);
  const promptedWebLogin = useRef<Set<string>>(new Set());
  const restoredTab = useRef(
    restoredWorkspaceLocation?.mergeRequestKey
      ? {
          mergeRequestKey: restoredWorkspaceLocation.mergeRequestKey,
          tab: restoredWorkspaceLocation.tab,
        }
      : null,
  );
  const pendingRestoredTabLoad = useRef<DetailTab | null>(null);
  const mergeRequestList = useRef<HTMLElement | null>(null);
  const pendingListScrollRestore = useRef(
    restoredWorkspaceLocation?.connectionId ?? null,
  );
  const activeConnection = useMemo(
    () => connections.find((item) => item.id === connectionId) ?? null,
    [connectionId, connections],
  );
  const preferredConnectionRef = useRef(preferredConnection);
  preferredConnectionRef.current = preferredConnection;

  useEffect(() => {
    onConnectionChange?.(activeConnection, connections);
  }, [activeConnection, connections, onConnectionChange]);

  useEffect(() => {
    if (!preferredConnection) return;
    setConnections((current) => {
      const existing = current.find(
        (item) => item.id === preferredConnection.id,
      );
      if (
        existing &&
        JSON.stringify(existing) === JSON.stringify(preferredConnection)
      )
        return current;
      return [
        ...current.filter((item) => item.id !== preferredConnection.id),
        preferredConnection,
      ];
    });
    if (connectionId !== preferredConnection.id) {
      restoredTab.current = null;
      pendingRestoredTabLoad.current = null;
      pendingListScrollRestore.current = preferredConnection.id;
      // The native request may resolve before this effect runs. Its selected
      // MR belongs to the new site and must not be erased by site discovery.
      if (routeRequest?.connectionId !== preferredConnection.id) {
        setSelectedKey(null);
        setDirectKey(null);
        setTab("overview");
      }
      setConnectionId(preferredConnection.id);
    }
  }, [connectionId, preferredConnection, routeRequest]);

  useEffect(() => {
    if (!connectionId) return;
    const saved = readGitLabWorkspaceLocation();
    const restoringList = pendingListScrollRestore.current === connectionId;
    writeGitLabWorkspaceLocation({
      connectionId,
      ...(selectedKey ? { mergeRequestKey: selectedKey } : {}),
      tab,
      listScrollTop:
        restoringList && saved?.connectionId === connectionId
          ? saved.listScrollTop
          : (mergeRequestList.current?.scrollTop ?? 0),
    });
  }, [connectionId, selectedKey, tab]);

  const openGitLabUrl = useCallback(
    async (targetConnectionId: string, url: string) => {
      const connection = connections.find(
        (item) => item.id === targetConnectionId,
      );
      if (connection && onOpenWebUrl) {
        await onOpenWebUrl(targetConnectionId, url);
        return;
      }
      await gitlabClient.openGitLabExternal(targetConnectionId, url);
    },
    [connections, onOpenWebUrl],
  );

  const refreshConnections = useCallback(async () => {
    const next = await gitlabClient.listGitLabConnections();
    const preferred = preferredConnectionRef.current;
    const available =
      preferred && !next.some((item) => item.id === preferred.id)
        ? [...next, preferred]
        : next;
    setConnections(available);
    setConnectionId((current) =>
      current && available.some((item) => item.id === current)
        ? current
        : (preferred?.id ?? available[0]?.id ?? ""),
    );
    return available;
  }, []);

  useEffect(() => {
    if (!connectionRevision) return;
    void refreshConnections().catch((reason) => setError(formatError(reason)));
  }, [connectionRevision, refreshConnections]);

  const refreshMergeRequests = useCallback(
    async (id: string, requestedPage = 1) => {
      if (!id) {
        setMergeRequests([]);
        return;
      }
      setBusy("merge-requests");
      setError(null);
      try {
        const query = buildMergeRequestQuery({
          visibleStates,
          searchQuery,
          orderBy,
          sortDirection,
          page: requestedPage,
          perPage: pageInfo.perPage,
        });
        const result = await listMergeRequestsForScopes(
          id,
          query,
          visibleScopes,
        );
        let items = result.items;
        const restoreKey = restoredTab.current?.mergeRequestKey;
        if (restoreKey && !items.some((item) => mrKey(item) === restoreKey)) {
          const coordinates = parseMergeRequestKey(restoreKey);
          if (coordinates) {
            try {
              const restored = await gitlabClient.getGitLabMergeRequest(
                id,
                coordinates.projectId,
                coordinates.iid,
              );
              items = [
                restored,
                ...items.filter((item) => mrKey(item) !== restoreKey),
              ];
            } catch {
              restoredTab.current = null;
              setDirectKey(null);
            }
          }
        }
        setMergeRequests(items);
        setLoginRequiredConnectionId((current) =>
          current === id ? null : current,
        );
        promptedWebLogin.current.delete(id);
        setPageInfo(result.pageInfo);
        setListFreshness(result.freshness);
        setSelectedKey((current) =>
          localDiffActive.current ||
          (current && items.some((item) => mrKey(item) === current))
            ? current
            : items[0]
              ? mrKey(items[0])
              : null,
        );
      } catch (reason) {
        const message = formatError(reason);
        const connection = connections.find((item) => item.id === id);
        if (
          connection &&
          !connection.hasToken &&
          isWebSessionAuthenticationError(message)
        ) {
          setError(null);
          setMergeRequests([]);
          setSelectedKey(null);
          setLoginRequiredConnectionId(id);
          if (!promptedWebLogin.current.has(id)) {
            promptedWebLogin.current.add(id);
            void onWebLoginRequired?.(connection);
          }
        } else {
          setError(message);
        }
      } finally {
        setBusy(null);
      }
    },
    [
      orderBy,
      pageInfo.perPage,
      connections,
      onWebLoginRequired,
      searchQuery,
      sortDirection,
      visibleScopes,
      visibleStates,
    ],
  );

  const loadMergeRequests = useCallback(
    async (id: string) => {
      if (!id) {
        setMergeRequests([]);
        return;
      }
      try {
        const cached = await gitlabClient.listCachedGitLabMergeRequests(id);
        if (cached.length) {
          setMergeRequests(cached);
          setSelectedKey((current) =>
            localDiffActive.current ||
            latestRouteRequestId.current ||
            (current && cached.some((item) => mrKey(item) === current))
              ? current
              : mrKey(cached[0]),
          );
          setListFreshness("cached");
          setBusy(null);
        }
      } catch {
        // A missing cache is expected for a newly configured connection.
      }
      await refreshMergeRequests(id, 1);
    },
    [refreshMergeRequests],
  );

  const loginRequiredConnection =
    activeConnection?.id === loginRequiredConnectionId &&
    !activeConnection.hasToken
      ? activeConnection
      : null;

  const refreshStatusCounts = useCallback(
    async (id: string) => {
      if (!id) {
        setStatusCounts({});
        return;
      }
      const queries: Array<[MergeRequestListState, GitLabMergeRequestQuery]> = [
        ["opened", { state: "opened", draft: false, page: 1, perPage: 1 }],
        ["draft", { state: "opened", draft: true, page: 1, perPage: 1 }],
        ["merged", { state: "merged", page: 1, perPage: 1 }],
        ["closed", { state: "closed", page: 1, perPage: 1 }],
      ];
      const username = connections.find(
        (connection) => connection.id === id,
      )?.remoteUsername;
      const results = await Promise.allSettled(
        queries.map(([, query]) =>
          countMergeRequestsForScopes(id, query, visibleScopes, username),
        ),
      );
      setStatusCounts((current) => {
        const next = { ...current };
        results.forEach((result, index) => {
          if (result.status === "fulfilled") {
            next[queries[index][0]] = result.value;
          }
        });
        return next;
      });
    },
    [connections, visibleScopes],
  );

  useEffect(() => {
    void Promise.all([
      refreshConnections(),
      gitlabClient.getGitLabNotificationPreferences(),
      gitlabClient.getGitLabUnreadCount(),
    ])
      .then(([, nextPreferences, nextUnread]) => {
        setPreferences(nextPreferences);
        setUnread(nextUnread);
      })
      .catch((reason) => setError(formatError(reason)))
      .finally(() => setBusy(null));
  }, [refreshConnections]);

  useEffect(() => {
    const timeout = window.setTimeout(
      () => {
        void loadMergeRequests(connectionId);
      },
      searchQuery ? 250 : 0,
    );
    return () => window.clearTimeout(timeout);
  }, [
    connectionId,
    loadMergeRequests,
    orderBy,
    searchQuery,
    sortDirection,
    visibleScopes,
    visibleStates,
  ]);

  useEffect(() => {
    void refreshStatusCounts(connectionId);
  }, [connectionId, refreshStatusCounts]);

  useEffect(() => {
    let stopped = false;
    let unlisten: (() => void) | undefined;
    void gitlabClient
      .onGitLabNotification((event) => {
        if (stopped) return;
        setUnread(event.unreadCount);
        if (event.items.some((item) => item.connectionId === connectionId)) {
          void gitlabClient
            .listCachedGitLabMergeRequests(connectionId)
            .then((items) => {
              if (!stopped) setMergeRequests(items);
            })
            .catch(() => {
              /* The next foreground refresh will retry the local read. */
            });
        }
      })
      .then((value) => {
        unlisten = value;
      });
    return () => {
      stopped = true;
      unlisten?.();
    };
  }, [connectionId]);

  const filteredMergeRequests = useMemo(() => {
    const filtered = filterMergeRequests(
      mergeRequests,
      searchQuery,
      visibleStates,
      visibleScopes,
      connections.find((item) => item.id === connectionId)?.remoteUsername,
    );
    const direct = directKey
      ? directMergeRequest?.connectionId === connectionId &&
        mrKey(directMergeRequest) === directKey
        ? directMergeRequest
        : mergeRequests.find((item) => mrKey(item) === directKey)
      : null;
    return direct && !filtered.some((item) => mrKey(item) === directKey)
      ? [direct, ...filtered]
      : filtered;
  }, [
    connectionId,
    connections,
    directKey,
    directMergeRequest,
    mergeRequests,
    searchQuery,
    visibleScopes,
    visibleStates,
  ]);
  const selected = useMemo(
    () =>
      filteredMergeRequests.find((item) => mrKey(item) === selectedKey) ?? null,
    [filteredMergeRequests, selectedKey],
  );

  useEffect(() => {
    if (webLayout?.localDiffVisible) return;
    if (!filteredMergeRequests.length) {
      setSelectedKey(null);
      return;
    }
    if (!filteredMergeRequests.some((item) => mrKey(item) === selectedKey))
      setSelectedKey(mrKey(filteredMergeRequests[0]));
  }, [filteredMergeRequests, selectedKey, webLayout?.localDiffVisible]);

  useEffect(() => {
    if (
      !connectionId ||
      pendingListScrollRestore.current !== connectionId ||
      !filteredMergeRequests.length
    )
      return;
    const frame = window.requestAnimationFrame(() => {
      const list = mergeRequestList.current;
      if (!list) return;
      const saved = readGitLabWorkspaceLocation();
      if (saved?.connectionId === connectionId) {
        list.scrollTop = saved.listScrollTop;
      }
      if (
        !saved?.listScrollTop &&
        typeof list.querySelector<HTMLElement>(
          '[data-gitlab-selected-mr="true"]',
        )?.scrollIntoView === "function"
      ) {
        list
          .querySelector<HTMLElement>('[data-gitlab-selected-mr="true"]')
          ?.scrollIntoView({ block: "nearest" });
      }
      pendingListScrollRestore.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [connectionId, filteredMergeRequests.length, selectedKey]);

  useEffect(() => {
    const routed =
      selected && pendingRoute.current?.mergeRequestKey === mrKey(selected)
        ? pendingRoute.current
        : null;
    const generation = ++diffLoadGeneration.current;
    const metadataGeneration = ++diffMetadataGeneration.current;
    diffRefreshRequest.current = null;
    setDiffRefreshing(false);
    setDiffRefreshError(null);
    // A detail failure belongs to the previous selection, not the next MR.
    // The cleanup below already prevents its pending requests from resurfacing it.
    setError(null);
    const initialDiffSelection = routed?.selection ?? {
      mode: "target" as const,
    };
    const restored =
      !routed &&
      selected &&
      restoredTab.current?.mergeRequestKey === mrKey(selected)
        ? restoredTab.current
        : null;
    setDetail(selected);
    setDiff(null);
    setCommits([]);
    setContextCommits(undefined);
    setVersions([]);
    setPipelines([]);
    setPipelineJobs({});
    setPipelineReports({});
    setDiffSelection(initialDiffSelection);
    setDiscussions([]);
    setApproval(null);
    setRelationships(null);
    setDeploymentSummary(null);
    setTimeStats(null);
    setMergeTrains(null);
    setTodoState(null);
    setSelectedFile(null);
    setPatch("");
    setPatchCache({});
    setPatchContextLines(DEFAULT_DIFF_CONTEXT_LINES);
    const nextTab = routed ? "changes" : (restored?.tab ?? "overview");
    setTab(nextTab);
    pendingRestoredTabLoad.current =
      restored && restored.tab !== "overview" ? restored.tab : null;
    if (selected) restoredTab.current = null;
    if (!selected) return;
    // Wait for the web route to resolve before loading details. Otherwise an
    // earlier detail request can consume that route before this effect reruns.
    if (webLayout && (!webLayout.localDiffVisible || !routed)) {
      setBusy((current) => (current === "detail" ? null : current));
      return;
    }
    let stopped = false;
    setBusy("detail");
    if (routed) {
      void (async () => {
        try {
          const value = await gitlabClient.getGitLabDiff(
            selected.connectionId,
            selected.projectId,
            selected.iid,
            routed.selection,
          );
          if (
            stopped ||
            generation !== diffLoadGeneration.current ||
            latestRouteRequestId.current !== routed.request.requestId
          )
            return;
          const first = value.files[0] ?? null;
          let firstPatch = first?.patch ?? "";
          if (
            first &&
            first.patch == null &&
            !first.binary &&
            !first.tooLarge
          ) {
            firstPatch = await gitlabClient.getGitLabDiffFilePatch(
              selected.connectionId,
              selected.projectId,
              selected.iid,
              first.oldPath,
              first.newPath,
              DEFAULT_DIFF_CONTEXT_LINES,
              routed.selection,
              value.refs,
            );
          }
          if (
            stopped ||
            generation !== diffLoadGeneration.current ||
            latestRouteRequestId.current !== routed.request.requestId
          )
            return;
          setDiffSelection(routed.selection);
          setDiff(value);
          setPatchCache({});
          setSelectedFile(first);
          setPatch(firstPatch);
          pendingRoute.current = null;
          routeHandled.current?.({ request: routed.request, ok: true });
        } catch (reason) {
          if (
            stopped ||
            generation !== diffLoadGeneration.current ||
            latestRouteRequestId.current !== routed.request.requestId
          )
            return;
          pendingRoute.current = null;
          routeHandled.current?.({
            request: routed.request,
            ok: false,
            error: formatError(reason),
          });
        }
      })();
    }
    void Promise.all([
      gitlabClient
        .getGitLabMergeRequest(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch((reason) => {
          if (routed) return selected;
          throw reason;
        }),
      gitlabClient
        .getGitLabApprovalState(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch((reason) => {
          if (routed) return null;
          throw reason;
        }),
      gitlabClient
        .listGitLabCommits(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch((reason) => {
          if (routed) return [];
          throw reason;
        }),
      gitlabClient
        .listGitLabDiffVersions(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch((reason) => {
          if (routed) return [];
          throw reason;
        }),
      gitlabClient
        .listGitLabDiscussions(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch(() => []),
      gitlabClient
        .getGitLabMergeRequestRelationships(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch(() => null),
      gitlabClient
        .getGitLabMergeRequestTimeStats(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch(() => null),
      selected.sha
        ? gitlabClient
            .getGitLabDeploymentSummary(
              selected.connectionId,
              selected.projectId,
              selected.sha,
            )
            .catch(() => null)
        : Promise.resolve(null),
      gitlabClient
        .listGitLabMergeTrains(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch(() => null),
      gitlabClient
        .getGitLabTodoState(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch(() => null),
    ])
      .then(
        async ([
          next,
          nextApproval,
          nextCommits,
          nextVersions,
          nextDiscussions,
          nextRelationships,
          nextTimeStats,
          nextDeploymentSummary,
          nextMergeTrains,
          nextTodoState,
        ]) => {
          if (
            !stopped &&
            metadataGeneration === diffMetadataGeneration.current
          ) {
            setDetail(next);
            setMergeRequests((items) =>
              items.map((item) => (mrKey(item) === mrKey(next) ? next : item)),
            );
            setApproval(nextApproval);
            setCommits(nextCommits);
            setVersions(nextVersions);
            setDiscussions(nextDiscussions);
            setRelationships(nextRelationships);
            setTimeStats(nextTimeStats);
            setDeploymentSummary(nextDeploymentSummary);
            setMergeTrains(nextMergeTrains);
            setTodoState(nextTodoState);
            setUnread((value) => Math.max(0, value - Number(selected.unread)));
          }
        },
      )
      .catch((reason) => {
        if (stopped || metadataGeneration !== diffMetadataGeneration.current)
          return;
        setError(formatError(reason));
      })
      .finally(() => {
        if (!stopped && generation === diffLoadGeneration.current)
          setBusy(null);
      });
    return () => {
      stopped = true;
      diffLoadGeneration.current += 1;
      diffMetadataGeneration.current += 1;
    };
  }, [routeRevision, selectedKey, webLayout?.localDiffVisible]);

  useEffect(() => {
    if (!operationNotice) return;
    const timeout = window.setTimeout(
      () => setOperationNotice(null),
      OPERATION_NOTICE_TIMEOUT_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [operationNotice]);

  useEffect(() => {
    if (!detail || tab !== "pipelines") return;
    const active = pipelines.some((pipeline) =>
      pipelineNeedsRefresh(pipeline.status),
    );
    if (!active) return;
    const refreshInterval = pipelines.some(
      (pipeline) => pipeline.status === "canceling",
    )
      ? CANCELING_PIPELINE_REFRESH_MS
      : ACTIVE_PIPELINE_REFRESH_MS;
    const interval = window.setInterval(() => {
      void gitlabClient
        .listGitLabPipelines(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          1,
          50,
        )
        .then((page) =>
          setPipelines((current) =>
            reconcilePipelineSnapshot(current, page.items),
          ),
        )
        .catch(() => {
          // Keep the last successful pipeline snapshot visible until manual retry.
        });
    }, refreshInterval);
    return () => window.clearInterval(interval);
  }, [detail, pipelines, tab]);

  useEffect(() => {
    if (!detail) return;
    const status = detail.detailedMergeStatus ?? "";
    if (
      ![
        "checking",
        "preparing",
        "approvals_syncing",
        "ci_still_running",
        "unchecked",
      ].includes(status)
    )
      return;
    const interval = window.setInterval(() => {
      void gitlabClient
        .getGitLabMergeRequest(
          detail.connectionId,
          detail.projectId,
          detail.iid,
        )
        .then((next) => {
          setDetail(next);
          setMergeRequests((items) =>
            items.map((item) => (mrKey(item) === mrKey(next) ? next : item)),
          );
        })
        .catch(() => {
          // Preserve the last known merge status and retry on the next interval.
        });
    }, 10_000);
    return () => window.clearInterval(interval);
  }, [detail]);

  const loadSelectedDiff = async (
    selection: GitLabDiffSelection,
    refreshLatest = false,
  ) => {
    if (!detail) return;
    if (refreshLatest && diffRefreshRequest.current != null) return;
    const generation = ++diffLoadGeneration.current;
    if (refreshLatest) {
      diffRefreshRequest.current = generation;
      setDiffRefreshing(true);
    }
    setDiffRefreshError(null);
    setBusy("diff");
    // Auxiliary metadata must not hold up the refreshed diff, and results
    // from an older refresh/route must never replace the current review.
    if (refreshLatest) {
      const metadataGeneration = ++diffMetadataGeneration.current;
      void Promise.allSettled([
        gitlabClient.getGitLabMergeRequest(
          detail.connectionId,
          detail.projectId,
          detail.iid,
        ),
        gitlabClient.listGitLabCommits(
          detail.connectionId,
          detail.projectId,
          detail.iid,
        ),
        gitlabClient.listGitLabDiffVersions(
          detail.connectionId,
          detail.projectId,
          detail.iid,
        ),
        gitlabClient.listGitLabDiscussions(
          detail.connectionId,
          detail.projectId,
          detail.iid,
        ),
      ]).then(([nextDetail, nextCommits, nextVersions, nextDiscussions]) => {
        if (metadataGeneration !== diffMetadataGeneration.current) return;
        if (nextDetail.status === "fulfilled") {
          setDetail(nextDetail.value);
          setMergeRequests((items) =>
            items.map((item) =>
              mrKey(item) === mrKey(nextDetail.value) ? nextDetail.value : item,
            ),
          );
        }
        if (nextCommits.status === "fulfilled") setCommits(nextCommits.value);
        if (nextVersions.status === "fulfilled")
          setVersions(nextVersions.value);
        if (nextDiscussions.status === "fulfilled")
          setDiscussions(nextDiscussions.value);
      });
    }
    try {
      const value = await gitlabClient.getGitLabDiff(
        detail.connectionId,
        detail.projectId,
        detail.iid,
        selection,
      );
      if (generation !== diffLoadGeneration.current) return;
      if (diff && diffSnapshotKey(diff) === diffSnapshotKey(value)) {
        if (diff.commentable !== value.commentable) setDiff(value);
        return;
      }
      const first =
        (refreshLatest && selectedFile
          ? value.files.find(
              (file) =>
                file.oldPath === selectedFile.oldPath &&
                file.newPath === selectedFile.newPath,
            )
          : null) ??
        value.files[0] ??
        null;
      let firstPatch = first?.patch ?? "";
      if (
        first &&
        first.patch == null &&
        !first.binary &&
        !first.tooLarge &&
        !isUnchangedRename(first)
      ) {
        firstPatch = await gitlabClient.getGitLabDiffFilePatch(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          first.oldPath,
          first.newPath,
          DEFAULT_DIFF_CONTEXT_LINES,
          selection,
          value.refs,
        );
      }
      if (generation !== diffLoadGeneration.current) return;
      setDiffSelection(selection);
      setDiff(value);
      const url = new URL(detail.webUrl);
      url.pathname = url.pathname.replace(/\/+$/, "") + "/diffs";
      url.search = "";
      url.hash = "";
      if (selection.mode === "version" && selection.versionId) {
        url.searchParams.set("diff_id", selection.versionId);
      } else if (selection.commitSha) {
        url.searchParams.set("commit_id", selection.commitSha);
      }
      onLocalDiffUrlChange?.(detail.connectionId, url.toString());
      setPatchCache(
        first && !first.binary && !first.tooLarge
          ? {
              [diffPatchCacheKey(first, DEFAULT_DIFF_CONTEXT_LINES, value)]:
                firstPatch,
            }
          : {},
      );
      setSelectedFile(first);
      setPatch(firstPatch);
      setPatchContextLines(DEFAULT_DIFF_CONTEXT_LINES);
    } catch (reason) {
      if (generation === diffLoadGeneration.current) {
        if (refreshLatest) setDiffRefreshError(formatError(reason));
        else throw reason;
      }
    } finally {
      if (diffRefreshRequest.current === generation) {
        diffRefreshRequest.current = null;
        setDiffRefreshing(false);
      }
      if (generation === diffLoadGeneration.current) setBusy(null);
    }
  };

  const refreshSelectedDiff = () => {
    const selection: GitLabDiffSelection = {
      mode: "target",
      ...(diffSelection.ignoreWhitespace ? { ignoreWhitespace: true } : {}),
    };
    void loadSelectedDiff(selection, true);
  };

  const openTab = async (next: DetailTab) => {
    setTab(next);
    if (!detail) return;
    setError(null);
    try {
      if (next === "changes") {
        await loadSelectedDiff(diffSelection);
      }
      if (next === "pipelines") {
        const page = await gitlabClient.listGitLabPipelines(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          1,
          50,
        );
        setPipelines(page.items);
      }
      if (next === "commits" && contextCommits === undefined) {
        setContextCommits(
          await gitlabClient.listGitLabContextCommits(
            detail.connectionId,
            detail.projectId,
            detail.iid,
          ),
        );
      }
      if (next === "changes" || next === "discussions") {
        setBusy("discussions");
        setDiscussions(
          await gitlabClient.listGitLabDiscussions(
            detail.connectionId,
            detail.projectId,
            detail.iid,
          ),
        );
      }
    } catch (reason) {
      setError(formatError(reason));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    const restored = pendingRestoredTabLoad.current;
    if (!detail || !restored) return;
    pendingRestoredTabLoad.current = null;
    void openTab(restored).catch((reason) => {
      setError(formatError(reason));
      setBusy(null);
    });
  }, [detail?.connectionId, detail?.projectId, detail?.iid]);

  const loadPatch = async (
    currentDiff: GitLabDiff,
    file: GitLabDiffFile,
    selection = diffSelection,
  ) => {
    const generation = diffLoadGeneration.current;
    const cacheKey = diffPatchCacheKey(
      file,
      DEFAULT_DIFF_CONTEXT_LINES,
      currentDiff,
    );
    const cached = file.patch ?? patchCache[cacheKey];
    setSelectedFile(file);
    setPatch(cached ?? "");
    setPatchContextLines(DEFAULT_DIFF_CONTEXT_LINES);
    if (cached != null) return;
    if (!detail || file.binary || file.tooLarge) return;
    setBusy("patch");
    try {
      const value = await gitlabClient.getGitLabDiffFilePatch(
        detail.connectionId,
        detail.projectId,
        detail.iid,
        file.oldPath,
        file.newPath,
        DEFAULT_DIFF_CONTEXT_LINES,
        selection,
        currentDiff.refs,
      );
      if (generation !== diffLoadGeneration.current) return;
      setPatch(value);
      setPatchCache((current) => ({ ...current, [cacheKey]: value }));
    } catch (reason) {
      if (generation === diffLoadGeneration.current)
        setError(formatError(reason));
    } finally {
      if (generation === diffLoadGeneration.current) setBusy(null);
    }
  };

  const expandPatchContext = async () => {
    const generation = diffLoadGeneration.current;
    if (
      !detail ||
      !selectedFile ||
      selectedFile.binary ||
      selectedFile.tooLarge ||
      !diff
    )
      return;
    const nextContextLines = Math.min(
      MAX_DIFF_CONTEXT_LINES,
      patchContextLines + DIFF_CONTEXT_STEP,
    );
    if (nextContextLines === patchContextLines) return;
    const cacheKey = diffPatchCacheKey(
      selectedFile,
      nextContextLines,
      diff,
    );
    setBusy("patch-context");
    try {
      const cached = patchCache[cacheKey];
      const value =
        cached ??
        (await gitlabClient.getGitLabDiffFilePatch(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          selectedFile.oldPath,
          selectedFile.newPath,
          nextContextLines,
          diffSelection,
          diff.refs,
        ));
      if (generation !== diffLoadGeneration.current) return;
      setPatch(value);
      setPatchContextLines(nextContextLines);
      if (cached == null)
        setPatchCache((current) => ({ ...current, [cacheKey]: value }));
    } catch (reason) {
      if (generation === diffLoadGeneration.current)
        setError(formatError(reason));
    } finally {
      if (generation === diffLoadGeneration.current) setBusy(null);
    }
  };

  const toggleWatch = async () => {
    if (!detail) return;
    try {
      setBusy("watch");
      await gitlabClient.setGitLabProjectWatch(
        detail.connectionId,
        detail.projectId,
        detail.projectPath,
        !detail.watched,
      );
      const watched = !detail.watched;
      setDetail({ ...detail, watched });
      setMergeRequests((items) =>
        items.map((item) =>
          mrKey(item) === mrKey(detail) ? { ...item, watched } : item,
        ),
      );
    } catch (reason) {
      setError(formatError(reason));
    } finally {
      setBusy(null);
    }
  };

  const operateMergeRequest = async (
    input: GitLabMergeRequestOperationInput,
  ) => {
    setBusy(`operation:${input.operation}`);
    setOperationNotice(null);
    try {
      const next = await gitlabClient.operateGitLabMergeRequest(input);
      const nextApproval = await gitlabClient.getGitLabApprovalState(
        input.connectionId,
        input.projectId,
        input.mergeRequestIid,
      );
      setDetail(next);
      setApproval(nextApproval);
      setMergeRequests((items) =>
        items.map((item) => (mrKey(item) === mrKey(next) ? next : item)),
      );
      setOperationNotice(operationSuccessMessage(input.operation));
      return next;
    } catch (reason) {
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const assignMergeRequest = async (assigneeIds: string[]) => {
    if (!detail) return;
    setBusy("assignment");
    setOperationNotice(null);
    try {
      const next = await gitlabClient.assignGitLabMergeRequest({
        connectionId: detail.connectionId,
        projectId: detail.projectId,
        mergeRequestIid: detail.iid,
        assigneeIds,
      });
      setDetail(next);
      setMergeRequests((items) =>
        items.map((item) => (mrKey(item) === mrKey(next) ? next : item)),
      );
      setOperationNotice(
        assigneeIds.length
          ? "Assignees updated in GitLab."
          : "Merge request unassigned in GitLab.",
      );
    } catch (reason) {
      setError(formatError(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const updateMergeRequest = async (input: GitLabMergeRequestUpdateInput) => {
    setBusy("metadata");
    setOperationNotice(null);
    try {
      const next = await gitlabClient.updateGitLabMergeRequest(input);
      setDetail(next);
      setMergeRequests((items) =>
        items.map((item) => (mrKey(item) === mrKey(next) ? next : item)),
      );
      setOperationNotice("Merge request updated in GitLab.");
      return next;
    } catch (reason) {
      setError(formatError(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const deleteMergeRequest = async () => {
    if (!detail) return;
    const deletedKey = mrKey(detail);
    setBusy("delete-merge-request");
    setOperationNotice(null);
    try {
      await gitlabClient.deleteGitLabMergeRequest(
        detail.connectionId,
        detail.projectId,
        detail.iid,
      );
      setMergeRequests((items) =>
        items.filter((item) => mrKey(item) !== deletedKey),
      );
      setSelectedKey(null);
      setDetail(null);
      setOperationNotice("Merge request deleted from GitLab.");
    } catch (reason) {
      setError(formatError(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const createMergeRequest = async (input: GitLabMergeRequestCreateInput) => {
    setBusy("create-merge-request");
    setOperationNotice(null);
    try {
      const created = await gitlabClient.createGitLabMergeRequest(input);
      setMergeRequests((items) => [
        created,
        ...items.filter((item) => mrKey(item) !== mrKey(created)),
      ]);
      setSelectedKey(mrKey(created));
      setNewMergeRequestOpen(false);
      if (webLayout) await openGitLabUrl(created.connectionId, created.webUrl);
      setOperationNotice("Merge request created in GitLab.");
      return created;
    } catch (reason) {
      setError(formatError(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const updateTimeTracking = async (
    action: "estimate" | "reset_estimate" | "spend" | "reset_spent",
    duration?: string,
    summary?: string,
  ) => {
    if (!detail) return;
    setBusy(`time:${action}`);
    try {
      const next = await gitlabClient.trackGitLabMergeRequestTime({
        connectionId: detail.connectionId,
        projectId: detail.projectId,
        mergeRequestIid: detail.iid,
        action,
        duration,
        summary,
      });
      setTimeStats(next);
      setOperationNotice("Time tracking updated in GitLab.");
    } catch (reason) {
      setError(formatError(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const updateTodo = async (action: "add" | "done") => {
    if (!detail) return;
    setBusy(`todo:${action}`);
    try {
      const next = await gitlabClient.updateGitLabTodo(
        detail.connectionId,
        detail.projectId,
        detail.iid,
        action,
      );
      setTodoState(next);
      setOperationNotice(
        next.pending
          ? "Added to your GitLab to-do list."
          : "GitLab to-do marked as done.",
      );
    } catch (reason) {
      setError(formatError(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const recordPublishedDiscussion = (discussion: GitLabDiscussion) => {
    setDiscussions((items) => mergeDiscussion(items, discussion));
    setDetail((current) =>
      current
        ? {
            ...current,
            userNotesCount: current.userNotesCount + discussion.notes.length,
          }
        : current,
    );
  };

  const resolveDiscussion = async (
    discussion: GitLabDiscussion,
    resolved: boolean,
  ) => {
    if (!detail) return;
    setBusy(`discussion:${discussion.id}`);
    try {
      const next = await gitlabClient.resolveGitLabDiscussion(
        detail.connectionId,
        detail.projectId,
        detail.iid,
        discussion.id,
        resolved,
      );
      setDiscussions((items) =>
        items.map((item) => (item.id === next.id ? next : item)),
      );
      setOperationNotice(
        resolved
          ? "Discussion resolved in GitLab."
          : "Discussion reopened in GitLab.",
      );
    } catch (reason) {
      setError(formatError(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const openMergeRequestReference = async (reference: string) => {
    if (!connectionId || !reference.trim()) return;
    setBusy("resolve-reference");
    setError(null);
    try {
      const next = await gitlabClient.resolveGitLabMergeRequest(
        connectionId,
        reference.trim(),
      );
      setMergeRequests((items) => [
        next,
        ...items.filter((item) => mrKey(item) !== mrKey(next)),
      ]);
      const state = mergeRequestListState(next);
      setVisibleStates((current) =>
        current.includes(state) ? current : [...current, state],
      );
      setDirectKey(mrKey(next));
      setDirectMergeRequest(next);
      setSelectedKey(mrKey(next));
      setSearchQuery("");
      if (webLayout) await openGitLabUrl(next.connectionId, next.webUrl);
    } catch (reason) {
      setError(formatError(reason));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (!routeRequest) {
      latestRouteRequestId.current = null;
      pendingRoute.current = null;
      return;
    }
    latestRouteRequestId.current = routeRequest.requestId;
    let stopped = false;
    void gitlabClient
      .resolveGitLabMergeRequest(routeRequest.connectionId, routeRequest.url)
      .then((next) => {
        if (stopped || latestRouteRequestId.current !== routeRequest.requestId)
          return;
        const key = mrKey(next);
        setConnectionId(routeRequest.connectionId);
        setMergeRequests((items) => [
          next,
          ...items.filter((item) => mrKey(item) !== key),
        ]);
        const state = mergeRequestListState(next);
        setVisibleStates((current) =>
          current.includes(state) ? current : [...current, state],
        );
        setDirectKey(key);
        setDirectMergeRequest(next);
        const commitSha = new URL(routeRequest.url).searchParams.get(
          "commit_id",
        );
        pendingRoute.current = {
          request: routeRequest,
          mergeRequestKey: key,
          selection: commitSha
            ? { mode: "commit", commitSha }
            : routeRequest.versionId
              ? { mode: "version", versionId: routeRequest.versionId }
              : { mode: "target" },
        };
        setDiffExpansionRequestId(routeRequest.requestId);
        setSelectedKey(key);
        setSearchQuery("");
        setRouteRevision((value) => value + 1);
      })
      .catch((reason) => {
        if (stopped || latestRouteRequestId.current !== routeRequest.requestId)
          return;
        pendingRoute.current = null;
        routeHandled.current?.({
          request: routeRequest,
          ok: false,
          error: formatError(reason),
        });
      });
    return () => {
      stopped = true;
    };
  }, [routeRequest]);

  const runBulkOperation = async (
    operation: "close" | "reopen" | "draft" | "ready",
  ) => {
    const targets = filteredMergeRequests.filter((item) =>
      bulkSelected.has(mrKey(item)),
    );
    if (!targets.length) return;
    setBusy(`bulk:${operation}`);
    const failures: string[] = [];
    const updated = new Map<string, GitLabMergeRequest>();
    for (const item of targets) {
      try {
        const next = await gitlabClient.operateGitLabMergeRequest({
          connectionId: item.connectionId,
          projectId: item.projectId,
          mergeRequestIid: item.iid,
          operation,
        });
        updated.set(mrKey(next), next);
      } catch (reason) {
        failures.push(
          `${item.projectPath}!${item.iid}: ${formatError(reason)}`,
        );
      }
    }
    setMergeRequests((items) =>
      items.map((item) => updated.get(mrKey(item)) ?? item),
    );
    setBulkSelected(new Set());
    setBusy(null);
    if (failures.length) setError(failures.join("\n"));
    setOperationNotice(
      `${updated.size} merge request${updated.size === 1 ? "" : "s"} updated${failures.length ? `; ${failures.length} failed` : ""}.`,
    );
  };

  return (
    <div
      className={
        webLayout
          ? "gitlab-web-layout grid h-full min-h-0 bg-background"
          : "flex h-full min-h-0 flex-col bg-background"
      }
      style={
        webLayout
          ? {
              gridTemplateColumns: `${webLayout.listWidth}px minmax(0, 1fr)`,
              gridTemplateRows: "auto minmax(0, 1fr)",
            }
          : undefined
      }
    >
      <header
        className={
          webLayout
            ? `gitlab-list-toolbar flex min-w-0 flex-wrap items-center gap-2 border-b p-3 ${webLayout.listVisible ? "" : "hidden"}`
            : "flex flex-wrap items-center gap-3 border-b px-5 py-3"
        }
      >
        <h1 className="sr-only">GitLab</h1>
        {displayedUnread > 0 && (
          <span className="badge text-primary">
            <Bell className="h-3.5 w-3.5" />
            {displayedUnread} new
          </span>
        )}
        {connections.length > 0 && (
          <select
            className="field h-9 w-auto min-w-44 py-1 text-sm"
            aria-label="GitLab connection"
            value={connectionId}
            onChange={(event) => {
              const nextConnectionId = event.target.value;
              restoredTab.current = null;
              pendingRestoredTabLoad.current = null;
              pendingListScrollRestore.current = nextConnectionId;
              setConnectionId(nextConnectionId);
              if (webLayout) {
                const nextConnection = connections.find(
                  (item) => item.id === nextConnectionId,
                );
                if (nextConnection)
                  void onOpenWebUrl?.(nextConnectionId, nextConnection.baseUrl);
              }
              setSelectedKey(null);
              setDirectKey(null);
              setTab("overview");
              writeGitLabWorkspaceLocation({
                connectionId: nextConnectionId,
                tab: "overview",
                listScrollTop: 0,
              });
            }}
          >
            {connections.map((item) => (
              <option key={item.id} value={item.id}>
                {item.displayName}
                {item.authState !== "ready" ? " · needs attention" : ""}
              </option>
            ))}
          </select>
        )}
        {connections.length > 0 && (
          <label className="relative min-w-64 max-w-xl flex-1">
            <span className="sr-only">Search merge requests</span>
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <input
              className="field h-9 pl-9 pr-9 text-sm"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  (searchQuery.includes("!") ||
                    searchQuery.includes("/merge_requests/"))
                ) {
                  event.preventDefault();
                  void openMergeRequestReference(searchQuery);
                }
              }}
              placeholder={
                webLayout
                  ? "Search MRs or paste a link"
                  : "Search, or paste project!IID / MR URL"
              }
            />
            {searchQuery && (
              <button
                className="absolute right-2 top-2 grid h-5 w-5 place-items-center rounded text-muted-foreground hover:bg-accent"
                aria-label="Clear merge request search"
                onClick={() => setSearchQuery("")}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </label>
        )}
        {connections.length > 0 && (
          <MergeRequestFilter
            compact={Boolean(webLayout)}
            scopes={visibleScopes}
            states={visibleStates}
            counts={statusCounts}
            onScopesChange={(next) => {
              setVisibleScopes(next);
              writeVisibleMergeRequestScopes(next);
            }}
            onStatesChange={(next) => {
              setVisibleStates(next);
              writeVisibleMergeRequestStates(next);
            }}
          />
        )}
        {connections.length > 0 && (
          <select
            className="field h-9 w-auto py-1 text-sm"
            aria-label="Sort merge requests"
            value={`${orderBy}:${sortDirection}`}
            onChange={(event) => {
              const [nextOrder, nextSort] = event.target.value.split(":");
              setOrderBy(nextOrder as GitLabMergeRequestOrder);
              setSortDirection(nextSort as "asc" | "desc");
            }}
          >
            <option value="updated_at:desc">Recently updated</option>
            <option value="created_at:desc">Newest</option>
            <option value="created_at:asc">Oldest</option>
            <option value="title:asc">Title A–Z</option>
            <option value="milestone_due:asc">Milestone due</option>
            <option value="popularity:desc">Popularity</option>
          </select>
        )}
        <button
          className="secondary-button h-9"
          title="Refresh merge requests"
          onClick={() =>
            void Promise.all([
              refreshMergeRequests(connectionId, pageInfo.page),
              refreshStatusCounts(connectionId),
            ])
          }
          disabled={!connectionId || busy !== null}
        >
          <RefreshCw
            className={`h-4 w-4 ${busy === "merge-requests" ? "animate-spin" : ""}`}
          />
          <span className={webLayout ? "sr-only" : undefined}>Refresh</span>
        </button>
        <button
          className="secondary-button h-9"
          title="GitLab settings"
          onClick={() => setSettingsOpen(true)}
        >
          <Settings2 className="h-4 w-4" />
          <span className={webLayout ? "sr-only" : undefined}>Settings</span>
        </button>
        <button
          className="primary-button h-9"
          title="New merge request"
          onClick={() => setNewMergeRequestOpen(true)}
          disabled={!connectionId}
        >
          <Plus className="h-4 w-4" />
          <span className={webLayout ? "sr-only" : undefined}>New MR</span>
        </button>
        <button
          className={`secondary-button h-9 ${selectionMode ? "border-primary text-primary" : ""}`}
          title="Select merge requests"
          onClick={() => {
            setSelectionMode((value) => !value);
            setBulkSelected(new Set());
          }}
          disabled={!connectionId}
        >
          <Check className="h-4 w-4" />
          <span className={webLayout ? "sr-only" : undefined}>Select</span>
        </button>
        <button
          className="secondary-button h-9"
          title="Add GitLab connection"
          onClick={() => setConnectionEditor("new")}
        >
          <Plus className="h-4 w-4" />
          <span className={webLayout ? "sr-only" : undefined}>Connection</span>
        </button>
      </header>
      {error && (!webLayout || webLayout.listVisible) && (
        <div
          className="mx-5 mt-3 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          style={
            webLayout
              ? {
                  left: 8,
                  right: "auto",
                  width: Math.max(0, webLayout.listWidth - 16),
                  maxWidth: "none",
                  margin: 0,
                }
              : undefined
          }
          role="alert"
        >
          <span className="flex-1">{error}</span>
          <button
            aria-label="Dismiss GitLab error"
            onClick={() => setError(null)}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {!connections.length && busy === null ? (
        <div
          className="min-h-0 flex-1"
          style={
            webLayout ? { gridColumn: "1 / -1", gridRow: "1 / 3" } : undefined
          }
        >
          <EmptyGitLab onAdd={() => setConnectionEditor("new")} />
        </div>
      ) : loginRequiredConnection ? (
        <div
          className={`grid min-h-0 flex-1 place-items-center p-4 ${webLayout && !webLayout.listVisible ? "hidden" : ""}`}
          style={webLayout ? { gridColumn: 1, gridRow: 2 } : undefined}
        >
          <div className="w-full max-w-md rounded-2xl border bg-card p-6 text-center shadow-sm">
            <span className="mx-auto grid h-11 w-11 place-items-center rounded-xl bg-primary/10 text-primary">
              <LogIn className="h-5 w-5" />
            </span>
            <h2 className="mt-4 text-lg font-semibold">Sign in to GitLab</h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              The saved web session for {loginRequiredConnection.displayName} is
              no longer active. Sign in to load the aggregate workspace, or stay
              here and try again later.
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <button
                className="secondary-button"
                disabled={busy !== null}
                onClick={() =>
                  void refreshMergeRequests(loginRequiredConnection.id, 1)
                }
              >
                <RefreshCw className="h-4 w-4" />
                Try again
              </button>
              <button
                className="primary-button"
                onClick={() =>
                  void onOpenWebUrl?.(
                    loginRequiredConnection.id,
                    loginRequiredConnection.baseUrl,
                  )
                }
              >
                <LogIn className="h-4 w-4" />
                Open sign-in
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          className={
            webLayout
              ? "contents"
              : "grid min-h-0 flex-1 grid-cols-[minmax(17rem,30%)_minmax(0,1fr)]"
          }
        >
          <aside
            ref={mergeRequestList}
            className={`scrollbar-thin min-h-0 min-w-0 overflow-auto border-r ${webLayout && !webLayout.listVisible ? "hidden" : ""}`}
            aria-label="Merge requests"
            style={webLayout ? { gridColumn: 1, gridRow: 2 } : undefined}
            onScroll={(event) => {
              if (!connectionId) return;
              writeGitLabWorkspaceLocation({
                connectionId,
                ...(selectedKey ? { mergeRequestKey: selectedKey } : {}),
                tab,
                listScrollTop: event.currentTarget.scrollTop,
              });
            }}
          >
            <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background/95 px-4 py-2 text-[11px] text-muted-foreground backdrop-blur">
              <span
                className={`h-2 w-2 rounded-full ${listFreshness === "live" ? "bg-emerald-500" : listFreshness === "offline" ? "bg-amber-500" : "bg-slate-400"}`}
              />
              {listFreshness === "live"
                ? "Live from GitLab"
                : listFreshness === "offline"
                  ? "Offline cache"
                  : "Cached"}
              <span className="ml-auto">
                {pageInfo.total ?? mergeRequests.length} results
              </span>
            </div>
            {selectionMode && (
              <div className="sticky top-9 z-10 flex flex-wrap items-center gap-1 border-b bg-background/95 px-3 py-2 backdrop-blur">
                <span className="mr-auto text-xs text-muted-foreground">
                  {bulkSelected.size} selected
                </span>
                <button
                  className="secondary-button h-7 px-2 text-[11px]"
                  disabled={!bulkSelected.size || busy !== null}
                  onClick={() => setBulkEditOpen(true)}
                >
                  Edit metadata
                </button>
                {(["draft", "ready", "close", "reopen"] as const).map(
                  (operation) => (
                    <button
                      key={operation}
                      className="secondary-button h-7 px-2 text-[11px]"
                      disabled={!bulkSelected.size || busy !== null}
                      onClick={() => void runBulkOperation(operation)}
                    >
                      {operation === "draft"
                        ? "Draft"
                        : operation === "ready"
                          ? "Ready"
                          : humanStatus(operation)}
                    </button>
                  ),
                )}
              </div>
            )}
            {!mergeRequests.length && busy !== null ? (
              <Loading label="Loading merge requests…" />
            ) : !mergeRequests.length ? (
              <p className="p-6 text-center text-sm text-muted-foreground">
                No merge requests visible to this connection.
              </p>
            ) : !filteredMergeRequests.length ? (
              <p className="p-6 text-center text-sm text-muted-foreground">
                No merge requests match the current search and status filters.
              </p>
            ) : (
              filteredMergeRequests.map((item) => (
                <button
                  key={mrKey(item)}
                  data-gitlab-selected-mr={
                    mrKey(item) === selectedKey ? "true" : undefined
                  }
                  className={`block w-full border-b p-4 text-left hover:bg-accent/60 ${mrKey(item) === selectedKey ? "bg-accent" : ""}`}
                  onClick={() => {
                    if (selectionMode) {
                      setBulkSelected((current) => {
                        const next = new Set(current);
                        const key = mrKey(item);
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return next;
                      });
                    } else {
                      setDirectKey(null);
                      pendingRoute.current = null;
                      latestRouteRequestId.current = null;
                      setSelectedKey(mrKey(item));
                      if (webLayout)
                        void openGitLabUrl(
                          item.connectionId,
                          item.webUrl,
                        ).catch((reason) => setError(formatError(reason)));
                    }
                  }}
                >
                  <div className="flex items-center gap-2">
                    {selectionMode && (
                      <input
                        type="checkbox"
                        tabIndex={-1}
                        readOnly
                        checked={bulkSelected.has(mrKey(item))}
                        aria-label={`Select ${item.projectPath}!${item.iid}`}
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
                      {item.projectPath}
                    </span>
                    <time
                      className="text-[10px] text-muted-foreground"
                      dateTime={item.updatedAt}
                      title={item.updatedAt}
                    >
                      {formatDate(item.updatedAt)}
                    </time>
                    {displayedUnread > 0 && item.unread && (
                      <span className="h-2 w-2 rounded-full bg-primary" />
                    )}
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm font-medium">
                    {displayMergeRequestTitle(item.title)}
                  </p>
                  <div className="mt-1 flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground">
                    <GitBranch className="h-3 w-3 flex-shrink-0" />
                    <span
                      className="truncate font-mono"
                      title={`${item.sourceBranch} → ${item.targetBranch}`}
                    >
                      {item.sourceBranch} → {item.targetBranch}
                    </span>
                  </div>
                  {item.labels.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {item.labels.slice(0, 3).map((label) => {
                        const name =
                          typeof label === "string" ? label : label.name;
                        const color =
                          typeof label === "string"
                            ? null
                            : safeGitLabColor(label.color);
                        return (
                          <span
                            key={name}
                            className="max-w-28 truncate rounded-full border px-1.5 py-0.5 text-[9px] font-medium"
                            style={
                              color
                                ? {
                                    borderColor: color,
                                    backgroundColor: `${color}1a`,
                                  }
                                : undefined
                            }
                            title={name}
                          >
                            {name}
                          </span>
                        );
                      })}
                      {item.labels.length > 3 && (
                        <span className="text-[9px] text-muted-foreground">
                          +{item.labels.length - 3}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="mt-2 flex items-center gap-2 text-[11px] text-muted-foreground">
                    <GitLabPersonAvatar
                      connectionId={item.connectionId}
                      user={mergeRequestAuthor(item)}
                      small
                    />
                    <span>!{item.iid}</span>
                    <span>{authorName(item)}</span>
                    <MergeRequestStateBadge
                      state={item.state}
                      draft={item.draft}
                    />
                    {typeof item.pipeline?.status === "string" && (
                      <PipelineStatusBadge status={item.pipeline.status} />
                    )}
                    {item.userNotesCount > 0 && (
                      <span
                        className="inline-flex items-center gap-0.5"
                        title={`${item.userNotesCount} notes`}
                      >
                        <MessageSquare className="h-3 w-3" />
                        {item.userNotesCount}
                      </span>
                    )}
                    {[...(item.assignees ?? []), ...item.reviewers]
                      .slice(0, 3)
                      .map((user) => (
                        <GitLabPersonAvatar
                          key={`${user.id}:${user.username}`}
                          connectionId={item.connectionId}
                          user={user}
                          small
                        />
                      ))}
                    <span className="flex-1" />
                    {item.watched && (
                      <Bell className="h-3.5 w-3.5 text-primary" />
                    )}
                    <ChevronRight className="h-3.5 w-3.5" />
                  </div>
                </button>
              ))
            )}
            {(pageInfo.previousPage || pageInfo.nextPage) && (
              <div className="sticky bottom-0 flex items-center justify-between border-t bg-background/95 px-3 py-2 backdrop-blur">
                <button
                  className="secondary-button h-8 text-xs"
                  disabled={!pageInfo.previousPage || busy !== null}
                  onClick={() =>
                    void refreshMergeRequests(
                      connectionId,
                      pageInfo.previousPage ?? 1,
                    )
                  }
                >
                  Previous
                </button>
                <span className="text-xs text-muted-foreground">
                  Page {pageInfo.page}
                  {pageInfo.totalPages ? ` of ${pageInfo.totalPages}` : ""}
                </span>
                <button
                  className="secondary-button h-8 text-xs"
                  disabled={!pageInfo.nextPage || busy !== null}
                  onClick={() =>
                    void refreshMergeRequests(
                      connectionId,
                      pageInfo.nextPage ?? pageInfo.page + 1,
                    )
                  }
                >
                  Next
                </button>
              </div>
            )}
          </aside>
          <main
            className={`min-h-0 min-w-0 overflow-hidden ${webLayout && !webLayout.localDiffVisible ? "hidden" : ""}`}
            style={webLayout ? { gridColumn: 2, gridRow: "1 / 3" } : undefined}
          >
            {!selected && !webLayout?.localDiffVisible ? (
              <div className="grid h-full place-items-center text-sm text-muted-foreground">
                Select a merge request.
              </div>
            ) : !detail ? (
              <Loading label="Loading merge request…" />
            ) : (
              <div className="flex h-full min-h-0 flex-col">
                {webLayout && (
                  <div className="flex flex-shrink-0 items-center gap-2 border-b px-3 py-2 text-xs">
                    <span className="text-muted-foreground">
                      {detail.projectPath} · !{detail.iid}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {displayMergeRequestTitle(detail.title)}
                    </span>
                    <span className="text-muted-foreground">Local changes</span>
                  </div>
                )}
                {!webLayout && (
                  <>
                    <div className="border-b px-6 py-4">
                      <div className="flex items-start gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                              title="Copy merge request reference"
                              onClick={() =>
                                void navigator.clipboard.writeText(
                                  `${detail.projectPath}!${detail.iid}`,
                                )
                              }
                            >
                              {detail.projectPath} · !{detail.iid}
                            </button>
                            <MergeRequestStateBadge
                              state={detail.state}
                              draft={detail.draft}
                              decorative
                            />
                          </div>
                          <h2 className="mt-1 text-lg font-semibold">
                            {displayMergeRequestTitle(detail.title)}
                          </h2>
                          <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                            <GitLabPersonAvatar
                              connectionId={detail.connectionId}
                              user={mergeRequestAuthor(detail)}
                              small
                            />
                            <p>
                              <strong>{authorName(detail)}</strong> requested to
                              merge{" "}
                              <button
                                className="font-mono text-primary hover:underline"
                                title="Copy source branch"
                                onClick={() =>
                                  void navigator.clipboard.writeText(
                                    detail.sourceBranch,
                                  )
                                }
                              >
                                {detail.sourceBranch}
                              </button>{" "}
                              into{" "}
                              <span className="font-mono">
                                {detail.targetBranch}
                              </span>{" "}
                              · created{" "}
                              <time
                                dateTime={detail.createdAt}
                                title={detail.createdAt}
                              >
                                {formatDate(detail.createdAt)}
                              </time>{" "}
                              · updated{" "}
                              <time
                                dateTime={detail.updatedAt}
                                title={detail.updatedAt}
                              >
                                {formatDate(detail.updatedAt)}
                              </time>
                            </p>
                          </div>
                          {mergeRequestTerminalEvent(detail) && (
                            <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                              <GitLabPersonAvatar
                                connectionId={detail.connectionId}
                                user={mergeRequestTerminalEvent(detail)!.user}
                                small
                              />
                              <span>
                                {mergeRequestTerminalEvent(detail)!.verb} by{" "}
                                <strong>
                                  {mergeRequestTerminalEvent(detail)!.user.name}
                                </strong>{" "}
                                ·{" "}
                                <time
                                  dateTime={
                                    mergeRequestTerminalEvent(detail)!.at
                                  }
                                  title={mergeRequestTerminalEvent(detail)!.at}
                                >
                                  {formatDate(
                                    mergeRequestTerminalEvent(detail)!.at,
                                  )}
                                </time>
                              </span>
                            </div>
                          )}
                        </div>
                        <button
                          className="secondary-button h-8 text-xs"
                          onClick={() => setEditOpen(true)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit
                        </button>
                        <button
                          className={`secondary-button h-8 text-xs ${detail.subscribed ? "border-primary text-primary" : ""}`}
                          disabled={busy !== null}
                          onClick={() =>
                            void operateMergeRequest({
                              connectionId: detail.connectionId,
                              projectId: detail.projectId,
                              mergeRequestIid: detail.iid,
                              operation: detail.subscribed
                                ? "unsubscribe"
                                : "subscribe",
                            }).catch((reason) => setError(formatError(reason)))
                          }
                        >
                          {detail.subscribed ? (
                            <BellOff className="h-3.5 w-3.5" />
                          ) : (
                            <Bell className="h-3.5 w-3.5" />
                          )}
                          {detail.subscribed ? "Unsubscribe" : "Subscribe"}
                        </button>
                        <button
                          className={`secondary-button h-8 text-xs ${detail.watched ? "border-primary text-primary" : ""}`}
                          onClick={() => void toggleWatch()}
                          disabled={busy === "watch"}
                        >
                          {detail.watched ? (
                            <Bell className="h-3.5 w-3.5" />
                          ) : (
                            <BellOff className="h-3.5 w-3.5" />
                          )}
                          {detail.watched ? "Watching" : "Watch project"}
                        </button>
                        <button
                          className="secondary-button h-8 text-xs"
                          onClick={() =>
                            void openGitLabUrl(
                              detail.connectionId,
                              detail.webUrl,
                            )
                          }
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Open
                        </button>
                      </div>
                    </div>
                    <div
                      className="flex border-b px-6"
                      role="tablist"
                      aria-label="Merge request detail"
                    >
                      <DetailTabButton
                        active={tab === "overview"}
                        onClick={() => void openTab("overview")}
                      >
                        Overview
                      </DetailTabButton>
                      <DetailTabButton
                        active={tab === "commits"}
                        onClick={() => void openTab("commits")}
                      >
                        Commits
                        <TabCount value={commits.length} />
                      </DetailTabButton>
                      <DetailTabButton
                        active={tab === "pipelines"}
                        onClick={() => void openTab("pipelines")}
                      >
                        Pipelines
                        <TabCount value={pipelines.length} />
                      </DetailTabButton>
                      <DetailTabButton
                        active={tab === "changes"}
                        onClick={() => void openTab("changes")}
                      >
                        Changes
                        <TabCount
                          value={Number(
                            detail.changesCount ?? diff?.files.length ?? 0,
                          )}
                        />
                      </DetailTabButton>
                      <DetailTabButton
                        active={tab === "discussions"}
                        onClick={() => void openTab("discussions")}
                      >
                        Discussions
                        <TabCount value={detail.userNotesCount} />
                      </DetailTabButton>
                    </div>
                  </>
                )}
                {operationNotice && (
                  <div className="mx-6 mt-3 flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" />
                    {operationNotice}
                    <button
                      className="ml-auto"
                      aria-label="Dismiss operation notice"
                      onClick={() => setOperationNotice(null)}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                {webLayout && tab !== "changes" ? (
                  <Loading label="Opening local changes…" />
                ) : tab === "overview" ? (
                  <Overview
                    detail={detail}
                    discussions={discussions}
                    currentUserId={
                      connections.find(
                        (item) => item.id === detail.connectionId,
                      )?.remoteUserId ?? undefined
                    }
                    approval={approval}
                    onApprovalChange={setApproval}
                    relationships={relationships}
                    deploymentSummary={deploymentSummary}
                    timeStats={timeStats}
                    mergeTrains={mergeTrains}
                    todoState={todoState}
                    busy={busy}
                    onAssign={assignMergeRequest}
                    onUpdate={updateMergeRequest}
                    onOperate={operateMergeRequest}
                    onPublished={recordPublishedDiscussion}
                    onOpenDiscussions={() => void openTab("discussions")}
                    onTrackTime={updateTimeTracking}
                    onTodo={updateTodo}
                    onRevert={async (dryRun) => {
                      const commitSha =
                        detail.squashCommitSha ?? detail.mergeCommitSha ?? "";
                      if (!commitSha)
                        throw new Error("No merge commit is available.");
                      setBusy(dryRun ? "revert-check" : "revert");
                      try {
                        await gitlabClient.revertGitLabCommit({
                          connectionId: detail.connectionId,
                          projectId: detail.projectId,
                          commitSha,
                          branch: detail.targetBranch,
                          dryRun,
                        });
                        setOperationNotice(
                          dryRun
                            ? "GitLab confirmed this commit can be reverted."
                            : "Revert commit created in GitLab.",
                        );
                      } catch (reason) {
                        setError(formatError(reason));
                        throw reason;
                      } finally {
                        setBusy(null);
                      }
                    }}
                    onDeleteSourceBranch={async () => {
                      setBusy("delete-source-branch");
                      try {
                        await gitlabClient.deleteGitLabBranch(
                          detail.connectionId,
                          detail.projectId,
                          detail.sourceBranch,
                        );
                        setOperationNotice("Source branch deleted in GitLab.");
                      } catch (reason) {
                        setError(formatError(reason));
                        throw reason;
                      } finally {
                        setBusy(null);
                      }
                    }}
                    onDeleteMergeRequest={deleteMergeRequest}
                    onOpenGitLabUrl={openGitLabUrl}
                  />
                ) : tab === "commits" ? (
                  <Commits
                    detail={detail}
                    commits={commits}
                    contextCommits={contextCommits}
                    busy={busy}
                    onContextUpdated={setContextCommits}
                    onCompare={(commit, mode) => {
                      const selection = {
                        mode,
                        commitSha: commit.id,
                      } satisfies GitLabDiffSelection;
                      setTab("changes");
                      void loadSelectedDiff(selection).catch((reason) => {
                        setError(formatError(reason));
                        setBusy(null);
                      });
                    }}
                    onOpenGitLabUrl={openGitLabUrl}
                  />
                ) : tab === "pipelines" ? (
                  <Pipelines
                    detail={detail}
                    pipelines={pipelines}
                    jobs={pipelineJobs}
                    reports={pipelineReports}
                    busy={busy}
                    onCreatePipeline={async (ref, variables, inputs) => {
                      setBusy("pipeline:create");
                      try {
                        const next = await gitlabClient.createGitLabPipeline({
                          connectionId: detail.connectionId,
                          projectId: detail.projectId,
                          ref,
                          variables,
                          inputs,
                        });
                        setPipelines((items) => [
                          next,
                          ...items.filter((item) => item.id !== next.id),
                        ]);
                        setOperationNotice("Pipeline created in GitLab.");
                      } catch (reason) {
                        setError(formatError(reason));
                        throw reason;
                      } finally {
                        setBusy(null);
                      }
                    }}
                    onDownloadArtifact={async (job) => {
                      setBusy(`job:${job.id}:artifacts`);
                      try {
                        const saved =
                          await gitlabClient.downloadGitLabJobArtifacts(
                            detail.connectionId,
                            detail.projectId,
                            job.id,
                            `${detail.projectPath.replaceAll("/", "-")}-${job.name}-artifacts.zip`,
                          );
                        if (saved) setOperationNotice("Job artifacts saved.");
                      } catch (reason) {
                        setError(formatError(reason));
                      } finally {
                        setBusy(null);
                      }
                    }}
                    onLoadJobs={async (pipeline) => {
                      const [page, report] = await Promise.all([
                        gitlabClient.listGitLabPipelineJobs(
                          detail.connectionId,
                          detail.projectId,
                          pipeline.id,
                          1,
                          100,
                        ),
                        gitlabClient.getGitLabPipelineReport(
                          detail.connectionId,
                          detail.projectId,
                          pipeline.id,
                        ),
                      ]);
                      setPipelineJobs((current) => ({
                        ...current,
                        [pipeline.id]: page.items,
                      }));
                      setPipelineReports((current) => ({
                        ...current,
                        [pipeline.id]: report,
                      }));
                      setPipelines((items) =>
                        items.map((item) =>
                          item.id === report.pipeline.id
                            ? reconcilePipelineItem(item, report.pipeline)
                            : item,
                        ),
                      );
                    }}
                    onPipelineAction={async (pipeline, action) => {
                      setBusy(`pipeline:${pipeline.id}:${action}`);
                      try {
                        const next = await gitlabClient.actOnGitLabPipeline({
                          connectionId: detail.connectionId,
                          projectId: detail.projectId,
                          targetId: pipeline.id,
                          action,
                        });
                        setPipelines((items) =>
                          reconcilePipelineAction(items, next, action),
                        );
                        setOperationNotice(
                          `Pipeline ${action} requested in GitLab.`,
                        );
                      } catch (reason) {
                        setError(formatError(reason));
                      } finally {
                        setBusy(null);
                      }
                    }}
                    onJobAction={async (job, action) => {
                      setBusy(`job:${job.id}:${action}`);
                      try {
                        const next = await gitlabClient.actOnGitLabJob({
                          connectionId: detail.connectionId,
                          projectId: detail.projectId,
                          targetId: job.id,
                          action,
                        });
                        setPipelineJobs((current) =>
                          Object.fromEntries(
                            Object.entries(current).map(([key, values]) => [
                              key,
                              values.map((item) =>
                                item.id === next.id ? next : item,
                              ),
                            ]),
                          ),
                        );
                        setOperationNotice(
                          `Job ${action} requested in GitLab.`,
                        );
                      } catch (reason) {
                        setError(formatError(reason));
                      } finally {
                        setBusy(null);
                      }
                    }}
                    onOpenGitLabUrl={openGitLabUrl}
                  />
                ) : tab === "changes" ? (
                  <Changes
                    onExit={webLayout ? onExitLocalDiff : undefined}
                    continuous={Boolean(webLayout)}
                    refreshEnabled={!webLayout || webLayout.localDiffVisible}
                    refreshing={diffRefreshing}
                    refreshError={diffRefreshError}
                    onRefresh={refreshSelectedDiff}
                    detail={detail}
                    commits={commits}
                    versions={versions}
                    selection={diffSelection}
                    diff={diff}
                    discussions={discussions}
                    selectedFile={selectedFile}
                    patch={patch}
                    busy={busy}
                    expandRequestId={diffExpansionRequestId}
                    canExpandContext={
                      patchContextLines < MAX_DIFF_CONTEXT_LINES
                    }
                    onExpandContext={() => void expandPatchContext()}
                    onSelectionChange={(selection) =>
                      void loadSelectedDiff(selection).catch((reason) => {
                        setError(formatError(reason));
                        setBusy(null);
                      })
                    }
                    onSelect={(file) => diff && void loadPatch(diff, file)}
                    onPublished={recordPublishedDiscussion}
                  />
                ) : (
                  <Discussions
                    detail={detail}
                    discussions={discussions}
                    busy={busy}
                    onResolve={resolveDiscussion}
                    onPublished={recordPublishedDiscussion}
                    onRefresh={async () => {
                      setDiscussions(
                        await gitlabClient.listGitLabDiscussions(
                          detail.connectionId,
                          detail.projectId,
                          detail.iid,
                        ),
                      );
                    }}
                  />
                )}
              </div>
            )}
          </main>
        </div>
      )}
      {connectionEditor && (
        <ConnectionDialog
          existing={connectionEditor === "new" ? undefined : connectionEditor}
          onClose={() => setConnectionEditor(null)}
          onSaved={async (connection) => {
            setConnectionEditor(null);
            await refreshConnections();
            setConnectionId(connection.id);
          }}
        />
      )}
      {settingsOpen && preferences && (
        <GitLabSettings
          connections={connections}
          preferences={preferences}
          onClose={() => setSettingsOpen(false)}
          onEdit={(connection) => {
            setSettingsOpen(false);
            setConnectionEditor(connection);
          }}
          onDelete={async (connection) => {
            await gitlabClient.deleteGitLabConnection(connection.id);
            await refreshConnections();
          }}
          onSave={async (next) => {
            setPreferences(
              await gitlabClient.setGitLabNotificationPreferences(next),
            );
          }}
        />
      )}
      {editOpen && detail && (
        <MergeRequestEditDialog
          detail={detail}
          busy={busy === "metadata"}
          onClose={() => setEditOpen(false)}
          onSave={async (input) => {
            await updateMergeRequest(input);
            setEditOpen(false);
          }}
        />
      )}
      {newMergeRequestOpen && (
        <NewMergeRequestDialog
          connectionId={connectionId}
          suggestedProjectId={detail?.projectId ?? mergeRequests[0]?.projectId}
          suggestedTargetBranch={detail?.targetBranch ?? "main"}
          busy={busy === "create-merge-request"}
          onClose={() => setNewMergeRequestOpen(false)}
          onCreate={createMergeRequest}
        />
      )}
      {bulkEditOpen && (
        <BulkMetadataDialog
          targets={filteredMergeRequests.filter((item) =>
            bulkSelected.has(mrKey(item)),
          )}
          onClose={() => setBulkEditOpen(false)}
          onUpdated={(next) => {
            setMergeRequests((items) =>
              items.map((item) => (mrKey(item) === mrKey(next) ? next : item)),
            );
            if (detail && mrKey(detail) === mrKey(next)) setDetail(next);
          }}
        />
      )}
    </div>
  );
}

type BulkMetadataResult = {
  key: string;
  label: string;
  state: "pending" | "running" | "success" | "failed";
  error?: string;
};

function BulkMetadataDialog({
  targets,
  onClose,
  onUpdated,
}: {
  targets: GitLabMergeRequest[];
  onClose: () => void;
  onUpdated: (next: GitLabMergeRequest) => void;
}) {
  const sameProject = targets.every(
    (item) =>
      item.connectionId === targets[0]?.connectionId &&
      item.projectId === targets[0]?.projectId,
  );
  const [users, setUsers] = useState<GitLabUser[]>([]);
  const [milestones, setMilestones] = useState<GitLabMilestone[]>([]);
  const [applyPeople, setApplyPeople] = useState(false);
  const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);
  const [addLabels, setAddLabels] = useState("");
  const [removeLabels, setRemoveLabels] = useState("");
  const [applyMilestone, setApplyMilestone] = useState(false);
  const [milestoneId, setMilestoneId] = useState("");
  const [lifecycle, setLifecycle] = useState<
    "" | "draft" | "ready" | "close" | "reopen"
  >("");
  const [results, setResults] = useState<BulkMetadataResult[]>(
    targets.map((item) => ({
      key: mrKey(item),
      label: `${item.projectPath}!${item.iid}`,
      state: "pending",
    })),
  );
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const target = targets[0];
    if (!sameProject || !target) return;
    void Promise.all([
      gitlabClient.listGitLabProjectUsers(
        target.connectionId,
        target.projectId,
      ),
      gitlabClient.listGitLabProjectMilestones(
        target.connectionId,
        target.projectId,
      ),
    ]).then(([nextUsers, nextMilestones]) => {
      setUsers(nextUsers);
      setMilestones(nextMilestones);
    });
  }, [sameProject, targets]);

  const optionValues = (event: React.ChangeEvent<HTMLSelectElement>) =>
    Array.from(event.currentTarget.selectedOptions, (option) => option.value);
  const labelsFrom = (value: string) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  const execute = async (onlyFailed = false) => {
    setRunning(true);
    const selected = onlyFailed
      ? targets.filter((item) =>
          results.some(
            (result) => result.key === mrKey(item) && result.state === "failed",
          ),
        )
      : targets;
    for (const target of selected) {
      const key = mrKey(target);
      setResults((items) =>
        items.map((item) =>
          item.key === key
            ? { ...item, state: "running", error: undefined }
            : item,
        ),
      );
      try {
        let next = target;
        if (
          applyPeople ||
          addLabels.trim() ||
          removeLabels.trim() ||
          applyMilestone
        ) {
          next = await gitlabClient.updateGitLabMergeRequest({
            connectionId: target.connectionId,
            projectId: target.projectId,
            mergeRequestIid: target.iid,
            assigneeIds: applyPeople ? assigneeIds : undefined,
            reviewerIds: applyPeople ? reviewerIds : undefined,
            addLabels: labelsFrom(addLabels),
            removeLabels: labelsFrom(removeLabels),
            milestoneId: applyMilestone ? milestoneId || null : undefined,
          });
        }
        if (lifecycle) {
          next = await gitlabClient.operateGitLabMergeRequest({
            connectionId: target.connectionId,
            projectId: target.projectId,
            mergeRequestIid: target.iid,
            operation: lifecycle,
          });
        }
        onUpdated(next);
        setResults((items) =>
          items.map((item) =>
            item.key === key ? { ...item, state: "success" } : item,
          ),
        );
      } catch (reason) {
        setResults((items) =>
          items.map((item) =>
            item.key === key
              ? { ...item, state: "failed", error: formatError(reason) }
              : item,
          ),
        );
      }
    }
    setRunning(false);
  };
  const hasFailure = results.some((item) => item.state === "failed");
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-6 backdrop-blur-sm"
      onMouseDown={(event) =>
        event.target === event.currentTarget && !running && onClose()
      }
    >
      <div
        className="scrollbar-thin max-h-[90vh] w-full max-w-3xl overflow-auto rounded-2xl border bg-background p-5 shadow-2xl"
        role="dialog"
        aria-label="Bulk edit merge requests"
      >
        <div className="flex items-start gap-3">
          <div>
            <h2 className="font-semibold">Bulk edit merge requests</h2>
            <p className="text-sm text-muted-foreground">
              Preview changes, then apply them sequentially with an outcome for
              every merge request.
            </p>
          </div>
          <button className="ml-auto" disabled={running} onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium">
            Add labels
            <input
              className="field"
              value={addLabels}
              onChange={(event) => setAddLabels(event.target.value)}
              placeholder="backend, ready"
            />
          </label>
          <label className="space-y-1 text-xs font-medium">
            Remove labels
            <input
              className="field"
              value={removeLabels}
              onChange={(event) => setRemoveLabels(event.target.value)}
              placeholder="blocked"
            />
          </label>
          <label className="space-y-1 text-xs font-medium">
            Lifecycle
            <select
              className="field"
              value={lifecycle}
              onChange={(event) =>
                setLifecycle(event.target.value as typeof lifecycle)
              }
            >
              <option value="">No change</option>
              <option value="draft">Draft</option>
              <option value="ready">Ready</option>
              <option value="close">Closed</option>
              <option value="reopen">Open</option>
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium">
            <span className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={applyMilestone}
                onChange={(event) => setApplyMilestone(event.target.checked)}
                disabled={!sameProject}
              />
              Set milestone
            </span>
            <select
              className="field"
              disabled={!applyMilestone || !sameProject}
              value={milestoneId}
              onChange={(event) => setMilestoneId(event.target.value)}
            >
              <option value="">Clear milestone</option>
              {milestones.map((milestone) => (
                <option key={milestone.id} value={milestone.id}>
                  {milestone.title}
                </option>
              ))}
            </select>
          </label>
          <div className="space-y-2 sm:col-span-2">
            <label className="flex items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={applyPeople}
                onChange={(event) => setApplyPeople(event.target.checked)}
                disabled={!sameProject}
              />
              Replace assignees and reviewers
            </label>
            {!sameProject && (
              <p className="text-xs text-amber-700">
                People and milestones are project-scoped and are disabled for a
                cross-project selection.
              </p>
            )}
            {applyPeople && (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs">
                  Assignees
                  <select
                    multiple
                    className="field mt-1 min-h-24"
                    value={assigneeIds}
                    onChange={(event) => setAssigneeIds(optionValues(event))}
                  >
                    {users.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.name} · @{user.username}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs">
                  Reviewers
                  <select
                    multiple
                    className="field mt-1 min-h-24"
                    value={reviewerIds}
                    onChange={(event) => setReviewerIds(optionValues(event))}
                  >
                    {users.map((user) => (
                      <option key={user.id} value={user.id}>
                        {user.name} · @{user.username}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </div>
        </div>
        <div className="mt-4 rounded-xl border">
          <div className="border-b bg-muted/20 px-3 py-2 text-xs font-semibold">
            Exact target preview · {targets.length} merge request(s)
          </div>
          {results.map((result) => (
            <div
              key={result.key}
              className="flex items-start gap-2 border-b px-3 py-2 text-xs last:border-b-0"
            >
              <span className="font-mono">{result.label}</span>
              <span className="ml-auto capitalize text-muted-foreground">
                {result.state}
              </span>
              {result.error && (
                <span className="max-w-xs text-destructive">
                  {result.error}
                </span>
              )}
            </div>
          ))}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            className="secondary-button"
            disabled={running}
            onClick={onClose}
          >
            Close
          </button>
          {hasFailure && (
            <button
              className="secondary-button"
              disabled={running}
              onClick={() => void execute(true)}
            >
              Retry failed
            </button>
          )}
          <button
            className="primary-button"
            disabled={running || !targets.length}
            onClick={() => void execute(false)}
          >
            {running && <Loader2 className="h-4 w-4 animate-spin" />}Apply to{" "}
            {targets.length}
          </button>
        </div>
      </div>
    </div>
  );
}

function NewMergeRequestDialog({
  connectionId,
  suggestedProjectId,
  suggestedTargetBranch,
  busy,
  onClose,
  onCreate,
}: {
  connectionId: string;
  suggestedProjectId?: string;
  suggestedTargetBranch: string;
  busy: boolean;
  onClose: () => void;
  onCreate: (
    input: GitLabMergeRequestCreateInput,
  ) => Promise<GitLabMergeRequest>;
}) {
  const [projectId, setProjectId] = useState(suggestedProjectId ?? "");
  const [projectSearch, setProjectSearch] = useState("");
  const [projects, setProjects] = useState<GitLabProject[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [users, setUsers] = useState<GitLabUser[]>([]);
  const [labels, setLabels] = useState<GitLabLabel[]>([]);
  const [milestones, setMilestones] = useState<GitLabMilestone[]>([]);
  const [sourceBranch, setSourceBranch] = useState("");
  const [targetBranch, setTargetBranch] = useState(suggestedTargetBranch);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [draft, setDraft] = useState(false);
  const [assigneeIds, setAssigneeIds] = useState<string[]>([]);
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  const [milestoneId, setMilestoneId] = useState("");
  const [squash, setSquash] = useState(false);
  const [removeSourceBranch, setRemoveSourceBranch] = useState(true);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    const timeout = window.setTimeout(
      () => {
        void gitlabClient
          .listGitLabProjects(connectionId, projectSearch || undefined, 1, 100)
          .then((page) => {
            if (!active) return;
            setProjects(page.items);
            setProjectId((value) => value || page.items[0]?.id || "");
          });
      },
      projectSearch ? 200 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [connectionId, projectSearch]);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    setLoading(true);
    void Promise.all([
      gitlabClient.listGitLabBranches(
        connectionId,
        projectId,
        undefined,
        1,
        100,
      ),
      gitlabClient.listGitLabProjectUsers(connectionId, projectId),
      gitlabClient.listGitLabProjectLabels(connectionId, projectId),
      gitlabClient.listGitLabProjectMilestones(connectionId, projectId),
    ])
      .then(([branchPage, nextUsers, nextLabels, nextMilestones]) => {
        if (!active) return;
        const names = branchPage.items.map((branch) => branch.name);
        const project = projects.find((item) => item.id === projectId);
        setBranches(names);
        setTargetBranch((value) =>
          names.includes(value)
            ? value
            : (project?.defaultBranch ?? names[0] ?? value),
        );
        setUsers(nextUsers);
        setLabels(nextLabels);
        setMilestones(nextMilestones);
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [connectionId, projectId, projects]);

  const valid = Boolean(
    projectId.trim() &&
      sourceBranch.trim() &&
      targetBranch.trim() &&
      title.trim(),
  );
  const optionValues = (event: React.ChangeEvent<HTMLSelectElement>) =>
    Array.from(event.currentTarget.selectedOptions, (option) => option.value);
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-6 backdrop-blur-sm"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <form
        className="scrollbar-thin max-h-[90vh] w-full max-w-4xl overflow-auto rounded-2xl border bg-background p-5 shadow-2xl"
        aria-label="Create merge request"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || busy) return;
          void onCreate({
            connectionId,
            projectId,
            sourceBranch: sourceBranch.trim(),
            targetBranch: targetBranch.trim(),
            title: title.trim(),
            draft,
            description,
            assigneeIds,
            reviewerIds,
            labels: selectedLabels,
            milestoneId: milestoneId || undefined,
            squash,
            removeSourceBranch,
          });
        }}
      >
        <div className="flex items-start gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-full bg-primary/10 text-primary">
            <GitMerge className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-semibold">New merge request</h2>
            <p className="text-sm text-muted-foreground">
              Select an accessible project and existing branches, then review
              all metadata before creation.
            </p>
          </div>
          <button className="ml-auto" type="button" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium sm:col-span-2">
            Project
            <input
              className="field"
              value={projectSearch}
              onChange={(event) => setProjectSearch(event.target.value)}
              placeholder="Search accessible projects"
            />
            <select
              className="field"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              {suggestedProjectId &&
                !projects.some((item) => item.id === suggestedProjectId) && (
                  <option value={suggestedProjectId}>
                    Current project · #{suggestedProjectId}
                  </option>
                )}
              {projects.map((project) => (
                <option
                  key={project.id}
                  value={project.id}
                  disabled={project.archived || project.emptyRepo}
                >
                  {project.pathWithNamespace}
                  {project.archived ? " · archived" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium">
            Source branch
            <input
              className="field font-mono"
              value={sourceBranch}
              onChange={(event) => setSourceBranch(event.target.value)}
              list="gitlab-create-branches"
              autoFocus
            />
          </label>
          <label className="space-y-1 text-xs font-medium">
            Target branch
            <input
              className="field font-mono"
              value={targetBranch}
              onChange={(event) => setTargetBranch(event.target.value)}
              list="gitlab-create-branches"
            />
          </label>
          <datalist id="gitlab-create-branches">
            {branches.map((branch) => (
              <option key={branch} value={branch} />
            ))}
          </datalist>
          <label className="space-y-1 text-xs font-medium sm:col-span-2">
            Title
            <input
              className="field"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Describe the change"
            />
          </label>
          <label className="space-y-1 text-xs font-medium sm:col-span-2">
            Description
            <textarea
              className="field min-h-28 resize-y"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Markdown supported"
            />
          </label>
          <label className="space-y-1 text-xs font-medium">
            Assignees
            <select
              className="field min-h-24"
              multiple
              value={assigneeIds}
              onChange={(event) => setAssigneeIds(optionValues(event))}
            >
              {users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name} · @{user.username}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium">
            Reviewers
            <select
              className="field min-h-24"
              multiple
              value={reviewerIds}
              onChange={(event) => setReviewerIds(optionValues(event))}
            >
              {users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name} · @{user.username}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium">
            Labels
            <select
              className="field min-h-20"
              multiple
              value={selectedLabels}
              onChange={(event) => setSelectedLabels(optionValues(event))}
            >
              {labels.map((label) => (
                <option key={label.id} value={label.name}>
                  {label.name}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium">
            Milestone
            <select
              className="field"
              value={milestoneId}
              onChange={(event) => setMilestoneId(event.target.value)}
            >
              <option value="">No milestone</option>
              {milestones.map((milestone) => (
                <option key={milestone.id} value={milestone.id}>
                  {milestone.title}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-4 rounded-xl border bg-muted/20 p-3 text-xs sm:col-span-2">
            {[
              ["Start as draft", draft, setDraft],
              ["Squash on merge", squash, setSquash],
              [
                "Delete source branch after merge",
                removeSourceBranch,
                setRemoveSourceBranch,
              ],
            ].map(([label, value, setter]) => (
              <label className="flex items-center gap-2" key={String(label)}>
                <input
                  type="checkbox"
                  checked={Boolean(value)}
                  onChange={(event) =>
                    (setter as (value: boolean) => void)(event.target.checked)
                  }
                />
                {String(label)}
              </label>
            ))}
            {loading && (
              <span className="text-muted-foreground">
                Loading project metadata…
              </span>
            )}
          </div>
          <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-xs sm:col-span-2">
            <p className="font-semibold">Creation preview</p>
            <p className="mt-1 font-mono text-muted-foreground">
              {sourceBranch || "source"} → {targetBranch || "target"} ·{" "}
              {draft ? "Draft" : "Open"}
            </p>
            <p className="mt-1 text-muted-foreground">
              {assigneeIds.length} assignee(s), {reviewerIds.length}{" "}
              reviewer(s), {selectedLabels.length} label(s)
            </p>
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            className="secondary-button"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="primary-button"
            type="submit"
            disabled={!valid || busy}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Create merge request
          </button>
        </div>
      </form>
    </div>
  );
}

function NewMergeRequestDialogLegacy({
  connectionId,
  suggestedProjectId,
  suggestedTargetBranch,
  busy,
  onClose,
  onCreate,
}: {
  connectionId: string;
  suggestedProjectId?: string;
  suggestedTargetBranch: string;
  busy: boolean;
  onClose: () => void;
  onCreate: (
    input: GitLabMergeRequestCreateInput,
  ) => Promise<GitLabMergeRequest>;
}) {
  const [projectId, setProjectId] = useState(suggestedProjectId ?? "");
  const [sourceBranch, setSourceBranch] = useState("");
  const [targetBranch, setTargetBranch] = useState(suggestedTargetBranch);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const valid =
    projectId.trim() &&
    sourceBranch.trim() &&
    targetBranch.trim() &&
    title.trim();
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-6 backdrop-blur-sm"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <form
        className="w-full max-w-2xl rounded-2xl border bg-background p-5 shadow-2xl"
        aria-label="Create merge request"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || busy) return;
          void onCreate({
            connectionId,
            projectId: projectId.trim(),
            sourceBranch: sourceBranch.trim(),
            targetBranch: targetBranch.trim(),
            title: title.trim(),
            description,
          });
        }}
      >
        <div className="flex items-start gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-full bg-primary/10 text-primary">
            <GitMerge className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-semibold">New merge request</h2>
            <p className="text-sm text-muted-foreground">
              Create from an existing GitLab source branch. GitLab remains
              authoritative for protected-branch permissions.
            </p>
          </div>
          <button className="ml-auto" type="button" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium">
            Project ID
            <input
              className="field"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              placeholder="52"
            />
          </label>
          <label className="space-y-1 text-xs font-medium">
            Target branch
            <input
              className="field font-mono"
              value={targetBranch}
              onChange={(event) => setTargetBranch(event.target.value)}
              placeholder="main"
            />
          </label>
          <label className="space-y-1 text-xs font-medium sm:col-span-2">
            Source branch
            <input
              className="field font-mono"
              value={sourceBranch}
              onChange={(event) => setSourceBranch(event.target.value)}
              placeholder="feature/my-change"
              autoFocus
            />
          </label>
          <label className="space-y-1 text-xs font-medium sm:col-span-2">
            Title
            <input
              className="field"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Describe the change"
            />
          </label>
          <label className="space-y-1 text-xs font-medium sm:col-span-2">
            Description
            <textarea
              className="field min-h-32 resize-y"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Markdown supported"
            />
          </label>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            className="secondary-button"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="primary-button"
            type="submit"
            disabled={!valid || busy}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Create merge request
          </button>
        </div>
      </form>
    </div>
  );
}

function Overview({
  detail,
  discussions,
  currentUserId,
  approval,
  onApprovalChange,
  relationships,
  deploymentSummary,
  timeStats,
  mergeTrains,
  todoState,
  busy,
  onAssign,
  onUpdate,
  onOperate,
  onPublished,
  onOpenDiscussions,
  onTrackTime,
  onTodo,
  onRevert,
  onDeleteSourceBranch,
  onDeleteMergeRequest,
  onOpenGitLabUrl,
}: {
  detail: GitLabMergeRequest;
  discussions: GitLabDiscussion[];
  currentUserId?: string;
  approval: GitLabApprovalState | null;
  onApprovalChange: (approval: GitLabApprovalState) => void;
  relationships: GitLabRelationshipSummary | null;
  deploymentSummary: GitLabDeploymentSummary | null;
  timeStats: GitLabTimeStats | null;
  mergeTrains: Array<Record<string, unknown>> | null;
  todoState: GitLabTodoState | null;
  busy: string | null;
  onAssign: (assigneeIds: string[]) => Promise<void>;
  onUpdate: (
    input: GitLabMergeRequestUpdateInput,
  ) => Promise<GitLabMergeRequest>;
  onOperate: (
    input: GitLabMergeRequestOperationInput,
  ) => Promise<GitLabMergeRequest>;
  onPublished: (discussion: GitLabDiscussion) => void;
  onOpenDiscussions: () => void;
  onTrackTime: (
    action: "estimate" | "reset_estimate" | "spend" | "reset_spent",
    duration?: string,
    summary?: string,
  ) => Promise<void>;
  onTodo: (action: "add" | "done") => Promise<void>;
  onRevert: (dryRun: boolean) => Promise<void>;
  onDeleteSourceBranch: () => Promise<void>;
  onDeleteMergeRequest: () => Promise<void>;
  onOpenGitLabUrl: (connectionId: string, url: string) => Promise<void>;
}) {
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-6">
      <div className="mx-auto grid max-w-6xl gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-6">
          <article className="gitlab-markdown max-w-none rounded-xl border bg-card p-5">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {detail.description || "_No description provided._"}
            </ReactMarkdown>
          </article>
          <DescriptionTaskList
            detail={detail}
            busy={busy === "metadata"}
            onUpdate={onUpdate}
          />
          <MergeRequestReactions
            detail={detail}
            currentUserId={currentUserId}
          />
          <MergeRequestOperations
            detail={detail}
            approval={approval}
            onApprovalChange={onApprovalChange}
            mergeTrainSupported={mergeTrains !== null}
            todoState={todoState}
            busy={busy}
            onOperate={onOperate}
            onTodo={onTodo}
            onOpenDiscussions={onOpenDiscussions}
            onDeleteMergeRequest={onDeleteMergeRequest}
          />
          {detail.discussionLocked ? (
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-700 dark:text-amber-300">
              Discussion is locked in GitLab. Unlock it to add a comment.
            </p>
          ) : (
            <CommentComposer detail={detail} onPublished={onPublished} />
          )}
          <ActivityTimeline
            detail={detail}
            discussions={discussions}
            onOpenDiscussions={onOpenDiscussions}
          />
        </div>
        <aside className="space-y-3">
          <AssignmentPanel detail={detail} busy={busy} onAssign={onAssign} />
          <ReviewerPanel detail={detail} busy={busy} onUpdate={onUpdate} />
          <MetadataSummary detail={detail} />
          <WorkflowSummary
            detail={detail}
            relationships={relationships}
            deploymentSummary={deploymentSummary}
            timeStats={timeStats}
            mergeTrains={mergeTrains}
            busy={busy}
            onTrackTime={onTrackTime}
            onRevert={onRevert}
            onDeleteSourceBranch={onDeleteSourceBranch}
            onOpenGitLabUrl={onOpenGitLabUrl}
          />
        </aside>
      </div>
    </div>
  );
}

type DescriptionTask = {
  line: number;
  checked: boolean;
  label: string;
};

function descriptionTasks(description: string): DescriptionTask[] {
  return description.split("\n").flatMap((value, line) => {
    const match = value.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
    return match
      ? [{ line, checked: match[1].toLowerCase() === "x", label: match[2] }]
      : [];
  });
}

function toggleDescriptionTask(
  description: string,
  line: number,
  checked: boolean,
) {
  const lines = description.split("\n");
  const value = lines[line];
  if (value == null || !/^\s*[-*+]\s+\[[ xX]\]\s+/.test(value)) {
    throw new Error("The task changed in GitLab. Refresh before trying again.");
  }
  lines[line] = value.replace(
    /^(\s*[-*+]\s+\[)[ xX](\])/,
    `$1${checked ? "x" : " "}$2`,
  );
  return lines.join("\n");
}

function DescriptionTaskList({
  detail,
  busy,
  onUpdate,
}: {
  detail: GitLabMergeRequest;
  busy: boolean;
  onUpdate: (
    input: GitLabMergeRequestUpdateInput,
  ) => Promise<GitLabMergeRequest>;
}) {
  const tasks = descriptionTasks(detail.description ?? "");
  if (!tasks.length) return null;
  const completed = tasks.filter((task) => task.checked).length;
  return (
    <section
      className="rounded-xl border bg-card p-4"
      aria-label="Merge request task list"
    >
      <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <CheckCircle2 className="h-4 w-4 text-muted-foreground" />
        Tasks
        <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
          {completed}/{tasks.length}
        </span>
      </div>
      <div className="space-y-2">
        {tasks.map((task) => (
          <label
            key={`${task.line}:${task.label}`}
            className="flex gap-2 text-sm"
          >
            <input
              type="checkbox"
              checked={task.checked}
              disabled={busy || detail.state !== "opened"}
              aria-label={task.label}
              onChange={(event) => {
                const description = toggleDescriptionTask(
                  detail.description ?? "",
                  task.line,
                  event.target.checked,
                );
                void onUpdate({
                  connectionId: detail.connectionId,
                  projectId: detail.projectId,
                  mergeRequestIid: detail.iid,
                  description,
                });
              }}
            />
            <span
              className={
                task.checked ? "text-muted-foreground line-through" : ""
              }
            >
              {task.label}
            </span>
          </label>
        ))}
      </div>
      <p className="mt-3 text-[11px] text-muted-foreground">
        Updating a task edits the authoritative merge request description in
        GitLab.
      </p>
    </section>
  );
}

function AssignmentPanel({
  detail,
  busy,
  onAssign,
}: {
  detail: GitLabMergeRequest;
  busy: string | null;
  onAssign: (assigneeIds: string[]) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const assignees = detail.assignees ?? [];
  return (
    <section
      aria-label="Merge request assignees"
      className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3 shadow-sm"
    >
      <Users className="h-5 w-5 text-muted-foreground" />
      <div className="min-w-28">
        <h3 className="text-sm font-semibold">Assignees</h3>
        <p className="text-xs text-muted-foreground">
          People responsible for this merge request.
        </p>
      </div>
      <div className="flex min-w-0 flex-1 flex-wrap gap-2">
        {assignees.length ? (
          assignees.map((user) => (
            <GitLabUserChip
              key={user.id || user.username}
              connectionId={detail.connectionId}
              user={user}
            />
          ))
        ) : (
          <span className="text-sm text-muted-foreground">Unassigned</span>
        )}
      </div>
      {detail.state === "opened" && (
        <button
          className="secondary-button h-8 text-xs"
          disabled={busy !== null}
          onClick={() => setOpen(true)}
        >
          <UserPlus className="h-3.5 w-3.5" />
          Assign
        </button>
      )}
      {open && (
        <PeopleDialog
          kind="assignee"
          detail={detail}
          current={assignees}
          busy={busy === "assignment"}
          onClose={() => setOpen(false)}
          onSave={async (ids) => {
            await onAssign(ids);
            setOpen(false);
          }}
        />
      )}
    </section>
  );
}

const GITLAB_REACTION_CHOICES = [
  ["thumbsup", "👍"],
  ["heart", "❤️"],
  ["tada", "🎉"],
  ["eyes", "👀"],
] as const;

function MergeRequestReactions({
  detail,
  currentUserId,
}: {
  detail: GitLabMergeRequest;
  currentUserId?: string;
}) {
  const [reactions, setReactions] = useState<GitLabAwardEmoji[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void gitlabClient
      .listGitLabAwardEmoji(detail.connectionId, detail.projectId, detail.iid)
      .then((items) => {
        if (active) setReactions(items);
      })
      .catch(() => {
        // Reactions can be unavailable on older or restricted instances.
      });
    return () => {
      active = false;
    };
  }, [detail.connectionId, detail.iid, detail.projectId]);

  const toggle = async (name: string) => {
    const mine = reactions.find(
      (reaction) =>
        reaction.name === name &&
        currentUserId != null &&
        String(reaction.user.id) === currentUserId,
    );
    setBusy(name);
    setError(null);
    try {
      if (mine) {
        await gitlabClient.deleteGitLabAwardEmoji(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          mine.id,
        );
        setReactions((items) => items.filter((item) => item.id !== mine.id));
      } else {
        const next = await gitlabClient.addGitLabAwardEmoji(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          name,
        );
        setReactions((items) => [...items, next]);
      }
    } catch (reason) {
      setError(formatError(reason));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      className="flex flex-wrap items-center gap-2"
      aria-label="Merge request reactions"
    >
      {GITLAB_REACTION_CHOICES.map(([name, emoji]) => {
        const matching = reactions.filter((reaction) => reaction.name === name);
        const selected = matching.some(
          (reaction) =>
            currentUserId != null && String(reaction.user.id) === currentUserId,
        );
        return (
          <button
            key={name}
            className={`secondary-button h-8 rounded-full px-2.5 text-xs ${selected ? "border-primary bg-primary/10" : ""}`}
            aria-pressed={selected}
            disabled={busy !== null}
            title={matching
              .map((item) => item.user.name || item.user.username)
              .join(", ")}
            onClick={() => void toggle(name)}
          >
            {busy === name ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              emoji
            )}
            {matching.length || ""}
          </button>
        );
      })}
      {error && <span className="text-xs text-destructive">{error}</span>}
    </section>
  );
}

function ActivityTimeline({
  detail,
  discussions,
  onOpenDiscussions,
}: {
  detail: GitLabMergeRequest;
  discussions: GitLabDiscussion[];
  onOpenDiscussions: () => void;
}) {
  const [filter, setFilter] = useState<GitLabActivityFilter>(() => {
    const stored = window.localStorage.getItem(GITLAB_ACTIVITY_FILTER_KEY);
    return ["all", "comments", "commits", "history", "unresolved"].includes(
      stored ?? "",
    )
      ? (stored as GitLabActivityFilter)
      : "all";
  });
  const [query, setQuery] = useState("");
  const notes = discussions
    .flatMap((discussion) =>
      discussion.notes.map((note) => ({
        discussion,
        note,
        createdAt: String(note.created_at ?? note.createdAt ?? ""),
        category: activityCategory(discussion, note),
      })),
    )
    .sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) ||
        String(right.note.id ?? "").localeCompare(String(left.note.id ?? "")),
    );
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = notes.filter(({ discussion, note, category }) => {
    if (filter === "unresolved") {
      if (!discussionResolvable(discussion) || discussionResolved(discussion))
        return false;
    } else if (filter !== "all" && category !== filter) {
      return false;
    }
    if (!normalizedQuery) return true;
    return `${noteAuthor(note)} ${note.system === true ? systemNoteBody(note) : commentBody(note)}`
      .toLowerCase()
      .includes(normalizedQuery);
  });
  const grouped = filtered.reduce<Array<[string, typeof filtered]>>(
    (groups, item) => {
      const date = activityDateKey(item.createdAt);
      const previous = groups.at(-1);
      if (previous?.[0] === date) previous[1].push(item);
      else groups.push([date, [item]]);
      return groups;
    },
    [],
  );
  const setActivityFilter = (value: GitLabActivityFilter) => {
    setFilter(value);
    window.localStorage.setItem(GITLAB_ACTIVITY_FILTER_KEY, value);
  };
  return (
    <section
      className="rounded-xl border bg-card p-4"
      aria-label="Recent activity"
    >
      <div className="flex items-center gap-2">
        <Activity className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">Recent activity</h3>
        <button
          className="secondary-button ml-auto h-8 text-xs"
          onClick={onOpenDiscussions}
        >
          View all
        </button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {(
          [
            ["all", "All activity"],
            ["comments", "Comments"],
            ["commits", "Commits"],
            ["history", "History"],
            ["unresolved", "Unresolved"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            className={`rounded-full border px-2.5 py-1 text-xs ${filter === value ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground"}`}
            aria-pressed={filter === value}
            onClick={() => setActivityFilter(value)}
          >
            {label}
          </button>
        ))}
        <label className="relative ml-auto min-w-40 flex-1 sm:max-w-56">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
          <span className="sr-only">Search activity</span>
          <input
            className="field h-8 pl-8 text-xs"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search activity"
          />
        </label>
      </div>
      {grouped.length ? (
        <div className="mt-3 space-y-4" aria-live="polite">
          {grouped.map(([date, items]) => (
            <section key={date} aria-label={date}>
              <h4 className="sticky top-0 z-10 border-b bg-card/95 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur">
                {date}
              </h4>
              <ol className="divide-y">
                {items.map(
                  ({ discussion, note, createdAt, category }, index) => {
                    const noteId = String(
                      note.id ?? `${discussion.id}-${index}`,
                    );
                    const link = `${detail.webUrl}#note_${noteId}`;
                    return (
                      <li
                        id={`note-${noteId}`}
                        key={`${discussion.id}:${noteId}`}
                        className="scroll-mt-4 py-3"
                      >
                        <div className="flex items-center gap-2 text-xs">
                          <GitLabPersonAvatar
                            connectionId={detail.connectionId}
                            user={noteUser(note)}
                            small
                          />
                          <span className="font-medium">
                            {noteAuthor(note)}
                          </span>
                          <span className="rounded-full border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {activityCategoryLabel(category)}
                          </span>
                          {createdAt && (
                            <time
                              className="text-muted-foreground"
                              dateTime={createdAt}
                              title={createdAt}
                            >
                              {formatDate(createdAt)}
                            </time>
                          )}
                          {Boolean(note.updated_at || note.updatedAt) &&
                            note.created_at !== note.updated_at && (
                              <span className="text-muted-foreground">
                                edited
                              </span>
                            )}
                          <button
                            className="ml-auto rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                            aria-label={`Copy link to activity ${noteId}`}
                            title="Copy GitLab permalink"
                            onClick={() =>
                              void navigator.clipboard.writeText(link)
                            }
                          >
                            <Link2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <div className="gitlab-markdown mt-2 max-w-none text-muted-foreground">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>
                            {note.system === true
                              ? systemNoteBody(note)
                              : commentBody(note)}
                          </ReactMarkdown>
                        </div>
                      </li>
                    );
                  },
                )}
              </ol>
            </section>
          ))}
        </div>
      ) : notes.length ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No activity matches this filter.
        </p>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">
          No activity has been loaded.
        </p>
      )}
    </section>
  );
}

function activityCategory(
  discussion: GitLabDiscussion,
  note: Record<string, unknown>,
): Exclude<GitLabActivityFilter, "all" | "unresolved"> {
  if (note.system !== true) return "comments";
  const body = systemNoteBody(note).toLowerCase();
  return /\b(commit|commits|pushed|compare with previous version)\b/.test(body)
    ? "commits"
    : discussionResolvable(discussion)
      ? "comments"
      : "history";
}

function activityCategoryLabel(
  category: Exclude<GitLabActivityFilter, "all" | "unresolved">,
) {
  return category === "comments"
    ? "Comment"
    : category === "commits"
      ? "Commit"
      : "History";
}

function activityDateKey(value: string) {
  if (!value) return "Unknown date";
  const date = parseGitLabDate(value);
  return Number.isNaN(date.getTime())
    ? "Unknown date"
    : date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
}

function ReviewerPanel({
  detail,
  busy,
  onUpdate,
}: {
  detail: GitLabMergeRequest;
  busy: string | null;
  onUpdate: (
    input: GitLabMergeRequestUpdateInput,
  ) => Promise<GitLabMergeRequest>;
}) {
  const [open, setOpen] = useState(false);
  const reviewers = detail.reviewers ?? [];
  return (
    <section
      aria-label="Merge request reviewers"
      className="rounded-xl border bg-card p-4 shadow-sm"
    >
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">Reviewers</h3>
        <span className="flex-1" />
        {detail.state === "opened" && (
          <button
            className="secondary-button h-7 px-2 text-xs"
            disabled={busy !== null}
            onClick={() => setOpen(true)}
          >
            Edit
          </button>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {reviewers.length ? (
          reviewers.map((user) => (
            <span
              key={user.id || user.username}
              className="inline-flex items-center gap-1"
            >
              <GitLabUserChip connectionId={detail.connectionId} user={user} />
              {user.reviewState && (
                <span
                  className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${reviewStateColors(user.reviewState)}`}
                  title={
                    user.reviewRequestedAt
                      ? `Requested ${formatDate(user.reviewRequestedAt)}`
                      : undefined
                  }
                >
                  {reviewStateLabel(user.reviewState)}
                </span>
              )}
            </span>
          ))
        ) : (
          <span className="text-xs text-muted-foreground">No reviewers</span>
        )}
      </div>
      {open && (
        <PeopleDialog
          kind="reviewer"
          detail={detail}
          current={reviewers}
          busy={busy === "metadata"}
          onClose={() => setOpen(false)}
          onSave={async (ids) => {
            await onUpdate({
              connectionId: detail.connectionId,
              projectId: detail.projectId,
              mergeRequestIid: detail.iid,
              reviewerIds: ids,
            });
            setOpen(false);
          }}
        />
      )}
    </section>
  );
}

function reviewStateLabel(state: string) {
  const labels: Record<string, string> = {
    unreviewed: "Awaiting review",
    reviewing: "Review in progress",
    reviewed: "Reviewed",
    approved: "Approved",
    requested_changes: "Changes requested",
  };
  return labels[state] ?? humanStatus(state);
}

function reviewStateColors(state: string) {
  if (state === "approved" || state === "reviewed")
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  if (state === "requested_changes")
    return "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300";
  if (state === "reviewing")
    return "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300";
  return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300";
}

function MetadataSummary({ detail }: { detail: GitLabMergeRequest }) {
  const taskCount = Number(detail.taskCompletionStatus?.count ?? 0);
  const completedTasks = Number(
    detail.taskCompletionStatus?.completedCount ??
      detail.taskCompletionStatus?.completed_count ??
      0,
  );
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 shadow-sm">
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Labels
        </h3>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {detail.labels.length ? (
            detail.labels.map((label) =>
              typeof label === "string" ? (
                <span
                  key={label}
                  className="rounded-full border bg-muted px-2 py-0.5 text-xs"
                >
                  {label}
                </span>
              ) : (
                <span
                  key={label.id || label.name}
                  className="rounded-full border px-2 py-0.5 text-xs"
                  style={{
                    backgroundColor: `${label.color}22`,
                    borderColor: label.color,
                    color: label.textColor ?? undefined,
                  }}
                >
                  {label.name}
                </span>
              ),
            )
          ) : (
            <span className="text-xs text-muted-foreground">None</span>
          )}
        </div>
      </div>
      {taskCount > 0 && (
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Tasks
          </h3>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
            <span
              className="block h-full rounded-full bg-emerald-500"
              style={{
                width: `${Math.round((completedTasks / taskCount) * 100)}%`,
              }}
            />
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {completedTasks} of {taskCount} completed
          </p>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 text-xs">
        <span className="rounded-lg bg-muted/40 px-2 py-1.5">
          👍 {detail.upvotes ?? 0}
        </span>
        <span className="rounded-lg bg-muted/40 px-2 py-1.5">
          👎 {detail.downvotes ?? 0}
        </span>
      </div>
      {(detail.rebaseInProgress ||
        detail.mergeError ||
        detail.divergedCommitsCount) && (
        <div className="rounded-lg border bg-muted/20 p-2 text-xs">
          {detail.rebaseInProgress && <p>Rebase is in progress.</p>}
          {Boolean(detail.divergedCommitsCount) && (
            <p>{detail.divergedCommitsCount} commits behind target.</p>
          )}
          {detail.mergeError && (
            <p className="mt-1 text-destructive">{detail.mergeError}</p>
          )}
        </div>
      )}
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Milestone
        </h3>
        <p className="mt-1 text-sm">
          {detail.milestone?.title ?? (
            <span className="text-muted-foreground">None</span>
          )}
        </p>
      </div>
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Participants
        </h3>
        <div className="mt-2 flex flex-wrap gap-1">
          {detail.participants?.length ? (
            detail.participants.map((user) => (
              <GitLabPersonAvatar
                key={user.id}
                connectionId={detail.connectionId}
                user={user}
                small
              />
            ))
          ) : (
            <span className="text-xs text-muted-foreground">
              Loaded from activity
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

function WorkflowSummary({
  detail,
  relationships,
  deploymentSummary,
  timeStats,
  mergeTrains,
  busy,
  onTrackTime,
  onRevert,
  onDeleteSourceBranch,
  onOpenGitLabUrl,
}: {
  detail: GitLabMergeRequest;
  relationships: GitLabRelationshipSummary | null;
  deploymentSummary: GitLabDeploymentSummary | null;
  timeStats: GitLabTimeStats | null;
  mergeTrains: Array<Record<string, unknown>> | null;
  busy: string | null;
  onTrackTime: (
    action: "estimate" | "reset_estimate" | "spend" | "reset_spent",
    duration?: string,
    summary?: string,
  ) => Promise<void>;
  onRevert: (dryRun: boolean) => Promise<void>;
  onDeleteSourceBranch: () => Promise<void>;
  onOpenGitLabUrl: (connectionId: string, url: string) => Promise<void>;
}) {
  const [duration, setDuration] = useState("");
  const [revertChecked, setRevertChecked] = useState(false);
  const relationCount = relationships
    ? relationships.blocks.length +
      relationships.blockees.length +
      relationships.closesIssues.length
    : null;
  const revertible =
    detail.state === "merged" &&
    Boolean(detail.squashCommitSha || detail.mergeCommitSha);
  return (
    <section className="space-y-4 rounded-xl border bg-card p-4 shadow-sm">
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Workflow
        </h3>
        <dl className="mt-2 space-y-1 text-xs">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Relationships</dt>
            <dd>
              {relationCount == null
                ? "Unavailable"
                : relationships?.unavailable.length
                  ? `${relationCount} · partial`
                  : relationCount}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Estimate</dt>
            <dd>{timeStats?.humanTimeEstimate ?? "None"}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Spent</dt>
            <dd>{timeStats?.humanTotalTimeSpent ?? "None"}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Merge train</dt>
            <dd>
              {mergeTrains == null
                ? "Unsupported"
                : mergeTrains.length
                  ? "Active"
                  : "Not queued"}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Deployments</dt>
            <dd>
              {deploymentSummary == null
                ? "Unavailable"
                : deploymentSummary.unavailable.includes("deployments")
                  ? "Unsupported"
                  : deploymentSummary.deployments.length}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Environments</dt>
            <dd>
              {deploymentSummary == null
                ? "Unavailable"
                : deploymentSummary.unavailable.includes("environments")
                  ? "Unsupported"
                  : deploymentSummary.environments.length}
            </dd>
          </div>
        </dl>
      </div>
      {deploymentSummary?.deployments.slice(0, 3).map((deployment, index) => {
        const url =
          typeof deployment.web_url === "string" ? deployment.web_url : null;
        const environment = deployment.environment as
          | Record<string, unknown>
          | undefined;
        return (
          <button
            key={String(deployment.id ?? index)}
            className="secondary-button h-8 w-full justify-between text-xs"
            disabled={!url}
            onClick={() =>
              url && void onOpenGitLabUrl(detail.connectionId, url)
            }
          >
            <span>
              {typeof environment?.name === "string"
                ? environment.name
                : `Deployment ${String(deployment.id ?? "")}`}
            </span>
            <span className="text-muted-foreground">
              {humanStatus(String(deployment.status ?? "unknown"))}
            </span>
          </button>
        );
      })}
      {timeStats && detail.state === "opened" && (
        <div className="space-y-2 border-t pt-3">
          <input
            className="field h-8 text-xs"
            value={duration}
            onChange={(event) => setDuration(event.target.value)}
            placeholder="Duration, e.g. 1h 30m"
          />
          <div className="grid grid-cols-2 gap-2">
            <button
              className="secondary-button h-8 text-xs"
              disabled={!duration.trim() || busy !== null}
              onClick={() =>
                void onTrackTime("estimate", duration).catch(() => {
                  // The parent displays the exact GitLab error.
                })
              }
            >
              Set estimate
            </button>
            <button
              className="secondary-button h-8 text-xs"
              disabled={!duration.trim() || busy !== null}
              onClick={() =>
                void onTrackTime("spend", duration).catch(() => {
                  // The parent displays the exact GitLab error.
                })
              }
            >
              Add spent
            </button>
            <button
              className="secondary-button h-8 text-xs"
              disabled={busy !== null}
              onClick={() =>
                void onTrackTime("reset_estimate").catch(() => {
                  // The parent displays the exact GitLab error.
                })
              }
            >
              Reset estimate
            </button>
            <button
              className="secondary-button h-8 text-xs"
              disabled={busy !== null}
              onClick={() =>
                void onTrackTime("reset_spent").catch(() => {
                  // The parent displays the exact GitLab error.
                })
              }
            >
              Reset spent
            </button>
          </div>
        </div>
      )}
      {detail.state === "merged" && (
        <div className="space-y-2 border-t pt-3">
          <button
            className="secondary-button h-8 w-full text-xs"
            disabled={!revertible || busy !== null}
            title={
              revertible
                ? "Check the repository revert with GitLab"
                : "GitLab did not report a merge commit"
            }
            onClick={async () => {
              try {
                await onRevert(true);
                setRevertChecked(true);
              } catch {
                // The parent displays the exact GitLab error.
              }
            }}
          >
            Check revert
          </button>
          <button
            className="secondary-button h-8 w-full text-xs text-destructive"
            disabled={!revertible || !revertChecked || busy !== null}
            title={
              revertChecked
                ? "Create the repository revert commit"
                : "Run Check revert first"
            }
            onClick={() => {
              if (
                window.confirm(
                  `Create a revert commit on ${detail.targetBranch}? This changes the repository.`,
                )
              )
                void onRevert(false).catch(() => {
                  // The parent displays the exact GitLab error.
                });
            }}
          >
            Revert merge commit
          </button>
          <button
            className="secondary-button h-8 w-full text-xs text-destructive"
            disabled={busy !== null}
            onClick={() => {
              if (
                window.confirm(
                  `Delete source branch ${detail.sourceBranch} from GitLab?`,
                )
              )
                void onDeleteSourceBranch().catch(() => {
                  // The parent displays the exact GitLab error.
                });
            }}
          >
            Delete source branch
          </button>
        </div>
      )}
    </section>
  );
}

function PeopleDialog({
  kind,
  detail,
  current,
  busy,
  onClose,
  onSave,
}: {
  kind: "assignee" | "reviewer";
  detail: GitLabMergeRequest;
  current: GitLabUser[];
  busy: boolean;
  onClose: () => void;
  onSave: (ids: string[]) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<GitLabUser[]>(current);
  const [selected, setSelected] = useState(() =>
    current.map((user) => user.id),
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    const timeout = window.setTimeout(
      () => {
        setLoading(true);
        setError(null);
        void gitlabClient
          .listGitLabProjectUsers(detail.connectionId, detail.projectId, query)
          .then((items) => {
            if (!stopped) setUsers(mergeGitLabUsers(current, items));
          })
          .catch((reason) => {
            if (!stopped) setError(formatError(reason));
          })
          .finally(() => {
            if (!stopped) setLoading(false);
          });
      },
      query ? 250 : 0,
    );
    return () => {
      stopped = true;
      window.clearTimeout(timeout);
    };
  }, [current, detail.connectionId, detail.projectId, query]);
  const plural = kind === "assignee" ? "assignees" : "reviewers";
  return (
    <div
      className="modal-backdrop z-[80]"
      role="dialog"
      aria-modal="true"
      aria-label={
        kind === "assignee" ? "Assign merge request" : "Choose reviewers"
      }
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-card max-w-lg">
        <div className="flex items-start gap-3">
          <span className="grid h-9 w-9 place-items-center rounded-full bg-primary/10 text-primary">
            <UserPlus className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-base font-semibold">
              {kind === "assignee"
                ? "Assign merge request"
                : "Choose reviewers"}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Choose project members for !{detail.iid}.
            </p>
          </div>
          <span className="flex-1" />
          <button
            className="icon-button"
            aria-label={`Close ${kind} picker`}
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <label className="relative mt-4 block">
          <span className="sr-only">Search project members</span>
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <input
            autoFocus
            className="field h-9 pl-9 text-sm"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by name or username"
          />
        </label>
        <div
          className="scrollbar-thin mt-3 max-h-72 overflow-auto rounded-xl border p-1"
          aria-label="Project members"
        >
          {loading && !users.length ? (
            <Loading label="Loading project members…" />
          ) : users.length ? (
            users.map((user) => (
              <label
                key={user.id}
                className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 hover:bg-accent"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(user.id)}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked
                        ? [...selected, user.id]
                        : selected.filter((id) => id !== user.id),
                    )
                  }
                />
                <GitLabPersonAvatar
                  connectionId={detail.connectionId}
                  user={user}
                />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">
                    {user.name || user.username}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    @{user.username}
                  </span>
                </span>
              </label>
            ))
          ) : (
            <p className="p-5 text-center text-sm text-muted-foreground">
              No project members match this search.
            </p>
          )}
        </div>
        {error && (
          <p className="mt-3 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <div className="mt-5 flex items-center">
          <span className="text-xs text-muted-foreground">
            {selected.length} selected
          </span>
          <span className="flex-1" />
          <button
            className="secondary-button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="primary-button ml-2"
            disabled={busy || loading || Boolean(error)}
            onClick={() => void onSave(selected)}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}Save {plural}
          </button>
        </div>
      </div>
    </div>
  );
}

function GitLabUserChip({
  connectionId,
  user,
}: {
  connectionId: string;
  user: GitLabUser;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border bg-muted/30 py-1 pl-1 pr-2 text-xs">
      <GitLabPersonAvatar connectionId={connectionId} user={user} small />
      <span>{user.name || user.username}</span>
    </span>
  );
}
function GitLabPersonAvatar({
  connectionId,
  user,
  small = false,
}: {
  connectionId: string;
  user: Pick<GitLabUser, "name" | "username" | "avatarUrl">;
  small?: boolean;
}) {
  const [source, setSource] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stopped = false;
    setSource(null);
    setFailed(false);
    if (!user.avatarUrl)
      return () => {
        stopped = true;
      };
    const key = `${connectionId}\u0000${user.avatarUrl}`;
    let request = gitLabAvatarCache.get(key);
    if (!request) {
      request = gitlabClient
        .getGitLabUserAvatar(connectionId, user.avatarUrl)
        .catch((reason) => {
          gitLabAvatarCache.delete(key);
          throw reason;
        });
      gitLabAvatarCache.set(key, request);
    }
    void request
      .then((value) => {
        if (!stopped) setSource(value);
      })
      .catch(() => {
        if (!stopped) setFailed(true);
      });
    return () => {
      stopped = true;
    };
  }, [connectionId, user.avatarUrl]);
  const size = small ? "h-5 w-5 text-[9px]" : "h-8 w-8 text-[10px]";
  return source && !failed ? (
    <img
      className={`${size} flex-shrink-0 rounded-full object-cover`}
      src={source}
      alt=""
      onError={() => setFailed(true)}
    />
  ) : (
    <span
      className={`grid ${size} flex-shrink-0 place-items-center rounded-full bg-primary/10 font-semibold text-primary`}
    >
      {initials(user.name || user.username)}
    </span>
  );
}

function MergeRequestOperations({
  detail,
  approval,
  onApprovalChange,
  mergeTrainSupported,
  todoState,
  busy,
  onOperate,
  onTodo,
  onOpenDiscussions,
  onDeleteMergeRequest,
}: {
  detail: GitLabMergeRequest;
  approval: GitLabApprovalState | null;
  onApprovalChange: (approval: GitLabApprovalState) => void;
  mergeTrainSupported: boolean;
  todoState: GitLabTodoState | null;
  busy: string | null;
  onOperate: (
    input: GitLabMergeRequestOperationInput,
  ) => Promise<GitLabMergeRequest>;
  onTodo: (action: "add" | "done") => Promise<void>;
  onOpenDiscussions: () => void;
  onDeleteMergeRequest: () => Promise<void>;
}) {
  const [operation, setOperation] =
    useState<GitLabMergeRequestOperation | null>(null);
  const [squash, setSquash] = useState(false);
  const [removeSourceBranch, setRemoveSourceBranch] = useState(true);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [approvalRuleEditor, setApprovalRuleEditor] = useState<
    Record<string, unknown> | "new" | null
  >(null);
  const pipelineStatus = String(detail.pipeline?.status ?? "not available");
  const mergeStatus = detail.detailedMergeStatus ?? "checking";
  const opened = detail.state === "opened";
  const canMerge =
    opened &&
    !detail.draft &&
    ["mergeable", "can_be_merged"].includes(mergeStatus) &&
    ["success", "passed", "skipped", "not available"].includes(pipelineStatus);
  const pipelineOkay = ["success", "passed", "skipped"].includes(
    pipelineStatus,
  );
  const discussionsBlocked = mergeStatus.includes("discussion");
  const baseInput = {
    connectionId: detail.connectionId,
    projectId: detail.projectId,
    mergeRequestIid: detail.iid,
  };
  return (
    <section
      aria-label="Merge request operations"
      className="overflow-hidden rounded-xl border bg-card shadow-sm"
    >
      <div className="flex items-center gap-3 border-b px-4 py-3">
        <GitMerge className="h-4 w-4 text-muted-foreground" />
        <div>
          <h3 className="text-sm font-semibold">Merge request status</h3>
          <p className="text-xs text-muted-foreground">
            Actions run against the currently loaded commit.
          </p>
        </div>
      </div>
      <div className="grid gap-px bg-border md:grid-cols-2">
        <div className="flex items-start gap-3 bg-card p-4">
          {pipelineOkay ? (
            <CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-500" />
          ) : pipelineStatus === "failed" ? (
            <XCircle className="mt-0.5 h-5 w-5 text-destructive" />
          ) : (
            <AlertCircle className="mt-0.5 h-5 w-5 text-amber-500" />
          )}
          <div>
            <p className="text-sm font-medium">
              Pipeline {humanStatus(pipelineStatus)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {pipelineSummary(detail.pipeline)}
            </p>
          </div>
        </div>
        <div className="flex items-start gap-3 bg-card p-4">
          {canMerge ? (
            <CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-500" />
          ) : (
            <AlertCircle className="mt-0.5 h-5 w-5 text-amber-500" />
          )}
          <div>
            <p className="text-sm font-medium">
              {mergeStatusTitle(mergeStatus, detail.state)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {mergeStatusDetail(mergeStatus, detail)}
            </p>
          </div>
        </div>
      </div>
      {opened && approval && (
        <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3">
          <ShieldCheck
            className={`h-5 w-5 ${approval.userHasApproved ? "text-emerald-500" : "text-muted-foreground"}`}
          />
          {approval.userHasApproved ? (
            <>
              <button
                className="secondary-button h-8 text-xs"
                disabled={busy !== null}
                onClick={() => setOperation("unapprove")}
              >
                Revoke approval
              </button>
              <span className="text-sm font-medium text-emerald-700 dark:text-emerald-300">
                Approved by you
              </span>
            </>
          ) : (
            <button
              className="secondary-button h-8 text-xs"
              disabled={busy !== null}
              onClick={() => setOperation("approve")}
            >
              Approve
            </button>
          )}
          <span className="text-xs text-muted-foreground">
            {approval.approvedBy.length}{" "}
            {approval.approvedBy.length === 1 ? "approval" : "approvals"}
            {approval.approvalsRequired > 0
              ? ` · ${approval.approvalsLeft} still required`
              : " · approval is optional"}
          </span>
          {approval.approvedBy.length > 0 && (
            <span
              className="ml-auto flex flex-wrap justify-end gap-1.5"
              aria-label="Approved by"
            >
              {approval.approvedBy.map((user) => (
                <GitLabUserChip
                  key={user.id || user.username}
                  connectionId={detail.connectionId}
                  user={{ ...user, state: "active", webUrl: null }}
                />
              ))}
            </span>
          )}
          {approval.rulesSupported && (
            <details className="w-full rounded-lg border bg-muted/20 px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium">
                Approval rules ({approval.rules?.length ?? 0})
              </summary>
              <div className="mt-2 flex justify-end">
                <button
                  className="secondary-button h-7 text-[11px]"
                  disabled={busy !== null}
                  onClick={(event) => {
                    event.preventDefault();
                    setApprovalRuleEditor("new");
                  }}
                >
                  <Plus className="h-3 w-3" />
                  Add rule
                </button>
              </div>
              {(approval.rules?.length ?? 0) > 0 ? (
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  {approval.rules?.map((rule, index) => (
                    <li
                      className="flex items-center gap-2 rounded-md border bg-card px-2 py-1.5"
                      key={String(rule.id ?? index)}
                    >
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {String(rule.name ?? `Rule ${index + 1}`)}
                        {rule.approvals_required != null
                          ? ` · ${String(rule.approvals_required)} required`
                          : ""}
                      </span>
                      {String(rule.rule_type ?? "regular") === "regular" && (
                        <button
                          className="text-primary hover:underline"
                          onClick={() => setApprovalRuleEditor(rule)}
                        >
                          Edit
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">
                  No merge-request approval rules override the project defaults.
                </p>
              )}
            </details>
          )}
        </div>
      )}
      {opened && (
        <div className="flex flex-wrap items-center gap-5 border-t bg-muted/15 px-4 py-3 text-xs">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={removeSourceBranch}
              onChange={(event) => setRemoveSourceBranch(event.target.checked)}
            />
            Delete source branch
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={squash}
              onChange={(event) => setSquash(event.target.checked)}
            />
            Squash commits
          </label>
          {discussionsBlocked && (
            <button
              className="ml-auto text-primary hover:underline"
              onClick={onOpenDiscussions}
            >
              Go to open discussions
            </button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t bg-muted/25 px-4 py-3">
        {opened && (
          <button
            className="secondary-button h-9 text-xs"
            disabled={busy !== null}
            onClick={() => setOperation(detail.draft ? "ready" : "draft")}
          >
            {detail.draft ? "Mark ready" : "Mark draft"}
          </button>
        )}
        {opened && (
          <button
            className="secondary-button h-9 text-xs"
            disabled={busy !== null}
            onClick={() =>
              setOperation(detail.discussionLocked ? "unlock" : "lock")
            }
          >
            {detail.discussionLocked ? "Unlock discussion" : "Lock discussion"}
          </button>
        )}
        {opened && (
          <button
            className="secondary-button h-9 text-xs"
            disabled={busy !== null}
            onClick={() => void onTodo(todoState?.pending ? "done" : "add")}
          >
            {todoState?.pending ? "Mark to-do done" : "Add to-do"}
          </button>
        )}
        {opened && (
          <button
            className="secondary-button h-9 text-xs"
            disabled={busy !== null}
            onClick={() => setOperation("rebase")}
          >
            <RotateCcw className="h-4 w-4" />
            Rebase
          </button>
        )}
        {opened && (
          <button
            className="primary-button h-9 text-xs"
            disabled={busy !== null || !canMerge}
            title={
              !canMerge
                ? "GitLab reports that this merge request is not ready to merge."
                : undefined
            }
            onClick={() => setOperation("merge")}
          >
            <GitMerge className="h-4 w-4" />
            Merge
          </button>
        )}
        {opened && !canMerge && !detail.autoMergeEnabled && (
          <button
            className="secondary-button h-9 text-xs"
            disabled={busy !== null || detail.draft}
            onClick={() => setOperation("auto_merge")}
          >
            <GitMerge className="h-4 w-4" />
            Set to auto-merge
          </button>
        )}
        {opened && mergeTrainSupported && !detail.autoMergeEnabled && (
          <button
            className="secondary-button h-9 text-xs"
            disabled={busy !== null || detail.draft}
            onClick={() => setOperation("merge_train")}
          >
            <GitBranch className="h-4 w-4" />
            Add to merge train
          </button>
        )}
        {opened && detail.autoMergeEnabled && (
          <>
            <span className="flex items-center gap-2 text-xs font-medium text-emerald-600">
              <CheckCircle2 className="h-4 w-4" />
              Auto-merge is active
            </span>
            <button
              className="secondary-button h-9 text-xs"
              disabled={busy !== null}
              onClick={() => setOperation("cancel_auto_merge")}
            >
              Cancel auto-merge
            </button>
          </>
        )}
        <span className="flex-1" />
        {opened && (
          <button
            className="secondary-button h-9 border-destructive/40 text-xs text-destructive hover:bg-destructive/10"
            disabled={busy !== null}
            onClick={() => setOperation("close")}
          >
            <XCircle className="h-4 w-4" />
            Close merge request
          </button>
        )}
        {detail.state === "closed" && (
          <button
            className="secondary-button h-9 text-xs"
            disabled={busy !== null}
            onClick={() => setOperation("reopen")}
          >
            <RotateCcw className="h-4 w-4" />
            Reopen merge request
          </button>
        )}
        {detail.state === "merged" && (
          <span className="flex items-center gap-2 text-xs font-medium text-emerald-600">
            <CheckCircle2 className="h-4 w-4" />
            Merged into {detail.targetBranch}
          </span>
        )}
      </div>
      {operation && (
        <OperationDialog
          detail={detail}
          operation={operation}
          initialSquash={squash}
          initialRemoveSourceBranch={removeSourceBranch}
          busy={busy === `operation:${operation}`}
          onCancel={() => setOperation(null)}
          onConfirm={async (options) => {
            await onOperate({ ...baseInput, operation, ...options });
            setOperation(null);
          }}
        />
      )}
      <div className="border-t px-4 py-3">
        <details>
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
            Administrative actions
          </summary>
          <div className="mt-3 flex items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-destructive">
                Permanently delete this merge request
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                GitLab permits this only for project Owners and administrators.
                This cannot be undone.
              </p>
            </div>
            <button
              className="secondary-button h-8 border-destructive/40 text-xs text-destructive hover:bg-destructive/10"
              disabled={busy !== null}
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        </details>
      </div>
      {deleteOpen && (
        <DeleteMergeRequestDialog
          detail={detail}
          busy={busy === "delete-merge-request"}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={async () => {
            try {
              await onDeleteMergeRequest();
              setDeleteOpen(false);
            } catch {
              // The parent panel displays the server error and leaves the
              // confirmation open so an authorized user can retry.
            }
          }}
        />
      )}
      {approvalRuleEditor && (
        <ApprovalRuleDialog
          detail={detail}
          rule={approvalRuleEditor === "new" ? null : approvalRuleEditor}
          onCancel={() => setApprovalRuleEditor(null)}
          onSave={async (input) => {
            const next = input.ruleId
              ? await gitlabClient.updateGitLabApprovalRule(input)
              : await gitlabClient.createGitLabApprovalRule(input);
            onApprovalChange(next);
            setApprovalRuleEditor(null);
          }}
          onDelete={async (ruleId) => {
            const next = await gitlabClient.deleteGitLabApprovalRule(
              detail.connectionId,
              detail.projectId,
              detail.iid,
              ruleId,
            );
            onApprovalChange(next);
            setApprovalRuleEditor(null);
          }}
        />
      )}
    </section>
  );
}

function DeleteMergeRequestDialog({
  detail,
  busy,
  onCancel,
  onConfirm,
}: {
  detail: GitLabMergeRequest;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const reference = `${detail.projectPath}!${detail.iid}`;
  const [confirmation, setConfirmation] = useState("");
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl border bg-background p-5 shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-merge-request-title"
      >
        <h3 id="delete-merge-request-title" className="text-base font-semibold">
          Delete merge request permanently?
        </h3>
        <p className="mt-2 text-sm text-muted-foreground">
          This removes the merge request and its discussions from GitLab. Type
          <strong className="mx-1 font-mono text-foreground">
            {reference}
          </strong>
          to confirm.
        </p>
        <input
          className="mt-4 w-full rounded-lg border bg-background px-3 py-2 font-mono text-sm"
          autoFocus
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          aria-label="Merge request deletion confirmation"
        />
        <div className="mt-5 flex justify-end gap-2">
          <button
            className="secondary-button"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            className="primary-button bg-destructive text-destructive-foreground hover:bg-destructive/90"
            disabled={busy || confirmation !== reference}
            onClick={() => void onConfirm()}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Delete permanently
          </button>
        </div>
      </div>
    </div>
  );
}

function ApprovalRuleDialog({
  detail,
  rule,
  onCancel,
  onSave,
  onDelete,
}: {
  detail: GitLabMergeRequest;
  rule: Record<string, unknown> | null;
  onCancel: () => void;
  onSave: (input: GitLabApprovalRuleInput) => Promise<void>;
  onDelete: (ruleId: string) => Promise<void>;
}) {
  const existingUsers = Array.isArray(rule?.users)
    ? (rule.users as Array<Record<string, unknown>>)
    : [];
  const existingGroups = Array.isArray(rule?.groups)
    ? (rule.groups as Array<Record<string, unknown>>)
    : [];
  const [name, setName] = useState(String(rule?.name ?? ""));
  const [approvalsRequired, setApprovalsRequired] = useState(
    Number(rule?.approvals_required ?? 1),
  );
  const [selectedUserIds, setSelectedUserIds] = useState(
    existingUsers.map((user) => String(user.id)),
  );
  const [users, setUsers] = useState<GitLabUser[]>([]);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<"load" | "save" | "delete" | null>("load");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    const timeout = window.setTimeout(
      () => {
        setBusy((current) =>
          current === "save" || current === "delete" ? current : "load",
        );
        void gitlabClient
          .listGitLabProjectUsers(detail.connectionId, detail.projectId, search)
          .then((next) => {
            if (!stopped) setUsers(next);
          })
          .catch((reason) => {
            if (!stopped) setError(formatError(reason));
          })
          .finally(() => {
            if (!stopped)
              setBusy((current) => (current === "load" ? null : current));
          });
      },
      search ? 200 : 0,
    );
    return () => {
      stopped = true;
      window.clearTimeout(timeout);
    };
  }, [detail.connectionId, detail.projectId, search]);
  const input = (): GitLabApprovalRuleInput => ({
    connectionId: detail.connectionId,
    projectId: detail.projectId,
    mergeRequestIid: detail.iid,
    ruleId: rule?.id == null ? undefined : String(rule.id),
    name: name.trim(),
    approvalsRequired,
    userIds: selectedUserIds,
    groupIds: existingGroups
      .map((group) => String(group.id ?? ""))
      .filter(Boolean),
    removeHiddenGroups: false,
  });
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && busy === null) onCancel();
      }}
    >
      <form
        className="w-full max-w-lg rounded-2xl border bg-background p-5 shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-rule-title"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy("save");
          setError(null);
          void onSave(input()).catch((reason) => {
            setError(formatError(reason));
            setBusy(null);
          });
        }}
      >
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 text-primary" />
          <div>
            <h3 id="approval-rule-title" className="text-base font-semibold">
              {rule ? "Edit approval rule" : "Add approval rule"}
            </h3>
            <p className="text-xs text-muted-foreground">
              This overrides approval requirements for {detail.projectPath}!
              {detail.iid}.
            </p>
          </div>
          <button
            className="ml-auto text-muted-foreground hover:text-foreground"
            type="button"
            aria-label="Close approval rule editor"
            disabled={busy !== null}
            onClick={onCancel}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {error && (
          <p className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 p-2 text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
          <label className="text-xs font-medium">
            Rule name
            <input
              className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm"
              value={name}
              maxLength={1024}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="text-xs font-medium">
            Required approvals
            <input
              className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm"
              type="number"
              min={0}
              max={100}
              value={approvalsRequired}
              onChange={(event) =>
                setApprovalsRequired(Number(event.target.value))
              }
            />
          </label>
        </div>
        <label className="mt-3 block text-xs font-medium">
          Eligible project members
          <input
            className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm"
            value={search}
            placeholder="Search by name or username"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <div className="scrollbar-thin mt-2 max-h-52 overflow-auto rounded-lg border">
          {busy === "load" && users.length === 0 ? (
            <p className="p-3 text-xs text-muted-foreground">
              Loading members…
            </p>
          ) : users.length > 0 ? (
            users.map((user) => (
              <label
                key={user.id}
                className="flex items-center gap-2 border-b px-3 py-2 last:border-b-0"
              >
                <input
                  type="checkbox"
                  checked={selectedUserIds.includes(user.id)}
                  onChange={(event) =>
                    setSelectedUserIds((current) =>
                      event.target.checked
                        ? [...new Set([...current, user.id])]
                        : current.filter((id) => id !== user.id),
                    )
                  }
                />
                <GitLabPersonAvatar
                  connectionId={detail.connectionId}
                  user={user}
                  small
                />
                <span className="min-w-0 text-xs">
                  <span className="block truncate font-medium">
                    {user.name}
                  </span>
                  <span className="block truncate text-muted-foreground">
                    @{user.username}
                  </span>
                </span>
              </label>
            ))
          ) : (
            <p className="p-3 text-xs text-muted-foreground">
              No matching project members.
            </p>
          )}
        </div>
        {existingGroups.length > 0 && (
          <p className="mt-2 text-[11px] text-muted-foreground">
            Existing group approvers are preserved. Hidden groups remain intact.
          </p>
        )}
        <div className="mt-5 flex items-center gap-2">
          {rule?.id != null && (
            <button
              className="secondary-button border-destructive/40 text-destructive"
              type="button"
              disabled={busy !== null}
              onClick={() => {
                if (!window.confirm(`Delete approval rule “${name}”?`)) return;
                setBusy("delete");
                setError(null);
                void onDelete(String(rule.id)).catch((reason) => {
                  setError(formatError(reason));
                  setBusy(null);
                });
              }}
            >
              {busy === "delete" && (
                <Loader2 className="h-4 w-4 animate-spin" />
              )}
              Delete rule
            </button>
          )}
          <span className="flex-1" />
          <button
            className="secondary-button"
            type="button"
            disabled={busy !== null}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            className="primary-button"
            type="submit"
            disabled={
              busy !== null ||
              !name.trim() ||
              !Number.isInteger(approvalsRequired) ||
              approvalsRequired < 0 ||
              approvalsRequired > 100
            }
          >
            {busy === "save" && <Loader2 className="h-4 w-4 animate-spin" />}
            Save rule
          </button>
        </div>
      </form>
    </div>
  );
}

function OperationDialog({
  detail,
  operation,
  initialSquash,
  initialRemoveSourceBranch,
  busy,
  onCancel,
  onConfirm,
}: {
  detail: GitLabMergeRequest;
  operation: GitLabMergeRequestOperation;
  initialSquash: boolean;
  initialRemoveSourceBranch: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (
    options: Pick<
      GitLabMergeRequestOperationInput,
      | "skipCi"
      | "squash"
      | "removeSourceBranch"
      | "mergeCommitMessage"
      | "squashCommitMessage"
      | "mergeAfter"
    >,
  ) => Promise<void>;
}) {
  const [skipCi, setSkipCi] = useState(false);
  const [squash, setSquash] = useState(initialSquash);
  const [removeSourceBranch, setRemoveSourceBranch] = useState(
    initialRemoveSourceBranch,
  );
  const [mergeCommitMessage, setMergeCommitMessage] = useState("");
  const [squashCommitMessage, setSquashCommitMessage] = useState("");
  const [mergeAfter, setMergeAfter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const copy = operationDialogCopy(operation, detail);
  const merges =
    operation === "merge" ||
    operation === "auto_merge" ||
    operation === "merge_train";
  useEffect(() => {
    if (!error) return;
    const timeout = window.setTimeout(
      () => setError(null),
      OPERATION_ERROR_TIMEOUT_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [error]);
  const confirm = async () => {
    setError(null);
    try {
      await onConfirm({
        skipCi,
        squash,
        removeSourceBranch,
        ...(mergeCommitMessage.trim()
          ? { mergeCommitMessage: mergeCommitMessage.trim() }
          : {}),
        ...(squashCommitMessage.trim()
          ? { squashCommitMessage: squashCommitMessage.trim() }
          : {}),
        ...(mergeAfter
          ? { mergeAfter: new Date(mergeAfter).toISOString() }
          : {}),
      });
    } catch (reason) {
      setError(formatError(reason));
    }
  };
  return (
    <div
      className="modal-backdrop z-[80]"
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
    >
      <div className="modal-card max-w-md">
        <div className="flex items-start gap-3">
          <span
            className={`mt-0.5 grid h-9 w-9 flex-shrink-0 place-items-center rounded-full ${merges ? "bg-primary/10 text-primary" : operation === "close" ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground"}`}
          >
            {merges ? (
              <GitMerge className="h-4 w-4" />
            ) : operation === "approve" || operation === "unapprove" ? (
              <ShieldCheck className="h-4 w-4" />
            ) : (
              <GitBranch className="h-4 w-4" />
            )}
          </span>
          <div>
            <h2 className="text-base font-semibold">{copy.title}</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              {copy.description}
            </p>
          </div>
        </div>
        {error && (
          <div
            className="mt-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
              {error}
            </span>
            <button
              className="flex-shrink-0 rounded p-0.5 hover:bg-destructive/10"
              aria-label={`Dismiss ${copy.title} error`}
              onClick={() => setError(null)}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {merges && (
          <div className="mt-4 space-y-3 rounded-lg border bg-muted/20 p-3">
            <label className="flex items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={squash}
                onChange={(event) => setSquash(event.target.checked)}
              />
              Squash commits
            </label>
            <label className="flex items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={removeSourceBranch}
                onChange={(event) =>
                  setRemoveSourceBranch(event.target.checked)
                }
              />
              Delete source branch after merge
            </label>
            <label className="block text-sm font-medium">
              Merge commit message
              <textarea
                className="field mt-1 min-h-16 resize-y text-xs"
                value={mergeCommitMessage}
                onChange={(event) => setMergeCommitMessage(event.target.value)}
                placeholder="Use the GitLab default"
              />
            </label>
            {squash && (
              <label className="block text-sm font-medium">
                Squash commit message
                <textarea
                  className="field mt-1 min-h-16 resize-y text-xs"
                  value={squashCommitMessage}
                  onChange={(event) =>
                    setSquashCommitMessage(event.target.value)
                  }
                  placeholder="Use the GitLab default"
                />
              </label>
            )}
            <label className="block text-sm font-medium">
              Merge after
              <input
                type="datetime-local"
                className="field mt-1 text-xs"
                value={mergeAfter}
                min={new Date().toISOString().slice(0, 16)}
                onChange={(event) => setMergeAfter(event.target.value)}
              />
              <span className="mt-1 block text-[11px] font-normal text-muted-foreground">
                Optional GitLab scheduled merge time; this is separate from
                auto-merge checks.
              </span>
            </label>
          </div>
        )}
        {operation === "rebase" && (
          <label className="mt-4 flex items-center gap-3 rounded-lg border bg-muted/20 p-3 text-sm">
            <input
              type="checkbox"
              checked={skipCi}
              onChange={(event) => setSkipCi(event.target.checked)}
            />
            Skip creating a CI pipeline
          </label>
        )}
        <p className="mt-4 rounded-lg bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground">
          {detail.sourceBranch} → {detail.targetBranch}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            className="secondary-button"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            className={
              operation === "close"
                ? "secondary-button border-destructive bg-destructive text-white hover:bg-destructive/90"
                : "primary-button"
            }
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {copy.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}

function Commits({
  detail,
  commits,
  contextCommits,
  busy,
  onContextUpdated,
  onCompare,
  onOpenGitLabUrl,
}: {
  detail: GitLabMergeRequest;
  commits: GitLabCommit[];
  contextCommits: GitLabCommit[] | null | undefined;
  busy: string | null;
  onContextUpdated: (commits: GitLabCommit[] | null) => void;
  onCompare: (commit: GitLabCommit, mode: "target" | "commit") => void;
  onOpenGitLabUrl: (connectionId: string, url: string) => Promise<void>;
}) {
  const [contextInput, setContextInput] = useState("");
  const [contextBusy, setContextBusy] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const groups = useMemo(() => groupCommitsByDate(commits), [commits]);
  const contextShas = contextInput
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  const contextInputValid =
    contextShas.length > 0 &&
    contextShas.every((value) => /^[0-9a-f]{40}$/i.test(value));
  const updateContext = async (values: string[], add: boolean) => {
    setContextBusy(true);
    setContextError(null);
    try {
      const next = await gitlabClient.updateGitLabContextCommits(
        detail.connectionId,
        detail.projectId,
        detail.iid,
        values,
        add,
      );
      onContextUpdated(next);
      if (add) setContextInput("");
    } catch (reason) {
      setContextError(formatError(reason));
    } finally {
      setContextBusy(false);
    }
  };
  if (!commits.length && busy === "detail")
    return <Loading label="Loading commits…" />;
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto px-6 py-5">
      <div className="mx-auto max-w-5xl space-y-6">
        <section className="rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-start gap-3">
            <div>
              <h3 className="text-sm font-semibold">
                Previously merged context
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Add full commit SHAs that reviewers need for context. GitLab
                stores these separately from this merge request's commits.
              </p>
            </div>
            {contextCommits != null && (
              <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                {contextCommits.length}
              </span>
            )}
          </div>
          {contextCommits === null ? (
            <div className="mt-3 flex items-center gap-3 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
              This GitLab does not expose context commits through its public
              API.
              <button
                className="secondary-button ml-auto h-8 text-xs"
                onClick={() =>
                  void onOpenGitLabUrl(
                    detail.connectionId,
                    `${detail.webUrl}/commits`,
                  )
                }
              >
                Open in GitLab
              </button>
            </div>
          ) : contextCommits === undefined ? (
            <div className="mt-3">
              <Loading label="Loading context commits…" />
            </div>
          ) : (
            <>
              <form
                className="mt-3 flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (contextInputValid) void updateContext(contextShas, true);
                }}
              >
                <label className="min-w-0 flex-1">
                  <span className="sr-only">Context commit SHAs</span>
                  <input
                    className="field h-9 font-mono text-xs"
                    value={contextInput}
                    onChange={(event) => setContextInput(event.target.value)}
                    placeholder="One or more full commit SHAs"
                  />
                </label>
                <button
                  className="secondary-button h-9 text-xs"
                  disabled={!contextInputValid || contextBusy}
                >
                  {contextBusy && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Add context
                </button>
              </form>
              {contextError && (
                <p className="mt-2 text-xs text-destructive">{contextError}</p>
              )}
              {contextCommits.length ? (
                <div className="mt-3 divide-y rounded-lg border">
                  {contextCommits.map((commit) => (
                    <div
                      key={commit.id}
                      className="flex items-center gap-3 px-3 py-2"
                    >
                      <span className="font-mono text-xs">
                        {commit.shortId}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm">
                        {commit.title}
                      </span>
                      <button
                        className="secondary-button h-7 px-2 text-[11px]"
                        disabled={contextBusy}
                        onClick={() => void updateContext([commit.id], false)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-3 text-xs text-muted-foreground">
                  No additional context commits.
                </p>
              )}
            </>
          )}
        </section>
        {groups.map((group) => (
          <section key={group.label}>
            <h3 className="mb-2 border-b pb-2 text-sm font-semibold">
              {group.label}
            </h3>
            <div>
              {group.commits.map((commit) => (
                <article
                  key={commit.id}
                  className="flex items-center gap-3 border-b px-2 py-3 last:border-b-0"
                >
                  <span className="grid h-9 w-9 flex-shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                    {initials(commit.authorName)}
                  </span>
                  <button
                    className="min-w-0 flex-1 text-left"
                    onClick={() => onCompare(commit, "commit")}
                  >
                    <p className="truncate text-sm font-semibold hover:text-primary hover:underline">
                      {commit.title}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {commit.authorName} authored{" "}
                      {relativeDate(commit.authoredDate)}
                    </p>
                  </button>
                  <button
                    className="secondary-button h-8 font-mono text-xs"
                    title="Show this commit only"
                    onClick={() => onCompare(commit, "commit")}
                  >
                    {commit.shortId}
                  </button>
                  <button
                    className="icon-button h-8 w-8"
                    aria-label={`Copy commit ${commit.shortId}`}
                    onClick={() =>
                      void navigator.clipboard.writeText(commit.id)
                    }
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    className="secondary-button h-8 text-xs"
                    title={`Compare ${commit.shortId} with target`}
                    onClick={() => onCompare(commit, "target")}
                  >
                    <GitBranch className="h-3.5 w-3.5" />
                    Target
                  </button>
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function Pipelines({
  detail,
  pipelines,
  jobs,
  reports,
  busy,
  onCreatePipeline,
  onDownloadArtifact,
  onLoadJobs,
  onPipelineAction,
  onJobAction,
  onOpenGitLabUrl,
}: {
  detail: GitLabMergeRequest;
  pipelines: GitLabPipeline[];
  jobs: Record<string, GitLabJob[]>;
  reports: Record<string, GitLabPipelineReport>;
  busy: string | null;
  onCreatePipeline: (
    ref: string,
    variables?: Array<{ key: string; value: string }>,
    inputs?: Record<string, unknown>,
  ) => Promise<void>;
  onDownloadArtifact: (job: GitLabJob) => Promise<void>;
  onLoadJobs: (pipeline: GitLabPipeline) => Promise<void>;
  onPipelineAction: (
    pipeline: GitLabPipeline,
    action: "retry" | "cancel",
  ) => Promise<void>;
  onJobAction: (
    job: GitLabJob,
    action: "retry" | "cancel" | "play",
  ) => Promise<void>;
  onOpenGitLabUrl: (connectionId: string, url: string) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  if (!pipelines.length && busy !== null)
    return <Loading label="Loading pipelines…" />;
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto px-6 py-5">
      <div className="mx-auto mb-3 flex max-w-5xl justify-end">
        <button
          className="primary-button"
          onClick={() => setCreateOpen(true)}
          disabled={busy !== null}
        >
          <Plus className="h-4 w-4" /> Run pipeline
        </button>
      </div>
      <div className="mx-auto max-w-5xl overflow-hidden rounded-xl border bg-card">
        <div className="grid grid-cols-[minmax(0,1fr)_8rem_9rem_14rem] border-b bg-muted/30 px-4 py-2 text-xs font-semibold text-muted-foreground">
          <span>Pipeline</span>
          <span>Status</span>
          <span>Updated</span>
          <span className="text-right">Actions</span>
        </div>
        {pipelines.length ? (
          pipelines.map((pipeline) => (
            <div key={pipeline.id} className="border-b last:border-b-0">
              <div className="grid grid-cols-[minmax(0,1fr)_8rem_9rem_14rem] items-center gap-2 px-4 py-3">
                <button
                  className="min-w-0 text-left"
                  onClick={async () => {
                    const next = expanded === pipeline.id ? null : pipeline.id;
                    setExpanded(next);
                    if (next && !jobs[pipeline.id]) await onLoadJobs(pipeline);
                  }}
                >
                  <span className="block truncate text-sm font-semibold">
                    Pipeline #{pipeline.iid ?? pipeline.id}
                  </span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {pipeline.ref} · {pipeline.sha.slice(0, 8)}
                  </span>
                </button>
                <PipelineStatusBadge status={pipeline.status} />
                <span className="text-xs text-muted-foreground">
                  {formatDate(pipeline.updatedAt ?? pipeline.createdAt ?? "")}
                </span>
                <div className="flex justify-end gap-1">
                  {pipelineCanCancel(pipeline.status) && (
                    <button
                      className="secondary-button h-8 px-2 text-xs"
                      disabled={busy !== null}
                      onClick={() => void onPipelineAction(pipeline, "cancel")}
                    >
                      Cancel
                    </button>
                  )}
                  {pipelineCanRetry(pipeline.status) && (
                    <button
                      className="secondary-button h-8 px-2 text-xs"
                      disabled={busy !== null}
                      onClick={() => void onPipelineAction(pipeline, "retry")}
                    >
                      Retry
                    </button>
                  )}
                  <button
                    className="secondary-button h-8 px-2 text-xs"
                    onClick={() =>
                      void onOpenGitLabUrl(detail.connectionId, pipeline.webUrl)
                    }
                  >
                    Open
                  </button>
                </div>
              </div>
              {expanded === pipeline.id && (
                <div className="border-t bg-muted/10 px-4 py-3">
                  {reports[pipeline.id] && (
                    <PipelineReportSummary report={reports[pipeline.id]} />
                  )}
                  {jobs[pipeline.id] && (
                    <PipelineArtifactReportSummary
                      jobs={jobs[pipeline.id]}
                      onOpen={() =>
                        void onOpenGitLabUrl(
                          detail.connectionId,
                          pipeline.webUrl,
                        )
                      }
                    />
                  )}
                  {jobs[pipeline.id] ? (
                    <div className="mt-3 space-y-1">
                      {groupPipelineJobsByStage(jobs[pipeline.id]).map(
                        ([stage, stageJobs]) => (
                          <section
                            key={stage}
                            className="overflow-hidden rounded-lg border bg-card"
                            aria-label={`${stage} stage`}
                          >
                            <header className="flex items-center justify-between border-b bg-muted/30 px-3 py-2">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold uppercase tracking-wide">
                                  {stage}
                                </span>
                                <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-[10px] font-semibold text-muted-foreground">
                                  {stageJobs.length}
                                </span>
                              </div>
                              <PipelineStatusBadge
                                status={pipelineStageStatus(stageJobs)}
                              />
                            </header>
                            <div className="divide-y">
                              {stageJobs.map((job) => (
                                <div
                                  key={job.id}
                                  className="grid w-full grid-cols-[minmax(0,1fr)_8rem_7rem_auto] items-center gap-3 px-3 py-2 text-left hover:bg-accent"
                                >
                                  <span className="min-w-0">
                                    <span className="block truncate text-sm font-medium">
                                      {job.name}
                                    </span>
                                    <span className="block text-xs text-muted-foreground">
                                      {job.artifacts?.length
                                        ? `${job.artifacts.length} artifact${job.artifacts.length === 1 ? "" : "s"}`
                                        : "No artifacts"}
                                    </span>
                                  </span>
                                  <PipelineStatusBadge status={job.status} />
                                  <span className="text-right text-xs text-muted-foreground">
                                    {job.duration != null
                                      ? `${Math.round(job.duration)}s`
                                      : "Open logs"}
                                  </span>
                                  <div className="flex gap-1">
                                    {job.status === "manual" && (
                                      <button
                                        className="secondary-button h-7 px-2 text-[11px]"
                                        disabled={busy !== null}
                                        onClick={() =>
                                          void onJobAction(job, "play")
                                        }
                                      >
                                        Play
                                      </button>
                                    )}
                                    {pipelineCanCancel(job.status) && (
                                      <button
                                        className="secondary-button h-7 px-2 text-[11px]"
                                        disabled={busy !== null}
                                        onClick={() =>
                                          void onJobAction(job, "cancel")
                                        }
                                      >
                                        Cancel
                                      </button>
                                    )}
                                    {pipelineCanRetry(job.status) && (
                                      <button
                                        className="secondary-button h-7 px-2 text-[11px]"
                                        disabled={busy !== null}
                                        onClick={() =>
                                          void onJobAction(job, "retry")
                                        }
                                      >
                                        Retry
                                      </button>
                                    )}
                                    {Boolean(job.artifacts?.length) && (
                                      <button
                                        className="secondary-button h-7 px-2 text-[11px]"
                                        disabled={busy !== null}
                                        onClick={() =>
                                          void onDownloadArtifact(job)
                                        }
                                      >
                                        Download
                                      </button>
                                    )}
                                    <button
                                      className="secondary-button h-7 px-2 text-[11px]"
                                      onClick={() =>
                                        void onOpenGitLabUrl(
                                          detail.connectionId,
                                          job.webUrl,
                                        )
                                      }
                                    >
                                      Logs
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </section>
                        ),
                      )}
                    </div>
                  ) : (
                    <Loading label="Loading jobs…" />
                  )}
                </div>
              )}
            </div>
          ))
        ) : (
          <p className="p-8 text-center text-sm text-muted-foreground">
            No pipelines are attached to this merge request.
          </p>
        )}
      </div>
      {createOpen && (
        <PipelineCreateDialog
          defaultRef={detail.sourceBranch}
          busy={busy === "pipeline:create"}
          onClose={() => setCreateOpen(false)}
          onCreate={async (ref, variables, inputs) => {
            await onCreatePipeline(ref, variables, inputs);
            setCreateOpen(false);
          }}
        />
      )}
    </div>
  );
}

function groupPipelineJobsByStage(
  jobs: GitLabJob[],
): Array<[string, GitLabJob[]]> {
  const stages = new Map<string, GitLabJob[]>();
  for (const job of jobs) {
    const stage = job.stage.trim() || "Other";
    const current = stages.get(stage) ?? [];
    current.push(job);
    stages.set(stage, current);
  }
  return [...stages.entries()];
}

function pipelineStageStatus(jobs: GitLabJob[]): string {
  const statuses = new Set(jobs.map((job) => job.status.toLowerCase()));
  const precedence = [
    "failed",
    "running",
    "pending",
    "preparing",
    "waiting_for_resource",
    "manual",
    "scheduled",
    "canceled",
    "skipped",
    "success",
  ];
  return precedence.find((status) => statuses.has(status)) ?? "created";
}

const GITLAB_REPORT_LABELS: Record<string, string> = {
  accessibility: "Accessibility",
  browser_performance: "Browser performance",
  codequality: "Code quality",
  container_scanning: "Container scanning",
  coverage_fuzzing: "Coverage fuzzing",
  dast: "DAST",
  dependency_scanning: "Dependency scanning",
  junit: "Unit tests",
  license_scanning: "License compliance",
  load_performance: "Load performance",
  metrics: "Metrics",
  requirements: "Requirements",
  sast: "SAST",
  secret_detection: "Secret detection",
  terraform: "Terraform",
};

function PipelineArtifactReportSummary({
  jobs,
  onOpen,
}: {
  jobs: GitLabJob[];
  onOpen: () => void;
}) {
  const reports = new Map<
    string,
    { label: string; jobs: Set<string>; statuses: Set<string> }
  >();
  for (const job of jobs) {
    for (const artifact of job.artifacts ?? []) {
      const type = String(artifact.file_type ?? artifact.fileType ?? "");
      const label = GITLAB_REPORT_LABELS[type];
      if (!label) continue;
      const current = reports.get(type) ?? {
        label,
        jobs: new Set<string>(),
        statuses: new Set<string>(),
      };
      current.jobs.add(job.name);
      current.statuses.add(job.status);
      reports.set(type, current);
    }
  }
  if (reports.size === 0) return null;
  return (
    <section
      className="mt-3 rounded-lg border bg-card p-3"
      aria-label="Pipeline report artifacts"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-xs font-semibold">GitLab reports</h4>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Report artifacts attached to this exact pipeline SHA.
          </p>
        </div>
        <button className="secondary-button h-7 text-[11px]" onClick={onOpen}>
          Open findings in GitLab
          <ExternalLink className="h-3 w-3" />
        </button>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {[...reports.entries()].map(([type, report]) => {
          const status = report.statuses.has("failed")
            ? "failed"
            : report.statuses.has("running")
              ? "running"
              : report.statuses.has("success")
                ? "success"
                : ([...report.statuses][0] ?? "created");
          return (
            <div
              key={type}
              className="flex items-center justify-between gap-2 rounded-md border bg-muted/15 px-3 py-2"
            >
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium">
                  {report.label}
                </span>
                <span className="block text-[10px] text-muted-foreground">
                  {report.jobs.size} {report.jobs.size === 1 ? "job" : "jobs"}
                </span>
              </span>
              <PipelineStatusBadge status={status} />
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-[10px] text-muted-foreground">
        GitLab does not expose the MR comparison findings through a stable
        public REST endpoint; MiaoGit shows authoritative report availability
        and hands detailed findings to GitLab.
      </p>
    </section>
  );
}

function PipelineReportSummary({ report }: { report: GitLabPipelineReport }) {
  const total = report.testReportSummary?.total;
  const count = Number(total?.count ?? 0);
  return (
    <section
      className="grid gap-2 rounded-lg border bg-card p-3 sm:grid-cols-2 lg:grid-cols-4"
      aria-label={`Pipeline ${report.pipeline.iid ?? report.pipeline.id} report`}
    >
      <div>
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Coverage
        </p>
        <p className="mt-1 text-sm font-semibold">
          {report.pipeline.coverage != null
            ? `${report.pipeline.coverage}%`
            : "Not reported"}
        </p>
      </div>
      <div>
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Tests
        </p>
        <p className="mt-1 text-sm font-semibold">
          {report.testReportSupported ? count : "Unavailable"}
        </p>
      </div>
      <div>
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Passed
        </p>
        <p className="mt-1 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
          {report.testReportSupported ? Number(total?.success ?? 0) : "—"}
        </p>
      </div>
      <div>
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Failed / errors
        </p>
        <p className="mt-1 text-sm font-semibold text-red-700 dark:text-red-300">
          {report.testReportSupported
            ? Number(total?.failed ?? 0) + Number(total?.error ?? 0)
            : "—"}
        </p>
      </div>
      {report.testReportSupported && count === 0 && (
        <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-4">
          GitLab supports unit-test reports, but this pipeline has no parsed
          tests.
        </p>
      )}
    </section>
  );
}

function PipelineCreateDialog({
  defaultRef,
  busy,
  onClose,
  onCreate,
}: {
  defaultRef: string;
  busy: boolean;
  onClose: () => void;
  onCreate: (
    ref: string,
    variables?: Array<{ key: string; value: string }>,
    inputs?: Record<string, unknown>,
  ) => Promise<void>;
}) {
  const [ref, setRef] = useState(defaultRef);
  const [variablesText, setVariablesText] = useState("");
  const [inputsText, setInputsText] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-6 backdrop-blur-sm"
      onMouseDown={(event) =>
        event.target === event.currentTarget && !busy && onClose()
      }
    >
      <form
        className="w-full max-w-xl rounded-2xl border bg-background p-5 shadow-2xl"
        aria-label="Run pipeline"
        onSubmit={(event) => {
          event.preventDefault();
          setLocalError(null);
          try {
            const variables = variablesText
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean)
              .map((line) => {
                const separator = line.indexOf("=");
                if (separator <= 0)
                  throw new Error(`Invalid variable: ${line}`);
                return {
                  key: line.slice(0, separator).trim(),
                  value: line.slice(separator + 1),
                };
              });
            const inputs = inputsText.trim()
              ? (JSON.parse(inputsText) as Record<string, unknown>)
              : undefined;
            void onCreate(
              ref.trim(),
              variables.length ? variables : undefined,
              inputs,
            ).catch((reason) => setLocalError(formatError(reason)));
          } catch (reason) {
            setLocalError(formatError(reason));
          }
        }}
      >
        <div className="flex items-start gap-3">
          <div>
            <h2 className="font-semibold">Run pipeline</h2>
            <p className="text-sm text-muted-foreground">
              Create a pipeline on any branch or tag visible to this project.
            </p>
          </div>
          <button className="ml-auto" type="button" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <label className="mt-4 block space-y-1 text-xs font-medium">
          Branch or tag
          <input
            className="field font-mono"
            value={ref}
            onChange={(event) => setRef(event.target.value)}
            autoFocus
          />
        </label>
        <label className="mt-3 block space-y-1 text-xs font-medium">
          Variables{" "}
          <span className="font-normal text-muted-foreground">
            one KEY=VALUE per line
          </span>
          <textarea
            className="field min-h-24 font-mono"
            value={variablesText}
            onChange={(event) => setVariablesText(event.target.value)}
          />
        </label>
        <label className="mt-3 block space-y-1 text-xs font-medium">
          Pipeline inputs{" "}
          <span className="font-normal text-muted-foreground">JSON object</span>
          <textarea
            className="field min-h-20 font-mono"
            value={inputsText}
            onChange={(event) => setInputsText(event.target.value)}
            placeholder='{"environment":"staging"}'
          />
        </label>
        {localError && (
          <p className="mt-3 text-sm text-destructive">{localError}</p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            className="secondary-button"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button className="primary-button" disabled={!ref.trim() || busy}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}Run pipeline
          </button>
        </div>
      </form>
    </div>
  );
}

function PipelineStatusBadge({ status }: { status: string }) {
  const colors = ["success", "passed"].includes(status)
    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700"
    : ["failed", "canceled"].includes(status)
      ? "border-red-500/30 bg-red-500/10 text-red-700"
      : ["running", "pending", "created", "preparing"].includes(status)
        ? "border-amber-500/30 bg-amber-500/10 text-amber-700"
        : "border-border bg-muted text-muted-foreground";
  return (
    <span
      className={`w-fit rounded-full border px-2 py-0.5 text-xs font-medium ${colors}`}
    >
      {humanStatus(status)}
    </span>
  );
}

function pipelineCanCancel(status: string) {
  return [
    "created",
    "waiting_for_resource",
    "preparing",
    "pending",
    "running",
  ].includes(status);
}

function pipelineNeedsRefresh(status: string) {
  return [
    "created",
    "waiting_for_resource",
    "preparing",
    "pending",
    "running",
    "canceling",
    "scheduled",
  ].includes(status);
}

function reconcilePipelineItem(
  previous: GitLabPipeline | undefined,
  incoming: GitLabPipeline,
) {
  const merged = { ...previous, ...incoming };
  if (previous?.status === "canceling" && pipelineCanCancel(incoming.status)) {
    return { ...merged, status: "canceling" };
  }
  return merged;
}

function reconcilePipelineSnapshot(
  current: GitLabPipeline[],
  incoming: GitLabPipeline[],
) {
  const currentById = new Map(
    current.map((pipeline) => [pipeline.id, pipeline]),
  );
  return incoming.map((pipeline) =>
    reconcilePipelineItem(currentById.get(pipeline.id), pipeline),
  );
}

function reconcilePipelineAction(
  current: GitLabPipeline[],
  incoming: GitLabPipeline,
  action: "retry" | "cancel",
) {
  const next =
    action === "cancel" && pipelineNeedsRefresh(incoming.status)
      ? { ...incoming, status: "canceling" }
      : incoming;
  const existing = current.find((pipeline) => pipeline.id === next.id);
  if (!existing) return [next, ...current];
  return current.map((pipeline) =>
    pipeline.id === next.id ? reconcilePipelineItem(pipeline, next) : pipeline,
  );
}

function pipelineCanRetry(status: string) {
  return ["failed", "canceled", "success", "skipped"].includes(status);
}

function Changes({
  onExit,
  continuous = false,
  refreshEnabled,
  refreshing,
  refreshError,
  onRefresh,
  detail,
  commits,
  versions,
  selection,
  diff,
  discussions,
  selectedFile,
  patch,
  busy,
  expandRequestId,
  canExpandContext,
  onExpandContext,
  onSelectionChange,
  onSelect,
  onPublished,
}: {
  onExit?: () => void;
  continuous?: boolean;
  refreshEnabled: boolean;
  refreshing: boolean;
  refreshError: string | null;
  onRefresh: () => void;
  detail: GitLabMergeRequest;
  commits: GitLabCommit[];
  versions: GitLabDiffVersionSummary[];
  selection: GitLabDiffSelection;
  diff: GitLabDiff | null;
  discussions: GitLabDiscussion[];
  selectedFile: GitLabDiffFile | null;
  patch: string;
  busy: string | null;
  expandRequestId: string | null;
  canExpandContext: boolean;
  onExpandContext: () => void;
  onSelectionChange: (selection: GitLabDiffSelection) => void;
  onSelect: (file: GitLabDiffFile) => void;
  onPublished: (discussion: GitLabDiscussion) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const continuousRoot = useRef<HTMLDivElement>(null);
  const continuousFiles = useRef(new Map<string, HTMLElement>());
  const pendingFileJump = useRef<string | null>(null);
  const continuousScrollFrame = useRef<number | null>(null);
  const [activeContinuousPath, setActiveContinuousPath] = useState<
    string | null
  >(null);
  const findInput = useRef<HTMLInputElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findPatches, setFindPatches] = useState<Record<string, string>>({});
  const [findIndexKey, setFindIndexKey] = useState("");
  const [findIndexing, setFindIndexing] = useState(false);
  const [findIndexError, setFindIndexError] = useState<string | null>(null);
  const [findAnchor, setFindAnchor] = useState<GitLabDiffFindAnchor | null>(null);
  const [findNavigation, setFindNavigation] = useState<{
    key: string;
    matchId: string;
  } | null>(null);
  const [findRequest, setFindRequest] = useState(0);
  useEffect(() => {
    if (!findOpen) return;
    findInput.current?.focus();
    findInput.current?.select();
  }, [findOpen, findRequest]);
  const selectChangedFile = useCallback(
    (file: GitLabDiffFile) => {
      if (continuous) {
        pendingFileJump.current = diffFileKey(file);
        setActiveContinuousPath(file.newPath);
        continuousFiles.current
          .get(diffFileKey(file))
          ?.scrollIntoView({ block: "start" });
      } else onSelect(file);
    },
    [continuous, onSelect],
  );
  const [fileBrowserVisible, setFileBrowserVisible] = useState(true);
  const [fileBrowserWidth, setFileBrowserWidth] = useState(
    readDiffFileBrowserWidth,
  );
  const [resizingFileBrowser, setResizingFileBrowser] = useState(false);
  const splitPaneRef = useRef<HTMLDivElement>(null);
  const openFind = useCallback(() => {
    if (document.activeElement !== findInput.current) {
      const context = readDiffFindContext(splitPaneRef.current);
      setFindAnchor(context.anchor ?? (selectedFile ? {
        fileKey: diffFileKey(selectedFile),
        side: "new",
        line: 0,
        start: 0,
      } : null));
      if (context.query) setFindQuery(context.query);
      setFindNavigation(null);
    }
    setFindOpen(true);
    setFindRequest((current) => current + 1);
  }, [selectedFile]);
  const activeResizePointer = useRef<number | null>(null);
  const fileBrowserWidthRef = useRef(fileBrowserWidth);
  const [preferredViewMode, setPreferredViewMode] = useState<
    "side-by-side" | "unified"
  >(readDiffViewMode);
  const [narrowViewport, setNarrowViewport] = useState(false);
  const viewMode = narrowViewport ? "unified" : preferredViewMode;
  const [query, setQuery] = useState("");
  const [fileTreeMode, setFileTreeMode] = useState<"tree" | "list">(() =>
    localStorage.getItem("miaogit.gitlab.diff-file-mode") === "list"
      ? "list"
      : "tree",
  );
  const [fileFilter, setFileFilter] = useState<
    | "all"
    | "added"
    | "modified"
    | "deleted"
    | "renamed"
    | "binary"
    | "viewed"
    | "unviewed"
  >("all");
  const [fileContentCollapsed, setFileContentCollapsed] = useState(false);
  const [renderedMarkdown, setRenderedMarkdown] = useState(false);
  const [commentPosition, setCommentPosition] =
    useState<SplitDiffLineSelection | null>(null);
  const [viewedPaths, setViewedPaths] = useState<Set<string>>(new Set());
  const [viewedBusy, setViewedBusy] = useState(false);
  const [binaryBlobs, setBinaryBlobs] = useState<{
    old?: GitLabDiffBlob;
    new?: GitLabDiffBlob;
  }>({});
  const [binaryError, setBinaryError] = useState<string | null>(null);
  const viewedVersionId = diff
    ? (diff.selection.versionId ?? diff.refs.headSha)
    : "";
  const stats = useMemo(() => patchStats(patch), [patch]);
  const inlineThreads = useMemo<SplitDiffInlineThread[]>(
    () =>
      selectedFile
        ? positionedDiscussionGroups(
            discussions,
            selectedFile,
            diff?.selection.mode === "commit" ? diff.refs : undefined,
          ).map((group) => ({
            key: `discussion:${group.side}:${group.line}`,
            line: group.line,
            side: group.side,
            content: (
              <DiffDiscussionThread
                side={group.side}
                line={group.line}
                discussions={group.discussions}
              />
            ),
          }))
        : [],
    [discussions, selectedFile, diff],
  );
  useEffect(
    () => setCommentPosition(null),
    [selectedFile?.newPath, diff?.refs.baseSha, diff?.refs.headSha],
  );
  useEffect(() => setFileContentCollapsed(false), [selectedFile?.newPath]);
  useEffect(() => {
    if (expandRequestId) setExpanded(true);
  }, [expandRequestId, continuous]);
  useEffect(
    () => localStorage.setItem("miaogit.gitlab.diff-file-mode", fileTreeMode),
    [fileTreeMode],
  );
  useEffect(() => {
    let active = true;
    setBinaryBlobs({});
    setBinaryError(null);
    if (!selectedFile?.binary)
      return () => {
        active = false;
      };
    const requests: Array<Promise<GitLabDiffBlob>> = [];
    if (selectedFile.changeKind !== "added")
      requests.push(
        gitlabClient.getGitLabDiffFileBlob(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          selectedFile.oldPath,
          "old",
          selection,
          diff?.refs,
        ),
      );
    if (selectedFile.changeKind !== "deleted")
      requests.push(
        gitlabClient.getGitLabDiffFileBlob(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          selectedFile.newPath,
          "new",
          selection,
          diff?.refs,
        ),
      );
    void Promise.allSettled(requests).then((results) => {
      if (!active) return;
      const next: { old?: GitLabDiffBlob; new?: GitLabDiffBlob } = {};
      const errors: string[] = [];
      for (const result of results) {
        if (result.status === "fulfilled")
          next[result.value.side] = result.value;
        else errors.push(formatError(result.reason));
      }
      setBinaryBlobs(next);
      if (!next.old && !next.new)
        setBinaryError(
          errors[0] ?? "This binary format has no safe local preview.",
        );
    });
    return () => {
      active = false;
    };
  }, [
    detail.connectionId,
    detail.iid,
    detail.projectId,
    selectedFile,
    selection,
    diff?.refs,
  ]);
  useEffect(() => {
    let active = true;
    if (!diff || !viewedVersionId) {
      setViewedPaths(new Set());
      return () => {
        active = false;
      };
    }
    void gitlabClient
      .listGitLabViewedFiles(
        detail.connectionId,
        detail.projectId,
        detail.iid,
        viewedVersionId,
      )
      .then((paths) => {
        if (active) setViewedPaths(new Set(paths));
      })
      .catch(() => {
        if (active) setViewedPaths(new Set());
      });
    return () => {
      active = false;
    };
  }, [
    detail.connectionId,
    detail.iid,
    detail.projectId,
    diff,
    viewedVersionId,
  ]);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 899px)");
    const update = () => setNarrowViewport(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const clampFileBrowserWidth = useCallback((width: number) => {
    const layoutWidth =
      splitPaneRef.current?.getBoundingClientRect().width ?? 0;
    const responsiveMaximum =
      layoutWidth > 0
        ? Math.max(
            MIN_DIFF_FILE_BROWSER_WIDTH,
            layoutWidth - MIN_DIFF_CONTENT_WIDTH,
          )
        : MAX_DIFF_FILE_BROWSER_WIDTH;
    return Math.round(
      Math.min(
        Math.max(width, MIN_DIFF_FILE_BROWSER_WIDTH),
        Math.min(MAX_DIFF_FILE_BROWSER_WIDTH, responsiveMaximum),
      ),
    );
  }, []);
  const updateFileBrowserWidth = useCallback(
    (width: number) => {
      const next = clampFileBrowserWidth(width);
      fileBrowserWidthRef.current = next;
      setFileBrowserWidth(next);
      return next;
    },
    [clampFileBrowserWidth],
  );
  const updateFileBrowserWidthFromPointer = useCallback(
    (clientX: number) => {
      if (!Number.isFinite(clientX)) return fileBrowserWidthRef.current;
      const bounds = splitPaneRef.current?.getBoundingClientRect();
      return updateFileBrowserWidth(clientX - (bounds?.left ?? 0));
    },
    [updateFileBrowserWidth],
  );
  const persistFileBrowserWidth = useCallback((width: number) => {
    localStorage.setItem(GITLAB_DIFF_FILE_BROWSER_WIDTH_KEY, String(width));
  }, []);
  useEffect(() => {
    if (!fileBrowserVisible) return;
    const layout = splitPaneRef.current;
    if (!layout) return;
    const observer = new ResizeObserver(() => {
      updateFileBrowserWidth(fileBrowserWidthRef.current);
    });
    observer.observe(layout);
    return () => observer.disconnect();
  }, [fileBrowserVisible, updateFileBrowserWidth]);
  useEffect(() => {
    if (!resizingFileBrowser) return;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
    };
  }, [resizingFileBrowser]);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (
        diff &&
        refreshEnabled &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "r"
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !refreshing && busy !== "diff") onRefresh();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        event.stopPropagation();
        openFind();
        return;
      }
      if (event.key !== "Escape") return;
      if (findOpen) {
        event.preventDefault();
        event.stopPropagation();
        setFindOpen(false);
      } else if (expanded) {
        if (onExit) onExit();
        else setExpanded(false);
      }
    };
    window.addEventListener("keydown", keyboard, true);
    return () => window.removeEventListener("keydown", keyboard, true);
  }, [
    expanded,
    findOpen,
    onExit,
    openFind,
    diff,
    refreshEnabled,
    refreshing,
    busy,
    onRefresh,
  ]);
  const filteredFiles = useMemo(
    () =>
      orderedDiffFiles(diff?.files ?? [], fileTreeMode).filter((file) => {
        if (fileFilter === "all") return true;
        if (fileFilter === "binary") return file.binary;
        if (fileFilter === "viewed") return viewedPaths.has(file.newPath);
        if (fileFilter === "unviewed") return !viewedPaths.has(file.newPath);
        return file.changeKind === fileFilter;
      }),
    [diff?.files, fileFilter, viewedPaths, fileTreeMode],
  );
  const findDiffKey = useMemo(
    () => (diff ? JSON.stringify([diff.refs, diff.selection]) : ""),
    [diff],
  );
  useEffect(() => {
    if (!findOpen || !diff || !findDiffKey || findIndexKey === findDiffKey)
      return;
    let stopped = false;
    let nextIndex = 0;
    let failures = 0;
    const patches: Record<string, string> = {};
    const files = diff.files.filter((file) => !file.binary && !file.tooLarge);
    setFindIndexing(true);
    setFindIndexError(null);
    const worker = async () => {
      while (!stopped) {
        const index = nextIndex++;
        if (index >= files.length) return;
        const file = files[index];
        const key = diffFindFileKey(file.oldPath, file.newPath);
        try {
          patches[key] =
            file.patch ??
            (await gitlabClient.getGitLabDiffFilePatch(
              detail.connectionId,
              detail.projectId,
              detail.iid,
              file.oldPath,
              file.newPath,
              DEFAULT_DIFF_CONTEXT_LINES,
              diff.selection,
              diff.refs,
            ));
        } catch {
          failures += 1;
        }
      }
    };
    void Promise.all(
      Array.from({ length: Math.min(6, Math.max(1, files.length)) }, worker),
    ).then(() => {
      if (stopped) return;
      setFindPatches(patches);
      setFindIndexKey(findDiffKey);
      setFindIndexing(false);
      setFindIndexError(
        failures
          ? `${failures} changed ${failures === 1 ? "file was" : "files were"} unavailable.`
          : null,
      );
    });
    return () => {
      stopped = true;
    };
  }, [
    detail.connectionId,
    detail.iid,
    detail.projectId,
    diff,
    findDiffKey,
    findIndexKey,
    findOpen,
  ]);
  const findMatches = useMemo(
    () =>
      findIndexKey === findDiffKey
        ? diffFindMatches(filteredFiles, findPatches, findQuery, viewMode)
        : [],
    [
      filteredFiles,
      findDiffKey,
      findIndexKey,
      findPatches,
      findQuery,
      viewMode,
    ],
  );
  const findNavigationKey = JSON.stringify([findDiffKey, findQuery, viewMode]);
  const findPosition = useMemo(() => {
    const navigated = findNavigation?.key === findNavigationKey
      ? findMatches.findIndex((match) => match.id === findNavigation.matchId)
      : -1;
    return navigated >= 0 ? navigated : diffFindStartPosition(
      filteredFiles, findPatches, findMatches, findAnchor,
    );
  }, [filteredFiles, findAnchor, findMatches, findNavigation, findNavigationKey, findPatches]);
  const currentFindMatch =
    findPosition >= 0 ? (findMatches[findPosition] ?? null) : null;
  const moveFind = useCallback(
    (offset: number) => {
      if (!findMatches.length) return;
      const position = (findPosition + offset + findMatches.length) % findMatches.length;
      setFindNavigation({ key: findNavigationKey, matchId: findMatches[position].id });
    },
    [findMatches, findNavigationKey, findPosition],
  );
  useEffect(() => {
    if (!findOpen || !currentFindMatch || !diff) return;
    const file = diff.files.find(
      (candidate) =>
        diffFindFileKey(candidate.oldPath, candidate.newPath) ===
        currentFindMatch.fileKey,
    );
    if (!file) return;
    if (continuous) {
      pendingFileJump.current = null;
      setActiveContinuousPath(file.newPath);
    } else if (
      !selectedFile ||
      diffFileKey(file) !== diffFileKey(selectedFile)
    ) {
      onSelect(file);
    }
  }, [
    continuous,
    currentFindMatch?.id,
    diff,
    findOpen,
    onSelect,
    selectedFile,
  ]);
  const trackActiveContinuousFile = useCallback(() => {
    if (continuousScrollFrame.current != null) return;
    continuousScrollFrame.current = window.requestAnimationFrame(() => {
      continuousScrollFrame.current = null;
      const root = continuousRoot.current;
      if (!root || !root.children.length) return;
      const threshold = root.getBoundingClientRect().top + 48;
      let low = 0;
      let high = root.children.length - 1;
      let active: HTMLElement | null = null;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        const element = root.children.item(middle) as HTMLElement | null;
        if (!element) break;
        if (element.getBoundingClientRect().bottom > threshold) {
          active = element;
          high = middle - 1;
        } else {
          low = middle + 1;
        }
      }
      const path = active?.dataset.diffPath;
      if (path)
        setActiveContinuousPath((current) =>
          current === path ? current : path,
        );
    });
  }, []);
  useEffect(
    () => () => {
      if (continuousScrollFrame.current != null)
        window.cancelAnimationFrame(continuousScrollFrame.current);
    },
    [],
  );
  const selectedFileIndex = diff
    ? diff.files.findIndex((file) => file === selectedFile)
    : -1;
  useEffect(() => {
    if (!continuous) return;
    // Loading nearby placeholders can change preceding file heights. Keep a
    // tree jump anchored until the user starts scrolling or interacting.
    const observer = new ResizeObserver(() => {
      const target = pendingFileJump.current;
      if (target)
        continuousFiles.current.get(target)?.scrollIntoView({ block: "start" });
    });
    continuousFiles.current.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [continuous, filteredFiles]);
  const navigateFile = useCallback(
    (offset: number) => {
      if (continuous) {
        if (!filteredFiles.length) return;
        const current = Math.max(
          0,
          filteredFiles.findIndex(
            (file) => file.newPath === activeContinuousPath,
          ),
        );
        selectChangedFile(
          filteredFiles[
            (current + offset + filteredFiles.length) % filteredFiles.length
          ],
        );
        return;
      }
      if (!diff?.files.length) return;
      const current = selectedFileIndex >= 0 ? selectedFileIndex : 0;
      const next = (current + offset + diff.files.length) % diff.files.length;
      selectChangedFile(diff.files[next]);
    },
    [
      diff,
      selectChangedFile,
      selectedFileIndex,
      continuous,
      filteredFiles,
      activeContinuousPath,
    ],
  );
  useEffect(() => {
    if (!expanded) return;
    const navigate = (event: KeyboardEvent) => {
      if (
        event.target instanceof Element &&
        event.target.matches(
          "input, textarea, select, [contenteditable='true']",
        )
      )
        return;
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        navigateFile(1);
      } else if (event.key.toLowerCase() === "p") {
        event.preventDefault();
        navigateFile(-1);
      }
    };
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [expanded, navigateFile]);
  if (!diff) return <Loading label="Computing the exact local diff…" />;
  return (
    <>
      {expanded && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm"
          aria-hidden="true"
        />
      )}
      <div
        className={`gitlab-local-workspace flex min-h-0 flex-col bg-card shadow-2xl ${expanded ? "fixed inset-3 z-[60] overflow-hidden rounded-xl border" : "relative flex-1"}`}
        role={expanded ? "dialog" : undefined}
        aria-modal={expanded ? true : undefined}
        aria-label={expanded ? "Expanded side-by-side diff" : undefined}
      >
        <div className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2">
          <span className="text-xs text-muted-foreground">Compare</span>
          <span className="rounded-md border bg-muted/30 px-2 py-1 font-mono text-xs">
            {detail.targetBranch}
          </span>
          <span className="text-xs text-muted-foreground">and</span>
          <select
            className="field h-8 w-auto min-w-52 py-1 text-xs"
            aria-label="Diff revision"
            value={
              selection.mode === "version"
                ? `version:${selection.versionId}`
                : selection.commitSha
                  ? selection.commitSha
                  : ""
            }
            disabled={busy === "diff"}
            onChange={(event) => {
              const [kind, id] = event.target.value.split(":");
              onSelectionChange(
                kind === "version"
                  ? {
                      mode: "version",
                      versionId: id,
                      ...(selection.ignoreWhitespace
                        ? { ignoreWhitespace: true }
                        : {}),
                    }
                  : event.target.value
                    ? {
                        mode: selection.mode === "commit" ? "commit" : "target",
                        commitSha: event.target.value,
                        ...(selection.ignoreWhitespace
                          ? { ignoreWhitespace: true }
                          : {}),
                      }
                    : {
                        mode: "target",
                        ...(selection.ignoreWhitespace
                          ? { ignoreWhitespace: true }
                          : {}),
                      },
              );
            }}
          >
            <option value="">Latest version</option>
            {versions.map((version, index) => (
              <option key={version.id} value={`version:${version.id}`}>
                Version {versions.length - index} ·{" "}
                {version.headCommitSha.slice(0, 8)}
                {version.current ? " · current" : ""}
              </option>
            ))}
            <optgroup label="Commits">
              {commits.map((commit) => (
                <option key={commit.id} value={commit.id}>
                  {commit.shortId} · {commit.title}
                </option>
              ))}
            </optgroup>
          </select>
          {selection.commitSha && (
            <select
              className="field h-8 w-auto py-1 text-xs"
              aria-label="Diff comparison mode"
              value={selection.mode}
              disabled={busy === "diff"}
              onChange={(event) =>
                onSelectionChange({
                  mode: event.target.value as "target" | "commit",
                  commitSha: selection.commitSha,
                  ...(selection.ignoreWhitespace
                    ? { ignoreWhitespace: true }
                    : {}),
                })
              }
            >
              <option value="target">Changes from target</option>
              <option value="commit">Selected commit only</option>
            </select>
          )}
          <span className="ml-auto text-[10px] text-muted-foreground">
            {diff.commentable
              ? diff.selection.mode === "commit"
                ? "Selected commit · comments enabled"
                : "Current MR version · comments enabled"
              : "Historical comparison · comments disabled"}
          </span>
          <button
            className="secondary-button h-8 text-xs"
            onClick={() => setFileBrowserVisible((value) => !value)}
          >
            {fileBrowserVisible ? "Hide files" : "Show files"}
          </button>
          <label className="secondary-button h-8 cursor-pointer gap-1.5 text-xs">
            <input
              type="checkbox"
              aria-label="Ignore whitespace changes"
              checked={selection.ignoreWhitespace === true}
              disabled={busy === "diff" || refreshing}
              onChange={(event) =>
                onSelectionChange({
                  ...selection,
                  ignoreWhitespace: event.target.checked,
                })
              }
            />
            Ignore whitespace
          </label>
          <select
            className="field h-8 w-auto py-1 text-xs"
            aria-label="Diff view mode"
            value={viewMode}
            disabled={narrowViewport}
            onChange={(event) =>
              writeDiffViewMode(
                event.target.value as "side-by-side" | "unified",
                setPreferredViewMode,
              )
            }
          >
            <option value="side-by-side">Split view</option>
            <option value="unified">Unified</option>
          </select>
          <button
            className="icon-button h-8 w-8 disabled:opacity-40"
            aria-label="Refresh diff"
            title="Refresh diff (⌘R / Ctrl+R)"
            disabled={!refreshEnabled || busy === "diff" || refreshing}
            onClick={onRefresh}
          >
            <RefreshCw
              className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
            />
          </button>
          <button
            className="icon-button h-8 w-8"
            aria-label="Find in diff"
            title="Find in diff (Ctrl/Cmd+F)"
            onClick={openFind}
          >
            <Search className="h-4 w-4" />
          </button>
          <button
            className="icon-button h-8 w-8"
            aria-label={expanded ? "Close expanded diff" : "Expand diff"}
            onClick={() => {
              if (expanded && onExit) onExit();
              else setExpanded((value) => !value);
            }}
          >
            {expanded ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>
        </div>
        {refreshError && (
          <div
            className="border-b px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            {refreshError}
          </div>
        )}
        {findOpen && (
          <div
            className="absolute right-4 top-14 z-40 flex h-10 items-center gap-1 rounded-lg border border-[color:var(--diff-border)] bg-[color:var(--diff-surface)] px-2 shadow-2xl"
            role="search"
            aria-label="Find in diff"
          >
            <Search className="h-3.5 w-3.5 flex-shrink-0 text-[color:var(--diff-muted)]" />
            <input
              ref={findInput}
              className="h-7 w-56 bg-transparent px-1 text-xs text-[color:var(--diff-foreground)] outline-none placeholder:text-[color:var(--diff-gutter)]"
              aria-label="Find text in diff"
              placeholder="Find in changed lines"
              value={findQuery}
              onChange={(event) => {
                setFindQuery(event.target.value);
                setFindNavigation(null);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                moveFind(event.shiftKey ? -1 : 1);
              }}
            />
            <span
              className={`min-w-16 whitespace-nowrap text-center text-[11px] tabular-nums ${findQuery && !findIndexing && !findMatches.length ? "text-[color:var(--diff-removed)]" : "text-[color:var(--diff-muted)]"}`}
              role="status"
              title={findIndexError ?? currentFindMatch?.newPath}
            >
              {findIndexing
                ? "Indexing…"
                : !findQuery
                  ? "0/0"
                  : findMatches.length
                    ? `${findPosition + 1}/${findMatches.length}`
                    : "No matches"}
            </span>
            <button
              className="grid h-7 w-7 place-items-center rounded text-[color:var(--diff-muted)] hover:bg-[color:var(--diff-hover)] hover:text-[color:var(--diff-foreground)] disabled:cursor-default disabled:opacity-35"
              aria-label="Previous diff match"
              title="Previous match (Shift+Enter)"
              disabled={findIndexing || !findMatches.length}
              onClick={() => moveFind(-1)}
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            <button
              className="grid h-7 w-7 place-items-center rounded text-[color:var(--diff-muted)] hover:bg-[color:var(--diff-hover)] hover:text-[color:var(--diff-foreground)] disabled:cursor-default disabled:opacity-35"
              aria-label="Next diff match"
              title="Next match (Enter)"
              disabled={findIndexing || !findMatches.length}
              onClick={() => moveFind(1)}
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
            <button
              className="grid h-7 w-7 place-items-center rounded text-[color:var(--diff-muted)] hover:bg-[color:var(--diff-hover)] hover:text-[color:var(--diff-foreground)]"
              aria-label="Close diff search"
              title="Close (Esc)"
              onClick={() => setFindOpen(false)}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <div
          ref={splitPaneRef}
          className={`grid min-h-0 flex-1 ${fileBrowserVisible ? "" : "grid-cols-1"}`}
          style={
            fileBrowserVisible
              ? {
                  gridTemplateColumns: `${fileBrowserWidth}px 8px minmax(0, 1fr)`,
                }
              : undefined
          }
        >
          {fileBrowserVisible && (
            <aside className="flex min-h-0 min-w-0 flex-col bg-card">
              <div className="border-b p-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">Files</span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground">
                    {filteredFiles.length === diff.files.length
                      ? diff.files.length
                      : `${filteredFiles.length}/${diff.files.length}`}
                  </span>
                  <span className="flex-1" />
                  <span className="text-[10px] text-muted-foreground">
                    {diff.source === "local_git" ? "local Git" : "GitLab API"} ·{" "}
                    <span
                      className={
                        diff.completeness === "complete"
                          ? "text-emerald-600"
                          : "text-amber-600"
                      }
                    >
                      {diff.completeness}
                    </span>
                  </span>
                </div>
                <label className="relative mt-3 block">
                  <span className="sr-only">Filter changed files</span>
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                  <input
                    className="field h-9 rounded-lg pl-9 text-xs"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search files"
                  />
                </label>
                <div className="mt-2 flex items-center gap-1">
                  <div
                    className="flex rounded-md border bg-muted/20 p-0.5"
                    role="group"
                    aria-label="Changed file display"
                  >
                    {(["tree", "list"] as const).map((mode) => (
                      <button
                        key={mode}
                        className={`rounded px-2 py-1 text-[10px] font-medium capitalize ${fileTreeMode === mode ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}
                        aria-pressed={fileTreeMode === mode}
                        onClick={() => setFileTreeMode(mode)}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                  <select
                    className="field ml-auto h-7 w-auto py-0 text-[10px]"
                    aria-label="Filter files by change"
                    value={fileFilter}
                    onChange={(event) =>
                      setFileFilter(event.target.value as typeof fileFilter)
                    }
                  >
                    <option value="all">All changes</option>
                    <option value="added">Added</option>
                    <option value="modified">Modified</option>
                    <option value="deleted">Deleted</option>
                    <option value="renamed">Renamed</option>
                    <option value="binary">Binary</option>
                    <option value="viewed">Viewed locally</option>
                    <option value="unviewed">Not viewed</option>
                  </select>
                </div>
              </div>
              <div className="scrollbar-thin min-h-0 flex-1 overflow-auto">
                <GitLabFileTree
                  files={filteredFiles}
                  totalFiles={diff.files}
                  selectedFile={
                    continuous
                      ? (diff.files.find(
                          (file) => file.newPath === activeContinuousPath,
                        ) ?? selectedFile)
                      : selectedFile
                  }
                  query={query}
                  mode={fileTreeMode}
                  onSelect={selectChangedFile}
                />
              </div>
            </aside>
          )}
          {fileBrowserVisible && (
            <div
              role="separator"
              aria-label="Resize file browser"
              aria-orientation="vertical"
              aria-valuemin={MIN_DIFF_FILE_BROWSER_WIDTH}
              aria-valuemax={MAX_DIFF_FILE_BROWSER_WIDTH}
              aria-valuenow={fileBrowserWidth}
              tabIndex={0}
              title="Drag to resize the file browser. Double-click to reset."
              className={`group relative z-10 cursor-col-resize touch-none border-x border-transparent outline-none transition-colors hover:border-primary/30 focus-visible:border-primary/60 ${resizingFileBrowser ? "bg-primary/10" : "bg-border/20"}`}
              onPointerDown={(event) => {
                event.preventDefault();
                activeResizePointer.current = event.pointerId;
                event.currentTarget.setPointerCapture?.(event.pointerId);
                setResizingFileBrowser(true);
                updateFileBrowserWidthFromPointer(event.clientX);
              }}
              onPointerMove={(event) => {
                if (activeResizePointer.current !== event.pointerId) return;
                updateFileBrowserWidthFromPointer(event.clientX);
              }}
              onPointerUp={(event) => {
                if (activeResizePointer.current !== event.pointerId) return;
                const next = updateFileBrowserWidthFromPointer(event.clientX);
                activeResizePointer.current = null;
                event.currentTarget.releasePointerCapture?.(event.pointerId);
                setResizingFileBrowser(false);
                persistFileBrowserWidth(next);
              }}
              onPointerCancel={(event) => {
                if (activeResizePointer.current !== event.pointerId) return;
                activeResizePointer.current = null;
                setResizingFileBrowser(false);
                persistFileBrowserWidth(fileBrowserWidthRef.current);
              }}
              onDoubleClick={() => {
                const next = updateFileBrowserWidth(
                  DEFAULT_DIFF_FILE_BROWSER_WIDTH,
                );
                persistFileBrowserWidth(next);
              }}
              onKeyDown={(event) => {
                let requested: number | null = null;
                if (event.key === "ArrowLeft")
                  requested = fileBrowserWidthRef.current - 24;
                else if (event.key === "ArrowRight")
                  requested = fileBrowserWidthRef.current + 24;
                else if (event.key === "Home")
                  requested = MIN_DIFF_FILE_BROWSER_WIDTH;
                else if (event.key === "End")
                  requested = MAX_DIFF_FILE_BROWSER_WIDTH;
                if (requested == null) return;
                event.preventDefault();
                const next = updateFileBrowserWidth(requested);
                persistFileBrowserWidth(next);
              }}
            >
              <span className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors group-hover:bg-primary/60 group-focus-visible:bg-primary" />
            </div>
          )}
          {continuous ? (
            <div
              ref={continuousRoot}
              data-diff-scroll-root
              style={{ overflowAnchor: "none" }}
              className="scrollbar-thin min-h-0 min-w-0 overflow-auto bg-[color:var(--diff-background)] text-[color:var(--diff-code)]"
              aria-label="Continuous file diffs"
              onWheel={() => {
                pendingFileJump.current = null;
              }}
              onTouchStart={() => {
                pendingFileJump.current = null;
              }}
              onPointerDownCapture={() => {
                pendingFileJump.current = null;
              }}
              onKeyDown={() => {
                pendingFileJump.current = null;
              }}
              onScroll={trackActiveContinuousFile}
            >
              {filteredFiles.map((file, index) => (
                <ContinuousDiffFile
                  key={`${diffSnapshotKey(diff)}:${diffFileKey(file)}`}
                  detail={detail}
                  diff={diff}
                  file={file}
                  discussions={discussions}
                  root={continuousRoot}
                  initial={index === 0}
                  register={(element) => {
                    if (element)
                      continuousFiles.current.set(diffFileKey(file), element);
                    else continuousFiles.current.delete(diffFileKey(file));
                  }}
                  indexedPatch={
                    (findIndexKey === findDiffKey
                      ? findPatches[diffFileKey(file)]
                      : undefined) ??
                    (selectedFile && diffFileKey(selectedFile) === diffFileKey(file)
                      ? patch
                      : undefined)
                  }
                  findQuery={findOpen ? findQuery : ""}
                  findMatch={
                    findOpen &&
                    currentFindMatch?.fileKey ===
                    diffFindFileKey(file.oldPath, file.newPath)
                      ? currentFindMatch
                      : null
                  }
                  viewMode={viewMode}
                  onPublished={onPublished}
                  viewed={viewedPaths.has(file.newPath)}
                  onViewed={(next) =>
                    setViewedPaths((current) => {
                      const updated = new Set(current);
                      if (next) updated.add(file.newPath);
                      else updated.delete(file.newPath);
                      return updated;
                    })
                  }
                />
              ))}
              {!filteredFiles.length && (
                <p className="p-6 text-sm">
                  No changed files match this filter.
                </p>
              )}
            </div>
          ) : (
            <section
              data-diff-old-path={selectedFile?.oldPath}
              data-diff-new-path={selectedFile?.newPath}
              className="flex min-h-0 min-w-0 flex-col bg-[color:var(--diff-background)] text-[color:var(--diff-code)]"
            >
              <div className="flex h-11 flex-shrink-0 items-center gap-3 border-b border-[color:var(--diff-border)] bg-[color:var(--diff-surface)] px-3">
                <FileCode2 className="h-4 w-4 text-[color:var(--diff-muted)]" />
                <span
                  className="min-w-0 flex-1 truncate font-mono text-xs"
                  title={selectedFile ? diffFileLabel(selectedFile) : undefined}
                >
                  {selectedFile
                    ? diffFileLabel(selectedFile)
                    : "No file selected"}
                </span>
                {selectedFile && <FileChangeBadge file={selectedFile} />}
                {selectedFile && !isUnchangedRename(selectedFile) && (
                  <span className="text-xs text-[color:var(--diff-added)]">
                    +{selectedFile.additions ?? stats.additions}
                  </span>
                )}
                {selectedFile && !isUnchangedRename(selectedFile) && (
                  <span className="text-xs text-[color:var(--diff-removed)]">
                    −{selectedFile.deletions ?? stats.deletions}
                  </span>
                )}
                {selectedFile && diff.files.length > 1 && (
                  <div className="flex items-center gap-1">
                    <button
                      className="flex h-7 w-7 items-center justify-center rounded-md border border-[color:var(--diff-border)] text-[color:var(--diff-muted)] hover:bg-[color:var(--diff-hover)] hover:text-[color:var(--diff-code)]"
                      aria-label="Previous changed file"
                      title="Previous changed file (P)"
                      onClick={() => navigateFile(-1)}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="text-[10px] tabular-nums text-[color:var(--diff-muted)]">
                      {selectedFileIndex + 1}/{diff.files.length}
                    </span>
                    <button
                      className="flex h-7 w-7 items-center justify-center rounded-md border border-[color:var(--diff-border)] text-[color:var(--diff-muted)] hover:bg-[color:var(--diff-hover)] hover:text-[color:var(--diff-code)]"
                      aria-label="Next changed file"
                      title="Next changed file (N)"
                      onClick={() => navigateFile(1)}
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                {selectedFile && (
                  <button
                    className="flex h-7 items-center rounded-md border border-[color:var(--diff-border)] px-2 text-[11px] text-[color:var(--diff-muted)] hover:bg-[color:var(--diff-hover)] hover:text-[color:var(--diff-code)]"
                    onClick={() => setFileContentCollapsed((value) => !value)}
                  >
                    {fileContentCollapsed
                      ? "Show file contents"
                      : "Hide file contents"}
                  </button>
                )}
                {selectedFile && (
                  <button
                    className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] ${
                      viewedPaths.has(selectedFile.newPath)
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        : "border-[color:var(--diff-border)] text-[color:var(--diff-muted)]"
                    }`}
                    disabled={viewedBusy}
                    title="Viewed state is stored on this device only"
                    onClick={async () => {
                      const path = selectedFile.newPath;
                      const next = !viewedPaths.has(path);
                      setViewedBusy(true);
                      setViewedPaths((current) => {
                        const updated = new Set(current);
                        if (next) updated.add(path);
                        else updated.delete(path);
                        return updated;
                      });
                      try {
                        await gitlabClient.setGitLabFileViewed(
                          detail.connectionId,
                          detail.projectId,
                          detail.iid,
                          viewedVersionId,
                          path,
                          next,
                        );
                      } catch {
                        setViewedPaths((current) => {
                          const updated = new Set(current);
                          if (next) updated.delete(path);
                          else updated.add(path);
                          return updated;
                        });
                      } finally {
                        setViewedBusy(false);
                      }
                    }}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {viewedPaths.has(selectedFile.newPath)
                      ? "Viewed locally"
                      : "Mark viewed"}
                  </button>
                )}
                {selectedFile &&
                  isMarkdownDiffFile(selectedFile) &&
                  !isUnchangedRename(selectedFile) && (
                    <RenderedMarkdownToggle
                      active={renderedMarkdown}
                      onToggle={() => setRenderedMarkdown((value) => !value)}
                    />
                  )}
                <span className="rounded-md border border-[color:var(--diff-border)] px-2 py-1 text-[11px] text-[color:var(--diff-muted)]">
                  {viewMode === "side-by-side" ? "Side by side" : "Unified"}
                </span>
              </div>
              {viewMode === "side-by-side" &&
                !(
                  renderedMarkdown &&
                  selectedFile &&
                  isMarkdownDiffFile(selectedFile)
                ) && (
                <div className="grid h-8 flex-shrink-0 grid-cols-2 border-b border-[color:var(--diff-border)] bg-[color:var(--diff-background)] font-mono text-[11px] text-[color:var(--diff-muted)]">
                  <div
                    className="truncate border-r border-[color:var(--diff-border)] px-3 py-2"
                    title={selectedFile?.oldPath}
                  >
                    − {selectedFile?.oldPath ?? "Old file"}
                  </div>
                  <div
                    className="truncate px-3 py-2"
                    title={selectedFile?.newPath}
                  >
                    + {selectedFile?.newPath ?? "New file"}
                  </div>
                </div>
              )}
              <div className="min-h-0 flex-1">
                {fileContentCollapsed && selectedFile ? (
                  <div className="grid h-full place-items-center text-sm text-[color:var(--diff-muted)]">
                    File contents collapsed.
                  </div>
                ) : busy === "patch" && !patch ? (
                  <Loading label="Loading exact local file…" />
                ) : !selectedFile ? (
                  <div className="grid h-full place-items-center text-sm text-[color:var(--diff-muted)]">
                    No changed files.
                  </div>
                ) : isUnchangedRename(selectedFile) ? (
                  <RenameNotice file={selectedFile} />
                ) : selectedFile.binary ? (
                  <BinaryDiffPreview blobs={binaryBlobs} error={binaryError} />
                ) : selectedFile.tooLarge ? (
                  <div className="p-6 text-sm">
                    This file exceeds the display limit and the exact local
                    object was unavailable.
                  </div>
                ) : renderedMarkdown && isMarkdownDiffFile(selectedFile) ? (
                  <div className="scrollbar-thin h-full overflow-auto">
                    <MergeRequestMarkdownDiff
                      detail={detail}
                      diff={diff}
                      file={selectedFile}
                      commentable={diff.commentable}
                      selection={commentPosition}
                      onSelectLine={
                        diff.commentable
                          ? (point, extend) =>
                              setCommentPosition((current) =>
                                extend && current?.start.side === point.side
                                  ? { start: current.start, end: point }
                                  : { start: point, end: point },
                              )
                          : undefined
                      }
                      inlineThreads={diff.commentable ? inlineThreads : []}
                      inlineEditor={
                        diff.commentable && commentPosition != null ? (
                          <InlineCommentComposer
                            detail={detail}
                            diff={diff}
                            file={selectedFile}
                            selection={commentPosition}
                            onPublished={onPublished}
                            onCancel={() => setCommentPosition(null)}
                          />
                        ) : undefined
                      }
                    />
                  </div>
                ) : viewMode === "side-by-side" ? (
                  <GitLabSplitDiff
                    path={selectedFile.newPath}
                    patch={patch}
                    findQuery={findOpen ? findQuery : ""}
                    findMatch={
                      currentFindMatch?.fileKey ===
                      diffFindFileKey(
                        selectedFile.oldPath,
                        selectedFile.newPath,
                      )
                        ? currentFindMatch
                        : null
                    }
                    selection={commentPosition}
                    onSelectLine={
                      diff.commentable
                        ? (point, extend) =>
                            setCommentPosition((current) =>
                              extend && current?.start.side === point.side
                                ? { start: current.start, end: point }
                                : { start: point, end: point },
                            )
                        : undefined
                    }
                    canExpandContext={canExpandContext}
                    contextBusy={busy === "patch-context"}
                    onExpandContext={onExpandContext}
                    inlineThreads={diff.commentable ? inlineThreads : []}
                    inlineEditor={
                      diff.commentable && commentPosition != null ? (
                        <InlineCommentComposer
                          detail={detail}
                          diff={diff}
                          file={selectedFile}
                          selection={commentPosition}
                          onPublished={onPublished}
                          onCancel={() => setCommentPosition(null)}
                        />
                      ) : undefined
                    }
                  />
                ) : (
                  <UnifiedDiff
                    patch={patch}
                    findQuery={findOpen ? findQuery : ""}
                    findMatch={
                      currentFindMatch?.fileKey ===
                      diffFindFileKey(
                        selectedFile.oldPath,
                        selectedFile.newPath,
                      )
                        ? currentFindMatch
                        : null
                    }
                  />
                )}
              </div>
              {selectedFile &&
                !selectedFile.binary &&
                !selectedFile.tooLarge &&
                !fileContentCollapsed &&
                !(renderedMarkdown && isMarkdownDiffFile(selectedFile)) &&
                commentPosition == null && (
                  <div className="flex h-9 flex-shrink-0 items-center justify-center border-t border-[color:var(--diff-border)] bg-[color:var(--diff-surface)] text-[11px] text-[color:var(--diff-muted)]">
                    {diff.commentable
                      ? "Click either line number to comment. Shift-click a second line for a range."
                      : "Select Latest version to add merge request comments."}
                  </div>
                )}
            </section>
          )}
        </div>
      </div>
    </>
  );
}

function ContinuousDiffFile({
  detail,
  diff,
  file,
  discussions,
  root,
  initial,
  register,
  indexedPatch,
  findQuery,
  findMatch,
  viewMode,
  onPublished,
  viewed,
  onViewed,
}: {
  detail: GitLabMergeRequest;
  diff: GitLabDiff;
  file: GitLabDiffFile;
  discussions: GitLabDiscussion[];
  root: React.RefObject<HTMLDivElement>;
  initial: boolean;
  register: (element: HTMLElement | null) => void;
  indexedPatch?: string;
  findQuery: string;
  findMatch: GitLabDiffFindMatch | null;
  viewMode: "side-by-side" | "unified";
  onPublished: (discussion: GitLabDiscussion) => void;
  viewed: boolean;
  onViewed: (viewed: boolean) => void;
}) {
  const host = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(initial);
  const [collapsed, setCollapsed] = useState(false);
  const [patch, setPatch] = useState<string | null>(
    file.patch ?? indexedPatch ?? null,
  );
  const [context, setContext] = useState(DEFAULT_DIFF_CONTEXT_LINES);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [viewedBusy, setViewedBusy] = useState(false);
  const [renderedMarkdown, setRenderedMarkdown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blobs, setBlobs] = useState<{
    old?: GitLabDiffBlob;
    new?: GitLabDiffBlob;
  }>({});
  const [position, setPosition] = useState<SplitDiffLineSelection | null>(null);
  useEffect(() => {
    if (!findMatch) return;
    setVisible(true);
    setCollapsed(false);
  }, [findMatch?.id]);
  useEffect(() => {
    if (
      indexedPatch != null &&
      context === DEFAULT_DIFF_CONTEXT_LINES &&
      revision === 0
    )
      setPatch(indexedPatch);
  }, [context, indexedPatch, revision]);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: root.current, rootMargin: "600px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  useEffect(() => {
    if (!visible || collapsed || file.tooLarge) return;
    if (
      !file.binary &&
      (file.patch != null || indexedPatch != null) &&
      context === DEFAULT_DIFF_CONTEXT_LINES &&
      revision === 0
    )
      return;
    let stopped = false;
    setBusy(true);
    setError(null);
    const load = async () => {
      if (file.binary) {
        const sides = (["old", "new"] as const).filter((side) =>
          side === "old"
            ? file.changeKind !== "added"
            : file.changeKind !== "deleted",
        );
        const values = await Promise.all(
          sides.map((side) =>
            gitlabClient.getGitLabDiffFileBlob(
              detail.connectionId,
              detail.projectId,
              detail.iid,
              side === "old" ? file.oldPath : file.newPath,
              side,
              diff.selection,
              diff.refs,
            ),
          ),
        );
        if (!stopped)
          setBlobs(Object.fromEntries(values.map((blob) => [blob.side, blob])));
      } else {
        const next = await gitlabClient.getGitLabDiffFilePatch(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          file.oldPath,
          file.newPath,
          context,
          diff.selection,
          diff.refs,
        );
        if (!stopped) setPatch(next);
      }
    };
    void load()
      .catch((reason) => {
        if (!stopped) setError(formatError(reason));
      })
      .finally(() => {
        if (!stopped) setBusy(false);
      });
    return () => {
      stopped = true;
    };
  }, [
    visible,
    collapsed,
    context,
    revision,
    detail.connectionId,
    detail.projectId,
    detail.iid,
    diff.selection,
    file,
    indexedPatch,
  ]);
  const threads = useMemo(
    () =>
      positionedDiscussionGroups(
        discussions,
        file,
        diff.selection.mode === "commit" ? diff.refs : undefined,
      ).map((group) => ({
        key: `discussion:${group.side}:${group.line}`,
        line: group.line,
        side: group.side,
        content: (
          <DiffDiscussionThread
            side={group.side}
            line={group.line}
            discussions={group.discussions}
          />
        ),
      })),
    [discussions, file, diff],
  );
  return (
    <section
      ref={(element) => {
        host.current = element;
        register(element);
      }}
      data-diff-path={file.newPath}
      data-diff-old-path={file.oldPath}
      data-diff-new-path={file.newPath}
      className="border-b border-[color:var(--diff-border)]"
      aria-label={`Diff for ${file.newPath}`}
    >
      <header className="sticky top-0 z-20 flex min-h-11 items-center gap-2 border-b border-[color:var(--diff-border)] bg-[color:var(--diff-surface)] px-3 py-2">
        <button
          className="min-w-0 flex-1 truncate text-left font-mono text-xs"
          title={diffFileLabel(file)}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? "▸" : "▾"} {diffFileLabel(file)}
        </button>
        <FileChangeBadge file={file} />
        {!isUnchangedRename(file) && (
          <>
            <span className="text-xs text-[color:var(--diff-added)]">
              +{file.additions ?? 0}
            </span>
            <span className="text-xs text-[color:var(--diff-removed)]">
              −{file.deletions ?? 0}
            </span>
          </>
        )}
        <button
          className="rounded border border-[color:var(--diff-border)] px-2 py-1 text-xs"
          disabled={viewedBusy}
          onClick={async () => {
            setViewedBusy(true);
            try {
              await gitlabClient.setGitLabFileViewed(
                detail.connectionId,
                detail.projectId,
                detail.iid,
                diff.selection.versionId ?? diff.refs.headSha,
                file.newPath,
                !viewed,
              );
              onViewed(!viewed);
            } catch (reason) {
              setError(formatError(reason));
            } finally {
              setViewedBusy(false);
            }
          }}
        >
          {viewed ? "Viewed locally" : "Mark viewed"}
        </button>
        {isMarkdownDiffFile(file) && !isUnchangedRename(file) && (
          <RenderedMarkdownToggle
            active={renderedMarkdown}
            onToggle={() => {
              setRenderedMarkdown((value) => !value);
              setCollapsed(false);
              setVisible(true);
            }}
          />
        )}
      </header>
      {!collapsed && (
        <>
          {error && (
            <div
              role="alert"
              className="flex gap-2 p-3 text-sm text-[color:var(--diff-removed)]"
            >
              <span>{error}</span>
              <button
                className="underline"
                onClick={() => setRevision((value) => value + 1)}
              >
                Retry
              </button>
            </div>
          )}
          {isUnchangedRename(file) ? (
            <RenameNotice file={file} />
          ) : !visible ? (
            <div className="h-48 p-4 text-xs text-[color:var(--diff-muted)]">
              Scroll to load this file…
            </div>
          ) : file.tooLarge ? (
            <p className="p-6 text-sm">This file exceeds the display limit.</p>
          ) : file.binary ? (
            <div className="h-80">
              <BinaryDiffPreview blobs={blobs} error={error} />
            </div>
          ) : renderedMarkdown && isMarkdownDiffFile(file) ? (
            <MergeRequestMarkdownDiff
              detail={detail}
              diff={diff}
              file={file}
              commentable={diff.commentable}
              selection={position}
              onSelectLine={
                diff.commentable
                  ? (point, extend) =>
                      setPosition((current) =>
                        extend && current?.start.side === point.side
                          ? { start: current.start, end: point }
                          : { start: point, end: point },
                      )
                  : undefined
              }
              inlineThreads={diff.commentable ? threads : []}
              inlineEditor={
                diff.commentable && position ? (
                  <InlineCommentComposer
                    detail={detail}
                    diff={diff}
                    file={file}
                    selection={position}
                    onPublished={onPublished}
                    onCancel={() => setPosition(null)}
                  />
                ) : undefined
              }
            />
          ) : patch == null ? (
            <div className="h-32 p-4 text-sm">
              {busy ? "Loading exact local file…" : "File patch unavailable."}
            </div>
          ) : viewMode === "unified" ? (
            <UnifiedDiff
              patch={patch}
              findQuery={findQuery}
              findMatch={findMatch}
            />
          ) : (
            <GitLabSplitDiff
              path={file.newPath}
              patch={patch}
              scrollRoot={root}
              selection={position}
              findQuery={findQuery}
              findMatch={findMatch}
              onSelectLine={
                diff.commentable
                  ? (point, extend) =>
                      setPosition((current) =>
                        extend && current?.start.side === point.side
                          ? { start: current.start, end: point }
                          : { start: point, end: point },
                      )
                  : undefined
              }
              inlineThreads={diff.commentable ? threads : []}
              canExpandContext={context < MAX_DIFF_CONTEXT_LINES}
              contextBusy={busy}
              onExpandContext={() =>
                setContext((value) =>
                  Math.min(MAX_DIFF_CONTEXT_LINES, value + DIFF_CONTEXT_STEP),
                )
              }
              inlineEditor={
                diff.commentable && position ? (
                  <InlineCommentComposer
                    detail={detail}
                    diff={diff}
                    file={file}
                    selection={position}
                    onPublished={onPublished}
                    onCancel={() => setPosition(null)}
                  />
                ) : undefined
              }
            />
          )}
        </>
      )}
    </section>
  );
}

function MergeRequestMarkdownDiff({
  detail,
  diff,
  file,
  commentable = false,
  selection,
  onSelectLine,
  inlineEditor,
  inlineThreads,
}: {
  detail: GitLabMergeRequest;
  diff: GitLabDiff;
  file: GitLabDiffFile;
  commentable?: boolean;
  selection?: SplitDiffLineSelection | null;
  onSelectLine?: (point: SplitDiffLinePoint, extend: boolean) => void;
  inlineEditor?: ReactNode;
  inlineThreads?: SplitDiffInlineThread[];
}) {
  const { connectionId, projectId, iid, webUrl } = detail;
  const loadMarkdown = useCallback(
    () =>
      gitlabClient.getGitLabDiffFileMarkdown(
        connectionId,
        projectId,
        iid,
        file.oldPath,
        file.newPath,
        diff.selection,
        diff.refs,
      ),
    [connectionId, projectId, iid, file.oldPath, file.newPath, diff],
  );
  const loadImage = useCallback(
    async (path: string, side: RenderedMarkdownSide) =>
      (
        await gitlabClient.getGitLabDiffFileBlob(
          connectionId,
          projectId,
          iid,
          path,
          side,
          diff.selection,
          diff.refs,
        )
      ).dataUrl,
    [connectionId, projectId, iid, diff],
  );
  const openLink = useCallback(
    (url: string) => {
      void gitlabClient.openGitLabExternal(connectionId, url).catch(() => {});
    },
    [connectionId],
  );
  const project = webUrl?.split("/-/")[0];
  return (
    <MarkdownRenderedDiff
      cacheKey={JSON.stringify([
        connectionId,
        projectId,
        iid,
        diffSnapshotKey(diff),
        file.oldPath,
        file.newPath,
      ])}
      oldPath={file.oldPath}
      newPath={file.newPath}
      loadDiff={loadMarkdown}
      loadImage={loadImage}
      repoLinkBase={project ? {
        old: `${project}/-/blob/${diff.refs.baseSha}/`,
        new: `${project}/-/blob/${diff.refs.headSha}/`,
      } : null}
      onOpenLink={openLink}
      commentable={commentable}
      selection={selection}
      onSelectLine={onSelectLine}
      inlineEditor={inlineEditor}
      inlineThreads={inlineThreads}
    />
  );
}

export function BinaryDiffPreview({
  blobs,
  error,
}: {
  blobs: { old?: GitLabDiffBlob; new?: GitLabDiffBlob };
  error: string | null;
}) {
  const visible = [blobs.old, blobs.new].filter(
    (blob): blob is GitLabDiffBlob => blob != null,
  );
  if (visible.length === 0 && !error) {
    return <Loading label="Loading exact local image…" />;
  }
  if (visible.length === 0) {
    return (
      <div className="grid h-full place-items-center p-6 text-center text-sm text-[color:var(--diff-muted)]">
        <div>
          <ImageOff className="mx-auto mb-3 h-8 w-8" />
          {error ?? "This binary format has no safe local preview."}
        </div>
      </div>
    );
  }
  return (
    <div
      className={`grid h-full min-h-0 ${visible.length === 2 ? "grid-cols-2" : "grid-cols-1"}`}
    >
      {visible.map((blob, index) => (
        <figure
          key={`${blob.side}:${blob.path}`}
          className={`flex min-h-0 min-w-0 flex-col ${index > 0 ? "border-l border-[color:var(--diff-border)]" : ""}`}
        >
          <figcaption className="flex h-9 flex-shrink-0 items-center gap-2 border-b border-[color:var(--diff-border)] px-3 text-[11px] text-[color:var(--diff-muted)]">
            <span className="font-medium capitalize text-[color:var(--diff-code)]">
              {blob.side}
            </span>
            <span className="min-w-0 flex-1 truncate" title={blob.path}>
              {blob.path}
            </span>
            <span>{formatBinaryBytes(blob.size)}</span>
          </figcaption>
          <div
            className="grid min-h-0 flex-1 place-items-center overflow-auto p-4"
            style={{
              backgroundColor: "var(--diff-background)",
              backgroundImage:
                "linear-gradient(45deg,var(--diff-surface) 25%,transparent 25%),linear-gradient(-45deg,var(--diff-surface) 25%,transparent 25%),linear-gradient(45deg,transparent 75%,var(--diff-surface) 75%),linear-gradient(-45deg,transparent 75%,var(--diff-surface) 75%)",
              backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
              backgroundSize: "16px 16px",
            }}
          >
            <img
              src={blob.dataUrl}
              alt={`${blob.side} version of ${blob.path}`}
              className="max-h-full max-w-full object-contain shadow-2xl"
            />
          </div>
        </figure>
      ))}
    </div>
  );
}

function formatBinaryBytes(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}

function Discussions({
  detail,
  discussions,
  busy,
  onResolve,
  onPublished,
  onRefresh,
}: {
  detail: GitLabMergeRequest;
  discussions: GitLabDiscussion[];
  busy: string | null;
  onResolve: (discussion: GitLabDiscussion, resolved: boolean) => Promise<void>;
  onPublished: (discussion: GitLabDiscussion) => void;
  onRefresh: () => Promise<void>;
}) {
  const hasDraftNotes = discussions.some((discussion) =>
    discussion.notes.some((note) => note.draft === true),
  );
  const [publishingDrafts, setPublishingDrafts] = useState(false);
  const [resolvingAll, setResolvingAll] = useState(false);
  const [outbox, setOutbox] = useState<GitLabOutboxItem[]>([]);
  const [expandedResolvedDiscussions, setExpandedResolvedDiscussions] =
    useState<Set<string>>(() => new Set());
  useEffect(() => {
    let active = true;
    void gitlabClient
      .listGitLabOutbox(detail.connectionId, detail.projectId, detail.iid)
      .then((items) => {
        if (active) setOutbox(items);
      })
      .catch(() => {
        // The discussion view remains usable if a legacy database lacks outbox metadata.
      });
    return () => {
      active = false;
    };
  }, [detail.connectionId, detail.iid, detail.projectId, discussions]);
  const pendingOutbox = outbox.filter((item) => item.state !== "synced");
  const openResolvable = discussions.filter(
    (discussion) =>
      discussionResolvable(discussion) && !discussionResolved(discussion),
  );
  useEffect(() => {
    const resolvedIds = new Set(
      discussions
        .filter((discussion) => discussionResolved(discussion))
        .map((discussion) => discussion.id),
    );
    setExpandedResolvedDiscussions((current) => {
      const next = new Set(
        [...current].filter((discussionId) => resolvedIds.has(discussionId)),
      );
      return next.size === current.size ? current : next;
    });
  }, [discussions]);
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-6">
      {openResolvable.length > 1 && (
        <div className="mb-4 flex items-center gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
          <MessageSquare className="h-4 w-4 text-muted-foreground" />
          {openResolvable.length} open resolvable discussions
          <button
            className="secondary-button ml-auto h-8 text-xs"
            disabled={busy !== null || resolvingAll}
            onClick={async () => {
              setResolvingAll(true);
              try {
                for (const discussion of openResolvable) {
                  await onResolve(discussion, true);
                }
                await onRefresh();
              } finally {
                setResolvingAll(false);
              }
            }}
          >
            {resolvingAll && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Resolve all
          </button>
        </div>
      )}
      {outbox.length > 0 && (
        <details className="mb-4 rounded-xl border bg-card p-3">
          <summary className="cursor-pointer text-sm font-semibold">
            Pending review and publishing history
            <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
              {pendingOutbox.length} pending · {outbox.length} total
            </span>
          </summary>
          <div className="mt-3 space-y-2">
            {outbox.map((item) => (
              <article
                key={item.id}
                className="rounded-lg border px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-full border px-2 py-0.5 ${outboxStateColors(item.state)}`}
                  >
                    {outboxStateLabel(item.state)}
                  </span>
                  <time
                    className="text-muted-foreground"
                    dateTime={item.updatedAt}
                  >
                    {formatDate(item.updatedAt)}
                  </time>
                  {item.attemptCount > 0 && (
                    <span className="text-muted-foreground">
                      {item.attemptCount} attempt(s)
                    </span>
                  )}
                </div>
                <p className="mt-2 line-clamp-3 whitespace-pre-wrap">
                  {item.body}
                </p>
                {item.lastErrorCode && (
                  <p className="mt-1 font-mono text-destructive">
                    {item.lastErrorCode}
                  </p>
                )}
              </article>
            ))}
          </div>
        </details>
      )}
      {hasDraftNotes && (
        <div className="mb-4 flex items-center gap-3 rounded-xl border border-blue-500/30 bg-blue-500/10 px-4 py-3 text-sm">
          <Pencil className="h-4 w-4 text-blue-600" />
          Draft review comments are visible only to you until published.
          <button
            className="primary-button ml-auto h-8 text-xs"
            disabled={publishingDrafts}
            onClick={async () => {
              setPublishingDrafts(true);
              try {
                await gitlabClient.publishGitLabDraftNotes(
                  detail.connectionId,
                  detail.projectId,
                  detail.iid,
                );
                await onRefresh();
              } finally {
                setPublishingDrafts(false);
              }
            }}
          >
            {publishingDrafts && (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            )}
            Publish review
          </button>
        </div>
      )}
      <div className="space-y-4">
        {!discussions.length && (
          <p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">
            No discussions yet.
          </p>
        )}
        {discussions.map((discussion) => {
          const system = discussionIsSystem(discussion);
          const resolved = discussionResolved(discussion);
          const resolvable = discussionResolvable(discussion);
          const resolvedExpanded = expandedResolvedDiscussions.has(
            discussion.id,
          );
          const showContent = !resolved || resolvedExpanded;
          return (
            <article
              key={discussion.id}
              className={`timeline-card space-y-3 ${resolved ? "opacity-75" : ""}`}
            >
              <div className="flex items-center gap-2">
                {resolved ? (
                  <button
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    aria-expanded={resolvedExpanded}
                    aria-label={`${resolvedExpanded ? "Collapse" : "Expand"} resolved thread by ${noteAuthor(discussion.notes[0] ?? {})}`}
                    onClick={() =>
                      setExpandedResolvedDiscussions((current) => {
                        const next = new Set(current);
                        if (next.has(discussion.id)) next.delete(discussion.id);
                        else next.add(discussion.id);
                        return next;
                      })
                    }
                  >
                    <ChevronRight
                      className={`h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform ${resolvedExpanded ? "rotate-90" : ""}`}
                    />
                    <MessageSquare className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                    <span className="flex-shrink-0 text-xs font-medium">
                      Resolved thread
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {discussionReplySummary(discussion)}
                    </span>
                  </button>
                ) : (
                  <>
                    {system ? (
                      <Activity className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <MessageSquare className="h-4 w-4 text-muted-foreground" />
                    )}
                    <span className="text-xs font-medium">
                      {system
                        ? "Activity"
                        : resolvable
                          ? "Open thread"
                          : "Comment"}
                    </span>
                  </>
                )}
                {resolvable && (
                  <button
                    className="secondary-button ml-auto h-8 text-xs"
                    disabled={busy !== null}
                    onClick={() => void onResolve(discussion, !resolved)}
                  >
                    {busy === `discussion:${discussion.id}` && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    {resolved ? "Reopen thread" : "Resolve thread"}
                  </button>
                )}
              </div>
              {showContent && (
                <>
                  {discussion.notes.map((note, index) => (
                    <div
                      key={String(note.id ?? index)}
                      className={index ? "border-t pt-3" : ""}
                    >
                      <div className="flex items-center gap-2">
                        <GitLabPersonAvatar
                          connectionId={detail.connectionId}
                          user={noteUser(note)}
                          small
                        />
                        <p className="text-xs font-medium">
                          {noteAuthor(note)}
                        </p>
                        {Boolean(note.updated_at || note.updatedAt) &&
                          note.created_at !== note.updated_at && (
                            <span className="text-[11px] text-muted-foreground">
                              edited
                            </span>
                          )}
                      </div>
                      <div className="gitlab-markdown mt-2 max-w-none">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                          {system ? systemNoteBody(note) : commentBody(note)}
                        </ReactMarkdown>
                      </div>
                      {!system && (
                        <NoteActions
                          detail={detail}
                          discussion={discussion}
                          note={note}
                          onRefresh={onRefresh}
                        />
                      )}
                    </div>
                  ))}
                  {!system && !detail.discussionLocked && (
                    <ReplyComposer
                      detail={detail}
                      discussionId={discussion.id}
                      onPublished={onPublished}
                    />
                  )}
                </>
              )}
            </article>
          );
        })}
      </div>
      {detail.discussionLocked ? (
        <p className="mt-6 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-700 dark:text-amber-300">
          Discussion is locked in GitLab. Existing notes remain readable.
        </p>
      ) : (
        <CommentComposer detail={detail} onPublished={onPublished} />
      )}
    </div>
  );
}

function NoteActions({
  detail,
  discussion,
  note,
  onRefresh,
}: {
  detail: GitLabMergeRequest;
  discussion: GitLabDiscussion;
  note: Record<string, unknown>;
  onRefresh: () => Promise<void>;
}) {
  const noteId = String(note.id ?? "");
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(commentBody(note));
  const [busy, setBusy] = useState<string | null>(null);
  const [reactions, setReactions] = useState<GitLabAwardEmoji[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const suggestions = Array.isArray(note.suggestions)
    ? (note.suggestions as Array<Record<string, unknown>>)
    : [];
  const isDraft = note.draft === true;

  const loadReactions = async () => {
    if (!noteId || isDraft) return;
    setBusy("reactions");
    try {
      setReactions(
        await gitlabClient.listGitLabAwardEmoji(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          noteId,
        ),
      );
    } catch (reason) {
      setError(formatError(reason));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-2">
      {editing && (
        <div className="mb-2 rounded-lg border p-2">
          <GitLabCommentTextarea
            connectionId={detail.connectionId}
            projectId={detail.projectId}
            className="field min-h-24 resize-y"
            value={body}
            onValueChange={setBody}
            aria-label={`Edit note ${noteId}`}
          />
          <div className="mt-2 flex justify-end gap-2">
            <button
              className="secondary-button h-8 text-xs"
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
            <button
              className="primary-button h-8 text-xs"
              disabled={busy !== null || !body.trim()}
              onClick={async () => {
                setBusy("edit");
                setError(null);
                try {
                  await gitlabClient.updateGitLabNote({
                    connectionId: detail.connectionId,
                    projectId: detail.projectId,
                    mergeRequestIid: detail.iid,
                    discussionId: discussion.id,
                    noteId,
                    body,
                  });
                  setEditing(false);
                  await onRefresh();
                } catch (reason) {
                  setError(formatError(reason));
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === "edit" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              Save
            </button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {isDraft ? (
          <span className="rounded-full border border-blue-500/30 bg-blue-500/10 px-2 py-0.5 text-[11px] text-blue-700 dark:text-blue-300">
            Draft review note
          </span>
        ) : (
          <>
            <button
              className="secondary-button h-7 px-2 text-[11px]"
              disabled={!noteId || busy !== null}
              onClick={() => setEditing(true)}
            >
              <Pencil className="h-3 w-3" />
              Edit
            </button>
            <button
              className="secondary-button h-7 px-2 text-[11px] text-destructive"
              disabled={!noteId || busy !== null}
              onClick={async () => {
                if (
                  !window.confirm(
                    "Delete this GitLab comment? This cannot be undone.",
                  )
                )
                  return;
                setBusy("delete");
                setError(null);
                try {
                  await gitlabClient.deleteGitLabNote(
                    detail.connectionId,
                    detail.projectId,
                    detail.iid,
                    discussion.id,
                    noteId,
                  );
                  await onRefresh();
                } catch (reason) {
                  setError(formatError(reason));
                } finally {
                  setBusy(null);
                }
              }}
            >
              <Trash2 className="h-3 w-3" />
              Delete
            </button>
            <button
              className="secondary-button h-7 px-2 text-[11px]"
              disabled={!noteId || busy !== null}
              onClick={() => void loadReactions()}
            >
              {busy === "reactions" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              React
            </button>
            <button
              className="secondary-button h-7 px-2 text-[11px]"
              disabled={!noteId}
              onClick={() =>
                void navigator.clipboard.writeText(
                  `${detail.webUrl}#note_${noteId}`,
                )
              }
            >
              <Link2 className="h-3 w-3" />
              Copy link
            </button>
          </>
        )}
        {reactions &&
          GITLAB_REACTION_CHOICES.map(([name, emoji]) => {
            const count = reactions.filter((item) => item.name === name).length;
            return (
              <button
                key={name}
                className="secondary-button h-7 rounded-full px-2 text-[11px]"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy(`reaction:${name}`);
                  try {
                    const next = await gitlabClient.addGitLabAwardEmoji(
                      detail.connectionId,
                      detail.projectId,
                      detail.iid,
                      name,
                      noteId,
                    );
                    setReactions((items) => [...(items ?? []), next]);
                  } catch (reason) {
                    setError(formatError(reason));
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                {emoji}
                {count || ""}
              </button>
            );
          })}
        {suggestions.map((suggestion) => (
          <button
            key={String(suggestion.id)}
            className="primary-button h-7 px-2 text-[11px]"
            disabled={busy !== null || suggestion.applicable === false}
            onClick={async () => {
              setBusy(`suggestion:${String(suggestion.id)}`);
              try {
                await gitlabClient.applyGitLabSuggestion(
                  detail.connectionId,
                  String(suggestion.id),
                );
                await onRefresh();
              } catch (reason) {
                setError(formatError(reason));
              } finally {
                setBusy(null);
              }
            }}
          >
            Apply suggestion
          </button>
        ))}
      </div>
      {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function UnifiedDiff({
  patch,
  findQuery = "",
  findMatch,
}: {
  patch: string;
  findQuery?: string;
  findMatch?: GitLabDiffFindMatch | null;
}) {
  const rows = useMemo(() => parseUnifiedDiff(patch), [patch]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!findMatch) return;
    root.current
      ?.querySelector<HTMLElement>("[data-diff-find-current='true']")
      ?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [findMatch?.id]);
  const activeStart = (side: "old" | "new", line: number | null) =>
    findMatch?.side === side && findMatch.line === line
      ? findMatch.start
      : null;
  return (
    <div
      ref={root}
      data-diff-viewport
      className="scrollbar-thin h-full overflow-auto font-mono text-xs"
    >
      {rows.flatMap((row) => {
        if (row.kind === "hunk")
          return [
            <div
              key={row.key}
              className="border-y border-[color:var(--diff-selected-border)] bg-[color:var(--diff-selected-background)] px-3 py-1.5 text-[color:var(--diff-selected-foreground)]"
            >
              {row.label}
            </div>,
          ];
        if (row.oldKind === "removed" && row.newKind === "added")
          return [
            <UnifiedLine
              key={`${row.key}:old`}
              prefix="−"
              line={row.oldLine}
              text={row.oldText}
              kind="removed"
              findQuery={findQuery}
              activeFindStart={activeStart("old", row.oldLine)}
            />,
            <UnifiedLine
              key={`${row.key}:new`}
              prefix="+"
              line={row.newLine}
              text={row.newText}
              kind="added"
              findQuery={findQuery}
              activeFindStart={activeStart("new", row.newLine)}
            />,
          ];
        if (row.oldKind === "removed")
          return [
            <UnifiedLine
              key={row.key}
              prefix="−"
              line={row.oldLine}
              text={row.oldText}
              kind="removed"
              findQuery={findQuery}
              activeFindStart={activeStart("old", row.oldLine)}
            />,
          ];
        if (row.newKind === "added")
          return [
            <UnifiedLine
              key={row.key}
              prefix="+"
              line={row.newLine}
              text={row.newText}
              kind="added"
              findQuery={findQuery}
              activeFindStart={activeStart("new", row.newLine)}
            />,
          ];
        return [
          <UnifiedLine
            key={row.key}
            prefix=" "
            line={row.newLine ?? row.oldLine}
            text={row.newText || row.oldText}
            kind="context"
            findQuery={findQuery}
            activeFindStart={activeStart("new", row.newLine ?? row.oldLine)}
          />,
        ];
      })}
    </div>
  );
}

function UnifiedLine({
  prefix,
  line,
  text,
  kind,
  findQuery,
  activeFindStart,
}: {
  prefix: string;
  line: number | null;
  text: string;
  kind: "added" | "removed" | "context";
  findQuery: string;
  activeFindStart: number | null;
}) {
  const colors =
    kind === "added"
      ? "bg-[color:var(--diff-added-line)] text-[color:var(--diff-added-code)]"
      : kind === "removed"
        ? "bg-[color:var(--diff-removed-bg)] text-[color:var(--diff-removed-code)]"
        : "text-[color:var(--diff-code)]";
  return (
    <div
      className={`grid min-w-max grid-cols-[3rem_1.25rem_minmax(40rem,1fr)] leading-6 ${colors}`}
    >
      <span className="select-none border-r border-[color:var(--diff-border)] px-2 text-right text-[color:var(--diff-gutter)]">
        {line ?? ""}
      </span>
      <span className="select-none text-center">{prefix}</span>
      <code
        className="whitespace-pre pr-4"
        data-diff-side={kind === "removed" ? "old" : "new"}
        data-diff-line={line ?? undefined}
      >
        <DiffFindText
          text={text}
          query={findQuery}
          activeStart={activeFindStart}
        />
      </code>
    </div>
  );
}

function DiffFindText({
  text,
  query,
  activeStart,
}: {
  text: string;
  query: string;
  activeStart: number | null;
}) {
  const starts = findTextMatchStarts(text, query);
  if (!starts.length) return text;
  const fragments: ReactNode[] = [];
  let offset = 0;
  starts.forEach((start, index) => {
    if (start > offset) fragments.push(text.slice(offset, start));
    fragments.push(
      <mark
        key={`${start}:${index}`}
        className={`gitlab-diff-find-match ${start === activeStart ? "is-current" : ""}`}
        data-diff-find-current={start === activeStart || undefined}
      >
        {text.slice(start, start + query.length)}
      </mark>,
    );
    offset = start + query.length;
  });
  if (offset < text.length) fragments.push(text.slice(offset));
  return fragments;
}

function DiffDiscussionThread({
  side,
  line,
  discussions,
}: {
  side: "old" | "new";
  line: number;
  discussions: GitLabDiscussion[];
}) {
  return (
    <section
      className="scrollbar-thin h-full overflow-auto bg-[color:var(--diff-surface)] px-3 py-2 text-[color:var(--diff-code)]"
      aria-label={`Discussion on ${side} line ${line}`}
    >
      <div className="mb-2 flex items-center gap-2 text-[11px] text-[color:var(--diff-muted)]">
        <MessageSquare className="h-3.5 w-3.5" />
        <span>
          {discussions.length}{" "}
          {discussions.length === 1 ? "discussion" : "discussions"} on
        </span>
        <span
          className={`rounded px-1.5 py-0.5 font-mono font-semibold ${side === "new" ? "bg-[color:var(--diff-added-badge)] text-[color:var(--diff-added-badge-fg)]" : "bg-[color:var(--diff-removed-badge)] text-[color:var(--diff-removed-badge-fg)]"}`}
        >
          {side === "new" ? "+" : "−"}
          {line}
        </span>
      </div>
      <div className="space-y-2">
        {discussions.flatMap((discussion) =>
          discussion.notes.map((note, index) => (
            <article
              key={`${discussion.id}:${String(note.id ?? index)}`}
              className="rounded-md border border-[color:var(--diff-border)] bg-[color:var(--diff-background)] px-3 py-2"
            >
              <div className="flex items-center gap-2 text-[11px]">
                <span className="font-semibold text-[color:var(--diff-strong)]">
                  {noteAuthor(note)}
                </span>
                {note.resolved === true && (
                  <span className="text-[color:var(--diff-added)]">
                    Resolved
                  </span>
                )}
              </div>
              <div className="gitlab-markdown mt-1 max-w-none text-xs leading-5 text-[color:var(--diff-code)]">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {commentBody(note)}
                </ReactMarkdown>
              </div>
            </article>
          )),
        )}
      </div>
    </section>
  );
}

function diffPointCoordinate(point: SplitDiffLinePoint) {
  return point.side === "new" ? (point.newLine ?? 0) : (point.oldLine ?? 0);
}

function orderedDiffSelection(
  selection: SplitDiffLineSelection,
): [SplitDiffLinePoint, SplitDiffLinePoint] {
  return diffPointCoordinate(selection.start) <=
    diffPointCoordinate(selection.end)
    ? [selection.start, selection.end]
    : [selection.end, selection.start];
}

function diffPointPosition(point: SplitDiffLinePoint) {
  return {
    ...(point.oldLine != null ? { old_line: point.oldLine } : {}),
    ...(point.newLine != null ? { new_line: point.newLine } : {}),
  };
}

function diffRangeBoundary(point: SplitDiffLinePoint) {
  return { type: point.side, ...diffPointPosition(point) };
}

function formatDiffSelection(selection: SplitDiffLineSelection) {
  const [start, end] = orderedDiffSelection(selection);
  const prefix = start.side === "new" ? "+" : "−";
  const startLine = diffPointCoordinate(start);
  const endLine = diffPointCoordinate(end);
  return startLine === endLine
    ? `${prefix}${startLine}`
    : `${prefix}${startLine} to ${prefix}${endLine}`;
}

function InlineCommentComposer({
  detail,
  diff,
  file,
  selection,
  onPublished,
  onCancel,
}: {
  detail: GitLabMergeRequest;
  diff: GitLabDiff;
  file: GitLabDiffFile;
  selection: SplitDiffLineSelection;
  onPublished: (discussion: GitLabDiscussion) => void;
  onCancel?: () => void;
}) {
  const [body, setBody] = useState("");
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [rangeStart, rangeEnd] = orderedDiffSelection(selection);
  const anchorLine = diffPointCoordinate(rangeEnd);
  const multiLine = diffPointCoordinate(rangeStart) !== anchorLine;
  const positionLabel = formatDiffSelection(selection);
  const insertMarkdown = (before: string, after = "", placeholder = "text") => {
    const element = textarea.current;
    if (!element) return;
    const start = element.selectionStart;
    const end = element.selectionEnd;
    const selected = body.slice(start, end) || placeholder;
    const next = `${body.slice(0, start)}${before}${selected}${after}${body.slice(end)}`;
    setBody(next);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(
        start + before.length,
        start + before.length + selected.length,
      );
    });
  };
  const prefixLines = (prefix: string) => {
    const element = textarea.current;
    if (!element) return;
    const start = element.selectionStart;
    const end = element.selectionEnd;
    const selected = body.slice(start, end) || "text";
    const nextSelection = selected
      .split("\n")
      .map((line) => `${prefix}${line}`)
      .join("\n");
    setBody(`${body.slice(0, start)}${nextSelection}${body.slice(end)}`);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(start, start + nextSelection.length);
    });
  };
  const publish = async (draft: boolean) => {
    try {
      setBusy(true);
      setError(null);
      const discussion = await gitlabClient.createGitLabComment({
        connectionId: detail.connectionId,
        projectId: detail.projectId,
        mergeRequestIid: detail.iid,
        body,
        draft,
        ...(diff.selection.mode === "commit"
          ? { commitSha: diff.refs.headSha }
          : {}),
        position: {
          position_type: "text",
          base_sha: diff.refs.baseSha,
          start_sha: diff.refs.startSha,
          head_sha: diff.refs.headSha,
          old_path: file.oldPath,
          new_path: file.newPath,
          ...diffPointPosition(rangeEnd),
          ...(multiLine
            ? {
                line_range: {
                  start: diffRangeBoundary(rangeStart),
                  end: diffRangeBoundary(rangeEnd),
                },
              }
            : {}),
        },
      });
      onPublished(discussion);
      setBody("");
      onCancel?.();
    } catch (reason) {
      setError(formatError(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-full min-h-0 flex-col bg-[color:var(--diff-surface)] text-[color:var(--diff-code)]">
      <div className="flex h-8 flex-shrink-0 items-center gap-1 border-b border-[color:var(--diff-border)] px-3 text-[11px] text-[color:var(--diff-muted)]">
        Comment on {multiLine ? "lines" : "line"}{" "}
        <span className="rounded bg-[color:var(--diff-added-badge)] px-1.5 py-0.5 font-mono font-semibold text-[color:var(--diff-added-badge-fg)]">
          {positionLabel}
        </span>
      </div>
      <div className="flex h-9 flex-shrink-0 items-center gap-0.5 border-b border-[color:var(--diff-border)] px-2">
        <button
          className={`gitlab-comment-mode ${!preview ? "is-active" : ""}`}
          aria-label="Write comment"
          onClick={() => setPreview(false)}
        >
          <Pencil className="h-3.5 w-3.5" />
          Write
        </button>
        <button
          className={`gitlab-comment-mode ${preview ? "is-active" : ""}`}
          aria-label="Preview comment"
          onClick={() => setPreview(true)}
        >
          <Eye className="h-3.5 w-3.5" />
          Preview
        </button>
        <span className="mx-1 h-4 w-px bg-[color:var(--diff-border)]" />
        <MarkdownButton
          label="Add bold text"
          disabled={preview}
          onClick={() => insertMarkdown("**", "**")}
        >
          <Bold className="h-3.5 w-3.5" />
        </MarkdownButton>
        <MarkdownButton
          label="Add italic text"
          disabled={preview}
          onClick={() => insertMarkdown("_", "_")}
        >
          <Italic className="h-3.5 w-3.5" />
        </MarkdownButton>
        <MarkdownButton
          label="Add strikethrough text"
          disabled={preview}
          onClick={() => insertMarkdown("~~", "~~")}
        >
          <Strikethrough className="h-3.5 w-3.5" />
        </MarkdownButton>
        <MarkdownButton
          label="Insert code"
          disabled={preview}
          onClick={() => insertMarkdown("`", "`", "code")}
        >
          <Code2 className="h-3.5 w-3.5" />
        </MarkdownButton>
        <MarkdownButton
          label="Add a link"
          disabled={preview}
          onClick={() => insertMarkdown("[", "](https://)", "link text")}
        >
          <Link2 className="h-3.5 w-3.5" />
        </MarkdownButton>
        <MarkdownButton
          label="Attach a file"
          disabled={preview || busy}
          onClick={() => {
            setBusy(true);
            void gitlabClient
              .uploadGitLabAttachment(detail.connectionId, detail.projectId)
              .then((attachment) => {
                if (attachment)
                  setBody(
                    (current) =>
                      `${current}${current && !current.endsWith("\n") ? "\n" : ""}${attachment.markdown}`,
                  );
              })
              .catch((reason) => setError(formatError(reason)))
              .finally(() => setBusy(false));
          }}
        >
          <Paperclip className="h-3.5 w-3.5" />
        </MarkdownButton>
        <MarkdownButton
          label="Insert a quote"
          disabled={preview}
          onClick={() => prefixLines("> ")}
        >
          <Quote className="h-3.5 w-3.5" />
        </MarkdownButton>
        <MarkdownButton
          label="Add a bullet list"
          disabled={preview}
          onClick={() => prefixLines("- ")}
        >
          <List className="h-3.5 w-3.5" />
        </MarkdownButton>
        <MarkdownButton
          label="Add a numbered list"
          disabled={preview}
          onClick={() => prefixLines("1. ")}
        >
          <ListOrdered className="h-3.5 w-3.5" />
        </MarkdownButton>
      </div>
      <div className="min-h-0 flex-1 p-2">
        {preview ? (
          <div className="gitlab-markdown scrollbar-thin h-full max-w-none overflow-auto rounded-md border border-[color:var(--diff-border)] bg-[color:var(--diff-background)] px-3 py-2 text-[color:var(--diff-code)]">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {body || "_Nothing to preview._"}
            </ReactMarkdown>
          </div>
        ) : (
          <div className="flex h-full min-h-0 flex-col">
            <GitLabCommentTextarea
              connectionId={detail.connectionId}
              projectId={detail.projectId}
              ref={textarea}
              autoFocus
              className="scrollbar-thin min-h-0 w-full flex-1 resize-none rounded-md border border-[color:var(--diff-border)] bg-[color:var(--diff-background)] px-3 py-2 text-xs leading-5 text-[color:var(--diff-code)] outline-none placeholder:text-[color:var(--diff-gutter)] focus:border-[color:var(--diff-focus)] focus:ring-1 focus:ring-[color:var(--diff-focus)]"
              value={body}
              onValueChange={setBody}
              onKeyDown={(event) => {
                if (
                  (event.metaKey || event.ctrlKey) &&
                  event.key.toLowerCase() === "b"
                ) {
                  event.preventDefault();
                  insertMarkdown("**", "**");
                }
              }}
              placeholder="Write a comment or drag your files here…"
              aria-label="Inline comment"
            />
          </div>
        )}
      </div>
      {error && (
        <div
          className="scrollbar-thin max-h-28 flex-shrink-0 overflow-auto border-t border-[color:var(--diff-error-border)] bg-[color:var(--diff-error-background)] px-3 py-2 text-[11px] leading-4 text-[color:var(--diff-removed-badge-fg)]"
          role="alert"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono">
              {error}
            </span>
            <button
              className="flex-shrink-0 rounded p-0.5 hover:bg-[color:var(--diff-error-hover)]"
              aria-label="Dismiss inline comment error"
              onClick={() => setError(null)}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
      <div className="flex h-12 flex-shrink-0 items-center gap-2 border-t border-[color:var(--diff-border)] px-3">
        <span className="text-[10px] text-[color:var(--diff-muted)]">
          Markdown is supported
        </span>
        <span className="flex-1" />
        {onCancel && (
          <button
            className="secondary-button h-8 border-[color:var(--diff-border)] bg-[color:var(--diff-hover)] text-xs text-[color:var(--diff-code)] hover:bg-[color:var(--diff-border)]"
            onClick={onCancel}
          >
            Cancel
          </button>
        )}
        <button
          className="secondary-button h-8 border-[color:var(--diff-border)] bg-[color:var(--diff-hover)] text-xs text-[color:var(--diff-code)] hover:bg-[color:var(--diff-border)]"
          disabled={busy || !body.trim() || anchorLine <= 0}
          onClick={() => void publish(true)}
        >
          Add to review
        </button>
        <button
          className="primary-button h-8 text-xs"
          disabled={busy || !body.trim() || anchorLine <= 0}
          onClick={() => void publish(false)}
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-3.5 w-3.5" />
          )}
          Add comment now
        </button>
      </div>
    </div>
  );
}

function MarkdownButton({
  label,
  disabled,
  onClick,
  children,
}: React.PropsWithChildren<{
  label: string;
  disabled: boolean;
  onClick: () => void;
}>) {
  return (
    <button
      className="gitlab-comment-tool"
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function ReplyComposer({
  detail,
  discussionId,
  onPublished,
}: {
  detail: GitLabMergeRequest;
  discussionId: string;
  onPublished: (discussion: GitLabDiscussion) => void;
}) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button
        className="secondary-button h-8 text-xs"
        onClick={() => setOpen(true)}
      >
        <MessageSquare className="h-3.5 w-3.5" />
        Reply
      </button>
    );
  return (
    <div className="border-t pt-3">
      <GitLabCommentTextarea
        connectionId={detail.connectionId}
        projectId={detail.projectId}
        className="field min-h-20 resize-y"
        value={body}
        onValueChange={setBody}
        placeholder="Reply to this discussion…"
      />
      <div className="mt-2 flex justify-end gap-2">
        <button
          className="secondary-button h-8 text-xs"
          onClick={() => {
            setOpen(false);
            setBody("");
          }}
        >
          Cancel
        </button>
        <button
          className="primary-button h-8 text-xs"
          disabled={busy || !body.trim()}
          onClick={async () => {
            setBusy(true);
            try {
              const result = await gitlabClient.createGitLabComment({
                connectionId: detail.connectionId,
                projectId: detail.projectId,
                mergeRequestIid: detail.iid,
                parentDiscussionId: discussionId,
                body,
              });
              onPublished(result);
              setOpen(false);
              setBody("");
            } finally {
              setBusy(false);
            }
          }}
        >
          Reply
        </button>
      </div>
    </div>
  );
}

function CommentComposer({
  detail,
  onPublished,
}: {
  detail: GitLabMergeRequest;
  onPublished: (discussion: GitLabDiscussion) => void;
}) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quickActionsOpen, setQuickActionsOpen] = useState(false);
  const publish = async (draft: boolean) => {
    try {
      setBusy(true);
      setError(null);
      const discussion = await gitlabClient.createGitLabComment({
        connectionId: detail.connectionId,
        projectId: detail.projectId,
        mergeRequestIid: detail.iid,
        body,
        draft,
      });
      setBody("");
      onPublished(discussion);
    } catch (reason) {
      setError(formatError(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="mt-6 rounded-xl border bg-card p-4">
      <label className="text-sm font-medium">
        Add an overview comment
        <GitLabCommentTextarea
          connectionId={detail.connectionId}
          projectId={detail.projectId}
          className="field mt-2 min-h-28 resize-y"
          value={body}
          onValueChange={setBody}
          placeholder="Write a review comment…"
        />
      </label>
      {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
      {quickActionsOpen && (
        <div className="mt-2 rounded-lg border bg-muted/20 p-3 text-xs text-muted-foreground">
          Documented GitLab quick actions include <code>/assign</code>,{" "}
          <code>/label</code>, <code>/milestone</code>, <code>/draft</code>,{" "}
          <code>/ready</code>, <code>/close</code>, <code>/reopen</code>, and{" "}
          <code>/subscribe</code>. GitLab validates permissions when the comment
          is published.
        </div>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <button
          className="secondary-button mr-auto"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void gitlabClient
              .uploadGitLabAttachment(detail.connectionId, detail.projectId)
              .then((attachment) => {
                if (attachment)
                  setBody(
                    (current) =>
                      `${current}${current && !current.endsWith("\n") ? "\n" : ""}${attachment.markdown}`,
                  );
              })
              .catch((reason) => setError(formatError(reason)))
              .finally(() => setBusy(false));
          }}
        >
          <Paperclip className="h-4 w-4" /> Attach
        </button>
        <button
          className="secondary-button"
          disabled={busy}
          onClick={() => setQuickActionsOpen((value) => !value)}
        >
          / Quick actions
        </button>
        <button
          className="secondary-button"
          disabled={busy || !body.trim()}
          onClick={() => void publish(true)}
        >
          Add to review
        </button>
        <button
          className="primary-button"
          disabled={busy || !body.trim()}
          onClick={() => void publish(false)}
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}Publish to
          GitLab
        </button>
      </div>
    </section>
  );
}

function MergeRequestEditDialog({
  detail,
  busy,
  onClose,
  onSave,
}: {
  detail: GitLabMergeRequest;
  busy: boolean;
  onClose: () => void;
  onSave: (input: GitLabMergeRequestUpdateInput) => Promise<void>;
}) {
  const [title, setTitle] = useState(detail.title);
  const [description, setDescription] = useState(detail.description ?? "");
  const [targetBranch, setTargetBranch] = useState(detail.targetBranch);
  const [labels, setLabels] = useState(
    detail.labels
      .map((label) => (typeof label === "string" ? label : label.name))
      .join(", "),
  );
  const [milestoneId, setMilestoneId] = useState(detail.milestone?.id ?? "");
  const [availableLabels, setAvailableLabels] = useState<GitLabLabel[]>([]);
  const [availableMilestones, setAvailableMilestones] = useState<
    GitLabMilestone[]
  >([]);
  const [squash, setSquash] = useState(detail.squash ?? false);
  const [removeSourceBranch, setRemoveSourceBranch] = useState(
    detail.removeSourceBranch ?? false,
  );
  const [discussionLocked, setDiscussionLocked] = useState(
    detail.discussionLocked ?? false,
  );
  const [mergeAfter, setMergeAfter] = useState(
    detail.mergeAfter ? detail.mergeAfter.slice(0, 16) : "",
  );
  const [clearMergeAfter, setClearMergeAfter] = useState(false);
  const currentLabels = detail.labels.map((label) =>
    typeof label === "string" ? label : label.name,
  );
  const nextLabels = labels
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const addLabels = nextLabels.filter(
    (label) => !currentLabels.includes(label),
  );
  const removeLabels = currentLabels.filter(
    (label) => !nextLabels.includes(label),
  );
  useEffect(() => {
    let active = true;
    void Promise.all([
      gitlabClient.listGitLabProjectLabels(
        detail.connectionId,
        detail.projectId,
      ),
      gitlabClient.listGitLabProjectMilestones(
        detail.connectionId,
        detail.projectId,
      ),
    ])
      .then(([projectLabels, projectMilestones]) => {
        if (!active) return;
        setAvailableLabels(projectLabels);
        setAvailableMilestones(projectMilestones);
      })
      .catch(() => {
        // Keep the text fallbacks usable on instances that hide either API.
      });
    return () => {
      active = false;
    };
  }, [detail.connectionId, detail.projectId]);

  const toggleLabel = (name: string) => {
    const values = labels
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    setLabels(
      (values.includes(name)
        ? values.filter((value) => value !== name)
        : [...values, name]
      ).join(", "),
    );
  };
  return (
    <div
      className="modal-backdrop z-[80]"
      role="dialog"
      aria-modal="true"
      aria-label="Edit merge request"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-card max-w-3xl">
        <div className="flex items-start">
          <div>
            <h2 className="text-lg font-semibold">Edit merge request</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Changes are published directly to GitLab and refreshed afterward.
            </p>
          </div>
          <span className="flex-1" />
          <button
            className="icon-button"
            aria-label="Close merge request editor"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <label className="block text-sm font-medium md:col-span-2">
            Title
            <input
              autoFocus
              className="field mt-1"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="block text-sm font-medium md:col-span-2">
            Description
            <textarea
              className="field mt-1 min-h-52 resize-y"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <label className="block text-sm font-medium">
            Target branch
            <input
              className="field mt-1 font-mono"
              value={targetBranch}
              onChange={(event) => setTargetBranch(event.target.value)}
            />
          </label>
          <label className="block text-sm font-medium">
            Labels
            <input
              className="field mt-1"
              value={labels}
              onChange={(event) => setLabels(event.target.value)}
              placeholder="comma-separated labels"
            />
            {availableLabels.length > 0 && (
              <span className="mt-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                {availableLabels.map((label) => {
                  const selected = nextLabels.includes(label.name);
                  return (
                    <button
                      key={label.id}
                      type="button"
                      className={`rounded-full border px-2 py-0.5 text-xs ${
                        selected ? "ring-2 ring-primary/40" : "opacity-70"
                      }`}
                      style={{
                        backgroundColor: `${label.color}22`,
                        borderColor: label.color,
                        color: label.textColor ?? undefined,
                      }}
                      aria-pressed={selected}
                      onClick={() => toggleLabel(label.name)}
                    >
                      {label.name}
                    </button>
                  );
                })}
              </span>
            )}
          </label>
          <label className="block text-sm font-medium">
            Milestone
            {availableMilestones.length > 0 ? (
              <select
                className="field mt-1"
                value={milestoneId}
                onChange={(event) => setMilestoneId(event.target.value)}
              >
                <option value="">Leave unchanged</option>
                <option value="0">No milestone</option>
                {availableMilestones.map((milestone) => (
                  <option key={milestone.id} value={milestone.id}>
                    {milestone.title}
                    {milestone.state !== "active"
                      ? ` (${milestone.state})`
                      : ""}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className="field mt-1"
                value={milestoneId}
                onChange={(event) => setMilestoneId(event.target.value)}
                placeholder="Milestone ID; 0 removes it"
              />
            )}
          </label>
          <div className="space-y-2 rounded-lg border p-3">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={squash}
                onChange={(event) => setSquash(event.target.checked)}
              />
              Squash commits
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={removeSourceBranch}
                onChange={(event) =>
                  setRemoveSourceBranch(event.target.checked)
                }
              />
              Remove source branch
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={discussionLocked}
                onChange={(event) => setDiscussionLocked(event.target.checked)}
              />
              Lock discussion
            </label>
          </div>
          <label className="block text-sm font-medium md:col-span-2">
            Scheduled merge
            <input
              type="datetime-local"
              className="field mt-1"
              value={mergeAfter}
              disabled={clearMergeAfter}
              onChange={(event) => {
                setMergeAfter(event.target.value);
                setClearMergeAfter(false);
              }}
            />
            {detail.mergeAfter && (
              <span className="mt-2 flex items-center gap-2 text-xs font-normal text-muted-foreground">
                <input
                  type="checkbox"
                  checked={clearMergeAfter}
                  onChange={(event) => setClearMergeAfter(event.target.checked)}
                />
                Remove the current GitLab merge schedule
              </span>
            )}
          </label>
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <button
            className="secondary-button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="primary-button"
            disabled={busy || !title.trim() || !targetBranch.trim()}
            onClick={() =>
              void onSave({
                connectionId: detail.connectionId,
                projectId: detail.projectId,
                mergeRequestIid: detail.iid,
                title,
                description,
                targetBranch,
                addLabels,
                removeLabels,
                ...(milestoneId !== "" ? { milestoneId } : {}),
                squash,
                removeSourceBranch,
                discussionLocked,
                ...(clearMergeAfter
                  ? { clearMergeAfter: true }
                  : mergeAfter
                    ? { mergeAfter: new Date(mergeAfter).toISOString() }
                    : {}),
              })
            }
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}Save changes
          </button>
        </div>
      </div>
    </div>
  );
}

function ConnectionDialog({
  existing,
  onClose,
  onSaved,
}: {
  existing?: GitLabConnection;
  onClose: () => void;
  onSaved: (connection: GitLabConnection) => Promise<void>;
}) {
  const [displayName, setDisplayName] = useState(
    existing?.displayName ?? "GitLab",
  );
  const [baseUrl, setBaseUrl] = useState(
    existing?.baseUrl ?? "https://gitlab.com",
  );
  const [authMethod, setAuthMethod] = useState<"token" | "web">(
    existing && !existing.hasToken ? "web" : "token",
  );
  const [token, setToken] = useState("");
  const [webConnection, setWebConnection] = useState<GitLabConnection | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!webConnection) return;
    let canceled = false;
    let timer: number | undefined;
    const checkSession = async () => {
      try {
        await gitlabClient.testGitLabConnection(webConnection.id);
        if (!canceled) await onSaved(webConnection);
        return;
      } catch {
        if (!canceled) {
          timer = window.setTimeout(() => void checkSession(), 1_000);
        }
      }
    };
    timer = window.setTimeout(() => void checkSession(), 500);
    return () => {
      canceled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [onSaved, webConnection]);
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="GitLab connection"
    >
      <div className="modal-card max-w-lg">
        <div className="flex items-start">
          <div>
            <h2 className="text-lg font-semibold">
              {existing ? "Edit GitLab connection" : "Add GitLab connection"}
            </h2>
          </div>
          <span className="flex-1" />
          <button
            className="icon-button"
            aria-label="Close GitLab connection"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 space-y-4">
          <label className="block text-sm font-medium">
            Name
            <input
              className="field mt-1"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </label>
          <label className="block text-sm font-medium">
            GitLab address
            <input
              className="field mt-1"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="https://gitlab.example.com"
            />
          </label>
          <fieldset>
            <legend className="text-sm font-medium">Authentication</legend>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="flex cursor-pointer gap-2 rounded-xl border p-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                <input
                  type="radio"
                  name="gitlab-authentication"
                  value="token"
                  checked={authMethod === "token"}
                  onChange={() => {
                    setAuthMethod("token");
                    setWebConnection(null);
                    setError(null);
                  }}
                />
                <span>
                  <span className="block font-medium">Access token</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Store an encrypted personal access token.
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer gap-2 rounded-xl border p-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                <input
                  type="radio"
                  name="gitlab-authentication"
                  value="web"
                  checked={authMethod === "web"}
                  onChange={() => {
                    setAuthMethod("web");
                    setError(null);
                  }}
                />
                <span>
                  <span className="block font-medium">Web login</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Use GitLab's signed-in web session.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>
          {authMethod === "token" ? (
            <label className="block text-sm font-medium">
              Access token
              <input
                className="field mt-1"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder={
                  existing?.hasToken
                    ? "Leave blank to keep current token"
                    : "glpat-…"
                }
              />
            </label>
          ) : (
            <div className="rounded-xl border bg-muted/20 p-3 text-sm">
              <p>
                MiaoGit uses the signed-in web session for GitLab pages and API
                requests. Local diffs fetch repository objects with your system
                SSH configuration and SSH agent. Configure an SSH key for this
                GitLab host, or add a separate token connection with
                read_repository access.
              </p>
              {webConnection && (
                <button
                  className="secondary-button mt-3 h-8 text-xs"
                  disabled={busy}
                  onClick={() =>
                    void gitlabClient.startGitLabWebLogin(webConnection.id)
                  }
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open sign-in again
                </button>
              )}
            </div>
          )}
        </div>
        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
        <div className="mt-6 flex justify-end gap-2">
          <button className="secondary-button" onClick={onClose}>
            Cancel
          </button>
          <button
            className="primary-button"
            disabled={
              busy ||
              !displayName.trim() ||
              !baseUrl.trim() ||
              (authMethod === "token" && !existing?.hasToken && !token.trim())
            }
            onClick={async () => {
              try {
                setBusy(true);
                setError(null);
                if (authMethod === "web") {
                  if (webConnection) {
                    await gitlabClient.testGitLabConnection(webConnection.id);
                    await onSaved(webConnection);
                    return;
                  }
                  const saved = await gitlabClient.saveGitLabConnection({
                    id: existing?.id,
                    displayName,
                    baseUrl,
                    useWebSession: true,
                    enabled: existing?.enabled ?? true,
                  });
                  await gitlabClient.startGitLabWebLogin(saved.id);
                  setWebConnection(saved);
                  return;
                }
                const saved = await gitlabClient.saveGitLabConnection({
                  id: existing?.id,
                  displayName,
                  baseUrl,
                  token: token || undefined,
                  useWebSession: false,
                  enabled: existing?.enabled ?? true,
                });
                await gitlabClient.testGitLabConnection(saved.id);
                await onSaved(saved);
              } catch (reason) {
                setError(formatError(reason));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {authMethod === "web"
              ? webConnection
                ? "Check sign-in"
                : "Open GitLab sign-in"
              : "Save and test"}
          </button>
        </div>
      </div>
    </div>
  );
}

function GitLabSettings({
  connections,
  preferences,
  onClose,
  onEdit,
  onDelete,
  onSave,
}: {
  connections: GitLabConnection[];
  preferences: GitLabNotificationPreferences;
  onClose: () => void;
  onEdit: (connection: GitLabConnection) => void;
  onDelete: (connection: GitLabConnection) => Promise<void>;
  onSave: (preferences: GitLabNotificationPreferences) => Promise<void>;
}) {
  const [value, setValue] = useState(preferences);
  const [busy, setBusy] = useState(false);
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="GitLab settings"
    >
      <div className="modal-card max-w-2xl">
        <div className="flex items-start">
          <div>
            <h2 className="text-lg font-semibold">GitLab settings</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Manage local connections and new-MR notifications.
            </p>
          </div>
          <span className="flex-1" />
          <button
            className="icon-button"
            aria-label="Close GitLab settings"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <section className="mt-5 space-y-2">
          {connections.map((connection) => (
            <div
              key={connection.id}
              className="flex items-center gap-3 rounded-xl border p-3"
            >
              <span
                className={`grid h-8 w-8 place-items-center rounded-lg ${connection.authState === "ready" ? "bg-emerald-500/10 text-emerald-600" : "bg-amber-500/10 text-amber-600"}`}
              >
                {connection.authState === "ready" ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <GitMerge className="h-4 w-4" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {connection.displayName}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {connection.baseUrl} ·{" "}
                  {connection.remoteUsername ?? connection.authState} ·{" "}
                  {connection.hasToken ? "token" : "web login"}
                </p>
              </div>
              <button
                className="secondary-button h-8 text-xs"
                onClick={() => onEdit(connection)}
              >
                Edit
              </button>
              <button
                className="icon-button h-8 w-8 text-destructive"
                aria-label={`Delete ${connection.displayName}`}
                onClick={() => {
                  if (
                    confirm(
                      `Delete GitLab connection “${connection.displayName}”?`,
                    )
                  )
                    void onDelete(connection);
                }}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </section>
        <section className="mt-6 rounded-xl border p-4">
          <h3 className="font-medium">Notifications</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            MiaoGit establishes a baseline, then notifies for every new merge
            request visible to each connection. Watching a project also includes
            its later updates and discussions.
          </p>
          <label className="mt-3 flex items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={value.nativeEnabled}
              onChange={(event) =>
                setValue({ ...value, nativeEnabled: event.target.checked })
              }
            />
            Native notifications
          </label>
          <label className="mt-3 flex items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={value.showPrivateDetails}
              onChange={(event) =>
                setValue({ ...value, showPrivateDetails: event.target.checked })
              }
            />
            Show project and MR number in native notifications
          </label>
          <label className="mt-3 flex items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={value.suppressWhileFocused}
              onChange={(event) =>
                setValue({
                  ...value,
                  suppressWhileFocused: event.target.checked,
                })
              }
            />
            Suppress native notifications while MiaoGit is focused
          </label>
          <label className="mt-4 block text-sm font-medium">
            Polling interval
            <select
              className="field mt-1"
              value={value.pollIntervalSeconds}
              onChange={(event) =>
                setValue({
                  ...value,
                  pollIntervalSeconds: Number(event.target.value),
                })
              }
            >
              <option value={60}>1 minute</option>
              <option value={120}>2 minutes</option>
              <option value={300}>5 minutes</option>
              <option value={900}>15 minutes</option>
            </select>
          </label>
        </section>
        <div className="mt-6 flex justify-end gap-2">
          <button className="secondary-button" onClick={onClose}>
            Cancel
          </button>
          <button
            className="primary-button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave(value);
                onClose();
              } finally {
                setBusy(false);
              }
            }}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

function EmptyGitLab({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="grid min-h-0 flex-1 place-items-center p-6">
      <div className="max-w-md text-center">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-muted">
          <GitMerge className="h-7 w-7" />
        </span>
        <h2 className="mt-4 text-lg font-semibold">Connect GitLab</h2>
        <button className="primary-button mx-auto mt-5" onClick={onAdd}>
          <Plus className="h-4 w-4" />
          Add connection
        </button>
      </div>
    </div>
  );
}
function Loading({ label }: { label: string }) {
  return (
    <div className="grid h-full min-h-40 place-items-center text-sm text-muted-foreground">
      <span className="flex items-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        {label}
      </span>
    </div>
  );
}
function MergeRequestFilter({
  compact = false,
  scopes,
  states,
  counts,
  onScopesChange,
  onStatesChange,
}: {
  compact?: boolean;
  scopes: GitLabMergeRequestScope[];
  states: MergeRequestListState[];
  counts: Partial<Record<MergeRequestListState, number>>;
  onScopesChange: (value: GitLabMergeRequestScope[]) => void;
  onStatesChange: (value: MergeRequestListState[]) => void;
}) {
  const root = useRef<HTMLDetailsElement>(null);
  const selectedScopes = new Set(scopes);
  const selectedStates = new Set(states);
  useEffect(() => {
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (root.current?.open && !root.current.contains(event.target as Node))
        root.current.open = false;
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && root.current?.open)
        root.current.open = false;
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);
  const toggleScope = (scope: GitLabMergeRequestScope, checked: boolean) => {
    if (scope === "all") {
      onScopesChange(checked ? ["all"] : []);
      return;
    }
    const personal = scopes.filter((item) => item !== "all");
    onScopesChange(
      checked
        ? [...new Set([...personal, scope])]
        : personal.filter((item) => item !== scope),
    );
  };
  return (
    <details ref={root} className="relative">
      <summary
        className="secondary-button h-9 cursor-pointer list-none"
        aria-label="Filter merge requests"
      >
        <ListFilter className="h-4 w-4" />
        {!compact && "Filters"}
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
          {scopes.length + states.length}/
          {MERGE_REQUEST_SCOPES.length + MERGE_REQUEST_LIST_STATES.length}
        </span>
      </summary>
      <div
        className="absolute right-0 top-11 z-40 w-72 rounded-xl border bg-popover p-2 shadow-xl"
        role="group"
        aria-label="Merge request filters"
      >
        <section role="group" aria-label="Responsibility filters">
          <div className="px-2 pb-1.5 pt-1">
            <p className="text-xs font-semibold text-foreground">
              Responsibility
            </p>
            <p className="text-[10px] leading-4 text-muted-foreground">
              Personal scopes are combined.
            </p>
          </div>
          {MERGE_REQUEST_SCOPES.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-start gap-3 rounded-lg px-2 py-2 hover:bg-accent"
            >
              <input
                className="mt-0.5"
                type="checkbox"
                aria-label={option.label}
                checked={selectedScopes.has(option.value)}
                onChange={(event) =>
                  toggleScope(option.value, event.target.checked)
                }
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium">
                  {option.label}
                </span>
                <span className="block text-[11px] leading-4 text-muted-foreground">
                  {option.description}
                </span>
              </span>
            </label>
          ))}
        </section>
        <section
          className="mt-2 border-t pt-2"
          role="group"
          aria-label="Status filters"
        >
          <div className="px-2 pb-1.5 pt-1">
            <p className="text-xs font-semibold text-foreground">Status</p>
            <p className="text-[10px] leading-4 text-muted-foreground">
              Applied to the combined responsibility results.
            </p>
          </div>
          {MERGE_REQUEST_LIST_STATES.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-sm hover:bg-accent"
            >
              <input
                type="checkbox"
                aria-label={option.label}
                checked={selectedStates.has(option.value)}
                onChange={(event) =>
                  onStatesChange(
                    event.target.checked
                      ? [...states, option.value]
                      : states.filter((item) => item !== option.value),
                  )
                }
              />
              <span
                className={`rounded-full border px-2 py-1 text-[11px] font-medium leading-none ${option.colors}`}
              >
                {option.label}
              </span>
              {counts[option.value] != null && (
                <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                  {counts[option.value]}
                </span>
              )}
            </label>
          ))}
        </section>
      </div>
    </details>
  );
}
function DetailTabButton({
  active,
  children,
  onClick,
}: React.PropsWithChildren<{ active: boolean; onClick: () => void }>) {
  return (
    <button
      role="tab"
      aria-selected={active}
      className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-3 text-sm ${active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
function TabCount({ value }: { value: number }) {
  return value > 0 ? (
    <span className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-muted px-1.5 text-[11px] font-semibold leading-none text-muted-foreground">
      {value}
    </span>
  ) : null;
}
function MergeRequestStateBadge({
  state,
  draft = false,
  decorative = false,
}: {
  state: string;
  draft?: boolean;
  decorative?: boolean;
}) {
  const normalized = state.toLowerCase();
  const [label, colors] =
    draft && normalized === "opened"
      ? [
          "Draft",
          "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
        ]
      : normalized === "opened"
        ? [
            "Open",
            "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
          ]
        : normalized === "merged"
          ? [
              "Merged",
              "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300",
            ]
          : normalized === "closed"
            ? [
                "Closed",
                "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300",
              ]
            : [
                state.replaceAll("_", " "),
                "border-border bg-muted text-muted-foreground",
              ];
  return (
    <span
      role={decorative ? undefined : "status"}
      aria-label={decorative ? undefined : `Merge request state: ${label}`}
      className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none ${colors}`}
    >
      {label}
    </span>
  );
}
function displayMergeRequestTitle(title: string) {
  return title.replace(/^(?:\s*(?:draft|wip)\s*:\s*)+/i, "").trim() || title;
}

function safeGitLabColor(value: string) {
  return /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}
function mrKey(value: GitLabMergeRequest) {
  return `${value.projectId}:${value.iid}`;
}

function parseMergeRequestKey(value: string) {
  const separator = value.lastIndexOf(":");
  if (separator <= 0 || separator === value.length - 1) return null;
  return {
    projectId: value.slice(0, separator),
    iid: value.slice(separator + 1),
  };
}

function readGitLabWorkspaceLocation(): GitLabWorkspaceLocation | null {
  try {
    const value = JSON.parse(
      localStorage.getItem(GITLAB_WORKSPACE_LOCATION_KEY) ?? "null",
    ) as Partial<GitLabWorkspaceLocation> | null;
    if (
      !value ||
      typeof value.connectionId !== "string" ||
      !isDetailTab(value.tab)
    )
      return null;
    return {
      connectionId: value.connectionId,
      ...(typeof value.mergeRequestKey === "string"
        ? { mergeRequestKey: value.mergeRequestKey }
        : {}),
      tab: value.tab,
      listScrollTop:
        typeof value.listScrollTop === "number" &&
        Number.isFinite(value.listScrollTop) &&
        value.listScrollTop >= 0
          ? value.listScrollTop
          : 0,
    };
  } catch {
    return null;
  }
}

function writeGitLabWorkspaceLocation(value: GitLabWorkspaceLocation) {
  localStorage.setItem(GITLAB_WORKSPACE_LOCATION_KEY, JSON.stringify(value));
}

function isDetailTab(value: unknown): value is DetailTab {
  return (
    value === "overview" ||
    value === "commits" ||
    value === "pipelines" ||
    value === "changes" ||
    value === "discussions"
  );
}
function buildMergeRequestQuery({
  visibleStates,
  searchQuery,
  orderBy,
  sortDirection,
  page,
  perPage,
}: {
  visibleStates: MergeRequestListState[];
  searchQuery: string;
  orderBy: GitLabMergeRequestOrder;
  sortDirection: "asc" | "desc";
  page: number;
  perPage: number;
}) {
  const states = new Set(visibleStates);
  const hasOpen = states.has("opened");
  const hasDraft = states.has("draft");
  const hasMerged = states.has("merged");
  const hasClosed = states.has("closed");
  const openOnly = (hasOpen || hasDraft) && !hasMerged && !hasClosed;
  const state = openOnly
    ? "opened"
    : hasMerged && !hasClosed && !hasOpen && !hasDraft
      ? "merged"
      : hasClosed && !hasMerged && !hasOpen && !hasDraft
        ? "closed"
        : "all";
  const draft = openOnly && hasOpen !== hasDraft ? hasDraft : undefined;
  const parsed = parseMergeRequestSearch(searchQuery);
  return {
    state,
    draft,
    search: parsed.text || undefined,
    searchIn: ["title", "description"] as Array<"title" | "description">,
    ...parsed.filters,
    orderBy,
    sort: sortDirection,
    page,
    perPage,
  } as const;
}
async function listMergeRequestsForScopes(
  connectionId: string,
  query: GitLabMergeRequestQuery,
  scopes: GitLabMergeRequestScope[],
) {
  if (!scopes.length) {
    return {
      items: [],
      pageInfo: {
        page: query.page ?? 1,
        perPage: query.perPage ?? 50,
        total: 0,
        totalPages: 0,
        nextPage: null,
        previousPage: null,
      },
      freshness: "live" as const,
      syncedAt: new Date().toISOString(),
    };
  }
  const normalizedScopes = scopes.includes("all") ? ["all" as const] : scopes;
  const pages = await Promise.all(
    normalizedScopes.map((scope) =>
      gitlabClient.listGitLabMergeRequestPage(connectionId, {
        ...query,
        scope,
      }),
    ),
  );
  if (pages.length === 1) return pages[0];
  const unique = new Map<string, GitLabMergeRequest>();
  pages.forEach((page) =>
    page.items.forEach((item) => unique.set(mrKey(item), item)),
  );
  const items = sortMergeRequests(
    [...unique.values()],
    query.orderBy ?? "updated_at",
    query.sort ?? "desc",
  );
  const page = query.page ?? 1;
  const perPage = query.perPage ?? 50;
  const hasNext = pages.some((result) => Boolean(result.pageInfo.nextPage));
  const hasPrevious = page > 1;
  return {
    items,
    pageInfo: {
      page,
      perPage,
      total: null,
      totalPages: null,
      nextPage: hasNext ? page + 1 : null,
      previousPage: hasPrevious ? page - 1 : null,
    },
    freshness: pages.every((result) => result.freshness === "live")
      ? ("live" as const)
      : pages.some((result) => result.freshness === "offline")
        ? ("offline" as const)
        : ("cached" as const),
    syncedAt: pages
      .map((result) => result.syncedAt)
      .sort()
      .at(-1) as string,
  };
}
async function countMergeRequestsForScopes(
  connectionId: string,
  query: GitLabMergeRequestQuery,
  scopes: GitLabMergeRequestScope[],
  username?: string | null,
) {
  if (!scopes.length) return 0;
  const normalizedScopes = scopes.includes("all") ? ["all" as const] : scopes;
  const pages = await Promise.all(
    normalizedScopes.map((scope) =>
      gitlabClient.listGitLabMergeRequestPage(connectionId, {
        ...query,
        scope,
      }),
    ),
  );
  const totals = pages.map((page) => page.pageInfo.total ?? page.items.length);
  let total = totals.reduce((sum, value) => sum + value, 0);
  if (
    username &&
    normalizedScopes.includes("created_by_me") &&
    normalizedScopes.includes("assigned_to_me")
  ) {
    const overlap = await gitlabClient.listGitLabMergeRequestPage(
      connectionId,
      {
        ...query,
        scope: "created_by_me",
        assigneeUsername: username,
      },
    );
    total -= overlap.pageInfo.total ?? overlap.items.length;
  }
  return Math.max(0, total);
}
function sortMergeRequests(
  items: GitLabMergeRequest[],
  orderBy: GitLabMergeRequestOrder,
  direction: "asc" | "desc",
) {
  const multiplier = direction === "asc" ? 1 : -1;
  const value = (item: GitLabMergeRequest) => {
    if (orderBy === "title") return item.title.toLocaleLowerCase();
    if (orderBy === "created_at") return item.createdAt;
    if (orderBy === "merged_at") return item.mergedAt ?? "";
    if (orderBy === "milestone_due") return item.milestone?.dueDate ?? "";
    if (orderBy === "popularity") return item.upvotes ?? 0;
    return item.updatedAt;
  };
  return items.sort((left, right) => {
    const leftValue = value(left);
    const rightValue = value(right);
    if (leftValue < rightValue) return -1 * multiplier;
    if (leftValue > rightValue) return multiplier;
    return mrKey(left).localeCompare(mrKey(right));
  });
}
function filterMergeRequests(
  items: GitLabMergeRequest[],
  query: string,
  visibleStates: MergeRequestListState[],
  visibleScopes: GitLabMergeRequestScope[],
  username?: string | null,
) {
  const states = new Set(visibleStates);
  const scopes = new Set(visibleScopes);
  const parsed = parseMergeRequestSearch(query);
  const normalized = parsed.text.toLocaleLowerCase();
  const number = normalized.replace(/^!/, "");
  return items.filter(
    (item) =>
      states.has(mergeRequestListState(item)) &&
      scopes.size > 0 &&
      (scopes.has("all") ||
        !username ||
        (Boolean(username) &&
          ((scopes.has("created_by_me") &&
            String(item.author.username ?? "").toLocaleLowerCase() ===
              username?.toLocaleLowerCase()) ||
            (scopes.has("assigned_to_me") &&
              (item.assignees ?? []).some(
                (user) =>
                  user.username.toLocaleLowerCase() ===
                  username?.toLocaleLowerCase(),
              ))))) &&
      (!parsed.filters.authorUsername ||
        String(item.author.username ?? "").toLocaleLowerCase() ===
          parsed.filters.authorUsername.toLocaleLowerCase()) &&
      (!parsed.filters.assigneeUsername ||
        (item.assignees ?? []).some(
          (user) =>
            user.username.toLocaleLowerCase() ===
            parsed.filters.assigneeUsername?.toLocaleLowerCase(),
        )) &&
      (!parsed.filters.reviewerUsername ||
        item.reviewers.some(
          (user) =>
            user.username.toLocaleLowerCase() ===
            parsed.filters.reviewerUsername?.toLocaleLowerCase(),
        )) &&
      (!parsed.filters.sourceBranch ||
        item.sourceBranch === parsed.filters.sourceBranch) &&
      (!parsed.filters.targetBranch ||
        item.targetBranch === parsed.filters.targetBranch) &&
      (!parsed.filters.milestone ||
        item.milestone?.title === parsed.filters.milestone) &&
      (!(parsed.filters.labels?.length ?? 0) ||
        parsed.filters.labels?.every((name) =>
          item.labels.some((label) =>
            (typeof label === "string" ? label : label.name)
              .toLocaleLowerCase()
              .includes(name.toLocaleLowerCase()),
          ),
        )) &&
      (!normalized ||
        [
          item.title,
          item.projectPath,
          item.iid,
          `!${item.iid}`,
          authorName(item),
        ].some((value) => value.toLocaleLowerCase().includes(normalized)) ||
        item.iid === number),
  );
}

function parseMergeRequestSearch(query: string): {
  text: string;
  filters: Pick<
    GitLabMergeRequestQuery,
    | "authorUsername"
    | "assigneeUsername"
    | "reviewerUsername"
    | "labels"
    | "milestone"
    | "sourceBranch"
    | "targetBranch"
  >;
} {
  const filters: ReturnType<typeof parseMergeRequestSearch>["filters"] = {};
  const labels: string[] = [];
  const text = query
    .replace(
      /\b(author|assignee|reviewer|label|milestone|source|target):(?:"([^"]+)"|(\S+))/gi,
      (
        _match,
        rawKey: string,
        quoted: string | undefined,
        plain: string | undefined,
      ) => {
        const value = (quoted ?? plain ?? "").trim();
        const key = rawKey.toLocaleLowerCase();
        if (key === "author") filters.authorUsername = value;
        else if (key === "assignee") filters.assigneeUsername = value;
        else if (key === "reviewer") filters.reviewerUsername = value;
        else if (key === "label") labels.push(value);
        else if (key === "milestone") filters.milestone = value;
        else if (key === "source") filters.sourceBranch = value;
        else if (key === "target") filters.targetBranch = value;
        return " ";
      },
    )
    .replace(/\s+/g, " ")
    .trim();
  if (labels.length) filters.labels = labels;
  return { text, filters };
}
function mergeRequestListState(
  item: GitLabMergeRequest,
): MergeRequestListState {
  const state = item.state.toLowerCase();
  if (item.draft && state === "opened") return "draft";
  if (state === "merged") return "merged";
  if (state === "closed") return "closed";
  return "opened";
}
function readVisibleMergeRequestStates(): MergeRequestListState[] {
  try {
    const stored = JSON.parse(
      localStorage.getItem(MERGE_REQUEST_STATE_FILTER_KEY) ?? "null",
    );
    if (!Array.isArray(stored)) return DEFAULT_VISIBLE_MERGE_REQUEST_STATES;
    const states = MERGE_REQUEST_LIST_STATES.map((item) => item.value).filter(
      (item) => stored.includes(item),
    );
    return states.length || stored.length === 0
      ? states
      : DEFAULT_VISIBLE_MERGE_REQUEST_STATES;
  } catch {
    return DEFAULT_VISIBLE_MERGE_REQUEST_STATES;
  }
}
function writeVisibleMergeRequestStates(value: MergeRequestListState[]) {
  localStorage.setItem(MERGE_REQUEST_STATE_FILTER_KEY, JSON.stringify(value));
}
function readVisibleMergeRequestScopes(): GitLabMergeRequestScope[] {
  try {
    const stored = JSON.parse(
      localStorage.getItem(MERGE_REQUEST_SCOPE_FILTER_KEY) ?? "null",
    );
    if (!Array.isArray(stored)) return DEFAULT_VISIBLE_MERGE_REQUEST_SCOPES;
    const scopes = MERGE_REQUEST_SCOPES.map((item) => item.value).filter(
      (item) => stored.includes(item),
    );
    if (scopes.includes("all")) return ["all"];
    return scopes.length || stored.length === 0
      ? scopes
      : DEFAULT_VISIBLE_MERGE_REQUEST_SCOPES;
  } catch {
    return DEFAULT_VISIBLE_MERGE_REQUEST_SCOPES;
  }
}
function writeVisibleMergeRequestScopes(value: GitLabMergeRequestScope[]) {
  localStorage.setItem(MERGE_REQUEST_SCOPE_FILTER_KEY, JSON.stringify(value));
}
function readDiffViewMode(): "side-by-side" | "unified" {
  return localStorage.getItem(GITLAB_DIFF_VIEW_MODE_KEY) === "unified"
    ? "unified"
    : "side-by-side";
}
function readDiffFileBrowserWidth() {
  const raw = localStorage.getItem(GITLAB_DIFF_FILE_BROWSER_WIDTH_KEY);
  if (raw == null) return DEFAULT_DIFF_FILE_BROWSER_WIDTH;
  const stored = Number(raw);
  if (!Number.isFinite(stored)) return DEFAULT_DIFF_FILE_BROWSER_WIDTH;
  return Math.round(
    Math.min(
      Math.max(stored, MIN_DIFF_FILE_BROWSER_WIDTH),
      MAX_DIFF_FILE_BROWSER_WIDTH,
    ),
  );
}
function writeDiffViewMode(
  value: "side-by-side" | "unified",
  update: (value: "side-by-side" | "unified") => void,
) {
  localStorage.setItem(GITLAB_DIFF_VIEW_MODE_KEY, value);
  update(value);
}
function mergeGitLabUsers(...groups: GitLabUser[][]) {
  const users = new Map<string, GitLabUser>();
  for (const group of groups)
    for (const user of group) users.set(user.id || user.username, user);
  return [...users.values()];
}
function diffFileKey(value: GitLabDiffFile) {
  return diffFindFileKey(value.oldPath, value.newPath);
}
export function diffFindMatches(
  files: GitLabDiffFile[],
  patches: Record<string, string>,
  query: string,
  viewMode: "side-by-side" | "unified",
): GitLabDiffFindMatch[] {
  if (!query) return [];
  const matches: GitLabDiffFindMatch[] = [];
  for (const file of files) {
    const fileKey = diffFileKey(file);
    const patch = file.patch ?? patches[fileKey];
    if (patch == null) continue;
    for (const [rowIndex, row] of parseUnifiedDiff(patch).entries()) {
      if (row.kind !== "line") continue;
      const cells: Array<{
        side: "old" | "new";
        line: number | null;
        text: string;
      }> =
        viewMode === "side-by-side"
          ? [
              { side: "old", line: row.oldLine, text: row.oldText },
              { side: "new", line: row.newLine, text: row.newText },
            ]
          : row.oldKind === "removed" && row.newKind === "added"
            ? [
                { side: "old", line: row.oldLine, text: row.oldText },
                { side: "new", line: row.newLine, text: row.newText },
              ]
            : row.oldKind === "removed"
              ? [{ side: "old", line: row.oldLine, text: row.oldText }]
              : [
                  {
                    side: "new",
                    line: row.newLine ?? row.oldLine,
                    text: row.newText || row.oldText,
                  },
                ];
      for (const cell of cells) {
        if (cell.line == null) continue;
        for (const start of findTextMatchStarts(cell.text, query)) {
          matches.push({
            id: `${fileKey}\u0000${cell.side}:${cell.line}:${start}`,
            fileKey,
            oldPath: file.oldPath,
            newPath: file.newPath,
            side: cell.side,
            row: rowIndex,
            line: cell.line,
            start,
            length: query.length,
          });
        }
      }
    }
  }
  return matches;
}
export function diffFindStartPosition(
  files: GitLabDiffFile[],
  patches: Record<string, string>,
  matches: GitLabDiffFindMatch[],
  anchor: GitLabDiffFindAnchor | null,
) {
  if (!matches.length) return -1;
  if (!anchor) return 0;
  const fileIndexes = new Map(files.map((file, index) => [diffFileKey(file), index]));
  const fileIndex = fileIndexes.get(anchor.fileKey);
  if (fileIndex == null) return 0;
  const file = files[fileIndex];
  const rows = parseUnifiedDiff(file.patch ?? patches[anchor.fileKey] ?? "");
  const coordinate = anchor.side === "old" ? "oldLine" : "newLine";
  const rowIndex = rows.findIndex((row) =>
    row.kind === "line" && row[coordinate] != null && row[coordinate]! >= anchor.line,
  );
  const exactLine = rowIndex >= 0 && rows[rowIndex][coordinate] === anchor.line;
  const position = matches.findIndex((match) => {
    const index = fileIndexes.get(match.fileKey) ?? -1;
    if (index !== fileIndex) return index > fileIndex;
    if (rowIndex < 0) return false;
    if (match.row !== rowIndex) return match.row > rowIndex;
    if (!exactLine) return true;
    if (match.side !== anchor.side) return match.side === "new";
    return match.start >= anchor.start;
  });
  return position < 0 ? 0 : position;
}
function diffPatchCacheKey(
  value: GitLabDiffFile,
  contextLines: number,
  diff: GitLabDiff,
) {
  return JSON.stringify([diffFileKey(value), diffSnapshotKey(diff), contextLines]);
}
function diffSnapshotKey(diff: GitLabDiff) {
  return JSON.stringify([
    diff.refs.baseSha, diff.refs.startSha, diff.refs.headSha,
    diff.selection.mode, diff.selection.commitSha ?? null,
    diff.selection.versionId ?? null, Boolean(diff.selection.ignoreWhitespace),
  ]);
}
function mergeDiscussion(
  items: GitLabDiscussion[],
  incoming: GitLabDiscussion,
) {
  const index = items.findIndex((item) => item.id === incoming.id);
  if (index < 0) return [...items, incoming];
  const current = items[index];
  const seen = new Set(
    current.notes.map((note, noteIndex) =>
      String(note.id ?? `local:${noteIndex}:${String(note.body ?? "")}`),
    ),
  );
  const notes = [
    ...current.notes,
    ...incoming.notes.filter(
      (note, noteIndex) =>
        !seen.has(
          String(note.id ?? `incoming:${noteIndex}:${String(note.body ?? "")}`),
        ),
    ),
  ];
  return items.map((item, itemIndex) =>
    itemIndex === index ? { ...item, ...incoming, notes } : item,
  );
}
function positionedDiscussionGroups(
  discussions: GitLabDiscussion[],
  file: GitLabDiffFile,
  refs?: GitLabDiff["refs"],
) {
  const groups = new Map<
    string,
    { side: "old" | "new"; line: number; discussions: GitLabDiscussion[] }
  >();
  for (const discussion of discussions) {
    const position = discussion.notes
      .map((note) => note.position)
      .find(isRecord);
    if (!position) continue;
    if (
      refs &&
      (position.base_sha !== refs.baseSha ||
        position.start_sha !== refs.startSha ||
        position.head_sha !== refs.headSha)
    )
      continue;
    const newPath =
      typeof position.new_path === "string" ? position.new_path : null;
    const oldPath =
      typeof position.old_path === "string" ? position.old_path : null;
    const newLine = positiveInteger(position.new_line);
    const oldLine = positiveInteger(position.old_line);
    const anchor =
      newLine && newPath === file.newPath
        ? { side: "new" as const, line: newLine }
        : oldLine && oldPath === file.oldPath
          ? { side: "old" as const, line: oldLine }
          : null;
    if (!anchor) continue;
    const key = `${anchor.side}:${anchor.line}`;
    const group = groups.get(key) ?? { ...anchor, discussions: [] };
    group.discussions.push(discussion);
    groups.set(key, group);
  }
  return [...groups.values()].sort(
    (left, right) =>
      left.line - right.line || left.side.localeCompare(right.side),
  );
}
function patchStats(patch: string) {
  const rows = parseUnifiedDiff(patch);
  return {
    additions: rows.filter((row) => row.newKind === "added").length,
    deletions: rows.filter((row) => row.oldKind === "removed").length,
  };
}
function authorName(value: GitLabMergeRequest) {
  return String(value.author.name ?? value.author.username ?? "unknown");
}
function gitLabUserFromRecord(
  value: Partial<GitLabUser> | Record<string, unknown> | null | undefined,
): GitLabUser {
  const user = (value ?? {}) as Partial<GitLabUser> & Record<string, unknown>;
  return {
    id: String(user.id ?? ""),
    name: String(user.name ?? user.username ?? "Unknown user"),
    username: String(user.username ?? "unknown"),
    state: String(user.state ?? "active"),
    avatarUrl:
      typeof user.avatarUrl === "string"
        ? user.avatarUrl
        : typeof user.avatar_url === "string"
          ? user.avatar_url
          : null,
    webUrl:
      typeof user.webUrl === "string"
        ? user.webUrl
        : typeof user.web_url === "string"
          ? user.web_url
          : null,
  };
}
function mergeRequestAuthor(value: GitLabMergeRequest) {
  return gitLabUserFromRecord(value.author);
}
function mergeRequestTerminalEvent(value: GitLabMergeRequest): {
  verb: "Merged" | "Closed";
  at: string;
  user: GitLabUser;
} | null {
  if (value.state === "merged" && value.mergedAt && value.mergeUser)
    return {
      verb: "Merged",
      at: value.mergedAt,
      user: gitLabUserFromRecord(value.mergeUser),
    };
  if (value.state === "closed" && value.closedAt && value.closedBy)
    return {
      verb: "Closed",
      at: value.closedAt,
      user: gitLabUserFromRecord(value.closedBy),
    };
  return null;
}
function noteAuthor(value: Record<string, unknown>) {
  const author = value.author as Record<string, unknown> | undefined;
  return String(author?.name ?? author?.username ?? "Unknown author");
}
function noteUser(value: Record<string, unknown>) {
  const author = (value.author ?? {}) as Record<string, unknown>;
  return {
    name: String(author.name ?? author.username ?? "Unknown author"),
    username: String(author.username ?? "unknown"),
    avatarUrl:
      typeof author.avatar_url === "string"
        ? author.avatar_url
        : typeof author.avatarUrl === "string"
          ? author.avatarUrl
          : null,
  };
}
function commentBody(note: Record<string, unknown>) {
  return String(note.body ?? "").replace(
    /\s*<!-- miaogit-comment:[^>]+-->\s*$/,
    "",
  );
}
function discussionIsSystem(discussion: GitLabDiscussion) {
  return (
    discussion.notes.length > 0 &&
    discussion.notes.every((note) => note.system === true)
  );
}
function systemNoteBody(note: Record<string, unknown>) {
  return commentBody(note)
    .replace(/<li>/gi, "- ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<code>(.*?)<\/code>/gis, "`$1`")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}
function discussionResolvable(discussion: GitLabDiscussion) {
  return (
    !discussion.individualNote &&
    discussion.notes.some((note) => note.resolvable === true)
  );
}
function discussionResolved(discussion: GitLabDiscussion) {
  const notes = discussion.notes.filter((note) => note.resolvable === true);
  return notes.length > 0 && notes.every((note) => note.resolved === true);
}
function discussionReplySummary(discussion: GitLabDiscussion) {
  const replyCount = Math.max(0, discussion.notes.length - 1);
  if (!replyCount) return `Started by ${noteAuthor(discussion.notes[0] ?? {})}`;
  return `${replyCount} ${replyCount === 1 ? "reply" : "replies"} · Last reply by ${noteAuthor(discussion.notes.at(-1) ?? {})}`;
}

function outboxStateLabel(state: string) {
  return (
    {
      sending: "Publishing",
      draft_remote: "Saved draft",
      ambiguous: "Needs reconciliation",
      failed_retryable: "Retry available",
      failed_permanent: "Failed",
      synced: "Published",
    }[state] ?? state.replaceAll("_", " ")
  );
}

function outboxStateColors(state: string) {
  if (state === "synced")
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  if (state === "sending")
    return "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300";
  if (state === "draft_remote")
    return "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300";
  if (state === "ambiguous" || state === "failed_retryable")
    return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300";
  return "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300";
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function positiveInteger(value: unknown) {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value)
        : 0;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}
function humanStatus(value: string) {
  return value
    .replaceAll("_", " ")
    .replace(/^./, (character) => character.toUpperCase());
}
function pipelineSummary(pipeline?: Record<string, unknown> | null) {
  const id = pipeline?.id ?? pipeline?.iid;
  const sha =
    typeof pipeline?.sha === "string" ? pipeline.sha.slice(0, 8) : null;
  return [
    id ? `Pipeline #${id}` : "No pipeline details",
    sha ? `for ${sha}` : null,
  ]
    .filter(Boolean)
    .join(" ");
}
function mergeStatusTitle(status: string, state: string) {
  if (state === "merged") return "Merge request merged";
  if (state === "closed") return "Merge request closed";
  if (["mergeable", "can_be_merged"].includes(status)) return "Ready to merge";
  return `Merge blocked: ${humanStatus(status)}`;
}
function mergeStatusDetail(status: string, detail: GitLabMergeRequest) {
  if (detail.state === "merged")
    return `Changes are in ${detail.targetBranch}.`;
  if (detail.state === "closed")
    return "Reopen the merge request to continue review.";
  return (
    (
      {
        checking: "GitLab is still checking mergeability.",
        unchecked: "GitLab has not checked mergeability yet.",
        preparing: "GitLab is preparing the merge request comparison.",
        ci_still_running: "Wait for the pipeline to finish.",
        ci_must_pass: "A successful pipeline is required.",
        commits_status: "One or more commits do not satisfy project rules.",
        conflict: "Rebase or resolve conflicts before merging.",
        discussions_not_resolved: "Resolve open discussions before merging.",
        draft_status: "Mark the merge request ready before merging.",
        approvals_syncing: "GitLab is synchronizing approvals.",
        not_approved: "Required approvals are still missing.",
        requested_changes: "A reviewer requested changes.",
        need_rebase: "Rebase the source branch before merging.",
        merge_request_blocked:
          "A blocking merge request must be completed first.",
        status_checks_must_pass: "Required external status checks must pass.",
        security_policy_pipeline_check:
          "A security policy pipeline check is pending.",
        security_policy_violations:
          "Resolve security policy violations before merging.",
        jira_association_missing:
          "Associate the required Jira issue before merging.",
        locked_paths: "One or more changed paths are locked.",
        locked_lfs_files: "One or more Git LFS files are locked.",
        title_regex: "The merge request title does not satisfy project rules.",
        not_open: "Reopen the merge request before merging.",
        mergeable: "All currently reported checks allow merging.",
        can_be_merged: "All currently reported checks allow merging.",
      } as Record<string, string>
    )[status] ?? "Refresh after GitLab finishes its merge checks."
  );
}
function operationDialogCopy(
  operation: GitLabMergeRequestOperation,
  detail: GitLabMergeRequest,
) {
  return (
    {
      approve: {
        title: "Approve merge request",
        description: `Approve the currently loaded commit for !${detail.iid}.`,
        confirm: "Approve",
      },
      unapprove: {
        title: "Revoke approval",
        description: `Remove your approval from !${detail.iid}.`,
        confirm: "Revoke approval",
      },
      rebase: {
        title: "Rebase source branch",
        description: `Rebase ${detail.sourceBranch} onto ${detail.targetBranch}. GitLab runs this asynchronously.`,
        confirm: "Start rebase",
      },
      merge: {
        title: "Merge changes",
        description: `Merge the currently loaded commit into ${detail.targetBranch}.`,
        confirm: "Merge now",
      },
      auto_merge: {
        title: "Set to auto-merge",
        description: "Merge automatically after all GitLab merge checks pass.",
        confirm: "Set to auto-merge",
      },
      merge_train: {
        title: "Add to merge train",
        description:
          "Queue the currently loaded commit on GitLab's merge train after its checks pass.",
        confirm: "Add to merge train",
      },
      cancel_auto_merge: {
        title: "Cancel auto-merge",
        description:
          "Keep this merge request open after its remaining checks pass.",
        confirm: "Cancel auto-merge",
      },
      close: {
        title: "Close merge request",
        description: "Close this merge request without merging its changes.",
        confirm: "Close merge request",
      },
      reopen: {
        title: "Reopen merge request",
        description:
          "Reopen this merge request and ask GitLab to run merge checks again.",
        confirm: "Reopen",
      },
      draft: {
        title: "Mark as draft",
        description: "Mark this merge request as not ready for review.",
        confirm: "Mark as draft",
      },
      ready: {
        title: "Mark as ready",
        description: "Remove draft status and ask reviewers to continue.",
        confirm: "Mark as ready",
      },
      lock: {
        title: "Lock discussion",
        description: "Prevent new comments on this merge request.",
        confirm: "Lock discussion",
      },
      unlock: {
        title: "Unlock discussion",
        description: "Allow new comments on this merge request.",
        confirm: "Unlock discussion",
      },
      subscribe: {
        title: "Subscribe",
        description: "Receive GitLab notifications for this merge request.",
        confirm: "Subscribe",
      },
      unsubscribe: {
        title: "Unsubscribe",
        description: "Stop GitLab notifications for this merge request.",
        confirm: "Unsubscribe",
      },
    } as const
  )[operation];
}
function operationSuccessMessage(operation: GitLabMergeRequestOperation) {
  return (
    {
      approve: "Approval published to GitLab.",
      unapprove: "Approval revoked in GitLab.",
      rebase: "Rebase queued in GitLab.",
      merge: "Merge completed in GitLab.",
      auto_merge: "Auto-merge enabled in GitLab.",
      merge_train: "Merge request added to the GitLab merge train.",
      cancel_auto_merge: "Auto-merge canceled in GitLab.",
      close: "Merge request closed.",
      reopen: "Merge request reopened.",
      draft: "Merge request marked as draft.",
      ready: "Merge request marked as ready.",
      lock: "Discussion locked.",
      unlock: "Discussion unlocked.",
      subscribe: "Subscribed to merge request.",
      unsubscribe: "Unsubscribed from merge request.",
    } as const
  )[operation];
}
function groupCommitsByDate(commits: GitLabCommit[]) {
  const groups = new Map<string, GitLabCommit[]>();
  for (const commit of commits) {
    const date = parseGitLabDate(commit.authoredDate);
    const label = Number.isNaN(date.valueOf())
      ? commit.authoredDate
      : date.toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        });
    groups.set(label, [...(groups.get(label) ?? []), commit]);
  }
  return [...groups].map(([label, values]) => ({ label, commits: values }));
}
function initials(value: string) {
  return (
    value
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase() || "?"
  );
}
function relativeDate(value: string) {
  const date = parseGitLabDate(value);
  if (Number.isNaN(date.valueOf())) return value;
  const seconds = Math.round((date.valueOf() - Date.now()) / 1000);
  const absolute = Math.abs(seconds);
  const [amount, unit] =
    absolute < 60
      ? [seconds, "second"]
      : absolute < 3600
        ? [Math.round(seconds / 60), "minute"]
        : absolute < 86400
          ? [Math.round(seconds / 3600), "hour"]
          : [Math.round(seconds / 86400), "day"];
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(
    amount,
    unit as Intl.RelativeTimeFormatUnit,
  );
}
function formatDate(value: string) {
  const date = parseGitLabDate(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString();
}

export function parseGitLabDate(value: string) {
  const timestamp = value.trim();
  const hasExplicitTimeZone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(timestamp);
  const isDatabaseTimestamp =
    /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(timestamp);
  const normalized =
    isDatabaseTimestamp && !hasExplicitTimeZone
      ? `${timestamp.replace(" ", "T")}Z`
      : timestamp;
  return new Date(normalized);
}
function formatError(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

function isWebSessionAuthenticationError(message: string) {
  return message.toLowerCase().includes("gitlab web session");
}
