import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { reviewClient } from "./client";
import type {
  ReviewRequest,
  ReviewMergeRequestOperationInput,
  PendingReview,
  ReviewApprovalState,
} from "./types";
export function GitHubReviewActions({
  detail,
  onOperate,
  onRefresh,
  approval,
  onApprovalChange,
}: {
  approval?: ReviewApprovalState | null;
  onApprovalChange?: (value: ReviewApprovalState) => void;
  detail: ReviewRequest;
  onOperate: (
    input: ReviewMergeRequestOperationInput,
  ) => Promise<ReviewRequest>;
  onRefresh: () => void;
}) {
  const [body, setBody] = useState("");
  const [pending, setPending] = useState<PendingReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState(
    detail.capabilities?.mergeMethods?.[0] ?? "merge",
  );
  const [remove, setRemove] = useState(false);
  useEffect(() => {
    let stopped = false;
    void reviewClient
      .getPendingReview(detail.connectionId, detail.projectId, detail.iid)
      .then((v) => {
        if (!stopped) setPending(v);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [detail.connectionId, detail.projectId, detail.iid, detail.updatedAt]);
  const submit = async (event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES") => {
    if (!detail.sha) return;
    setBusy(true);
    setError(null);
    try {
      await reviewClient.submitReview({
        connectionId: detail.connectionId,
        projectId: detail.projectId,
        mergeRequestIid: detail.iid,
        expectedHeadSha: detail.sha,
        event,
        body,
      });
      setBody("");
      setPending(null);
      onApprovalChange?.(
        await reviewClient.getReviewApprovalState(
          detail.connectionId,
          detail.projectId,
          detail.iid,
        ),
      );
      onRefresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const operate = async (
    operation: ReviewMergeRequestOperationInput["operation"],
  ) => {
    setBusy(true);
    setError(null);
    try {
      await onOperate({
        connectionId: detail.connectionId,
        projectId: detail.projectId,
        mergeRequestIid: detail.iid,
        operation,
        expectedHeadSha: detail.sha ?? undefined,
        mergeMethod: method,
        removeSourceBranch: remove,
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="space-y-3 rounded-xl border bg-card p-4"
      aria-label="Pull request review"
    >
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold">
          {pending ? "Pending review" : "Review"}
        </h3>
        {pending && (
          <button
            className="secondary-button ml-auto text-xs"
            disabled={busy}
            onClick={() => {
              if (window.confirm("Discard this pending review?"))
                void reviewClient
                  .discardPendingReview(
                    detail.connectionId,
                    detail.projectId,
                    detail.iid,
                  )
                  .then(() => setPending(null))
                  .catch((e) => setError(String(e)));
            }}
          >
            Discard
          </button>
        )}
      </div>
      {approval && (
        <div className="text-xs text-muted-foreground" aria-label="Approvals">
          {approval.approvedBy.length} approvals
          {approval.approvedBy.length > 0
            ? " · " + approval.approvedBy.map((v) => v.username).join(", ")
            : ""}
        </div>
      )}
      <textarea
        className="field min-h-24 text-sm"
        aria-label="Review summary"
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <button
          className="secondary-button"
          disabled={busy || (!body.trim() && !pending)}
          onClick={() => void submit("COMMENT")}
        >
          Submit review
        </button>
        {detail.capabilities?.approve !== false && (
          <button
            className="secondary-button"
            disabled={busy}
            onClick={() => void submit("APPROVE")}
          >
            Approve
          </button>
        )}
        {detail.capabilities?.requestChanges && (
          <button
            className="secondary-button"
            disabled={busy || !body.trim()}
            onClick={() => void submit("REQUEST_CHANGES")}
          >
            Request changes
          </button>
        )}
      </div>
      {detail.capabilities?.edit && (
        <div className="flex flex-wrap gap-2 border-t pt-3">
          {detail.state === "opened" ? (
            <>
              <button
                className="secondary-button"
                disabled={busy}
                onClick={() => void operate(detail.draft ? "ready" : "draft")}
              >
                {detail.draft ? "Mark ready" : "Mark draft"}
              </button>
              <button
                className="secondary-button"
                disabled={busy}
                onClick={() => void operate("close")}
              >
                Close PR
              </button>
            </>
          ) : (
            detail.state === "closed" && (
              <button
                className="secondary-button"
                disabled={busy}
                onClick={() => void operate("reopen")}
              >
                Reopen PR
              </button>
            )
          )}
        </div>
      )}
      {detail.capabilities?.merge &&
        detail.state === "opened" &&
        !detail.draft && (
          <div className="flex flex-wrap items-center gap-3 border-t pt-3">
            <select
              className="field w-auto"
              aria-label="Merge method"
              value={method}
              onChange={(e) => setMethod(e.target.value)}
            >
              {(
                detail.capabilities.mergeMethods ?? [
                  "merge",
                  "squash",
                  "rebase",
                ]
              ).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={remove}
                onChange={(e) => setRemove(e.target.checked)}
              />
              Delete source branch
            </label>
            <button
              className="primary-button"
              disabled={busy}
              onClick={() => {
                if (window.confirm("Merge this pull request?"))
                  void operate("merge");
              }}
            >
              Merge PR
            </button>
          </div>
        )}
      {busy && <Loader2 className="h-4 w-4 animate-spin" />}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
