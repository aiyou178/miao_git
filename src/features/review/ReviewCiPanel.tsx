import { useState } from "react";
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
  XCircle,
} from "lucide-react";
import { reviewClient } from "./client";
import type {
  ReviewRequest,
  CiRun,
  ReviewJob,
  ReviewPipelineReport,
} from "./types";
const Loading = ({ label }: { label: string }) => (
  <div className="p-6 text-sm">{label}</div>
);
export function Pipelines({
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
  onOpenReviewUrl,
}: {
  detail: ReviewRequest;
  pipelines: CiRun[];
  jobs: Record<string, ReviewJob[]>;
  reports: Record<string, ReviewPipelineReport>;
  busy: string | null;
  onCreatePipeline: (
    ref: string,
    variables?: Array<{ key: string; value: string }>,
    inputs?: Record<string, unknown>,
  ) => Promise<void>;
  onDownloadArtifact: (job: ReviewJob) => Promise<void>;
  onLoadJobs: (pipeline: CiRun) => Promise<void>;
  onPipelineAction: (
    pipeline: CiRun,
    action: "retry" | "cancel",
  ) => Promise<void>;
  onJobAction: (
    job: ReviewJob,
    action: "retry" | "cancel" | "play",
  ) => Promise<void>;
  onOpenReviewUrl: (connectionId: string, url: string) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  if (!pipelines.length && busy !== null)
    return <Loading label="Loading pipelines…" />;
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto px-6 py-5">
      {detail.capabilities?.pipelineCreate !== false && (
        <div className="mx-auto mb-3 flex max-w-5xl justify-end">
          <button
            className="primary-button"
            onClick={() => setCreateOpen(true)}
            disabled={busy !== null}
          >
            <Plus className="h-4 w-4" /> Run pipeline
          </button>
        </div>
      )}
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
                  disabled={pipeline.id.includes(":")}
                  className="min-w-0 text-left"
                  onClick={async () => {
                    const next = expanded === pipeline.id ? null : pipeline.id;
                    setExpanded(next);
                    if (
                      next &&
                      !jobs[pipeline.id] &&
                      !pipeline.id.includes(":")
                    )
                      await onLoadJobs(pipeline);
                  }}
                >
                  <span className="block truncate text-sm font-semibold">
                    {detail.forge === "github" && pipeline.source
                      ? pipeline.source
                      : `Pipeline #${pipeline.iid ?? pipeline.id}`}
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
                  {detail.forge === "github" && !pipeline.id.includes(":") && (
                    <GitHubArtifacts detail={detail} run={pipeline} />
                  )}
                  {detail.capabilities?.ciActions !== false &&
                    !pipeline.id.includes(":") &&
                    pipelineCanCancel(pipeline.status) && (
                      <button
                        className="secondary-button h-8 px-2 text-xs"
                        disabled={busy !== null}
                        onClick={() =>
                          void onPipelineAction(pipeline, "cancel")
                        }
                      >
                        Cancel
                      </button>
                    )}
                  {detail.capabilities?.ciActions !== false &&
                    !pipeline.id.includes(":") &&
                    pipelineCanRetry(pipeline.status) && (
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
                      void onOpenReviewUrl(detail.connectionId, pipeline.webUrl)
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
                        void onOpenReviewUrl(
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
                                    {detail.forge !== "github" &&
                                      pipelineCanCancel(job.status) && (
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
                                    {detail.forge === "github" && (
                                      <button
                                        className="secondary-button h-7 text-xs"
                                        onClick={() =>
                                          void reviewClient.downloadJobLog(
                                            detail.connectionId,
                                            detail.projectId,
                                            job.id,
                                          )
                                        }
                                      >
                                        Logs
                                      </button>
                                    )}
                                    {detail.capabilities?.ciActions !== false &&
                                      pipelineCanRetry(job.status) && (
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
                                        void onOpenReviewUrl(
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
  jobs: ReviewJob[],
): Array<[string, ReviewJob[]]> {
  const stages = new Map<string, ReviewJob[]>();
  for (const job of jobs) {
    const stage = job.stage.trim() || "Other";
    const current = stages.get(stage) ?? [];
    current.push(job);
    stages.set(stage, current);
  }
  return [...stages.entries()];
}

function pipelineStageStatus(jobs: ReviewJob[]): string {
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
  jobs: ReviewJob[];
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
          <h4 className="text-xs font-semibold">Review reports</h4>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Report artifacts attached to this exact pipeline SHA.
          </p>
        </div>
        <button className="secondary-button h-7 text-[11px]" onClick={onOpen}>
          Open findings in Review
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
        Review does not expose the MR comparison findings through a stable
        public REST endpoint; MiaoGit shows authoritative report availability
        and hands detailed findings to Review.
      </p>
    </section>
  );
}

function PipelineReportSummary({ report }: { report: ReviewPipelineReport }) {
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
          Review supports unit-test reports, but this pipeline has no parsed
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

export function PipelineStatusBadge({ status }: { status: string }) {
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

export function pipelineCanCancel(status: string) {
  return [
    "created",
    "waiting_for_resource",
    "preparing",
    "pending",
    "running",
  ].includes(status);
}

export function pipelineNeedsRefresh(status: string) {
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

export function reconcilePipelineItem(
  previous: CiRun | undefined,
  incoming: CiRun,
) {
  const merged = { ...previous, ...incoming };
  if (previous?.status === "canceling" && pipelineCanCancel(incoming.status)) {
    return { ...merged, status: "canceling" };
  }
  return merged;
}

export function reconcilePipelineSnapshot(current: CiRun[], incoming: CiRun[]) {
  const currentById = new Map(
    current.map((pipeline) => [pipeline.id, pipeline]),
  );
  return incoming.map((pipeline) =>
    reconcilePipelineItem(currentById.get(pipeline.id), pipeline),
  );
}

export function reconcilePipelineAction(
  current: CiRun[],
  incoming: CiRun,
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

export function pipelineCanRetry(status: string) {
  return ["failed", "canceled", "success", "skipped"].includes(status);
}

function GitHubArtifacts({
  detail,
  run,
}: {
  detail: ReviewRequest;
  run: CiRun;
}) {
  const [items, setItems] = useState<Array<{
    id: number;
    name: string;
    expired: boolean;
  }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="relative">
      <button
        className="secondary-button h-8 px-2 text-xs"
        onClick={() =>
          void reviewClient
            .listArtifacts(detail.connectionId, detail.projectId, run.id)
            .then(setItems)
            .catch((e) => setError(String(e)))
        }
      >
        Artifacts
      </button>
      {items && (
        <div className="absolute right-0 top-9 z-20 min-w-48 rounded-lg border bg-card p-2 shadow-lg">
          {items.map((item) => (
            <button
              className="block w-full rounded px-2 py-1 text-left text-xs hover:bg-muted"
              disabled={item.expired}
              key={item.id}
              onClick={() =>
                void reviewClient
                  .downloadArtifact(
                    detail.connectionId,
                    detail.projectId,
                    String(item.id),
                    item.name,
                  )
                  .catch((e) => setError(String(e)))
              }
            >
              {item.name}
            </button>
          ))}
          <button
            className="block w-full p-1 text-xs"
            onClick={() => setItems(null)}
          >
            Close
          </button>
        </div>
      )}
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
    </div>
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
  const date = new Date(value);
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

function humanStatus(value: string) {
  return value
    .replaceAll("_", " ")
    .replace(/^./, (character) => character.toUpperCase());
}
