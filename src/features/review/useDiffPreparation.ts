import { useCallback, useEffect, useRef, useState } from "react";
import { reviewClient } from "./client";
import { isImageDiffFile } from "./ImageDiffPreview";
import { isUnchangedRename } from "./reviewFileChange";
import type { DiffFile, DiffSnapshot } from "./types";

const PARALLEL_FILES = 2;
const BATCH_FILES = 16;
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
  statsPending: boolean;
}
interface Job {
  file: DiffFile;
  running: boolean;
  promise: Promise<string>;
  resolve: (patch: string) => void;
  reject: (reason: unknown) => void;
}
interface Session {
  key: string;
  patches: Readonly<Record<string, string>>;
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
  const [prepared, setPrepared] = useState<Prepared>({ key: "", files: [], statsPending: false });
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
    const foreground = new Set<Job>();
    const background = new Set<Job>();
    let prefetching = false;
    let prefetchBudgetExhausted = false;
    const patches: Record<string, string> = {};
    const files = diff.files;
    const stopBackgroundPrefetch = () => {
      if (prefetchBudgetExhausted) return;
      prefetchBudgetExhausted = true;
      for (const item of background) {
        jobs.delete(diffPreparationFileKey(item.file));
      }
      background.clear();
    };
    // This lookup table is a session cache, not a render signal. Visible files
    // subscribe via requestPatch, so prefetches never repaint the entire list.
    setPrepared({ key, files, statsPending: Boolean(diff.statsPending) });

    const load = (file: DiffFile) => commitSha
      ? reviewClient.getReviewCommitFilePatch(
          connectionId, projectId, commitSha, file.oldPath, file.newPath,
          3, Boolean(diff.selection.ignoreWhitespace),
        )
      : reviewClient.getReviewDiffFilePatch(
          connectionId, projectId, mergeRequestIid!, file.oldPath, file.newPath,
          3, diff.selection, diff.refs,
        );
    const loadBatch = (batch: DiffFile[]) => {
      const requests = batch.map(file => ({ oldPath: file.oldPath, newPath: file.newPath }));
      return commitSha
        ? reviewClient.getReviewCommitFilePatches(
            connectionId, projectId, commitSha, requests,
            3, Boolean(diff.selection.ignoreWhitespace),
          )
        : reviewClient.getReviewDiffFilePatches(
            connectionId, projectId, mergeRequestIid!, requests,
            3, diff.selection, diff.refs,
          );
    };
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
    const add = (file: DiffFile, visible: boolean): Job => {
      const fileKey = diffPreparationFileKey(file);
      const existing = jobs.get(fileKey);
      if (existing) {
        if (visible && !existing.running && background.delete(existing)) foreground.add(existing);
        return existing;
      }
      let resolve!: Job["resolve"];
      let reject!: Job["reject"];
      const promise = new Promise<string>((yes, no) => { resolve = yes; reject = no; });
      // Prefetch jobs have no consumer until the file becomes visible.
      void promise.catch(() => {});
      const job: Job = { file, running: false, promise, resolve, reject };
      jobs.set(fileKey, job);
      (visible ? foreground : background).add(job);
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
        const prefetch = !foreground.size;
        if (prefetch && (prefetching || prefetchBudgetExhausted || (!firstReady && running > 0))) break;
        const queue = prefetch ? background : foreground;
        if (prefetch && firstReady) {
          const batch: Job[] = [];
          for (const candidate of queue) {
            batch.push(candidate);
            if (batch.length >= BATCH_FILES) break;
          }
          if (!batch.length) break;
          for (const item of batch) {
            queue.delete(item);
            item.running = true;
          }
          prefetching = true;
          running++;
          const byKey = new Map(batch.map(item => [diffPreparationFileKey(item.file), item]));
          void loadBatch(batch.map(item => item.file)).then(results => {
            if (stopped) return;
            const settled = new Set<string>();
            for (const result of results) {
              const fileKey = JSON.stringify([result.oldPath, result.newPath]);
              const item = byKey.get(fileKey);
              if (!item || settled.has(fileKey)) continue;
              settled.add(fileKey);
              if (result.patch != null) {
                const bytes = result.patch.length * 2;
                if (memoryBytes + bytes <= PATCH_MEMORY_BYTES) {
                  patches[fileKey] = result.patch;
                  memoryBytes += bytes;
                } else {
                  stopBackgroundPrefetch();
                }
                item.resolve(result.patch);
              } else {
                item.reject(new Error(result.error || "File patch unavailable."));
              }
            }
            for (const [fileKey, item] of byKey) {
              if (!settled.has(fileKey)) {
                item.reject(new Error("File patch unavailable."));
              }
            }
          }, reason => {
            for (const item of batch) item.reject(reason);
          }).finally(() => {
            for (const fileKey of byKey.keys()) jobs.delete(fileKey);
            prefetching = false;
            running--;
            if (stopped) return;
            firstReady = true;
            wake();
          });
          continue;
        }
        const job = queue.values().next().value;
        if (!job) break;
        queue.delete(job);
        if (prefetch) prefetching = true;
        job.running = true;
        const fileKey = diffPreparationFileKey(job.file);
        running++;
        void load(job.file).then(patch => {
          if (stopped) return;
          const bytes = patch.length * 2;
          if (memoryBytes + bytes <= PATCH_MEMORY_BYTES) {
            patches[fileKey] = patch;
            memoryBytes += bytes;
          } else if (prefetch) {
            stopBackgroundPrefetch();
          }
          job.resolve(patch);
        }, reason => {
          job.reject(reason);
        }).finally(() => {
          // A settled promise also retains its value, even outside the 8 MiB budget.
          jobs.delete(fileKey);
          if (prefetch) prefetching = false;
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
        add(file, false);
      });
      if (jobs.size === 0) firstReady = true;
    }
    const current: Session = {
      key,
      patches,
      request(file) {
        if (file.patch != null) return Promise.resolve(file.patch);
        const fileKey = diffPreparationFileKey(file);
        if (patches[fileKey] != null) return Promise.resolve(patches[fileKey]);
        const job = add(file, true);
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
        job.reject(new Error("Diff preparation cancelled"));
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
    get patches() { return session.current?.key === key ? session.current.patches : {}; },
    statsPending: ready ? prepared.statsPending : Boolean(diff?.statsPending),
    requestPatch,
  };
}
