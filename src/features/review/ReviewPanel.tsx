import { ReviewFileTitle } from "./ReviewFileTitle";
import { schedulePreference, writePreference } from "../../app/persistence";
import {
  PipelineStatusBadge,
  Pipelines,
  reconcilePipelineItem,
  reconcilePipelineSnapshot,
  reconcilePipelineAction,
  pipelineNeedsRefresh,
  pipelineCanCancel,
  pipelineCanRetry,
} from "./ReviewCiPanel";
import { ConnectionDialog } from "./ConnectionDialog";
import { ReviewListLayout, useReviewListVisibility } from "./ReviewListLayout";
import { GitHubReviewActions } from "./ReviewActions";
import { ReviewCommentTextarea } from "./ReviewCommentTextarea";
import { ViewFileButton } from "./ViewFileButton";
import { ReviewViewedButton } from "./ReviewViewedButton";
import { useDiffNavigation } from "./useDiffNavigation";
import { diffPreparationFileKey, useDiffPreparation } from "./useDiffPreparation";
import {
  ContextBar, contextProps, contextRows, useContextControls, useDiffContext,
  type ContextPages, type ContextProps, type ExpandContext,
} from "./DiffContext";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  memo,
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
  ChevronsDownUp,
  ChevronsUpDown,
  Code2,
  Copy,
  Eye,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitMerge,
  Italic,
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
  PanelLeftClose,
  PanelLeftOpen,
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

import { reviewClient } from "./client";
import { ImageDiffPreview as BinaryDiffPreview, ImagePreviewToggle, imageDiffSides, isImageDiffFile, type ImageErrors } from "./ImageDiffPreview";
import type {
  ReviewApprovalState,
  ReviewApprovalRuleInput,
  ReviewAwardEmoji,
  ReviewCommit,
  Connection,
  DiffSnapshot,
  ReviewDiffBlob,
  DiffFile,
  ReviewDiffSelection,
  ReviewDiffVersionSummary,
  ReviewDeploymentSummary,
  ReviewThread,
  ReviewJob,
  ReviewLabel,
  ReviewLocalDiffRequest,
  ReviewRequest,
  ReviewMergeRequestCreateInput,
  ReviewMergeRequestOperationInput,
  ReviewMergeRequestOperation,
  ReviewMergeRequestOrder,
  ReviewMergeRequestQuery,
  ReviewMergeRequestListStatus,
  ReviewMergeRequestScope,
  ReviewMergeRequestUpdateInput,
  ReviewMilestone,
  ReviewOutboxItem,
  ReviewNotificationPreferences,
  ReviewPageInfo,
  CiRun,
  ReviewPipelineReport,
  ReviewProject,
  ReviewRelationshipSummary,
  ReviewTimeStats,
  ReviewTodoState,
  ReviewUser,
} from "./types";
import { ReviewFileTree, orderedDiffFiles } from "./ReviewFileTree";
import {
  isMarkdownDiffFile,
  MarkdownRenderedDiff,
  RenderedMarkdownToggle,
  type RenderedMarkdownSide,
} from "./MarkdownDiff";
import {
  FileChangeBadge,
  isUnchangedRename,
  RenameNotice,
} from "./reviewFileChange";
import {
  diffFindFileKey,
  findNormalizedTextMatchStarts,
  findTextMatchStarts,
  readDiffFindContext,
  type ReviewDiffFindAnchor,
  type ReviewDiffFindMatch,
} from "./reviewDiffFind";
import {
  ReviewSplitDiff,
  parseUnifiedDiff,
  type SplitDiffInlineThread,
  type SplitDiffLinePoint,
  type SplitDiffLineSelection,
  type SplitDiffRow,
} from "./ReviewSplitDiff";

type DetailTab =
  "overview" | "commits" | "pipelines" | "changes" | "discussions";
type MergeRequestListState = ReviewMergeRequestListStatus;
const DEFAULT_DIFF_CONTEXT_LINES = 3;
const OPERATION_NOTICE_TIMEOUT_MS = 5_000;
const OPERATION_ERROR_TIMEOUT_MS = 5_000;
const ACTIVE_PIPELINE_REFRESH_MS = 10_000;
const CANCELING_PIPELINE_REFRESH_MS = 1_500;
const MERGE_REQUEST_STATE_FILTER_KEY =
  "miaogit.gitlab.visible-merge-request-states";
const MERGE_REQUEST_SCOPE_FILTER_KEY =
  "miaogit.gitlab.visible-merge-request-scopes";
const GITHUB_REVIEW_SCOPE_FILTER_KEY = "miaogit.github.visible-review-scopes";
const GITLAB_WORKSPACE_LOCATION_KEY = "miaogit.gitlab.workspace-location.v1";

