import { useCallback, useEffect, useRef, useState } from "react";
import { reviewClient } from "./client";
import { isImageDiffFile } from "./ImageDiffPreview";
import { isUnchangedRename } from "./reviewFileChange";
import type { DiffFile, DiffSnapshot } from "./types";

const PARALLEL_FILES = 2;
const PATCH_MEMORY_BYTES = 8 * 1024 * 1024;
export const diffPreparationFileKey = (file: DiffFile) =>
  JSON.stringify([file.oldPath, file.newPath]);

interface Options {
  connectionId: string;
  projectId: string;
  mergeRequestIid?: string;
  commitSha?: string;
  diff: DiffSnapshot | null;
  active: boolean;
  preload: boolean;
}
interface Prepared {
  key: string;
  files: DiffFile[];
  patches: Record<string, string>;
  statsPending: boolean;
}
interface Job {
  file: DiffFile;
  priority: number;
  state: "queued" | "running" | "done";
  promise: Promise<string>;
  resolve: (patch: string) => void;
  reject: (reason: unknown) => void;
}
interface Session {
  key: string;
  request: (file: DiffFile) => Promise<string>;
  wake: () => void;
}

// This is view scheduling only. Git, file statistics and the persistent patch
// cache stay native. Visible files promote queued work; changing snapshots
// discards queued work and never applies an old completion to the new view.
export function useDiffPreparation(options: Options) {
  const { diff, connectionId, projectId, mergeRequestIid, commitSha, preload } = options;
  const latest = useRef(options);
  latest.current = options;
  const key = diff ? JSON.stringify([
    connectionId, projectId, mergeRequestIid, commitSha, diff.source,
    diff.refs, diff.selection,
  ]) : "";
  const [prepared, setPrepared] = useState<Prepared>({ key: "", files: [], patches: {}, statsPending: false });
  const session = useRef<Session | null>(null);

  useEffect(() => {
    if (!diff || diff.source !== "local_git") return;
    let stopped = false;
    let running = 0;
    let firstReady = !preload;
    let statisticsStarted = false;
    let memoryBytes = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const jobs = new Map<string, Job>();
    const patches: Record<string, string> = {};
    const files = diff.files;
    setPrepared({ key, files, patches: {}, statsPending: Boolean(diff.statsPending) });

    const load = (file: DiffFile) => commitSha
      ? reviewClient.getReviewCommitFilePatch(
          connectionId, projectId, commitSha, file.oldPath, file.newPath,
          3, Boolean(diff.selection.ignoreWhitespace),
        )
      : reviewClient.getReviewDiffFilePatch(
          connectionId, projectId, mergeRequestIid!, file.oldPath, file.newPath,
          3, diff.selection, diff.refs,
        );
    const statistics = () => {
      if (statisticsStarted || !diff.statsPending || stopped || !latest.current.active) return;
      statisticsStarted = true;
      const request = commitSha
        ? reviewClient.getReviewCommitDiffStatistics(
            connectionId, projectId, commitSha, Boolean(diff.selection.ignoreWhitespace),
          )
        : reviewClient.getReviewDiffStatistics(
            connectionId, projectId, mergeRequestIid!, diff.selection, diff.refs,
          );
      void request.then(values => {
        if (stopped) return;
        const byPath = new Map(values.map(file => [diffPreparationFileKey(file), file]));
        setPrepared(current => current.key !== key ? current : {
          ...current,
          statsPending: false,
          files: files.map(file => {
            const stats = byPath.get(diffPreparationFileKey(file));
            return stats ? { ...file, additions: stats.additions, deletions: stats.deletions,
              binary: stats.binary, tooLarge: stats.tooLarge } : file;
          }),
        });
      }).catch(() => {
        // A statistics failure cannot remove an already readable file. A
        // refresh retries; individual patches retain their own retry controls.
      });
    };
    const add = (file: DiffFile, priority: number): Job => {
      const fileKey = diffPreparationFileKey(file);
      const existing = jobs.get(fileKey);
      if (existing && (existing.state !== "done" || patches[fileKey] != null)) {
        existing.priority = Math.min(priority, existing.priority);
        return existing;
      }
      let resolve!: Job["resolve"];
      let reject!: Job["reject"];
      const promise = new Promise<string>((yes, no) => { resolve = yes; reject = no; });
      // Prefetch jobs have no consumer until the file becomes visible.
      void promise.catch(() => {});
      const job: Job = { file, priority, state: "queued", promise, resolve, reject };
      jobs.set(fileKey, job);
      return job;
    };
    const wake = () => {
      if (timer != null || stopped) return;
      timer = setTimeout(() => { timer = undefined; pump(); }, 0);
    };
    const pump = () => {
      if (stopped || !latest.current.active) return;
      if (firstReady) statistics();
      while (running < PARALLEL_FILES) {
        const values = [...jobs.values()];
        const foreground = values.find(job => job.state === "queued" && job.priority === 0);
        const backgroundRunning = values.some(job => job.state === "running" && job.priority > 0);
        const job = foreground ?? (!backgroundRunning && (firstReady || running === 0)
          ? values.find(job => job.state === "queued") : undefined);
        if (!job) break;
        job.state = "running";
        running++;
        void load(job.file).then(patch => {
          if (stopped) return;
          const fileKey = diffPreparationFileKey(job.file);
          const bytes = patch.length * 2;
          if (memoryBytes + bytes <= PATCH_MEMORY_BYTES) {
            patches[fileKey] = patch;
            memoryBytes += bytes;
            setPrepared(current => current.key !== key ? current : {
              ...current, patches: { ...patches },
            });
          }
          job.resolve(patch);
        }, reason => {
          job.reject(reason);
        }).finally(() => {
          job.state = "done";
          running--;
          if (stopped) return;
          firstReady = true;
          // Let the first file paint before starting background computation.
          wake();
        });
      }
    };
    if (preload) {
      files.forEach((file, index) => {
        if (file.patch != null || file.binary || file.tooLarge ||
            isUnchangedRename(file) || isImageDiffFile(file)) {
          if (index === 0) firstReady = true;
          return;
        }
        add(file, 2);
      });
      if (jobs.size === 0) firstReady = true;
    }
    const current: Session = {
      key,
      request(file) {
        if (file.patch != null) return Promise.resolve(file.patch);
        const fileKey = diffPreparationFileKey(file);
        if (patches[fileKey] != null) return Promise.resolve(patches[fileKey]);
        const job = add(file, 0);
        wake();
        return job.promise;
      },
      wake,
    };
    session.current = current;
    wake();
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (session.current === current) session.current = null;
      for (const job of jobs.values()) {
        if (job.state !== "done") job.reject(new Error("Diff preparation cancelled"));
      }
    };
  }, [key, preload]);

  useEffect(() => {
    if (options.active) session.current?.wake();
  }, [key, options.active]);

  const requestPatch = useCallback((file: DiffFile) => Promise.resolve().then(() => {
    const current = session.current;
    if (!current || current.key !== key) throw new Error("Diff preparation cancelled");
    return current.request(file);
  }), [key]);
  const ready = prepared.key === key;
  return {
    files: ready ? prepared.files : diff?.files ?? [],
    patches: ready ? prepared.patches : {},
    statsPending: ready ? prepared.statsPending : Boolean(diff?.statsPending),
    requestPatch,
  };
}