interface ReviewWorkspaceLocation {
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
type ReviewActivityFilter =
  "all" | "comments" | "commits" | "history" | "unresolved";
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
  value: ReviewMergeRequestScope;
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
const DEFAULT_VISIBLE_MERGE_REQUEST_SCOPES: ReviewMergeRequestScope[] = [
  "created_by_me",
  "assigned_to_me",
];
const reviewAvatarCache = new Map<string, Promise<string>>();

export interface ReviewPanelRouteResult {
  request: ReviewLocalDiffRequest;
  ok: boolean;
  error?: string;
}

export function ReviewPanel({
  active = true,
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
  onDraftChange,
}: {
  active?: boolean;
  unreadCount?: number;
  routeRequest?: ReviewLocalDiffRequest | null;
  onConnectionChange?: (
    connection: Connection | null,
    connections: Connection[],
  ) => void;
  preferredConnection?: Connection | null;
  connectionRevision?: number;
  onRouteHandled?: (result: ReviewPanelRouteResult) => void;
  onLocalDiffUrlChange?: (connectionId: string, url: string) => void;
  onOpenWebUrl?: (connectionId: string, url: string, newTab?: boolean) => Promise<void> | void;
  onWebLoginRequired?: (connection: Connection) => Promise<void> | void;
  webLayout?: {
    listVisible: boolean;
    localDiffVisible: boolean;
    active?: boolean;
    listWidth: number;
  };
  onOverlayChange?: (open: boolean) => void;
  onExitLocalDiff?: () => void;
  onDraftChange?: (dirty: boolean) => void;
}) {
  const diffOnly = Boolean(webLayout && !webLayout.listVisible);
  const restoredWorkspaceLocation = useRef(
    readReviewWorkspaceLocation(),
  ).current;
  const [mergeRequestListVisible, toggleMergeRequestList] =
    useReviewListVisibility();
  const mergeRequestListId = useId();
  const isMergeRequestListVisible =
    webLayout?.listVisible ?? mergeRequestListVisible;
  const routeHandled = useRef(onRouteHandled);
  routeHandled.current = onRouteHandled;
  const localDiffActive = useRef(Boolean(webLayout?.localDiffVisible));
  localDiffActive.current = Boolean(webLayout?.localDiffVisible);
  const [connections, setConnections] = useState<Connection[]>(() =>
    preferredConnection ? [preferredConnection] : [],
  );
  const [connectionId, setConnectionId] = useState(
    () => preferredConnection?.id ?? restoredWorkspaceLocation?.connectionId ?? "",
  );
  const currentConnectionId = useRef(connectionId);
  currentConnectionId.current = connectionId;
  const mergeRequestLoadGeneration = useRef(0);
  const previouslyActive = useRef(active);
  const [mergeRequests, setMergeRequests] = useState<ReviewRequest[]>([]);
  const [pageInfo, setPageInfo] = useState<ReviewPageInfo>({
    page: 1,
    perPage: 50,
  });
  const [listFreshness, setListFreshness] = useState<
    "live" | "cached" | "offline"
  >("cached");
  const [gitlabScopes, setGitlabScopes] = useState<ReviewMergeRequestScope[]>(
    readVisibleMergeRequestScopes,
  );
  const [githubScopes, setGithubScopes] = useState(() =>
    readVisibleMergeRequestScopes(GITHUB_REVIEW_SCOPE_FILTER_KEY, ["all"]),
  );
  const [orderBy, setOrderBy] = useState<ReviewMergeRequestOrder>("updated_at");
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
    useState<ReviewRequest | null>(null);
  const [routeRevision, setRouteRevision] = useState(0);
  const [diffExpansionRequestId, setDiffExpansionRequestId] = useState<
    string | null
  >(null);
  const [detail, setDetail] = useState<ReviewRequest | null>(null);
  const [diff, setDiff] = useState<DiffSnapshot | null>(null);
  const [commits, setCommits] = useState<ReviewCommit[]>([]);
  const [contextCommits, setContextCommits] = useState<
    ReviewCommit[] | null | undefined
  >(undefined);
  const [versions, setVersions] = useState<ReviewDiffVersionSummary[]>([]);
  const [pipelines, setPipelines] = useState<CiRun[]>([]);
  const [pipelineJobs, setPipelineJobs] = useState<Record<string, ReviewJob[]>>(
    {},
  );
  const [pipelineReports, setPipelineReports] = useState<
    Record<string, ReviewPipelineReport>
  >({});
  const [diffSelection, setDiffSelection] = useState<ReviewDiffSelection>({
    mode: "target",
  });
  const [discussions, setDiscussions] = useState<ReviewThread[]>([]);
  const [approval, setApproval] = useState<ReviewApprovalState | null>(null);
  const [selectedFile, setSelectedFile] = useState<DiffFile | null>(null);
  const [patch, setPatch] = useState("");
  const [patchCache, setPatchCache] = useState<Record<string, string>>({});
  const diffLoadGeneration = useRef(0);
  const diffRemoteVersion = useRef<string | null>(null);
  const diffMetadataGeneration = useRef(0);
  const overviewLoaded = useRef(false);
  const overviewRequest = useRef<Promise<void> | null>(null);
  const diffRefreshRequest = useRef<number | null>(null);
  const [diffRefreshing, setDiffRefreshing] = useState(false);
  const [diffRefreshError, setDiffRefreshError] = useState<string | null>(null);
  const [tab, setTab] = useState<DetailTab>(
    restoredWorkspaceLocation?.tab ?? "overview",
  );
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  useEffect(() => {
    if (tab !== "changes") onDraftChangeRef.current?.(false);
  }, [tab]);
  useEffect(() => () => {
    onDraftChangeRef.current?.(false);
  }, []);
  const [busy, setBusy] = useState<string | null>("startup");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    let off: (() => void) | undefined;
    void reviewClient.onWebsiteStorageReady(() => {
      if (!disposed) setError(previous => previous?.includes("Website storage") ? null : previous);
    }).then(unlisten => { if (disposed) unlisten(); else off = unlisten; });
    return () => { disposed = true; off?.(); };
  }, []);
  const [loginRequiredConnectionId, setLoginRequiredConnectionId] = useState<
    string | null
  >(null);
  const [connectionEditor, setConnectionEditor] = useState<
    Connection | "new" | null
  >(null);
  const [preferences, setPreferences] =
    useState<ReviewNotificationPreferences | null>(null);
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
    useState<ReviewRelationshipSummary | null>(null);
  const [deploymentSummary, setDeploymentSummary] =
    useState<ReviewDeploymentSummary | null>(null);
  const [timeStats, setTimeStats] = useState<ReviewTimeStats | null>(null);
  const [mergeTrains, setMergeTrains] = useState<Array<
    Record<string, unknown>
  > | null>(null);
  const [todoState, setTodoState] = useState<ReviewTodoState | null>(null);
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
    request: ReviewLocalDiffRequest;
    mergeRequestKey: string;
    selection: ReviewDiffSelection;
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
  const isGitHub = activeConnection?.forge === "github";
  const visibleScopes = isGitHub ? githubScopes : gitlabScopes;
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
    const saved = readReviewWorkspaceLocation();
    const restoringList =
      pendingListScrollRestore.current === connectionId ||
      !isMergeRequestListVisible;
    writeReviewWorkspaceLocation({
      connectionId,
      ...(selectedKey ? { mergeRequestKey: selectedKey } : {}),
      tab,
      listScrollTop:
        restoringList && saved?.connectionId === connectionId
          ? saved.listScrollTop
          : (mergeRequestList.current?.scrollTop ?? 0),
    });
  }, [connectionId, selectedKey, tab, isMergeRequestListVisible]);

  const openReviewUrl = useCallback(
    async (targetConnectionId: string, url: string, newTab?: boolean) => {
      const connection = connections.find(
        (item) => item.id === targetConnectionId,
      );
      if (connection && onOpenWebUrl) {
        if (newTab) await onOpenWebUrl(targetConnectionId, url, true);
        else await onOpenWebUrl(targetConnectionId, url);
        return;
      }
      await reviewClient.openReviewExternal(targetConnectionId, url);
    },
    [connections, onOpenWebUrl],
  );

  const refreshConnections = useCallback(async () => {
    const next = await reviewClient.listReviewConnections();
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

  useEffect(() => {
    const reactivated = active && !previouslyActive.current;
    previouslyActive.current = active;
    if (!reactivated || (diffOnly && preferredConnectionRef.current)) return;
    const generation = ++mergeRequestLoadGeneration.current;
    // Updating the catalog reuses the existing list-loading effect with fresh
    // connection metadata while preserving the user's selected connection.
    void refreshConnections().catch((reason) => {
      if (!previouslyActive.current || generation !== mergeRequestLoadGeneration.current) return;
      setError(formatError(reason));
      setBusy(null);
    });
  }, [active, diffOnly, refreshConnections]);

  const refreshMergeRequests = useCallback(
    async (id: string, requestedPage = 1, requestedGeneration?: number) => {
      if (id !== currentConnectionId.current) return;
      const generation = requestedGeneration ?? ++mergeRequestLoadGeneration.current;
      const applies = () => id === currentConnectionId.current && generation === mergeRequestLoadGeneration.current;
      if (!applies()) return;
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
          isGitHub ? { ...query, statuses: visibleStates } : query,
          visibleScopes,
          isGitHub,
        );
        if (!applies()) return;
        let items = result.items;
        const restoreKey = restoredTab.current?.mergeRequestKey;
        if (restoreKey && !items.some((item) => mrKey(item) === restoreKey)) {
          const coordinates = parseMergeRequestKey(restoreKey);
          if (coordinates) {
            try {
              const restored = await reviewClient.getReviewMergeRequest(
                id,
                coordinates.projectId,
                coordinates.iid,
              );
              items = [
                restored,
                ...items.filter((item) => mrKey(item) !== restoreKey),
              ];
            } catch {
              if (!applies()) return;
              restoredTab.current = null;
              setDirectKey(null);
            }
          }
        }
        // A site discovered while this list was loading can already have
        // opened its routed diff. The previous site's response is obsolete.
        if (!applies()) return;
        setMergeRequests(items);
        setLoginRequiredConnectionId((current) =>
          current === id ? null : current,
        );
        promptedWebLogin.current.delete(id);
        setPageInfo(result.pageInfo);
        setListFreshness(result.freshness);
        setSelectedKey((current) =>
          localDiffActive.current ||
          latestRouteRequestId.current ||
          (current && items.some((item) => mrKey(item) === current))
            ? current
            : items[0]
              ? mrKey(items[0])
              : null,
        );
      } catch (reason) {
        if (!applies()) return;
        const message = formatError(reason);
        const connection = connections.find((item) => item.id === id);
        if (
          connection &&
          (connection.forge ?? "gitlab") === "gitlab" &&
          (connection.authMethod ?? "legacy") === "legacy" &&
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
          setLoginRequiredConnectionId((current) => current === id ? null : current);
          setError(message);
        }
      } finally {
        if (applies()) setBusy(null);
      }
    },
    [
      orderBy,
      pageInfo.perPage,
      connections,
      isGitHub,
      onWebLoginRequired,
      searchQuery,
      sortDirection,
      visibleScopes,
      visibleStates,
    ],
  );

  const loadMergeRequests = useCallback(
    async (id: string) => {
      if (id !== currentConnectionId.current) return;
      const generation = ++mergeRequestLoadGeneration.current;
      const applies = () => id === currentConnectionId.current && generation === mergeRequestLoadGeneration.current;
      if (!id) {
        setMergeRequests([]);
        return;
      }
      try {
        const cached = await reviewClient.listCachedReviewMergeRequests(id);
        if (!applies()) return;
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
      if (applies()) await refreshMergeRequests(id, 1, generation);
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
      const connection = connections.find((item) => item.id === id);
      // GitHub's combined search needs to enumerate its matches for an exact
      // count. Avoid doing that separately for each status in the filter.
      if (!connection || connection.forge === "github") {
        setStatusCounts({});
        return;
      }
      const queries: Array<[MergeRequestListState, ReviewMergeRequestQuery]> = [
        ["opened", { state: "opened", draft: false, page: 1, perPage: 1 }],
        ["draft", { state: "opened", draft: true, page: 1, perPage: 1 }],
        ["merged", { state: "merged", page: 1, perPage: 1 }],
        ["closed", { state: "closed", page: 1, perPage: 1 }],
      ];
      const results = await Promise.allSettled(
        queries.map(([, query]) =>
          countMergeRequestsForScopes(
            id,
            query,
            visibleScopes,
            connection.remoteUsername,
          ),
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
    if (diffOnly) {
      if (preferredConnectionRef.current) {
        setBusy((current) => (current === "startup" ? null : current));
        return;
      }
      void refreshConnections()
        .catch((reason) => setError(formatError(reason)))
        .finally(() => setBusy((current) => (current === "startup" ? null : current)));
      return;
    }
    void Promise.all([
      refreshConnections(),
      reviewClient.getReviewNotificationPreferences(),
      reviewClient.getReviewUnreadCount(),
    ])
      .then(([, nextPreferences, nextUnread]) => {
        setPreferences(nextPreferences);
        setUnread(nextUnread);
      })
      .catch((reason) => setError(formatError(reason)))
      .finally(() => setBusy(null));
  }, [diffOnly, refreshConnections]);

  useEffect(() => {
    if (webLayout && !webLayout.listVisible) return;
    if (connectionId && !activeConnection) return;
    const timeout = window.setTimeout(
      () => {
        void loadMergeRequests(connectionId);
      },
      searchQuery ? 250 : 0,
    );
    return () => window.clearTimeout(timeout);
  }, [
    activeConnection?.id,
    connectionId,
    loadMergeRequests,
    orderBy,
    searchQuery,
    sortDirection,
    visibleScopes,
    visibleStates,
    webLayout?.listVisible,
  ]);

  useEffect(() => {
    if (webLayout && !webLayout.listVisible) return;
    void refreshStatusCounts(connectionId);
  }, [connectionId, refreshStatusCounts, webLayout?.listVisible]);

  useEffect(() => {
    if (diffOnly) return;
    let stopped = false;
    let unlisten: (() => void) | undefined;
    void reviewClient
      .onReviewNotification((event) => {
        if (stopped) return;
        setUnread(event.unreadCount);
        if (event.items.some((item) => item.connectionId === connectionId)) {
          void reviewClient
            .listCachedReviewMergeRequests(connectionId)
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
  }, [connectionId, diffOnly]);

  const filteredMergeRequests = useMemo(() => {
    const filtered = isGitHub && listFreshness === "live"
      ? mergeRequests
      : filterMergeRequests(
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
    isGitHub,
    listFreshness,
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
      !isMergeRequestListVisible ||
      !connectionId ||
      pendingListScrollRestore.current !== connectionId ||
      !filteredMergeRequests.length
    )
      return;
    const frame = window.requestAnimationFrame(() => {
      const list = mergeRequestList.current;
      if (!list) return;
      const saved = readReviewWorkspaceLocation();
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
  }, [
    connectionId,
    filteredMergeRequests.length,
    selectedKey,
    isMergeRequestListVisible,
  ]);

  const loadOverview = (request: ReviewRequest, generation: number): Promise<void> => {
    if (overviewLoaded.current) return Promise.resolve();
    if (overviewRequest.current) return overviewRequest.current;
    const gitlab = request.forge !== "github";
    const pending = Promise.all([
      reviewClient.getReviewMergeRequest(request.connectionId, request.projectId, request.iid),
      reviewClient.getReviewApprovalState(request.connectionId, request.projectId, request.iid),
      gitlab ? reviewClient.getReviewMergeRequestRelationships(request.connectionId, request.projectId, request.iid).catch(() => null) : null,
      gitlab ? reviewClient.getReviewMergeRequestTimeStats(request.connectionId, request.projectId, request.iid).catch(() => null) : null,
      gitlab && request.sha ? reviewClient.getReviewDeploymentSummary(request.connectionId, request.projectId, request.sha).catch(() => null) : null,
      gitlab ? reviewClient.listReviewMergeTrains(request.connectionId, request.projectId, request.iid).catch(() => null) : null,
      gitlab ? reviewClient.getReviewTodoState(request.connectionId, request.projectId, request.iid).catch(() => null) : null,
    ]).then(([next, nextApproval, nextRelationships, nextTimeStats, nextDeployment, nextTrains, nextTodo]) => {
      if (generation !== diffMetadataGeneration.current) return;
      overviewLoaded.current = true;
      setDetail(next);
      setMergeRequests(items => items.map(item => mrKey(item) === mrKey(next) ? next : item));
      setApproval(nextApproval);
      setRelationships(nextRelationships);
      setTimeStats(nextTimeStats);
      setDeploymentSummary(nextDeployment);
      setMergeTrains(nextTrains);
      setTodoState(nextTodo);
    }).catch(reason => {
      if (generation === diffMetadataGeneration.current) throw reason;
    }).finally(() => {
      if (overviewRequest.current === pending) overviewRequest.current = null;
    });
    overviewRequest.current = pending;
    return pending;
  };

  useEffect(() => {
    const routed =
      selected && pendingRoute.current?.mergeRequestKey === mrKey(selected)
        ? pendingRoute.current
        : null;
    const generation = ++diffLoadGeneration.current;
    const metadataGeneration = ++diffMetadataGeneration.current;
    overviewLoaded.current = false;
    overviewRequest.current = null;
    diffRemoteVersion.current = null;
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
          const value = await reviewClient.getReviewDiff(
            selected.connectionId, selected.projectId, selected.iid, routed.selection,
          );
          if (stopped || generation !== diffLoadGeneration.current ||
            latestRouteRequestId.current !== routed.request.requestId) return;
          diffRemoteVersion.current = JSON.stringify([selected.diffRefs ?? null, selected.diffRefs ?? null]);
          const first = value.files[0] ?? null;
          setDiffSelection(routed.selection);
          setDiff(value);
          setPatchCache({});
          setSelectedFile(first);
          setPatch(first?.patch ?? "");
          pendingRoute.current = null;
          routeHandled.current?.({ request: routed.request, ok: true });
        } catch (reason) {
          if (stopped || generation !== diffLoadGeneration.current ||
            latestRouteRequestId.current !== routed.request.requestId) return;
          pendingRoute.current = null;
          routeHandled.current?.({ request: routed.request, ok: false, error: formatError(reason) });
        }
      })();
    }
    void Promise.all([
      nextTab === "overview" ? loadOverview(selected, metadataGeneration).catch(reason => {
        if (!stopped && metadataGeneration === diffMetadataGeneration.current) setError(formatError(reason));
      }) : Promise.resolve(),
      reviewClient
        .listReviewCommits(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch((reason) => {
          if (routed) return [];
          throw reason;
        }),
      reviewClient
        .listReviewDiffVersions(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch((reason) => {
          if (routed) return [];
          throw reason;
        }),
      reviewClient
        .listReviewDiscussions(
          selected.connectionId,
          selected.projectId,
          selected.iid,
        )
        .catch(() => []),
    ])
      .then(([, nextCommits, nextVersions, nextDiscussions]) => {
        if (stopped || metadataGeneration !== diffMetadataGeneration.current) return;
        setCommits(nextCommits);
        setVersions(nextVersions);
        setDiscussions(nextDiscussions);
        setUnread(value => Math.max(0, value - Number(selected.unread)));
      })
      .catch(reason => {
        if (!stopped && metadataGeneration === diffMetadataGeneration.current) setError(formatError(reason));
      })
      .finally(() => {
        if (!stopped && generation === diffLoadGeneration.current) setBusy(null);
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
    if (!detail || tab !== "pipelines" || !active || webLayout?.active === false) return;
    const activePipeline = pipelines.some((pipeline) =>
      pipelineNeedsRefresh(pipeline.status),
    );
    if (!activePipeline) return;
    const refreshInterval = pipelines.some(
      (pipeline) => pipeline.status === "canceling",
    )
      ? CANCELING_PIPELINE_REFRESH_MS
      : ACTIVE_PIPELINE_REFRESH_MS;
    const interval = window.setInterval(() => {
      void reviewClient
        .listReviewPipelines(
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
  }, [active, detail, pipelines, tab, webLayout?.active]);

  useEffect(() => {
    if (!detail || tab !== "overview" || !active || webLayout?.active === false) return;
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
      void reviewClient
        .getReviewMergeRequest(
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
  }, [detail, tab, active, webLayout?.active]);

  const loadSelectedDiff = async (
    selection: ReviewDiffSelection,
    refreshLatest = false,
  ) => {
    if (!detail) return;
    const sameRevision = diff && diff.selection.mode === selection.mode &&
      diff.selection.commitSha === selection.commitSha && diff.selection.versionId === selection.versionId;
    const remoteVersion = JSON.stringify([selected?.diffRefs ?? null, detail.diffRefs ?? null]);
    const whitespaceChanged = sameRevision &&
      Boolean(diff.selection.ignoreWhitespace) !== Boolean(selection.ignoreWhitespace);
    if (!refreshLatest && sameRevision && !whitespaceChanged &&
      diffRemoteVersion.current === remoteVersion) return;
    if (refreshLatest && diffRefreshRequest.current != null) return;
    const generation = ++diffLoadGeneration.current;
    if (refreshLatest) {
      overviewLoaded.current = false;
      overviewRequest.current = null;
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
        reviewClient.listReviewCommits(
          detail.connectionId,
          detail.projectId,
          detail.iid,
        ),
        reviewClient.listReviewDiffVersions(
          detail.connectionId,
          detail.projectId,
          detail.iid,
        ),
        reviewClient.listReviewDiscussions(
          detail.connectionId,
          detail.projectId,
          detail.iid,
        ),
      ]).then(([nextCommits, nextVersions, nextDiscussions]) => {
        if (metadataGeneration !== diffMetadataGeneration.current) return;
        if (nextCommits.status === "fulfilled") setCommits(nextCommits.value);
        if (nextVersions.status === "fulfilled")
          setVersions(nextVersions.value);
        if (nextDiscussions.status === "fulfilled")
          setDiscussions(nextDiscussions.value);
      });
    }
    try {
      const localReformat = !refreshLatest && whitespaceChanged;
      const value = localReformat
        ? { ...diff, selection, statsPending: false, files: await reviewClient.getReviewDiffStatistics(
            detail.connectionId, detail.projectId, detail.iid, selection, diff.refs,
          ) }
        : await reviewClient.getReviewDiff(detail.connectionId, detail.projectId, detail.iid, selection);
      if (generation !== diffLoadGeneration.current) return;
      if (!localReformat) diffRemoteVersion.current = remoteVersion;
      if (diff && diffSnapshotKey(diff) === diffSnapshotKey(value)) {
        if (diff.commentable !== value.commentable) setDiff(current => current ? { ...current, commentable: value.commentable } : value);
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
        first?.patch != null
          ? {
              [diffPatchCacheKey(first, DEFAULT_DIFF_CONTEXT_LINES, value)]:
                first.patch,
            }
          : {},
      );
      setSelectedFile(first);
      setPatch(first?.patch ?? "");
      // Publish the catalog before waiting for a selected file. Continuous
      // views use their visible-first queue and must not fetch it twice here.
      if (!webLayout && first && first.patch == null && !first.binary && !first.tooLarge && !isUnchangedRename(first)) {
        setBusy("patch");
        const text = await reviewClient.getReviewDiffFilePatch(
          detail.connectionId, detail.projectId, detail.iid, first.oldPath, first.newPath,
          DEFAULT_DIFF_CONTEXT_LINES, selection, value.refs,
        );
        if (generation !== diffLoadGeneration.current) return;
        setPatch(text);
        setPatchCache(current => ({ ...current, [diffPatchCacheKey(first, DEFAULT_DIFF_CONTEXT_LINES, value)]: text }));
      }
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
    const selection: ReviewDiffSelection = {
      mode: "target",
      ...(diffSelection.ignoreWhitespace ? { ignoreWhitespace: true } : {}),
    };
    void loadSelectedDiff(selection, true);
  };

  const openTab = async (next: DetailTab) => {
    setTab(next);
    if (!detail) return;
    setError(null);
    const generation = diffMetadataGeneration.current;
    const current = () => generation === diffMetadataGeneration.current;
    try {
      if (next === "changes") {
        await loadSelectedDiff(diffSelection);
      }
      if (next === "pipelines") {
        const page = await reviewClient.listReviewPipelines(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          1,
          50,
        );
        if (current()) setPipelines(page.items);
      }
      if (next === "commits" && contextCommits === undefined) {
        const commits = await reviewClient.listReviewContextCommits(
          detail.connectionId, detail.projectId, detail.iid,
        );
        if (current()) setContextCommits(commits);
      }
      if (next === "overview") await loadOverview(detail, generation);
      if (next === "discussions") {
        setBusy("discussions");
        const discussions = await reviewClient.listReviewDiscussions(
          detail.connectionId, detail.projectId, detail.iid,
        );
        if (current()) setDiscussions(discussions);
      }
    } catch (reason) {
      if (current()) setError(formatError(reason));
    } finally {
      if (current()) setBusy(null);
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
    currentDiff: DiffSnapshot,
    file: DiffFile,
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
    if (cached != null) return;
    if (!detail || file.binary || file.tooLarge) return;
    setBusy("patch");
    try {
      const value = await reviewClient.getReviewDiffFilePatch(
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

  const toggleWatch = async () => {
    if (!detail) return;
    try {
      setBusy("watch");
      await reviewClient.setReviewProjectWatch(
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
    input: ReviewMergeRequestOperationInput,
  ) => {
    setBusy(`operation:${input.operation}`);
    setOperationNotice(null);
    try {
      const next = await reviewClient.operateReviewMergeRequest({
        ...input,
        expectedHeadSha: input.expectedHeadSha ?? detail?.sha ?? undefined,
      });
      const nextApproval = await reviewClient.getReviewApprovalState(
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
      const next = await reviewClient.assignReviewMergeRequest({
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
          ? "Assignees updated in Review."
          : "Merge request unassigned in Review.",
      );
    } catch (reason) {
      setError(formatError(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const updateMergeRequest = async (input: ReviewMergeRequestUpdateInput) => {
    setBusy("metadata");
    setOperationNotice(null);
    try {
      const next = await reviewClient.updateReviewMergeRequest(input);
      setDetail(next);
      setMergeRequests((items) =>
        items.map((item) => (mrKey(item) === mrKey(next) ? next : item)),
      );
      setOperationNotice("Merge request updated in Review.");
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
      await reviewClient.deleteReviewMergeRequest(
        detail.connectionId,
        detail.projectId,
        detail.iid,
      );
      setMergeRequests((items) =>
        items.filter((item) => mrKey(item) !== deletedKey),
      );
      setSelectedKey(null);
      setDetail(null);
      setOperationNotice("Merge request deleted from Review.");
    } catch (reason) {
      setError(formatError(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const createMergeRequest = async (input: ReviewMergeRequestCreateInput) => {
    setBusy("create-merge-request");
    setOperationNotice(null);
    try {
      const created = await reviewClient.createReviewMergeRequest(input);
      setMergeRequests((items) => [
        created,
        ...items.filter((item) => mrKey(item) !== mrKey(created)),
      ]);
      setSelectedKey(mrKey(created));
      setNewMergeRequestOpen(false);
      if (webLayout) await openReviewUrl(created.connectionId, created.webUrl);
      setOperationNotice("Merge request created in Review.");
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
      const next = await reviewClient.trackReviewMergeRequestTime({
        connectionId: detail.connectionId,
        projectId: detail.projectId,
        mergeRequestIid: detail.iid,
        action,
        duration,
        summary,
      });
      setTimeStats(next);
      setOperationNotice("Time tracking updated in Review.");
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
      const next = await reviewClient.updateReviewTodo(
        detail.connectionId,
        detail.projectId,
        detail.iid,
        action,
      );
      setTodoState(next);
      setOperationNotice(
        next.pending
          ? "Added to your Review to-do list."
          : "Review to-do marked as done.",
      );
    } catch (reason) {
      setError(formatError(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const recordPublishedDiscussion = (discussion: ReviewThread) => {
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
    discussion: ReviewThread,
    resolved: boolean,
  ) => {
    if (!detail) return;
    setBusy(`discussion:${discussion.id}`);
    try {
      const next = await reviewClient.resolveReviewDiscussion(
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
          ? "Discussion resolved in Review."
          : "Discussion reopened in Review.",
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
      const next = await reviewClient.resolveReviewMergeRequest(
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
      if (webLayout) await openReviewUrl(next.connectionId, next.webUrl);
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
    void reviewClient
      .resolveReviewMergeRequest(routeRequest.connectionId, routeRequest.url)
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
    const updated = new Map<string, ReviewRequest>();
    for (const item of targets) {
      try {
        const next = await reviewClient.operateReviewMergeRequest({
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
        <h1 className="sr-only">Review</h1>
        {!webLayout && connections.length > 0 && !loginRequiredConnection && (
          <button
            className="icon-button h-9 w-9"
            aria-label={
              mergeRequestListVisible
                ? "Hide merge request list"
                : "Show merge request list"
            }
            title={
              mergeRequestListVisible
                ? "Hide merge request list"
                : "Show merge request list"
            }
            aria-expanded={mergeRequestListVisible}
            aria-controls={mergeRequestListId}
            onClick={() => {
              pendingListScrollRestore.current = connectionId || null;
              toggleMergeRequestList();
            }}
          >
            {mergeRequestListVisible ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>
        )}
        {displayedUnread > 0 && (
          <span className="badge text-primary">
            <Bell className="h-3.5 w-3.5" />
            {displayedUnread} new
          </span>
        )}
        {connections.length > 0 && (
          <select
            className="field h-9 w-auto min-w-44 py-1 text-sm"
            aria-label="Review connection"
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
              writeReviewWorkspaceLocation({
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
                  (searchQuery.includes("/pull/") ||
                    searchQuery.includes("!") ||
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
            forge={activeConnection?.forge}
            compact={Boolean(webLayout)}
            scopes={visibleScopes}
            states={visibleStates}
            counts={isGitHub ? {} : statusCounts}
            onScopesChange={(next) => {
              if (isGitHub) setGithubScopes(next);
              else setGitlabScopes(next);
              writeVisibleMergeRequestScopes(
                next,
                isGitHub
                  ? GITHUB_REVIEW_SCOPE_FILTER_KEY
                  : MERGE_REQUEST_SCOPE_FILTER_KEY,
              );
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
              setOrderBy(nextOrder as ReviewMergeRequestOrder);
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
          title="Review settings"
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
          title="Add Review connection"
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
            aria-label="Dismiss Review error"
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
          <EmptyReview onAdd={() => setConnectionEditor("new")} />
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
            <h2 className="mt-4 text-lg font-semibold">GitLab session unavailable</h2>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              Open {loginRequiredConnection.displayName}, then retry loading reviews.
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
                Retry
              </button>
              <button
                className="primary-button"
                onClick={() => void openReviewUrl(loginRequiredConnection.id, loginRequiredConnection.baseUrl).catch(reason => setError(formatError(reason)))}
              >
                <LogIn className="h-4 w-4" />
                Open GitLab website
              </button>
            </div>
          </div>
        </div>
      ) : (
        <ReviewListLayout
          embedded={Boolean(webLayout)}
          listVisible={mergeRequestListVisible}
        >
          <aside
            id={mergeRequestListId}
            hidden={!webLayout && !mergeRequestListVisible}
            ref={mergeRequestList}
            className={`scrollbar-thin min-h-0 min-w-0 overflow-auto border-r ${webLayout && !webLayout.listVisible ? "hidden" : ""}`}
            aria-label="Merge requests"
            style={webLayout ? { gridColumn: 1, gridRow: 2 } : undefined}
            onScroll={(event) => {
              if (!connectionId || !isMergeRequestListVisible) return;
              writeReviewWorkspaceLocation({
                connectionId,
                ...(selectedKey ? { mergeRequestKey: selectedKey } : {}),
                tab,
                listScrollTop: event.currentTarget.scrollTop,
              }, true);
            }}
          >
            <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background/95 px-4 py-2 text-[11px] text-muted-foreground backdrop-blur">
              <span
                className={`h-2 w-2 rounded-full ${listFreshness === "live" ? "bg-emerald-500" : listFreshness === "offline" ? "bg-amber-500" : "bg-slate-400"}`}
              />
              {listFreshness === "live"
                ? "Live from Review"
                : listFreshness === "offline"
                  ? "Offline cache"
                  : "Cached"}
              <span className="ml-auto">
                {isGitHub && pageInfo.total == null
                  ? `${mergeRequests.length} on this page`
                  : `${pageInfo.total ?? mergeRequests.length} results`}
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
                        void openReviewUrl(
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
                            : safeReviewColor(label.color);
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
                    <ReviewPersonAvatar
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
                        <ReviewPersonAvatar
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
                            <ReviewPersonAvatar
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
                              <ReviewPersonAvatar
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
                            void openReviewUrl(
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
                        await reviewClient.revertReviewCommit({
                          connectionId: detail.connectionId,
                          projectId: detail.projectId,
                          commitSha,
                          branch: detail.targetBranch,
                          dryRun,
                        });
                        setOperationNotice(
                          dryRun
                            ? "Review confirmed this commit can be reverted."
                            : "Revert commit created in Review.",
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
                        await reviewClient.deleteReviewBranch(
                          detail.connectionId,
                          detail.projectId,
                          detail.sourceBranch,
                        );
                        setOperationNotice("Source branch deleted in Review.");
                      } catch (reason) {
                        setError(formatError(reason));
                        throw reason;
                      } finally {
                        setBusy(null);
                      }
                    }}
                    onDeleteMergeRequest={deleteMergeRequest}
                    onOpenReviewUrl={openReviewUrl}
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
                      } satisfies ReviewDiffSelection;
                      setTab("changes");
                      void loadSelectedDiff(selection).catch((reason) => {
                        setError(formatError(reason));
                        setBusy(null);
                      });
                    }}
                    onOpenReviewUrl={openReviewUrl}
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
                        const next = await reviewClient.createReviewPipeline({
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
                        setOperationNotice("Pipeline created in Review.");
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
                          await reviewClient.downloadReviewJobArtifacts(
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
                        reviewClient.listReviewPipelineJobs(
                          detail.connectionId,
                          detail.projectId,
                          pipeline.id,
                          1,
                          100,
                        ),
                        reviewClient.getReviewPipelineReport(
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
                        const next = await reviewClient.actOnReviewPipeline({
                          connectionId: detail.connectionId,
                          projectId: detail.projectId,
                          targetId: pipeline.id,
                          action,
                        });
                        setPipelines((items) =>
                          reconcilePipelineAction(items, next, action),
                        );
                        setOperationNotice(
                          `Pipeline ${action} requested in Review.`,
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
                        const next = await reviewClient.actOnReviewJob({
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
                          `Job ${action} requested in Review.`,
                        );
                      } catch (reason) {
                        setError(formatError(reason));
                      } finally {
                        setBusy(null);
                      }
                    }}
                    onOpenReviewUrl={openReviewUrl}
                  />
                ) : tab === "changes" ? (
                  <Changes
                    embedded={Boolean(webLayout)}
                    active={webLayout?.active !== false}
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
                    onSelectionChange={(selection) =>
                      void loadSelectedDiff(selection).catch((reason) => {
                        setError(formatError(reason));
                        setBusy(null);
                      })
                    }
                    onSelect={(file) => diff && void loadPatch(diff, file)}
                    onPublished={recordPublishedDiscussion}
                    onOpenFile={url => openReviewUrl(detail.connectionId, url, true)}
                    onDraftChange={onDraftChange}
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
                        await reviewClient.listReviewDiscussions(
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
        </ReviewListLayout>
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
        <ReviewSettings
          connections={connections}
          preferences={preferences}
          onClose={() => setSettingsOpen(false)}
          onEdit={(connection) => {
            setSettingsOpen(false);
            setConnectionEditor(connection);
          }}
          onDelete={async (connection) => {
            await reviewClient.deleteReviewConnection(connection.id);
            await refreshConnections();
          }}
          onSave={async (next) => {
            setPreferences(
              await reviewClient.setReviewNotificationPreferences(next),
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
  targets: ReviewRequest[];
  onClose: () => void;
  onUpdated: (next: ReviewRequest) => void;
}) {
  const sameProject = targets.every(
    (item) =>
      item.connectionId === targets[0]?.connectionId &&
      item.projectId === targets[0]?.projectId,
  );
  const [users, setUsers] = useState<ReviewUser[]>([]);
  const [milestones, setMilestones] = useState<ReviewMilestone[]>([]);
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
      reviewClient.listReviewProjectUsers(
        target.connectionId,
        target.projectId,
      ),
      reviewClient.listReviewProjectMilestones(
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
          next = await reviewClient.updateReviewMergeRequest({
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
          next = await reviewClient.operateReviewMergeRequest({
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
  onCreate: (input: ReviewMergeRequestCreateInput) => Promise<ReviewRequest>;
}) {
  const [projectId, setProjectId] = useState(suggestedProjectId ?? "");
  const [projectSearch, setProjectSearch] = useState("");
  const [projects, setProjects] = useState<ReviewProject[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [users, setUsers] = useState<ReviewUser[]>([]);
  const [labels, setLabels] = useState<ReviewLabel[]>([]);
  const [milestones, setMilestones] = useState<ReviewMilestone[]>([]);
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
  const [removeSourceBranch, setRemoveSourceBranch] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    const timeout = window.setTimeout(
      () => {
        void reviewClient
          .listReviewProjects(connectionId, projectSearch || undefined, 1, 100)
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
      reviewClient.listReviewBranches(
        connectionId,
        projectId,
        undefined,
        1,
        100,
      ),
      reviewClient.listReviewProjectUsers(connectionId, projectId),
      reviewClient.listReviewProjectLabels(connectionId, projectId),
      reviewClient.listReviewProjectMilestones(connectionId, projectId),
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
  onCreate: (input: ReviewMergeRequestCreateInput) => Promise<ReviewRequest>;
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
              Create from an existing Review source branch. Review remains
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
  onOpenReviewUrl,
}: {
  detail: ReviewRequest;
  discussions: ReviewThread[];
  currentUserId?: string;
  approval: ReviewApprovalState | null;
  onApprovalChange: (approval: ReviewApprovalState) => void;
  relationships: ReviewRelationshipSummary | null;
  deploymentSummary: ReviewDeploymentSummary | null;
  timeStats: ReviewTimeStats | null;
  mergeTrains: Array<Record<string, unknown>> | null;
  todoState: ReviewTodoState | null;
  busy: string | null;
  onAssign: (assigneeIds: string[]) => Promise<void>;
  onUpdate: (input: ReviewMergeRequestUpdateInput) => Promise<ReviewRequest>;
  onOperate: (
    input: ReviewMergeRequestOperationInput,
  ) => Promise<ReviewRequest>;
  onPublished: (discussion: ReviewThread) => void;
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
  onOpenReviewUrl: (connectionId: string, url: string) => Promise<void>;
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
          {detail.forge === "github" ? (
            <GitHubReviewActions
              detail={detail}
              onOperate={onOperate}
              onRefresh={onOpenDiscussions}
              approval={approval}
              onApprovalChange={onApprovalChange}
            />
          ) : (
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
          )}
          {detail.discussionLocked ? (
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-700 dark:text-amber-300">
              Discussion is locked in Review. Unlock it to add a comment.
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
          {detail.forge !== "github" && (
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
              onOpenReviewUrl={onOpenReviewUrl}
            />
          )}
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
    throw new Error("The task changed in Review. Refresh before trying again.");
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
  detail: ReviewRequest;
  busy: boolean;
  onUpdate: (input: ReviewMergeRequestUpdateInput) => Promise<ReviewRequest>;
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
        Review.
      </p>
    </section>
  );
}

function AssignmentPanel({
  detail,
  busy,
  onAssign,
}: {
  detail: ReviewRequest;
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
            <ReviewUserChip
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
  detail: ReviewRequest;
  currentUserId?: string;
}) {
  const [reactions, setReactions] = useState<ReviewAwardEmoji[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void reviewClient
      .listReviewAwardEmoji(detail.connectionId, detail.projectId, detail.iid)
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
        await reviewClient.deleteReviewAwardEmoji(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          mine.id,
        );
        setReactions((items) => items.filter((item) => item.id !== mine.id));
      } else {
        const next = await reviewClient.addReviewAwardEmoji(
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
  detail: ReviewRequest;
  discussions: ReviewThread[];
  onOpenDiscussions: () => void;
}) {
  const [filter, setFilter] = useState<ReviewActivityFilter>(() => {
    const stored = window.localStorage.getItem(GITLAB_ACTIVITY_FILTER_KEY);
    return ["all", "comments", "commits", "history", "unresolved"].includes(
      stored ?? "",
    )
      ? (stored as ReviewActivityFilter)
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
  const setActivityFilter = (value: ReviewActivityFilter) => {
    setFilter(value);
    writePreference(GITLAB_ACTIVITY_FILTER_KEY, value);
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
                          <ReviewPersonAvatar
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
                            title="Copy Review permalink"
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
  discussion: ReviewThread,
  note: Record<string, unknown>,
): Exclude<ReviewActivityFilter, "all" | "unresolved"> {
  if (note.system !== true) return "comments";
  const body = systemNoteBody(note).toLowerCase();
  return /\b(commit|commits|pushed|compare with previous version)\b/.test(body)
    ? "commits"
    : discussionResolvable(discussion)
      ? "comments"
      : "history";
}

function activityCategoryLabel(
  category: Exclude<ReviewActivityFilter, "all" | "unresolved">,
) {
  return category === "comments"
    ? "Comment"
    : category === "commits"
      ? "Commit"
      : "History";
}

function activityDateKey(value: string) {
  if (!value) return "Unknown date";
  const date = parseReviewDate(value);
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
  detail: ReviewRequest;
  busy: string | null;
  onUpdate: (input: ReviewMergeRequestUpdateInput) => Promise<ReviewRequest>;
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
              <ReviewUserChip connectionId={detail.connectionId} user={user} />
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

function MetadataSummary({ detail }: { detail: ReviewRequest }) {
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
              <ReviewPersonAvatar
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
  onOpenReviewUrl,
}: {
  detail: ReviewRequest;
  relationships: ReviewRelationshipSummary | null;
  deploymentSummary: ReviewDeploymentSummary | null;
  timeStats: ReviewTimeStats | null;
  mergeTrains: Array<Record<string, unknown>> | null;
  busy: string | null;
  onTrackTime: (
    action: "estimate" | "reset_estimate" | "spend" | "reset_spent",
    duration?: string,
    summary?: string,
  ) => Promise<void>;
  onRevert: (dryRun: boolean) => Promise<void>;
  onDeleteSourceBranch: () => Promise<void>;
  onOpenReviewUrl: (connectionId: string, url: string) => Promise<void>;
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
          Record<string, unknown> | undefined;
        return (
          <button
            key={String(deployment.id ?? index)}
            className="secondary-button h-8 w-full justify-between text-xs"
            disabled={!url}
            onClick={() =>
              url && void onOpenReviewUrl(detail.connectionId, url)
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
                  // The parent displays the exact Review error.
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
                  // The parent displays the exact Review error.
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
                  // The parent displays the exact Review error.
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
                  // The parent displays the exact Review error.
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
                ? "Check the repository revert with Review"
                : "Review did not report a merge commit"
            }
            onClick={async () => {
              try {
                await onRevert(true);
                setRevertChecked(true);
              } catch {
                // The parent displays the exact Review error.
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
                  // The parent displays the exact Review error.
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
                  `Delete source branch ${detail.sourceBranch} from Review?`,
                )
              )
                void onDeleteSourceBranch().catch(() => {
                  // The parent displays the exact Review error.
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
  detail: ReviewRequest;
  current: ReviewUser[];
  busy: boolean;
  onClose: () => void;
  onSave: (ids: string[]) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<ReviewUser[]>(current);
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
        void reviewClient
          .listReviewProjectUsers(detail.connectionId, detail.projectId, query)
          .then((items) => {
            if (!stopped) setUsers(mergeReviewUsers(current, items));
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
                <ReviewPersonAvatar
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

function ReviewUserChip({
  connectionId,
  user,
}: {
  connectionId: string;
  user: ReviewUser;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border bg-muted/30 py-1 pl-1 pr-2 text-xs">
      <ReviewPersonAvatar connectionId={connectionId} user={user} small />
      <span>{user.name || user.username}</span>
    </span>
  );
}
function ReviewPersonAvatar({
  connectionId,
  user,
  small = false,
}: {
  connectionId: string;
  user: Pick<ReviewUser, "name" | "username" | "avatarUrl">;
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
    let request = reviewAvatarCache.get(key);
    if (!request) {
      request = reviewClient
        .getReviewUserAvatar(connectionId, user.avatarUrl)
        .catch((reason) => {
          reviewAvatarCache.delete(key);
          throw reason;
        });
      reviewAvatarCache.set(key, request);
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
  detail: ReviewRequest;
  approval: ReviewApprovalState | null;
  onApprovalChange: (approval: ReviewApprovalState) => void;
  mergeTrainSupported: boolean;
  todoState: ReviewTodoState | null;
  busy: string | null;
  onOperate: (
    input: ReviewMergeRequestOperationInput,
  ) => Promise<ReviewRequest>;
  onTodo: (action: "add" | "done") => Promise<void>;
  onOpenDiscussions: () => void;
  onDeleteMergeRequest: () => Promise<void>;
}) {
  const [operation, setOperation] =
    useState<ReviewMergeRequestOperation | null>(null);
  const [squash, setSquash] = useState(false);
  const [removeSourceBranch, setRemoveSourceBranch] = useState(false);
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
                <ReviewUserChip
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
                ? "Review reports that this merge request is not ready to merge."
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
                Review permits this only for project Owners and administrators.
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
              ? await reviewClient.updateReviewApprovalRule(input)
              : await reviewClient.createReviewApprovalRule(input);
            onApprovalChange(next);
            setApprovalRuleEditor(null);
          }}
          onDelete={async (ruleId) => {
            const next = await reviewClient.deleteReviewApprovalRule(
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
  detail: ReviewRequest;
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
          This removes the merge request and its discussions from Review. Type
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
  detail: ReviewRequest;
  rule: Record<string, unknown> | null;
  onCancel: () => void;
  onSave: (input: ReviewApprovalRuleInput) => Promise<void>;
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
  const [users, setUsers] = useState<ReviewUser[]>([]);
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
        void reviewClient
          .listReviewProjectUsers(detail.connectionId, detail.projectId, search)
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
  const input = (): ReviewApprovalRuleInput => ({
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
                <ReviewPersonAvatar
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
  detail: ReviewRequest;
  operation: ReviewMergeRequestOperation;
  initialSquash: boolean;
  initialRemoveSourceBranch: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (
    options: Pick<
      ReviewMergeRequestOperationInput,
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
                placeholder="Use the Review default"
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
                  placeholder="Use the Review default"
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
                Optional Review scheduled merge time; this is separate from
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
  onOpenReviewUrl,
}: {
  detail: ReviewRequest;
  commits: ReviewCommit[];
  contextCommits: ReviewCommit[] | null | undefined;
  busy: string | null;
  onContextUpdated: (commits: ReviewCommit[] | null) => void;
  onCompare: (commit: ReviewCommit, mode: "target" | "commit") => void;
  onOpenReviewUrl: (connectionId: string, url: string) => Promise<void>;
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
      const next = await reviewClient.updateReviewContextCommits(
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
        {detail.forge !== "github" && (
          <section className="rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-start gap-3">
              <div>
                <h3 className="text-sm font-semibold">
                  Previously merged context
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Add full commit SHAs that reviewers need for context. Review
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
                This Review does not expose context commits through its public
                API.
                <button
                  className="secondary-button ml-auto h-8 text-xs"
                  onClick={() =>
                    void onOpenReviewUrl(
                      detail.connectionId,
                      `${detail.webUrl}/commits`,
                    )
                  }
                >
                  Open in Review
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
                    if (contextInputValid)
                      void updateContext(contextShas, true);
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
                  <p className="mt-2 text-xs text-destructive">
                    {contextError}
                  </p>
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
        )}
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

export interface WebsiteDiffSession { historical:boolean; links: {old:string;new:string}|null; snapshot: import("./types").WebsiteSnapshot; open: (url: string, newTab?: boolean) => void; drafts: Map<string, string>; requests: Map<string,{key:string;id:string}> }
export function Changes({
  website,
  embedded = false,
  active = true,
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
  diff: initialDiff,
  discussions,
  selectedFile: initialSelectedFile,
  patch,
  busy,
  expandRequestId,
  onSelectionChange,
  onSelect,
  onPublished,
  onOpenFile,
  onDraftChange,
}: {
  onExit?: () => void;
  website?: WebsiteDiffSession;
  embedded?: boolean;
  active?: boolean;
  continuous?: boolean;
  refreshEnabled: boolean;
  refreshing: boolean;
  refreshError: string | null;
  onRefresh: () => void;
  detail: ReviewRequest;
  commits: ReviewCommit[];
  versions: ReviewDiffVersionSummary[];
  selection: ReviewDiffSelection;
  diff: DiffSnapshot | null;
  discussions: ReviewThread[];
  selectedFile: DiffFile | null;
  patch: string;
  busy: string | null;
  expandRequestId: string | null;
  onSelectionChange: (selection: ReviewDiffSelection) => void;
  onSelect: (file: DiffFile) => void;
  onPublished: (discussion: ReviewThread) => void;
  onOpenFile?: (url: string) => Promise<void> | void;
  onDraftChange?: (dirty: boolean) => void;
}) {
  const preparation = useDiffPreparation({
    connectionId: detail.connectionId, projectId: detail.projectId,
    mergeRequestIid: detail.iid, diff: initialDiff, active, preload: continuous && !website,
  });
  const diff = useMemo(() => initialDiff ? { ...initialDiff, files: preparation.files } : null,
    [initialDiff, preparation.files]);
  const preparationRef = useRef(preparation);
  preparationRef.current = preparation;
  const diffRef = useRef(diff);
  diffRef.current = diff;
  const dirtyFiles = useRef(new Set<string>());
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const handleFileDraftChange = useCallback((key: string, dirty: boolean) => {
    const before = dirtyFiles.current.size > 0;
    if (dirty) dirtyFiles.current.add(key);
    else dirtyFiles.current.delete(key);
    const after = dirtyFiles.current.size > 0;
    if (before !== after) onDraftChangeRef.current?.(after);
  }, []);
  useEffect(() => () => {
    if (dirtyFiles.current.size > 0) {
      dirtyFiles.current.clear();
      onDraftChangeRef.current?.(false);
    }
  }, []);
  const { opened, expand } = useDiffContext(detail.connectionId, detail.projectId, diff, website?.snapshot);
  const selectedFile = initialSelectedFile && (preparation.files.find(file =>
    diffFileKey(file) === diffFileKey(initialSelectedFile)) ?? initialSelectedFile);
  const singleContext = selectedFile ? contextProps(selectedFile, expand, opened[diffFileKey(selectedFile)]) : {};
  const [expanded, setExpanded] = useState(true);
  const continuousRoot = useRef<HTMLDivElement>(null);
  const continuousFiles = useRef(new Map<string, HTMLElement>());
  const continuousSectionObserver = useRef<ResizeObserver | null>(null);
  const measuredFileHeights = useRef(new Map<string, number>());
  const heightBumpFrame = useRef<number | null>(null);
  const [heightVersion, setHeightVersion] = useState(0);
  const [continuousScroll, setContinuousScroll] = useState({ top: 0, height: 800 });
  const continuousScrollRef = useRef(continuousScroll);
  const renderedWindowRef = useRef<{ start: number; end: number }>({ start: 0, end: -1 });
  const [openEditorFiles, setOpenEditorFiles] = useState<Set<string>>(() => new Set());
  const handleFileEditorOpenChange = useCallback((key: string, open: boolean) => {
    setOpenEditorFiles((current) => {
      if (current.has(key) === open) return current;
      const next = new Set(current);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const registerContinuousFile = useCallback((file: DiffFile, element: HTMLElement | null) => {
    const key = diffFileKey(file);
    const previous = continuousFiles.current.get(key);
    if (previous && previous !== element) {
      continuousSectionObserver.current?.unobserve(previous);
    }
    if (element) {
      continuousFiles.current.set(key, element);
      continuousSectionObserver.current?.observe(element);
    } else {
      continuousFiles.current.delete(key);
    }
  }, []);
  const [fileJump, setFileJump] = useState<{ key: string; request: number } | null>(null);
  const fileJumpRef = useRef(fileJump);
  fileJumpRef.current = fileJump;
  useDiffNavigation(continuousRoot, fileJump?.request ?? null, () => {
    if (fileJump) continuousFiles.current.get(fileJump.key)?.scrollIntoView?.({ block: "start" });
  });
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
  const [findAnchor, setFindAnchor] = useState<ReviewDiffFindAnchor | null>(
    null,
  );
  const [findNavigation, setFindNavigation] = useState<{
    key: string;
    matchId: string;
    request: number;
  } | null>(null);
  const [findRequest, setFindRequest] = useState(0);
  useEffect(() => {
    if (!active || !findOpen) return;
    findInput.current?.focus();
    findInput.current?.select();
  }, [active, findOpen, findRequest]);
  const selectChangedFile = useCallback(
    (file: DiffFile) => {
      if (continuous) {
        const key = diffFileKey(file);
        const layout = continuousLayoutRef.current;
        const root = continuousRoot.current;
        if (layout && root) {
          const targetIndex = filteredFilesRef.current.findIndex(
            (candidate) => diffFileKey(candidate) === key,
          );
          if (targetIndex >= 0) {
            const targetTop = layout.tops[targetIndex];
            const height = root.clientHeight || continuousScrollRef.current.height || 800;
            root.scrollTop = targetTop;
            const next = { top: targetTop, height };
            continuousScrollRef.current = next;
            setContinuousScroll(next);
          }
        }
        setFileJump((current) => ({ key, request: (current?.request ?? 0) + 1 }));
        setActiveContinuousPath(file.newPath);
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
      setFindAnchor(
        context.anchor ??
          (selectedFile
            ? {
                fileKey: diffFileKey(selectedFile),
                side: "new",
                line: 0,
                start: 0,
              }
            : null),
      );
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
  const [renderedImage, setRenderedImage] = useState(true);
  const [binaryErrors, setBinaryErrors] = useState<ImageErrors>({});
  const [binaryRevision, setBinaryRevision] = useState(0);
  const [renderedMarkdown, setRenderedMarkdown] = useState(false);
  const [commentPosition, setCommentPosition] =
    useState<SplitDiffLineSelection | null>(null);
  const viewedVersionId = diff ? diffViewedVersionKey(diff) : "";
  const reviewScopeKey = JSON.stringify([
    detail.connectionId,
    detail.projectId,
    detail.iid,
  ]);
  const fileKeysJson = useMemo(
    () =>
      JSON.stringify(
        (diff?.files ?? []).map((file) => ({
          path: file.newPath,
          key: file.reviewKey ?? viewedVersionId,
        })),
      ),
    [diff?.files, viewedVersionId],
  );
  const reviewFiles = useMemo<{ path: string; key: string }[]>(
    () => JSON.parse(fileKeysJson), [fileKeysJson],
  );
  const fileKeys = useMemo(() => new Map(reviewFiles.map(file => [file.path, file.key])), [reviewFiles]);
  const viewedScopeKey = useMemo(
    () => JSON.stringify([reviewScopeKey, viewedVersionId, fileKeysJson]),
    [reviewScopeKey, viewedVersionId, fileKeysJson],
  );
  const [fileReview, setFileReview] = useState({
    scope: "",
    reviewScope: "",
    keys: new Map<string, string>(),
    viewed: new Set<string>(),
    collapsed: new Set<string>(),
    ready: false,
  });
  const activeFileReview = useMemo(
    () => alignFileReview(fileReview, viewedScopeKey, reviewScopeKey, fileKeys),
    [fileReview, viewedScopeKey, reviewScopeKey, fileKeys],
  );
  const filePosition = useRef<{
    scope: string;
    element: HTMLElement;
    fallback: Element | null;
    offset: number;
  } | null>(null);
  const keepFilePosition = useCallback((path?: string) => {
    const root = continuousRoot.current;
    if (!root) return;
    const bounds = root.getBoundingClientRect();
    const sections = Array.from(root.children).filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && child.dataset.diffPath != null,
    );
    const index = sections.findIndex((child) =>
      path != null
        ? child.dataset.diffPath === path
        : child.getBoundingClientRect().bottom > bounds.top,
    );
    const element = index >= 0 ? sections[index] : undefined;
    const header = element?.querySelector<HTMLElement>("header");
    if (!element || !header) return;
    const title = header.getBoundingClientRect();
    if (title.bottom <= bounds.top || title.top >= bounds.bottom) return;
    filePosition.current = {
      scope: viewedScopeKey, element,
      fallback: sections[index + 1] ?? sections[index - 1] ?? null,
      offset: title.top - bounds.top,
    };
  }, [viewedScopeKey]);
  useLayoutEffect(() => {
    const anchor = filePosition.current;
    filePosition.current = null;
    const root = continuousRoot.current;
    if (!root || !anchor || anchor.scope !== viewedScopeKey) return;
    const element = anchor.element.isConnected ? anchor.element : anchor.fallback;
    const header = element?.isConnected ? element.querySelector<HTMLElement>("header") : null;
    if (header && element) root.scrollTop += element.getBoundingClientRect().top + element.clientTop -
      root.getBoundingClientRect().top - anchor.offset;
  });
  const viewedPaths = activeFileReview.viewed;
  const collapsedPaths = activeFileReview.collapsed;
  const viewedReady = activeFileReview.ready;
  const fileContentCollapsed = !!selectedFile && collapsedPaths.has(selectedFile.newPath);
  const setFileCollapsed = useCallback((path: string, collapsed: boolean) => {
    if (collapsed) keepFilePosition(path);
    setFileReview(current => {
      if (current.scope !== viewedScopeKey || current.collapsed.has(path) === collapsed)
        return current;
      const paths = new Set(current.collapsed);
      if (collapsed) paths.add(path);
      else paths.delete(path);
      return { ...current, collapsed: paths };
    });
  }, [viewedScopeKey, keepFilePosition]);
  const setFileViewed = useCallback(async (path: string, viewed: boolean) => {
    await reviewClient.setReviewFileViewed(
      detail.connectionId, detail.projectId, detail.iid, fileKeys.get(path) ?? viewedVersionId, path, viewed,
    );
    keepFilePosition(path);
    setFileReview(current => {
      if (current.scope !== viewedScopeKey) return current;
      const viewedPaths = new Set(current.viewed);
      const collapsedPaths = new Set(current.collapsed);
      if (viewed) {
        viewedPaths.add(path);
        collapsedPaths.add(path);
      } else {
        viewedPaths.delete(path);
        collapsedPaths.delete(path);
      }
      return { ...current, viewed: viewedPaths, collapsed: collapsedPaths };
    });
  }, [detail.connectionId, detail.projectId, detail.iid, viewedVersionId, viewedScopeKey, fileKeys, keepFilePosition]);
  const [viewedBusy, setViewedBusy] = useState(false);
  const [viewedError, setViewedError] = useState<string | null>(null);
  const [binaryBlobs, setBinaryBlobs] = useState<{
    old?: ReviewDiffBlob;
    new?: ReviewDiffBlob;
  }>({});
  const [binaryError, setBinaryError] = useState<string | null>(null);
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
  useEffect(() => {
    if (expandRequestId) setExpanded(true);
  }, [expandRequestId, continuous]);
  useEffect(
    () => { writePreference("miaogit.gitlab.diff-file-mode", fileTreeMode); },
    [fileTreeMode],
  );
  useEffect(() => {
    let active = true;
    setBinaryBlobs({});
    setBinaryError(null);
    setBinaryErrors({});
    if (continuous || !selectedFile || !(selectedFile.binary || (renderedImage && isImageDiffFile(selectedFile))))
      return () => {
        active = false;
      };
    const requests: Array<Promise<ReviewDiffBlob>> = [];
    if (selectedFile.changeKind !== "added")
      requests.push(
        reviewClient.getReviewDiffFileBlob(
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
        reviewClient.getReviewDiffFileBlob(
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
      const next: { old?: ReviewDiffBlob; new?: ReviewDiffBlob } = {};
      const errors: string[] = [];
      const perSide: ImageErrors = {};
      const sides = imageDiffSides(selectedFile);
      for (const [index,result] of results.entries()) {
        if (result.status === "fulfilled")
          next[result.value.side] = result.value;
        else { const message=formatError(result.reason); errors.push(message); perSide[sides[index]]=message; }
      }
      setBinaryBlobs(next);
      setBinaryErrors(perSide);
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
    continuous, renderedImage, binaryRevision,
    selection,
    diff?.refs,
  ]);
  useEffect(() => {
    let active = true;
    setFileReview(current => alignFileReview(current, viewedScopeKey, reviewScopeKey, fileKeys));
    setViewedError(null);
    if (!viewedVersionId) return;
    void reviewClient
      .listReviewViewedFiles(
        detail.connectionId, detail.projectId, detail.iid, viewedVersionId, reviewFiles,
      )
      .then((paths) => {
        if (active) setFileReview(current => ({
          ...current, viewed: new Set(paths),
          collapsed: new Set([...current.collapsed, ...paths]), ready: true,
        }));
      })
      .catch(() => {
        if (active) setFileReview(current => ({ ...current, ready: true }));
      });
    return () => { active = false; };
  }, [detail.connectionId, detail.iid, detail.projectId, viewedScopeKey, viewedVersionId, reviewScopeKey, fileKeys, reviewFiles]);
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
    writePreference(GITLAB_DIFF_FILE_BROWSER_WIDTH_KEY, String(width));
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
    if (!active) return;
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
    active,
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
  const orderedFiles = useMemo(
    () => orderedDiffFiles(diff?.files ?? [], fileTreeMode),
    [diff?.files, fileTreeMode],
  );
  const filteredFiles = useMemo(
    () =>
      fileFilter === "all" ? orderedFiles : orderedFiles.filter((file) => {
        if (fileFilter === "binary") return file.binary;
        if (fileFilter === "viewed") return viewedPaths.has(file.newPath);
        if (fileFilter === "unviewed") return !viewedPaths.has(file.newPath);
        return file.changeKind === fileFilter;
      }),
    [orderedFiles, fileFilter, viewedPaths],
  );
  const filteredFilesRef = useRef(filteredFiles);
  filteredFilesRef.current = filteredFiles;
  const filesByNewPath = useMemo(
    () => new Map((diff?.files ?? []).map((file) => [file.newPath, file])),
    [diff?.files],
  );
  const continuousSnapshotKey = diff ? diffSnapshotKey(diff) : "";
  const lastContinuousSnapshotKey = useRef(continuousSnapshotKey);
  if (lastContinuousSnapshotKey.current !== continuousSnapshotKey) {
    lastContinuousSnapshotKey.current = continuousSnapshotKey;
    measuredFileHeights.current.clear();
  }
  useEffect(() => {
    setOpenEditorFiles(new Set());
    const next = { top: 0, height: continuousRoot.current?.clientHeight || 800 };
    continuousScrollRef.current = next;
    setContinuousScroll(next);
    setHeightVersion(0);
  }, [continuousSnapshotKey]);
  const virtualizeContinuous =
    continuous && filteredFiles.length > VIRTUALIZE_CONTINUOUS_FILES_THRESHOLD;
  const continuousLayout = useMemo(() => {
    if (!virtualizeContinuous) return null;
    const count = filteredFiles.length;
    const heights = new Float64Array(count);
    const tops = new Float64Array(count);
    let cursor = 0;
    for (let index = 0; index < count; index += 1) {
      const file = filteredFiles[index];
      const collapsed = collapsedPaths.has(file.newPath);
      const measureKey = continuousFileMeasureKey(file, collapsed, viewMode);
      const measured = measuredFileHeights.current.get(measureKey);
      const height = measured ?? estimateContinuousFileHeight(file, collapsed);
      tops[index] = cursor;
      heights[index] = height;
      cursor += height + CONTINUOUS_FILE_GAP;
    }
    return { tops, heights, totalHeight: cursor };
  }, [
    virtualizeContinuous,
    filteredFiles,
    collapsedPaths,
    viewMode,
    heightVersion,
    continuousSnapshotKey,
  ]);
  const continuousLayoutRef = useRef(continuousLayout);
  continuousLayoutRef.current = continuousLayout;
  const findDiffKey = useMemo(
    () => (diff ? JSON.stringify([diff.refs, diff.selection]) : ""),
    [diff],
  );
  useEffect(() => {
    if (!findOpen) {
      setFindPatches({});
      setFindIndexKey("");
      setFindIndexing(false);
      setFindIndexError(null);
      return;
    }
    const currentDiff = diffRef.current;
    if (!currentDiff || !findDiffKey || findIndexKey === findDiffKey)
      return;
    let stopped = false;
    let failures = 0;
    const patches: Record<string, string> = {};
    const files = currentDiff.files.filter((file) => !file.binary && !file.tooLarge);
    const prepared = preparationRef.current.patches;
    const missing: DiffFile[] = [];
    for (const file of files) {
      const key = diffFindFileKey(file.oldPath, file.newPath);
      const cached = file.patch ?? prepared[diffPreparationFileKey(file)];
      if (cached != null) patches[key] = cached;
      else missing.push(file);
    }
    if (!missing.length) {
      setFindPatches(patches);
      setFindIndexKey(findDiffKey);
      setFindIndexing(false);
      setFindIndexError(null);
      return;
    }
    setFindIndexing(true);
    setFindIndexError(null);
    const loadMissing = async () => {
      if (website) {
        let nextIndex = 0;
        const worker = async () => {
          while (!stopped) {
            const index = nextIndex++;
            if (index >= missing.length) return;
            const file = missing[index];
            const key = diffFindFileKey(file.oldPath, file.newPath);
            try {
              patches[key] = await reviewClient.websiteResource(website.snapshot, "context", {
                path: file.newPath, lines: DEFAULT_DIFF_CONTEXT_LINES,
                ignore: !!currentDiff.selection.ignoreWhitespace,
              });
            } catch {
              failures += 1;
            }
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(6, Math.max(1, missing.length)) }, worker),
        );
      } else {
        const chunkSize = 32;
        for (let offset = 0; offset < missing.length && !stopped; offset += chunkSize) {
          const chunk = missing.slice(offset, offset + chunkSize);
          try {
            const results = await reviewClient.getReviewDiffFilePatches(
              detail.connectionId,
              detail.projectId,
              detail.iid,
              chunk.map((file) => ({ oldPath: file.oldPath, newPath: file.newPath })),
              DEFAULT_DIFF_CONTEXT_LINES,
              currentDiff.selection,
              currentDiff.refs,
            );
            const matched = new Set<string>();
            for (const result of results) {
              const key = diffFindFileKey(result.oldPath, result.newPath);
              matched.add(key);
              if (result.patch != null) patches[key] = result.patch;
              else failures += 1;
            }
            for (const file of chunk) {
              const key = diffFindFileKey(file.oldPath, file.newPath);
              if (!matched.has(key)) failures += 1;
            }
          } catch {
            failures += chunk.length;
          }
        }
      }
    };
    void loadMissing().then(() => {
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
    preparation.requestPatch,
    findDiffKey,
    findIndexKey,
    findOpen,
  ]);
  const findHasQuery = findQuery.length > 0;
  const findIndex = useMemo(
    () =>
      findOpen && findHasQuery && findIndexKey === findDiffKey
        ? buildDiffFindIndex(filteredFiles, findPatches, opened)
        : [],
    [filteredFiles, findDiffKey, findIndexKey, findPatches, findOpen, findHasQuery, opened],
  );
  const findMatches = useMemo(
    () => diffFindMatches(findIndex, findQuery, viewMode),
    [findIndex, findQuery, viewMode],
  );
  const findNavigationKey = JSON.stringify([findDiffKey, findQuery, viewMode]);
  const findPosition = useMemo(() => {
    const navigated =
      findNavigation?.key === findNavigationKey
        ? findMatches.findIndex((match) => match.id === findNavigation.matchId)
        : -1;
    return navigated >= 0
      ? navigated
      : diffFindStartPosition(
          findIndex,
          findMatches,
          findAnchor,
        );
  }, [
    findIndex,
    findAnchor,
    findMatches,
    findNavigation,
    findNavigationKey,
  ]);
  const matched = findPosition >= 0 ? (findMatches[findPosition] ?? null) : null;
  const currentFindMatch = useMemo(() => matched ? {
    ...matched,
    id: JSON.stringify([matched.id, findQuery, findNavigation?.request ?? 0, findRequest]),
  } : null, [matched, findQuery, findNavigation?.request, findRequest]);
  const openDiffFile = useMemo(() => website
    ? (url: string) => website.open(url, true)
    : onOpenFile, [website, onOpenFile]);
  const moveFind = useCallback(
    (offset: number) => {
      if (!findMatches.length) return;
      const position =
        (findPosition + offset + findMatches.length) % findMatches.length;
      setFindNavigation(current => ({
        key: findNavigationKey,
        matchId: findMatches[position].id,
        request: (current?.request ?? 0) + 1,
      }));
    },
    [findMatches, findNavigationKey, findPosition],
  );
  const revealedFind = useRef<string | null>(null);
  useEffect(() => {
    if (!findOpen || !currentFindMatch || !diff) {
      revealedFind.current = null;
      return;
    }
    const request = JSON.stringify([findDiffKey, currentFindMatch.id]);
    if (revealedFind.current === request) return;
    revealedFind.current = request;
    const file = diff.files.find(
      (candidate) =>
        diffFindFileKey(candidate.oldPath, candidate.newPath) ===
        currentFindMatch.fileKey,
    );
    if (!file) return;
    if (!continuous) {
      setFileCollapsed(file.newPath, false);
      setRenderedMarkdown(false);
      setRenderedImage(false);
    }
    if (continuous) {
      setFileJump(null);
      setActiveContinuousPath(file.newPath);
      const layout = continuousLayoutRef.current;
      const root = continuousRoot.current;
      const key = diffFileKey(file);
      if (layout && root && !continuousFiles.current.has(key)) {
        const targetIndex = filteredFilesRef.current.findIndex(
          (candidate) => diffFileKey(candidate) === key,
        );
        if (targetIndex >= 0) {
          const targetTop = layout.tops[targetIndex];
          const height = root.clientHeight || continuousScrollRef.current.height || 800;
          root.scrollTop = targetTop;
          const next = { top: targetTop, height };
          continuousScrollRef.current = next;
          setContinuousScroll(next);
        }
      }
    } else if (
      !selectedFile ||
      diffFileKey(file) !== diffFileKey(selectedFile)
    ) {
      onSelect(file);
    }
  }, [
    continuous,
    currentFindMatch?.id,
    findDiffKey,
    diff,
    findOpen,
    onSelect,
    selectedFile,
    setFileCollapsed,
  ]);
  const virtualContinuousSegments = useMemo(() => {
    if (!virtualizeContinuous || !continuousLayout) return null;
    const { tops, heights, totalHeight } = continuousLayout;
    const count = filteredFiles.length;
    const windowRange = computeContinuousWindow(
      tops,
      heights,
      continuousScroll.top,
      continuousScroll.height,
    );
    renderedWindowRef.current = windowRange;
    const mounted = new Set<number>();
    for (let index = windowRange.start; index <= windowRange.end; index += 1) {
      mounted.add(index);
    }
    const pinnedKeys = new Set(openEditorFiles);
    if (fileJump) pinnedKeys.add(fileJump.key);
    const findKey = findOpen && currentFindMatch ? currentFindMatch.fileKey : null;
    if (pinnedKeys.size > 0 || findKey != null) {
      for (let index = 0; index < count; index += 1) {
        const file = filteredFiles[index];
        if (
          pinnedKeys.has(diffFileKey(file)) ||
          (findKey != null &&
            diffFindFileKey(file.oldPath, file.newPath) === findKey)
        ) {
          mounted.add(index);
        }
      }
    }
    const indices = Array.from(mounted).sort((left, right) => left - right);
    const segments: Array<
      | { kind: "spacer"; key: string; height: number }
      | { kind: "file"; index: number; file: DiffFile }
    > = [];
    let cursor = 0;
    for (const index of indices) {
      if (index > cursor) {
        const height = Math.round(tops[index] - tops[cursor]);
        if (height > 0) {
          segments.push({
            kind: "spacer",
            key: cursor === 0 ? "spacer-top" : `spacer-gap:${cursor}:${index}`,
            height,
          });
        }
      }
      segments.push({ kind: "file", index, file: filteredFiles[index] });
      cursor = index + 1;
    }
    if (cursor < count) {
      const height = Math.round(totalHeight - tops[cursor]);
      if (height > 0) {
        segments.push({ kind: "spacer", key: "spacer-bottom", height });
      }
    }
    return segments;
  }, [
    virtualizeContinuous,
    continuousLayout,
    filteredFiles,
    continuousScroll,
    openEditorFiles,
    fileJump,
    findOpen,
    currentFindMatch,
  ]);
  useEffect(() => {
    if (!virtualizeContinuous) return;
    const root = continuousRoot.current;
    if (!root) return;
    const syncViewport = () => {
      const nextHeight = root.clientHeight || 800;
      const nextTop = root.scrollTop;
      if (
        Math.abs(nextHeight - continuousScrollRef.current.height) >= 1 ||
        Math.abs(nextTop - continuousScrollRef.current.top) >= 1
      ) {
        const next = { top: nextTop, height: nextHeight };
        continuousScrollRef.current = next;
        setContinuousScroll(next);
      }
    };
    syncViewport();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const currentRoot = continuousRoot.current;
      if (!currentRoot || currentRoot.closest("[hidden]")) return;
      const rootBounds = currentRoot.getBoundingClientRect();
      if (rootBounds.height <= 0) return;
      let rootResized = false;
      const layout = continuousLayoutRef.current;
      const resized: Array<{
        index: number;
        delta: number;
        bottom: number;
      }> = [];
      for (const entry of entries) {
        if (entry.target === currentRoot) {
          rootResized = true;
          continue;
        }
        if (!(entry.target instanceof HTMLElement)) continue;
        const measureKey = entry.target.dataset.diffMeasureKey;
        const indexText = entry.target.dataset.diffIndex;
        if (!measureKey || indexText == null) continue;
        const index = Number(indexText);
        if (!Number.isInteger(index) || index < 0) continue;
        const rect = entry.target.getBoundingClientRect();
        const nextHeight = Math.round(rect.height);
        if (nextHeight <= 0) continue;
        const prevHeight =
          measuredFileHeights.current.get(measureKey) ??
          layout?.heights[index] ??
          nextHeight;
        const delta = nextHeight - prevHeight;
        if (Math.abs(delta) > 1) {
          measuredFileHeights.current.set(measureKey, nextHeight);
          resized.push({ index, delta, bottom: rect.bottom });
        }
      }
      if (resized.length > 0) {
        resized.sort((left, right) => left.index - right.index);
        let deltaAbove = 0;
        for (const item of resized) {
          const oldBottom = item.bottom - deltaAbove - item.delta;
          if (oldBottom <= rootBounds.top + 4) {
            deltaAbove += item.delta;
          }
        }
        if (deltaAbove !== 0 && !fileJumpRef.current) {
          currentRoot.scrollTop += deltaAbove;
        }
        if (heightBumpFrame.current == null) {
          heightBumpFrame.current = window.requestAnimationFrame(() => {
            heightBumpFrame.current = null;
            const liveRoot = continuousRoot.current;
            if (liveRoot) {
              const next = {
                top: liveRoot.scrollTop,
                height: liveRoot.clientHeight || 800,
              };
              continuousScrollRef.current = next;
              setContinuousScroll(next);
            }
            setHeightVersion((value) => value + 1);
          });
        }
      } else if (rootResized) {
        const nextHeight = currentRoot.clientHeight || 800;
        if (Math.abs(nextHeight - continuousScrollRef.current.height) >= 1) {
          const next = { top: currentRoot.scrollTop, height: nextHeight };
          continuousScrollRef.current = next;
          setContinuousScroll(next);
        }
      }
    });
    continuousSectionObserver.current = observer;
    observer.observe(root);
    for (const element of continuousFiles.current.values()) {
      observer.observe(element);
    }
    return () => {
      observer.disconnect();
      if (continuousSectionObserver.current === observer) {
        continuousSectionObserver.current = null;
      }
      if (heightBumpFrame.current != null) {
        window.cancelAnimationFrame(heightBumpFrame.current);
        heightBumpFrame.current = null;
      }
    };
  }, [virtualizeContinuous, continuousSnapshotKey]);
  const trackActiveContinuousFile = useCallback(() => {
    if (continuousScrollFrame.current != null) return;
    continuousScrollFrame.current = window.requestAnimationFrame(() => {
      continuousScrollFrame.current = null;
      const root = continuousRoot.current;
      if (!root || !root.children.length) return;
      const layout = continuousLayoutRef.current;
      if (layout) {
        const nextTop = root.scrollTop;
        const nextHeight = root.clientHeight || 800;
        const nextWindow = computeContinuousWindow(
          layout.tops,
          layout.heights,
          nextTop,
          nextHeight,
        );
        if (
          nextWindow.start !== renderedWindowRef.current.start ||
          nextWindow.end !== renderedWindowRef.current.end
        ) {
          const next = { top: nextTop, height: nextHeight };
          continuousScrollRef.current = next;
          setContinuousScroll(next);
        }
        const bounds = root.getBoundingClientRect();
        const threshold = bounds.top + 48;
        let path: string | undefined;
        for (let i = 0; i < root.children.length; i += 1) {
          const child = root.children.item(i);
          if (!(child instanceof HTMLElement) || child.dataset.diffPath == null) {
            continue;
          }
          const rect = child.getBoundingClientRect();
          if (rect.bottom > threshold && rect.top < bounds.bottom) {
            path = child.dataset.diffPath;
            break;
          }
        }
        if (!path) {
          const files = filteredFilesRef.current;
          if (files.length > 0) {
            const idx = findContinuousIndexAtOffset(
              layout.tops,
              layout.heights,
              nextTop + 48,
            );
            path = files[idx]?.newPath;
          }
        }
        if (path) {
          setActiveContinuousPath((current) =>
            current === path ? current : path,
          );
        }
        return;
      }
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
    if (!active || !expanded) return;
    const navigate = (event: KeyboardEvent) => {
      const editing = "input, textarea, select, [contenteditable='true']";
      if (
        event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
        (event.target instanceof Element && event.target.closest(editing)) ||
        document.activeElement?.closest(editing)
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
  }, [active, expanded, navigateFile]);
  if (!diff) return <Loading label="Loading local diff…" />;
  return (
    <>
      {expanded && !website && !embedded && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm"
          aria-hidden="true"
        />
      )}
      <div
        className={`gitlab-local-workspace flex min-h-0 flex-col bg-card shadow-2xl ${website || embedded ? "absolute inset-0 overflow-hidden" : expanded ? "fixed inset-x-3 bottom-3 top-shell-header z-[60] mt-3 overflow-hidden rounded-xl border" : "relative flex-1"}`}
        role={website || embedded ? "region" : expanded ? "dialog" : undefined}
        aria-modal={expanded && !website && !embedded ? true : undefined}
        aria-label={website ? "Local GitHub diff" : expanded ? "Expanded side-by-side diff" : undefined}
      >
        <div className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2">
          <span className="text-xs text-muted-foreground">Compare</span>
          <span className="rounded-md border bg-muted/30 px-2 py-1 font-mono text-xs">
            {detail.targetBranch || detail.projectPath}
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
            disabled={busy === "diff" || refreshing || (!!website && !versions.length)}
            onChange={(event) => {
              const [kind, ...parts] = event.target.value.split(":");
              const id = parts.join(":");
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
            <option value="">{website ? (detail.sourceBranch || `PR #${detail.iid}`) : "Latest version"}</option>
            {versions.map((version, index) => (
              <option key={version.id} value={`version:${version.id}`}>
                {website ? "Snapshot" : "Version"} {versions.length - index} ·{" "}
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
            {website ? (website.historical ? "Historical comparison · comments disabled" : diff.commentable ? "Website session · comments enabled" : "Read-only") : diff.commentable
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
          <button
            className="icon-button h-8 w-8"
            aria-label="Expand all files"
            title="Expand all files"
            onClick={() => setFileReview(current => ({ ...current, collapsed: new Set() }))}
          >
            <ChevronsUpDown className="h-4 w-4" />
          </button>
          <button
            className="icon-button h-8 w-8"
            aria-label="Collapse all files"
            title="Collapse all files"
            onClick={() => {
              keepFilePosition();
              setFileJump(null);
              setFileReview(current => ({
                ...current, collapsed: new Set(diff.files.map(file => file.newPath)),
              }));
            }}
          >
            <ChevronsDownUp className="h-4 w-4" />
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
        {viewedError && (
          <div role="alert" className="border-b px-3 py-2 text-sm text-destructive">
            {viewedError}
          </div>
        )}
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
            className="flex min-h-10 shrink-0 items-center justify-end gap-1 border-b border-[color:var(--diff-border)] bg-[color:var(--diff-surface)] px-2"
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
                    {diff.source === "local_git" ? "local Git" : diff.source === "github_website" ? "GitHub website" : "Review API"} ·{" "}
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
                <ReviewFileTree
                  files={filteredFiles}
                  totalFiles={diff.files}
                  statsPending={preparation.statsPending}
                  selectedFile={
                    continuous
                      ? ((activeContinuousPath != null
                          ? filesByNewPath.get(activeContinuousPath)
                          : undefined) ?? selectedFile)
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
              className="gitlab-diff-files scrollbar-thin min-h-0 min-w-0 overflow-auto bg-[color:var(--diff-background)] text-[color:var(--diff-code)]"
              aria-label="Continuous file diffs"
              onWheel={() => {
                setFileJump(null);
              }}
              onTouchStart={() => {
                setFileJump(null);
              }}
              onPointerDownCapture={() => {
                setFileJump(null);
              }}
              onKeyDown={() => {
                setFileJump(null);
              }}
              onScroll={trackActiveContinuousFile}
            >
              {virtualContinuousSegments
                ? virtualContinuousSegments.map((segment) => {
                    if (segment.kind === "spacer") {
                      return (
                        <div
                          key={segment.key}
                          data-diff-spacer=""
                          aria-hidden="true"
                          style={{ height: segment.height }}
                        />
                      );
                    }
                    const { file, index } = segment;
                    const fileKey = diffFileKey(file);
                    const collapsed = collapsedPaths.has(file.newPath);
                    return (
                      <ContinuousDiffFile
                        key={`${continuousSnapshotKey}:${fileKey}`}
                        website={website}
                        detail={detail}
                        diff={diff}
                        file={file}
                        fileIndex={index}
                        measureKey={continuousFileMeasureKey(file, collapsed, viewMode)}
                        discussions={discussions}
                        root={continuousRoot}
                        initial={index === 0 || (fileJump != null && fileKey === fileJump.key)}
                        register={registerContinuousFile}
                        loadInitialPatch={website ? undefined : preparation.requestPatch}
                        indexedPatch={findIndexKey === findDiffKey ? findPatches[fileKey] : undefined}
                        expand={expand}
                        contextPages={opened[fileKey]}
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
                        viewedReady={viewedReady}
                        onViewed={setFileViewed}
                        collapsed={collapsed}
                        onCollapsed={setFileCollapsed}
                        onOpenFile={openDiffFile}
                        onDraftChange={handleFileDraftChange}
                        onEditorOpenChange={handleFileEditorOpenChange}
                      />
                    );
                  })
                : filteredFiles.map((file, index) => {
                    const fileKey = diffFileKey(file);
                    const collapsed = collapsedPaths.has(file.newPath);
                    return (
                      <ContinuousDiffFile
                        key={`${continuousSnapshotKey}:${fileKey}`}
                        website={website}
                        detail={detail}
                        diff={diff}
                        file={file}
                        fileIndex={index}
                        measureKey={continuousFileMeasureKey(file, collapsed, viewMode)}
                        discussions={discussions}
                        root={continuousRoot}
                        initial={index === 0}
                        register={registerContinuousFile}
                        loadInitialPatch={website ? undefined : preparation.requestPatch}
                        indexedPatch={findIndexKey === findDiffKey ? findPatches[fileKey] : undefined}
                        expand={expand}
                        contextPages={opened[fileKey]}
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
                        viewedReady={viewedReady}
                        onViewed={setFileViewed}
                        collapsed={collapsed}
                        onCollapsed={setFileCollapsed}
                        onOpenFile={openDiffFile}
                        onDraftChange={handleFileDraftChange}
                        onEditorOpenChange={handleFileEditorOpenChange}
                      />
                    );
                  })}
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
              className="gitlab-diff-file gitlab-diff-single flex min-h-0 min-w-0 flex-col bg-[color:var(--diff-background)] text-[color:var(--diff-code)]"
            >
              <div className="gitlab-diff-file-header flex flex-shrink-0 items-center gap-3 px-3">
                <FileCode2 className="h-4 w-4 text-[color:var(--diff-muted)]" />
                {selectedFile ? <ReviewFileTitle file={selectedFile} /> : <span className="flex-1">No file selected</span>}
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
                {selectedFile && onOpenFile && (
                  <ViewFileButton file={selectedFile} connectionId={detail.connectionId}
                    projectId={detail.projectId} refs={diff.refs} onOpen={onOpenFile} />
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
                    onClick={() => setFileCollapsed(selectedFile.newPath, !fileContentCollapsed)}
                  >
                    {fileContentCollapsed
                      ? "Show file contents"
                      : "Hide file contents"}
                  </button>
                )}
                {selectedFile && (
                  <ReviewViewedButton
                    viewed={viewedPaths.has(selectedFile.newPath)}
                    disabled={viewedBusy || !viewedReady}
                    onToggle={async () => {
                      const path = selectedFile.newPath;
                      const next = !viewedPaths.has(path);
                      setViewedBusy(true);
                      setViewedError(null);
                      try {
                        await setFileViewed(path, next);
                      } catch (reason) {
                        setViewedError(formatError(reason));
                      } finally {
                        setViewedBusy(false);
                      }
                    }}
                  />
                )}
                {selectedFile && isImageDiffFile(selectedFile) && !selectedFile.binary && <ImagePreviewToggle active={renderedImage} onToggle={() => setRenderedImage(v=>!v)} />}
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
                      className="cursor-text select-text truncate border-r border-[color:var(--diff-border)] px-3 py-2"
                      title={selectedFile?.oldPath}
                    >
                      − {selectedFile?.oldPath ?? "Old file"}
                    </div>
                    <div
                      className="cursor-text select-text truncate px-3 py-2"
                      title={selectedFile?.newPath}
                    >
                      + {selectedFile?.newPath ?? "New file"}
                    </div>
                  </div>
                )}
              <div className="min-h-0 flex-1">
                {fileContentCollapsed && selectedFile && (
                  <div className="grid h-full place-items-center text-sm text-[color:var(--diff-muted)]">
                    File contents collapsed.
                  </div>
                )}
                <div hidden={fileContentCollapsed} className="h-full">
                  {busy === "patch" && !patch ? (
                    <Loading label="Loading exact local file…" />
                  ) : !selectedFile ? (
                    <div className="grid h-full place-items-center text-sm text-[color:var(--diff-muted)]">
                      No changed files.
                    </div>
                  ) : isUnchangedRename(selectedFile) && !(renderedImage && isImageDiffFile(selectedFile)) ? (
                    <RenameNotice file={selectedFile} />
                  ) : selectedFile.binary || (renderedImage && isImageDiffFile(selectedFile)) ? (
                    <BinaryDiffPreview key={diffSnapshotKey(diff)+selectedFile.newPath+binaryRevision} blobs={binaryBlobs} error={binaryError} errors={binaryErrors} sides={imageDiffSides(selectedFile)} onRetry={()=>setBinaryRevision(v=>v+1)} />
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
                              onDraftChange={(dirty) => handleFileDraftChange(diffFileKey(selectedFile), dirty)}
                            />
                          ) : undefined
                        }
                      />
                    </div>
                  ) : viewMode === "side-by-side" ? (
                    <ReviewSplitDiff
                      key={diffPatchCacheKey(selectedFile, DEFAULT_DIFF_CONTEXT_LINES, diff)}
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
                      {...singleContext}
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
                            onDraftChange={(dirty) => handleFileDraftChange(diffFileKey(selectedFile), dirty)}
                          />
                        ) : undefined
                      }
                    />
                  ) : (
                    <UnifiedDiff
                      key={diffPatchCacheKey(selectedFile, DEFAULT_DIFF_CONTEXT_LINES, diff)}
                      {...singleContext}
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

interface SharedFileObserver {
  observer: IntersectionObserver;
  callbacks: Map<Element, (intersecting: boolean) => void>;
}
const VIRTUALIZE_CONTINUOUS_FILES_THRESHOLD = 24;
const CONTINUOUS_FILE_GAP = 16;
const CONTINUOUS_OVERSCAN_PX = 900;
const CONTINUOUS_OVERSCAN_BEFORE = 4;
const CONTINUOUS_OVERSCAN_AFTER = 5;

function continuousFileMeasureKey(
  file: DiffFile,
  collapsed: boolean,
  viewMode: "side-by-side" | "unified",
): string {
  return `${diffFileKey(file)}:${collapsed ? "c" : viewMode}`;
}

function estimateContinuousFileHeight(file: DiffFile, collapsed: boolean): number {
  if (collapsed) return 44;
  if (isUnchangedRename(file)) return 84;
  if (file.binary || file.tooLarge) return 160;
  if (file.additions == null && file.deletions == null) return 240;
  return Math.min(
    960,
    Math.max(120, Math.round(44 + ((file.additions ?? 0) + (file.deletions ?? 0)) * 20.16)),
  );
}

function findContinuousIndexAtOffset(
  tops: Float64Array,
  heights: Float64Array,
  offset: number,
): number {
  const count = tops.length;
  if (count === 0) return 0;
  let low = 0;
  let high = count - 1;
  let found = count - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (tops[mid] + CONTINUOUS_FILE_GAP + heights[mid] > offset) {
      found = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  return found;
}

function computeContinuousWindow(
  tops: Float64Array,
  heights: Float64Array,
  scrollTop: number,
  viewportHeight: number,
): { start: number; end: number } {
  const count = tops.length;
  if (count === 0) return { start: 0, end: -1 };
  const firstVisible = findContinuousIndexAtOffset(tops, heights, scrollTop);
  const bottom = scrollTop + Math.max(viewportHeight, 1);
  let low = firstVisible;
  let high = count - 1;
  let lastVisible = firstVisible;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (tops[mid] < bottom) {
      lastVisible = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  let start = firstVisible;
  while (
    start > 0 &&
    firstVisible - start < CONTINUOUS_OVERSCAN_BEFORE &&
    scrollTop - (tops[start - 1] + CONTINUOUS_FILE_GAP + heights[start - 1]) <
      CONTINUOUS_OVERSCAN_PX
  ) {
    start -= 1;
  }
  let end = lastVisible;
  while (
    end + 1 < count &&
    end - lastVisible < CONTINUOUS_OVERSCAN_AFTER &&
    tops[end + 1] - bottom < CONTINUOUS_OVERSCAN_PX
  ) {
    end += 1;
  }
  return { start, end };
}

const continuousFileObservers = new WeakMap<Element, SharedFileObserver>();
function observeContinuousFile(
  root: Element | null,
  element: Element,
  onChange: (intersecting: boolean) => void,
): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onChange(true);
    return () => {};
  }
  if (!root) {
    const observer = new IntersectionObserver(
      (entries) => onChange(entries.some((entry) => entry.isIntersecting)),
      { root: null, rootMargin: "1200px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }
  let entry = continuousFileObservers.get(root);
  if (!entry) {
    const callbacks = new Map<Element, (intersecting: boolean) => void>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const item of entries) {
          callbacks.get(item.target)?.(item.isIntersecting);
        }
      },
      { root, rootMargin: "1200px 0px" },
    );
    entry = { observer, callbacks };
    continuousFileObservers.set(root, entry);
  }
  entry.callbacks.set(element, onChange);
  entry.observer.observe(element);
  return () => {
    const current = continuousFileObservers.get(root);
    if (!current) return;
    current.callbacks.delete(element);
    current.observer.unobserve(element);
    if (!current.callbacks.size) {
      current.observer.disconnect();
      continuousFileObservers.delete(root);
    }
  };
}

const ContinuousDiffFile = memo(function ContinuousDiffFile({
  website,
  detail,
  diff,
  file,
  fileIndex,
  measureKey,
  discussions,
  root,
  initial,
  register,
  indexedPatch,
  expand,
  contextPages,
  loadInitialPatch,
  findQuery,
  findMatch,
  viewMode,
  onPublished,
  viewed,
  onViewed,
  viewedReady,
  collapsed,
  onCollapsed,
  onOpenFile,
  onDraftChange,
  onEditorOpenChange,
}: {
  website?: WebsiteDiffSession;
  detail: ReviewRequest;
  diff: DiffSnapshot;
  file: DiffFile;
  fileIndex: number;
  measureKey: string;
  discussions: ReviewThread[];
  root: React.RefObject<HTMLDivElement>;
  initial: boolean;
  register: (file: DiffFile, element: HTMLElement | null) => void;
  indexedPatch?: string;
  expand: ExpandContext;
  contextPages?: ContextProps["contextPages"];
  loadInitialPatch?: (file: DiffFile) => Promise<string>;
  findQuery: string;
  findMatch: ReviewDiffFindMatch | null;
  viewMode: "side-by-side" | "unified";
  onPublished: (discussion: ReviewThread) => void;
  viewed: boolean;
  onViewed: (path: string, viewed: boolean) => Promise<void>;
  viewedReady: boolean;
  collapsed: boolean;
  onCollapsed: (path: string, collapsed: boolean) => void;
  onOpenFile?: (url: string) => Promise<void> | void;
  onDraftChange?: (fileKey: string, dirty: boolean) => void;
  onEditorOpenChange?: (fileKey: string, open: boolean) => void;
}) {
  const host = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const savedHeight = useRef(0);
  const [visible, setVisible] = useState(initial);
  useEffect(() => {
    if (initial) setVisible(true);
  }, [initial]);
  const [patch, setPatch] = useState<string | null>(
    file.patch ?? indexedPatch ?? null,
  );
  const fileContext = contextProps(file, expand, contextPages);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [viewedBusy, setViewedBusy] = useState(false);
  const [viewedError, setViewedError] = useState<string | null>(null);
  const [renderedImage, setRenderedImage] = useState(true);
  const [imageErrors, setImageErrors] = useState<ImageErrors>({});
  const [renderedMarkdown, setRenderedMarkdown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blobs, setBlobs] = useState<{
    old?: ReviewDiffBlob;
    new?: ReviewDiffBlob;
  }>({});
  const [position, setPosition] = useState<SplitDiffLineSelection | null>(null);
  const keepMounted = visible || position != null || findMatch != null;
  const draftFileKey = diffFileKey(file);
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const reportDraft = useCallback(
    (dirty: boolean) => onDraftChangeRef.current?.(draftFileKey, dirty),
    [draftFileKey],
  );
  const onEditorOpenChangeRef = useRef(onEditorOpenChange);
  onEditorOpenChangeRef.current = onEditorOpenChange;
  const editorOpen = position != null;
  useEffect(() => {
    onEditorOpenChangeRef.current?.(draftFileKey, editorOpen);
  }, [draftFileKey, editorOpen]);
  useEffect(() => () => {
    onDraftChangeRef.current?.(draftFileKey, false);
    onEditorOpenChangeRef.current?.(draftFileKey, false);
  }, [draftFileKey]);
  useEffect(() => {
    if (!findMatch) return;
    setVisible(true);
    setRenderedMarkdown(false);
    setRenderedImage(false);
    onCollapsed(file.newPath, false);
  }, [findMatch?.id, file.newPath, onCollapsed]);
  useEffect(() => {
    if (
      indexedPatch != null &&
      revision === 0
    )
      setPatch(indexedPatch);
  }, [indexedPatch, revision]);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    return observeContinuousFile(root.current, element, (intersecting) => {
      if (!intersecting && bodyRef.current) {
        const height = bodyRef.current.getBoundingClientRect().height;
        if (height > 0) savedHeight.current = height;
      }
      setVisible(intersecting);
    });
  }, [root]);
  useEffect(() => {
    if (keepMounted || busy || collapsed || indexedPatch != null) return;
    if (file.patch == null && patch != null) setPatch(null);
    if (blobs.old || blobs.new) setBlobs({});
  }, [keepMounted, busy, collapsed, indexedPatch, file.patch, patch, blobs.old, blobs.new]);
  useEffect(() => {
    if (!keepMounted || collapsed || file.tooLarge) return;
    if (
      !file.binary && !(renderedImage && isImageDiffFile(file)) &&
      (file.patch != null || indexedPatch != null) &&
      revision === 0
    ) {
      setBusy(false);
      return;
    }
    let stopped = false;
    setBusy(true);
    setError(null);
    const load = async () => {
      if (file.binary || (renderedImage && isImageDiffFile(file))) {
        setBlobs({}); setImageErrors({});
        const sides = (["old", "new"] as const).filter((side) =>
          side === "old"
            ? file.changeKind !== "added"
            : file.changeKind !== "deleted",
        );
        const values = await Promise.allSettled(
          sides.map((side) => website ? reviewClient.websiteResource(website.snapshot, "image", {path: file.newPath, side}) :
            reviewClient.getReviewDiffFileBlob(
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
        if (!stopped) {
          const next: {old?:ReviewDiffBlob;new?:ReviewDiffBlob} = {};
          const errors:ImageErrors = {};
          values.forEach((result,index)=>{if(result.status==="fulfilled")next[result.value.side]=result.value;else errors[sides[index]]=formatError(result.reason);});
          setBlobs(next);setImageErrors(errors);
        }
      } else {
        const next = website ? await reviewClient.websiteResource(website.snapshot, "context", {path:file.newPath, lines:DEFAULT_DIFF_CONTEXT_LINES, ignore:!!diff.selection.ignoreWhitespace}) : loadInitialPatch ? await loadInitialPatch(file) : await reviewClient.getReviewDiffFilePatch(
          detail.connectionId,
          detail.projectId,
          detail.iid,
          file.oldPath,
          file.newPath,
          DEFAULT_DIFF_CONTEXT_LINES,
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
    keepMounted,
    renderedImage,
    collapsed,
    revision,
    detail.connectionId,
    detail.projectId,
    detail.iid,
    diff.selection,
    file,
    indexedPatch,
    loadInitialPatch,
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
  const selectLine = useCallback((point: SplitDiffLinePoint, extend: boolean) => setPosition(current =>
    extend && current?.start.side === point.side ? {start: current.start, end: point} : {start:point,end:point}), []);
  const webEditor = website && position && !website.historical && (diff.commentable ? <InlineCommentComposer website={website} detail={detail} diff={diff} file={file} selection={position} onPublished={onPublished} onCancel={() => setPosition(null)} onDraftChange={reportDraft} /> : <button className="secondary-button m-2 text-xs" onClick={async () => {
    const [start,end] = orderedDiffSelection(position);
    try { website.open(await reviewClient.websiteResource(website.snapshot, "location", {path:file.newPath, side:start.side, start:diffPointCoordinate(start), end:diffPointCoordinate(end)})); }
    catch (reason) { setError(formatError(reason)); }
  }}>Comment on GitHub</button>);
  return (
    <section
      ref={(element) => {
        host.current = element;
        register(file, element);
      }}
      data-diff-path={file.newPath}
      data-diff-old-path={file.oldPath}
      data-diff-new-path={file.newPath}
      data-diff-index={fileIndex}
      data-diff-measure-key={measureKey}
      data-collapsed={collapsed}
      data-mounted={keepMounted ? "true" : "false"}
      className="gitlab-diff-file"
      aria-label={`Diff for ${file.newPath}`}
    >
      <header
        className={`gitlab-diff-file-header flex items-center gap-2 px-3 py-1.5 ${keepMounted && !collapsed ? "sticky top-0 z-20" : ""}`}
      >
        <button
          className="flex h-7 w-7 shrink-0 select-none items-center justify-center rounded text-[color:var(--diff-strong)] hover:bg-[color:var(--diff-hover)]"
          aria-label={`${collapsed ? "Expand" : "Collapse"} diff for ${file.newPath}`}
          title={`${collapsed ? "Expand" : "Collapse"} diff for ${file.newPath}`}
          aria-expanded={!collapsed}
          onClick={() => onCollapsed(file.newPath, !collapsed)}
        >
          {collapsed ? (
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
        <ReviewFileTitle file={file} />
        <FileChangeBadge file={file} />
        {!isUnchangedRename(file) && (
          <>
            <span className="text-xs text-[color:var(--diff-added)]">
              {file.additions == null ? "…" : `+${file.additions}`}
            </span>
            <span className="text-xs text-[color:var(--diff-removed)]">
              {file.deletions == null ? "…" : `−${file.deletions}`}
            </span>
          </>
        )}
        {onOpenFile && <ViewFileButton file={file} connectionId={detail.connectionId}
          projectId={detail.projectId} refs={diff.refs} links={website?.links} onOpen={onOpenFile} />}
        <ReviewViewedButton
          viewed={viewed}
          disabled={viewedBusy || !viewedReady}
          onToggle={async () => {
            setViewedBusy(true);
            setViewedError(null);
            try {
              await onViewed(file.newPath, !viewed);
            } catch (reason) {
              setViewedError(formatError(reason));
            } finally {
              setViewedBusy(false);
            }
          }}
        />
        {isImageDiffFile(file) && !file.binary && <ImagePreviewToggle active={renderedImage} onToggle={()=>{setRenderedImage(v=>!v);setVisible(true);onCollapsed(file.newPath, false);}} />}
        {isMarkdownDiffFile(file) && !isUnchangedRename(file) && (
          <RenderedMarkdownToggle
            active={renderedMarkdown}
            onToggle={() => {
              setRenderedMarkdown((value) => !value);
              onCollapsed(file.newPath, false);
              setVisible(true);
            }}
          />
        )}
      </header>
      {viewedError && <div role="alert" className="p-3 text-sm text-[color:var(--diff-removed)]">{viewedError}</div>}
      <div ref={bodyRef} hidden={collapsed}>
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
        {isUnchangedRename(file) && !(renderedImage && isImageDiffFile(file)) ? (
          <RenameNotice file={file} />
        ) : !keepMounted ? (
          <div
            className="min-h-48 p-4 text-xs text-[color:var(--diff-muted)]"
            style={savedHeight.current ? { minHeight: savedHeight.current } : undefined}
          >
            Scroll to load this file…
          </div>
        ) : file.tooLarge ? (
          <p className="p-6 text-sm">This file exceeds the display limit.</p>
        ) : file.binary || (renderedImage && isImageDiffFile(file)) ? (
          <div className="h-80">
            <BinaryDiffPreview key={revision} blobs={blobs} error={error} errors={imageErrors} sides={imageDiffSides(file)} onRetry={()=>setRevision(v=>v+1)} />
          </div>
        ) : website && renderedMarkdown && isMarkdownDiffFile(file) ? (
          <MarkdownRenderedDiff cacheKey={JSON.stringify([website.snapshot,file.newPath])} oldPath={file.oldPath} newPath={file.newPath}
            loadDiff={() => reviewClient.websiteResource(website.snapshot, "markdown", {path:file.newPath})}
            loadImage={async (path,side) => (await reviewClient.websiteResource(website.snapshot, "image", {path,side})).dataUrl}
            repoLinkBase={website.links} onOpenLink={website.open} commentable={!website.historical} selection={position} onSelectLine={website.historical ? undefined : selectLine} inlineThreads={diff.commentable ? threads : []} inlineEditor={webEditor} />
        ) : renderedMarkdown && isMarkdownDiffFile(file) ? (
          <MergeRequestMarkdownDiff
            detail={detail}
            diff={diff}
            file={file}
            commentable={diff.commentable}
            selection={position}
            onSelectLine={diff.commentable ? selectLine : undefined}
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
                  onDraftChange={reportDraft}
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
            {...fileContext}
            patch={patch}
            findQuery={findQuery}
            findMatch={findMatch}
            onSelectLine={website && !website.historical ? selectLine : undefined}
            inlineEditor={webEditor}
            inlineThreads={website && diff.commentable ? threads : []}
            selection={position}
          />
        ) : (
          <ReviewSplitDiff
            path={file.newPath}
            patch={patch}
            scrollRoot={root}
            selection={position}
            findQuery={findQuery}
            findMatch={findMatch}
            onSelectLine={diff.commentable || (website && !website.historical) ? selectLine : undefined}
            inlineThreads={diff.commentable ? threads : []}
            {...fileContext}
            inlineEditor={
              website ? webEditor : diff.commentable && position ? (
                <InlineCommentComposer
                  detail={detail}
                  diff={diff}
                  file={file}
                  selection={position}
                  onPublished={onPublished}
                  onCancel={() => setPosition(null)}
                  onDraftChange={reportDraft}
                />
              ) : webEditor
            }
          />
        )}
      </div>
    </section>
  );
});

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
  detail: ReviewRequest;
  diff: DiffSnapshot;
  file: DiffFile;
  commentable?: boolean;
  selection?: SplitDiffLineSelection | null;
  onSelectLine?: (point: SplitDiffLinePoint, extend: boolean) => void;
  inlineEditor?: ReactNode;
  inlineThreads?: SplitDiffInlineThread[];
}) {
  const { connectionId, projectId, iid, webUrl } = detail;
  const loadMarkdown = useCallback(
    () =>
      reviewClient.getReviewDiffFileMarkdown(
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
        await reviewClient.getReviewDiffFileBlob(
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
      void reviewClient.openReviewExternal(connectionId, url).catch(() => {});
    },
    [connectionId],
  );
  const [repoLinks, setRepoLinks] = useState<{
    old: string;
    new: string;
  } | null>(null);
  useEffect(() => {
    let stopped = false;
    void reviewClient
      .getFileLinks(connectionId, projectId, diff.refs)
      .then((v) => {
        if (!stopped) setRepoLinks(v);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [connectionId, projectId, diff.refs.baseSha, diff.refs.headSha]);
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
      repoLinkBase={repoLinks}
      onOpenLink={openLink}
      commentable={commentable}
      selection={selection}
      onSelectLine={onSelectLine}
      inlineEditor={inlineEditor}
      inlineThreads={inlineThreads}
    />
  );
}

function Discussions({
  detail,
  discussions,
  busy,
  onResolve,
  onPublished,
  onRefresh,
}: {
  detail: ReviewRequest;
  discussions: ReviewThread[];
  busy: string | null;
  onResolve: (discussion: ReviewThread, resolved: boolean) => Promise<void>;
  onPublished: (discussion: ReviewThread) => void;
  onRefresh: () => Promise<void>;
}) {
  const hasDraftNotes = discussions.some((discussion) =>
    discussion.notes.some((note) => note.draft === true),
  );
  const [publishingDrafts, setPublishingDrafts] = useState(false);
  const [resolvingAll, setResolvingAll] = useState(false);
  const [outbox, setOutbox] = useState<ReviewOutboxItem[]>([]);
  const [expandedResolvedDiscussions, setExpandedResolvedDiscussions] =
    useState<Set<string>>(() => new Set());
  useEffect(() => {
    let active = true;
    void reviewClient
      .listReviewOutbox(detail.connectionId, detail.projectId, detail.iid)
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
                await reviewClient.publishReviewDraftNotes(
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
                        <ReviewPersonAvatar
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
          Discussion is locked in Review. Existing notes remain readable.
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
  detail: ReviewRequest;
  discussion: ReviewThread;
  note: Record<string, unknown>;
  onRefresh: () => Promise<void>;
}) {
  const noteId = String(note.id ?? "");
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(commentBody(note));
  const [busy, setBusy] = useState<string | null>(null);
  const [reactions, setReactions] = useState<ReviewAwardEmoji[] | null>(null);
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
        await reviewClient.listReviewAwardEmoji(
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
          <ReviewCommentTextarea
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
                  await reviewClient.updateReviewNote({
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
                    "Delete this Review comment? This cannot be undone.",
                  )
                )
                  return;
                setBusy("delete");
                setError(null);
                try {
                  await reviewClient.deleteReviewNote(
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
                    const next = await reviewClient.addReviewAwardEmoji(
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
                await reviewClient.applyReviewSuggestion(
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
  contextPages,
  contextLines,
  onExpandContext,
  findQuery = "",
  findMatch,
  onSelectLine,
  selection,
  inlineEditor,
  inlineThreads,
}: ContextProps & {
  patch: string;
  findQuery?: string;
  findMatch?: ReviewDiffFindMatch | null;
  onSelectLine?: (point: SplitDiffLinePoint, extend: boolean) => void;
  selection?: SplitDiffLineSelection | null;
  inlineEditor?: ReactNode;
  inlineThreads?: SplitDiffInlineThread[];
}) {
  const source = useMemo(() => parseUnifiedDiff(patch), [patch]);
  const enabled = !!onExpandContext;
  const rows = useMemo(() => enabled ? contextRows(source, contextPages, contextLines) : source,
    [source, contextPages, contextLines, enabled]);
  const root = useRef<HTMLDivElement>(null);
  const controls = useContextControls(root, rows, onExpandContext);
  useDiffNavigation(root, findMatch?.id ?? null, () => {
    root.current
      ?.querySelector<HTMLElement>("[data-diff-find-current='true']")
      ?.scrollIntoView({ block: "center", inline: "nearest" });
  });
  const activeStart = (side: "old" | "new", line: number | null) =>
    findMatch?.side === side && findMatch.line === line
      ? findMatch.start
      : null;
  return (
    <div
      ref={root}
      data-diff-viewport
      className="gitlab-unified-diff scrollbar-thin h-full overflow-y-auto overflow-x-hidden font-mono"
    >
      <div>
      {rows.flatMap((row) => {
        if (row.kind === "hunk")
          return [
            <div
              key={row.key}
              className="gitlab-diff-hunk gitlab-unified-hunk sticky left-0 flex items-center gap-1 px-2"
            >
              <ContextBar row={row} controls={controls} />
            </div>,
          ];
        if (row.oldKind === "removed" && row.newKind === "added")
          return [
            <UnifiedLine
              key={`${row.key}:old`}
              onSelectLine={onSelectLine} selection={selection} inlineEditor={inlineEditor} inlineThreads={inlineThreads}
              prefix="−"
              line={row.oldLine}
              text={row.oldText}
              kind="removed"
              findQuery={findQuery}
              activeFindStart={activeStart("old", row.oldLine)}
            />,
            <UnifiedLine
              key={`${row.key}:new`}
              onSelectLine={onSelectLine} selection={selection} inlineEditor={inlineEditor} inlineThreads={inlineThreads}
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
              onSelectLine={onSelectLine} selection={selection} inlineEditor={inlineEditor} inlineThreads={inlineThreads}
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
              onSelectLine={onSelectLine} selection={selection} inlineEditor={inlineEditor} inlineThreads={inlineThreads}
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
            onSelectLine={onSelectLine} selection={selection} inlineEditor={inlineEditor} inlineThreads={inlineThreads}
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
  onSelectLine,
  selection,
  inlineEditor,
  inlineThreads = [],
}: {
  prefix: string;
  line: number | null;
  text: string;
  kind: "added" | "removed" | "context";
  findQuery: string;
  activeFindStart: number | null;
  onSelectLine?: (point: SplitDiffLinePoint, extend: boolean) => void;
  selection?: SplitDiffLineSelection | null;
  inlineEditor?: ReactNode;
  inlineThreads?: SplitDiffInlineThread[];
}) {
  const side = kind === "removed" ? "old" : "new";
  const point: SplitDiffLinePoint = side === "old" ? {side,oldLine:line ?? undefined} : {side,newLine:line ?? undefined};
  const selected = selection?.end.side === side && diffPointCoordinate(selection.end) === line;
  const colors =
    kind === "added"
      ? "gitlab-diff-added text-[color:var(--diff-added-code)]"
      : kind === "removed"
        ? "gitlab-diff-removed text-[color:var(--diff-removed-code)]"
        : "text-[color:var(--diff-code)]";
  return (
    <>
    <div
      className={`gitlab-unified-row grid min-w-0 grid-cols-[3rem_1.25rem_minmax(0,1fr)] ${colors}`}
    >
      {onSelectLine && line ? <button className={`gitlab-unified-gutter select-none border-r border-[color:var(--diff-border)] px-2 text-right ${selected ? "is-selected" : "text-[color:var(--diff-gutter)]"}`} aria-label={`Comment on ${side} line ${line}`} onClick={event => onSelectLine(point,event.shiftKey)}>{line}</button> : <span className="gitlab-unified-gutter select-none border-r border-[color:var(--diff-border)] px-2 text-right text-[color:var(--diff-gutter)]">
        {line ?? ""}
      </span>}
      <span className="select-none text-center">{prefix}</span>
      <code
        className="min-w-0 whitespace-pre-wrap break-all pr-4"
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
    {inlineThreads.filter(thread=>thread.side===side&&thread.line===line).map(thread=><div key={thread.key} className="max-h-96 overflow-auto font-sans">{thread.content}</div>)}
    {selected && inlineEditor && <div className="h-80 font-sans">{inlineEditor}</div>}
    </>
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
  discussions: ReviewThread[];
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
  website,
  onDraftChange,
}: {
  detail: ReviewRequest;
  diff: DiffSnapshot;
  file: DiffFile;
  selection: SplitDiffLineSelection;
  onPublished: (discussion: ReviewThread) => void;
  onCancel?: () => void;
  website?: WebsiteDiffSession;
  onDraftChange?: (dirty: boolean) => void;
}) {
  const draftKey = JSON.stringify([detail.connectionId, detail.projectId, detail.iid, file.newPath]);
  const [body, setBody] = useState(() => website?.drafts.get(draftKey) ?? "");
  const request = useRef({ key:"", id:"" });
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const dirty = body.length > 0;
  useEffect(() => {
    onDraftChangeRef.current?.(dirty);
  }, [dirty]);
  useEffect(() => () => {
    onDraftChangeRef.current?.(false);
  }, []);
  useEffect(() => {
    if (website) {
      if (body) website.drafts.set(draftKey, body);
      else website.drafts.delete(draftKey);
    }
  }, [body, draftKey, website?.drafts]);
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
      const key = JSON.stringify([body,draft,rangeStart,rangeEnd,website?.snapshot.version]);
      if (request.current.key !== key) request.current = website?.requests.get(draftKey)?.key === key ? website.requests.get(draftKey)! : {key,id:crypto.randomUUID()};
      website?.requests.set(draftKey,request.current);
      const discussion = website ? await reviewClient.websiteResource(website.snapshot, "comment", {input:{path:file.newPath,side:rangeStart.side,start:diffPointCoordinate(rangeStart),end:diffPointCoordinate(rangeEnd),body,draft,requestId:request.current.id}}) : await reviewClient.createReviewComment({
        connectionId: detail.connectionId,
        projectId: detail.projectId,
        mergeRequestIid: detail.iid,
        body,
        draft,
        ...(diff.selection.mode === "commit"
          ? { commitSha: diff.refs.headSha }
          : {}),
        anchor: {
          refs: diff.refs,
          oldPath: file.oldPath,
          newPath: file.newPath,
          start: rangeStart,
          end: rangeEnd,
        },
      });
      onPublished(discussion);
      website?.requests.delete(draftKey);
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
        {!website && detail.capabilities?.attachments !== false && (
          <MarkdownButton
            label="Attach a file"
            disabled={preview || busy}
            onClick={() => {
              setBusy(true);
              void reviewClient
                .uploadReviewAttachment(detail.connectionId, detail.projectId)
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
        )}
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
            <ReviewCommentTextarea
              connectionId={detail.connectionId}
              projectId={detail.projectId}
              suggestionsEnabled={!website}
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
        {website && <button className="secondary-button h-8 text-xs" disabled={busy} onClick={async () => {
          try {
            website.open(await reviewClient.websiteResource(website.snapshot,"location",{path:file.newPath,side:rangeStart.side,start:diffPointCoordinate(rangeStart),end:diffPointCoordinate(rangeEnd)}));
          } catch (reason) { setError(formatError(reason)); }
        }}>View on GitHub</button>}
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
  detail: ReviewRequest;
  discussionId: string;
  onPublished: (discussion: ReviewThread) => void;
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
      <ReviewCommentTextarea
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
              const result = await reviewClient.createReviewComment({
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
  detail: ReviewRequest;
  onPublished: (discussion: ReviewThread) => void;
}) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quickActionsOpen, setQuickActionsOpen] = useState(false);
  const publish = async (draft: boolean) => {
    try {
      setBusy(true);
      setError(null);
      const discussion = await reviewClient.createReviewComment({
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
        <ReviewCommentTextarea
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
          Documented Review quick actions include <code>/assign</code>,{" "}
          <code>/label</code>, <code>/milestone</code>, <code>/draft</code>,{" "}
          <code>/ready</code>, <code>/close</code>, <code>/reopen</code>, and{" "}
          <code>/subscribe</code>. Review validates permissions when the comment
          is published.
        </div>
      )}
      <div className="mt-3 flex justify-end gap-2">
        {detail.capabilities?.attachments !== false && (
          <button
            className="secondary-button mr-auto"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void reviewClient
                .uploadReviewAttachment(detail.connectionId, detail.projectId)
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
        )}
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
          Review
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
  detail: ReviewRequest;
  busy: boolean;
  onClose: () => void;
  onSave: (input: ReviewMergeRequestUpdateInput) => Promise<void>;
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
  const [availableLabels, setAvailableLabels] = useState<ReviewLabel[]>([]);
  const [availableMilestones, setAvailableMilestones] = useState<
    ReviewMilestone[]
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
      reviewClient.listReviewProjectLabels(
        detail.connectionId,
        detail.projectId,
      ),
      reviewClient.listReviewProjectMilestones(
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
              Changes are published directly to Review and refreshed afterward.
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
                Remove the current Review merge schedule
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

function ReviewSettings({
  connections,
  preferences,
  onClose,
  onEdit,
  onDelete,
  onSave,
}: {
  connections: Connection[];
  preferences: ReviewNotificationPreferences;
  onClose: () => void;
  onEdit: (connection: Connection) => void;
  onDelete: (connection: Connection) => Promise<void>;
  onSave: (preferences: ReviewNotificationPreferences) => Promise<void>;
}) {
  const [value, setValue] = useState(preferences);
  const [busy, setBusy] = useState(false);
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Review settings"
    >
      <div className="modal-card max-w-2xl">
        <div className="flex items-start">
          <div>
            <h2 className="text-lg font-semibold">Review settings</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Manage local connections and new-MR notifications.
            </p>
          </div>
          <span className="flex-1" />
          <button
            className="icon-button"
            aria-label="Close Review settings"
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
                      `Delete Review connection “${connection.displayName}”?`,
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

function EmptyReview({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="grid min-h-0 flex-1 place-items-center p-6">
      <div className="max-w-md text-center">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-muted">
          <GitMerge className="h-7 w-7" />
        </span>
        <h2 className="mt-4 text-lg font-semibold">Connect Review</h2>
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
  forge,
  compact = false,
  scopes,
  states,
  counts,
  onScopesChange,
  onStatesChange,
}: {
  forge?: Connection["forge"];
  compact?: boolean;
  scopes: ReviewMergeRequestScope[];
  states: MergeRequestListState[];
  counts: Partial<Record<MergeRequestListState, number>>;
  onScopesChange: (value: ReviewMergeRequestScope[]) => void;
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
  const toggleScope = (scope: ReviewMergeRequestScope, checked: boolean) => {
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
                aria-label={
                  forge === "github" && option.value === "all"
                    ? "My PRs + favorites"
                    : option.label
                }
                checked={selectedScopes.has(option.value)}
                onChange={(event) =>
                  toggleScope(option.value, event.target.checked)
                }
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium">
                  {forge === "github" && option.value === "all"
                    ? "My PRs + favorites"
                    : option.label}
                </span>
                {forge !== "github" && (
                  <span className="block text-[11px] leading-4 text-muted-foreground">
                    {option.description}
                  </span>
                )}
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

function safeReviewColor(value: string) {
  return /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}
function mrKey(value: ReviewRequest) {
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

function readReviewWorkspaceLocation(): ReviewWorkspaceLocation | null {
  try {
    const value = JSON.parse(
      localStorage.getItem(GITLAB_WORKSPACE_LOCATION_KEY) ?? "null",
    ) as Partial<ReviewWorkspaceLocation> | null;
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

function writeReviewWorkspaceLocation(value: ReviewWorkspaceLocation, scrolling = false) {
  if (scrolling) schedulePreference(GITLAB_WORKSPACE_LOCATION_KEY, JSON.stringify(value));
  else writePreference(GITLAB_WORKSPACE_LOCATION_KEY, JSON.stringify(value));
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
  orderBy: ReviewMergeRequestOrder;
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
  query: ReviewMergeRequestQuery,
  scopes: ReviewMergeRequestScope[],
  isGitHub: boolean,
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
  if (isGitHub && normalizedScopes.length > 1) {
    return reviewClient.listReviewMergeRequestPage(connectionId, {
      ...query,
      scopes: normalizedScopes,
    });
  }
  const pages = await Promise.all(
    normalizedScopes.map((scope) =>
      reviewClient.listReviewMergeRequestPage(connectionId, {
        ...query,
        scope,
      }),
    ),
  );
  if (pages.length === 1) return pages[0];
  const unique = new Map<string, ReviewRequest>();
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
  query: ReviewMergeRequestQuery,
  scopes: ReviewMergeRequestScope[],
  username?: string | null,
) {
  if (!scopes.length) return 0;
  const normalizedScopes = scopes.includes("all") ? ["all" as const] : scopes;
  const pages = await Promise.all(
    normalizedScopes.map((scope) =>
      reviewClient.listReviewMergeRequestPage(connectionId, {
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
    const overlap = await reviewClient.listReviewMergeRequestPage(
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
  items: ReviewRequest[],
  orderBy: ReviewMergeRequestOrder,
  direction: "asc" | "desc",
) {
  const multiplier = direction === "asc" ? 1 : -1;
  const value = (item: ReviewRequest) => {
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
  items: ReviewRequest[],
  query: string,
  visibleStates: MergeRequestListState[],
  visibleScopes: ReviewMergeRequestScope[],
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
    ReviewMergeRequestQuery,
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
function mergeRequestListState(item: ReviewRequest): MergeRequestListState {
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
  writePreference(MERGE_REQUEST_STATE_FILTER_KEY, JSON.stringify(value));
}
function readVisibleMergeRequestScopes(
  key = MERGE_REQUEST_SCOPE_FILTER_KEY,
  defaults: ReviewMergeRequestScope[] = DEFAULT_VISIBLE_MERGE_REQUEST_SCOPES,
): ReviewMergeRequestScope[] {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!Array.isArray(stored)) return defaults;
    const scopes = MERGE_REQUEST_SCOPES.map((item) => item.value).filter(
      (item) => stored.includes(item),
    );
    if (scopes.includes("all")) return ["all"];
    return scopes.length || stored.length === 0 ? scopes : defaults;
  } catch {
    return defaults;
  }
}
function writeVisibleMergeRequestScopes(
  value: ReviewMergeRequestScope[],
  key = MERGE_REQUEST_SCOPE_FILTER_KEY,
) {
  writePreference(key, JSON.stringify(value));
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
  writePreference(GITLAB_DIFF_VIEW_MODE_KEY, value);
  update(value);
}
function mergeReviewUsers(...groups: ReviewUser[][]) {
  const users = new Map<string, ReviewUser>();
  for (const group of groups)
    for (const user of group) users.set(user.id || user.username, user);
  return [...users.values()];
}
function diffFileKey(value: DiffFile) {
  return diffFindFileKey(value.oldPath, value.newPath);
}
interface DiffFindFile {
  file: DiffFile;
  rows: SplitDiffRow[];
  cells: Array<{
    side: "old" | "new";
    row: number;
    line: number;
    text: string;
    unified: boolean;
  }>;
}

export function buildDiffFindIndex(
  files: DiffFile[],
  patches: Record<string, string>,
  opened: ContextPages = {},
): DiffFindFile[] {
  return files.map(file => {
    const key = diffFileKey(file);
    const source = parseUnifiedDiff(file.patch ?? patches[key] ?? "");
    const rows = opened[key] ? contextRows(source, opened[key]) : source;
    const cells: DiffFindFile["cells"] = [];
    rows.forEach((row, rowIndex) => {
      if (row.kind !== "line") return;
      const oldText = row.oldText.toLocaleLowerCase();
      if (row.oldLine != null) cells.push({
        side: "old", row: rowIndex, line: row.oldLine,
        text: oldText, unified: row.oldKind === "removed",
      });
      if (row.newLine != null) cells.push({
        side: "new", row: rowIndex, line: row.newLine,
        text: row.newText === row.oldText ? oldText : row.newText.toLocaleLowerCase(),
        unified: true,
      });
    });
    return { file, rows, cells };
  });
}

export function diffFindMatches(
  index: DiffFindFile[],
  query: string,
  viewMode: "side-by-side" | "unified",
): ReviewDiffFindMatch[] {
  if (!query) return [];
  const normalizedQuery = query.toLocaleLowerCase();
  const matches: ReviewDiffFindMatch[] = [];
  for (const { file, cells } of index) {
    const fileKey = diffFileKey(file);
    for (const cell of cells) {
      if (viewMode === "unified" && !cell.unified) continue;
      for (const start of findNormalizedTextMatchStarts(cell.text, normalizedQuery)) {
        matches.push({
          id: `${fileKey}\u0000${cell.side}:${cell.line}:${start}`,
          fileKey,
          oldPath: file.oldPath,
          newPath: file.newPath,
          side: cell.side,
          row: cell.row,
          line: cell.line,
          start,
          length: query.length,
        });
      }
    }
  }
  return matches;
}
export function diffFindStartPosition(
  index: DiffFindFile[],
  matches: ReviewDiffFindMatch[],
  anchor: ReviewDiffFindAnchor | null,
) {
  if (!matches.length) return -1;
  if (!anchor) return 0;
  const fileIndexes = new Map(
    index.map(({ file }, index) => [diffFileKey(file), index]),
  );
  const fileIndex = fileIndexes.get(anchor.fileKey);
  if (fileIndex == null) return 0;
  const { rows } = index[fileIndex];
  const coordinate = anchor.side === "old" ? "oldLine" : "newLine";
  const rowIndex = rows.findIndex(
    (row) =>
      row.kind === "line" &&
      row[coordinate] != null &&
      row[coordinate]! >= anchor.line,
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
  value: DiffFile,
  contextLines: number,
  diff: DiffSnapshot,
) {
  return JSON.stringify([
    diffFileKey(value),
    diffSnapshotKey(diff),
    contextLines,
  ]);
}
interface FileReviewState {
  scope: string;
  reviewScope: string;
  keys: Map<string, string>;
  viewed: Set<string>;
  collapsed: Set<string>;
  ready: boolean;
}
function alignFileReview(current: FileReviewState, scope: string, reviewScope: string, keys: Map<string, string>): FileReviewState {
  if (current.scope === scope) return current;
  const retain = (paths: Set<string>) => new Set([...paths].filter(path =>
    current.reviewScope === reviewScope && keys.has(path) && current.keys.get(path) === keys.get(path),
  ));
  return { scope, reviewScope, keys, viewed: retain(current.viewed), collapsed: retain(current.collapsed), ready: false };
}
function diffViewedVersionKey(diff: DiffSnapshot) {
  return JSON.stringify([
    diff.refs.baseSha,
    diff.refs.startSha,
    diff.refs.headSha,
    diff.selection.mode,
    diff.selection.commitSha ?? null,
    diff.selection.versionId ?? null,
  ]);
}
function diffSnapshotKey(diff: DiffSnapshot) {
  return JSON.stringify([
    diff.refs.baseSha,
    diff.refs.startSha,
    diff.refs.headSha,
    diff.selection.mode,
    diff.selection.commitSha ?? null,
    diff.selection.versionId ?? null,
    Boolean(diff.selection.ignoreWhitespace),
  ]);
}
function mergeDiscussion(items: ReviewThread[], incoming: ReviewThread) {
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
  discussions: ReviewThread[],
  file: DiffFile,
  refs?: DiffSnapshot["refs"],
) {
  const groups = new Map<
    string,
    { side: "old" | "new"; line: number; discussions: ReviewThread[] }
  >();
  for (const discussion of discussions) {
    const position = discussion.notes
      .map((note) => note.position)
      .find(isRecord);
    if (!position) continue;
    if (
      refs &&
      ((typeof position.base_sha === "string" &&
        position.base_sha !== refs.baseSha) ||
        (typeof position.start_sha === "string" &&
          position.start_sha !== refs.startSha) ||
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
function authorName(value: ReviewRequest) {
  return String(value.author.name ?? value.author.username ?? "unknown");
}
function reviewUserFromRecord(
  value: Partial<ReviewUser> | Record<string, unknown> | null | undefined,
): ReviewUser {
  const user = (value ?? {}) as Partial<ReviewUser> & Record<string, unknown>;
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
function mergeRequestAuthor(value: ReviewRequest) {
  return reviewUserFromRecord(value.author);
}
function mergeRequestTerminalEvent(value: ReviewRequest): {
  verb: "Merged" | "Closed";
  at: string;
  user: ReviewUser;
} | null {
  if (value.state === "merged" && value.mergedAt && value.mergeUser)
    return {
      verb: "Merged",
      at: value.mergedAt,
      user: reviewUserFromRecord(value.mergeUser),
    };
  if (value.state === "closed" && value.closedAt && value.closedBy)
    return {
      verb: "Closed",
      at: value.closedAt,
      user: reviewUserFromRecord(value.closedBy),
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
function discussionIsSystem(discussion: ReviewThread) {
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
function discussionResolvable(discussion: ReviewThread) {
  return (
    !discussion.individualNote &&
    discussion.notes.some((note) => note.resolvable === true)
  );
}
function discussionResolved(discussion: ReviewThread) {
  const notes = discussion.notes.filter((note) => note.resolvable === true);
  return notes.length > 0 && notes.every((note) => note.resolved === true);
}
function discussionReplySummary(discussion: ReviewThread) {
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
function mergeStatusDetail(status: string, detail: ReviewRequest) {
  if (detail.state === "merged")
    return `Changes are in ${detail.targetBranch}.`;
  if (detail.state === "closed")
    return "Reopen the merge request to continue review.";
  return (
    (
      {
        checking: "Review is still checking mergeability.",
        unchecked: "Review has not checked mergeability yet.",
        preparing: "Review is preparing the merge request comparison.",
        ci_still_running: "Wait for the pipeline to finish.",
        ci_must_pass: "A successful pipeline is required.",
        commits_status: "One or more commits do not satisfy project rules.",
        conflict: "Rebase or resolve conflicts before merging.",
        discussions_not_resolved: "Resolve open discussions before merging.",
        draft_status: "Mark the merge request ready before merging.",
        approvals_syncing: "Review is synchronizing approvals.",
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
    )[status] ?? "Refresh after Review finishes its merge checks."
  );
}
function operationDialogCopy(
  operation: ReviewMergeRequestOperation,
  detail: ReviewRequest,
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
        description: `Rebase ${detail.sourceBranch} onto ${detail.targetBranch}. Review runs this asynchronously.`,
        confirm: "Start rebase",
      },
      merge: {
        title: "Merge changes",
        description: `Merge the currently loaded commit into ${detail.targetBranch}.`,
        confirm: "Merge now",
      },
      auto_merge: {
        title: "Set to auto-merge",
        description: "Merge automatically after all Review merge checks pass.",
        confirm: "Set to auto-merge",
      },
      merge_train: {
        title: "Add to merge train",
        description:
          "Queue the currently loaded commit on Review's merge train after its checks pass.",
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
          "Reopen this merge request and ask Review to run merge checks again.",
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
        description: "Receive Review notifications for this merge request.",
        confirm: "Subscribe",
      },
      unsubscribe: {
        title: "Unsubscribe",
        description: "Stop Review notifications for this merge request.",
        confirm: "Unsubscribe",
      },
    } as const
  )[operation];
}
function operationSuccessMessage(operation: ReviewMergeRequestOperation) {
  return (
    {
      approve: "Approval published to Review.",
      unapprove: "Approval revoked in Review.",
      rebase: "Rebase queued in Review.",
      merge: "Merge completed in Review.",
      auto_merge: "Auto-merge enabled in Review.",
      merge_train: "Merge request added to the Review merge train.",
      cancel_auto_merge: "Auto-merge canceled in Review.",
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
function groupCommitsByDate(commits: ReviewCommit[]) {
  const groups = new Map<string, ReviewCommit[]>();
  for (const commit of commits) {
    const date = parseReviewDate(commit.authoredDate);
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
  const date = parseReviewDate(value);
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
  const date = parseReviewDate(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString();
}

export function parseReviewDate(value: string) {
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
  if (/\b403\b|\bpermission\b|\bforbidden\b/i.test(message)) return false;
  return /web session\s+(?:is\s+)?(?:expired|missing|unavailable|not available)\b/i.test(message);
}
