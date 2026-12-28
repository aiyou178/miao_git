import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FakeReviewClient } from "../support/fakeReviewClient";
import { useDiffPreparation, diffPreparationFileKey } from "../../features/review/useDiffPreparation";
import type { DiffFile, DiffSnapshot } from "../../features/review/types";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function fixture(count = 5) {
  const client = new FakeReviewClient();
  const diff = await client.getReviewDiff();
  diff.statsPending = true;
  diff.files = Array.from({ length: count }, (_, index) => ({
    ...diff.files[0], oldPath: `file-${index}.ts`, newPath: `file-${index}.ts`,
    additions: null, deletions: null, patch: null,
  }));
  const props = { connectionId: "site", projectId: "repo", mergeRequestIid: "7",
    diff, active: true, preload: true };
  return { client, diff, props };
}

describe("progressive native diff preparation", () => {
  it("renders a ready visible file while another visible file remains slow", async () => {
    const { client, diff, props } = await fixture(3);
    const slow = deferred<string>();
    const ready = deferred<string>();
    const load = vi.spyOn(client, "getReviewDiffFilePatch").mockImplementation(
      (_site, _repo, _iid, path) => path === "file-0.ts" ? slow.promise : ready.promise,
    );
    vi.spyOn(client, "getReviewDiffStatistics").mockResolvedValue(diff.files);
    const { result } = renderHook(() => useDiffPreparation(props));
    act(() => {
      void result.current.requestPatch(diff.files[0]).catch(() => {});
      void result.current.requestPatch(diff.files[1]).catch(() => {});
    });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => { ready.resolve("second visible file ready"); });
    expect(result.current.patches[diffPreparationFileKey(diff.files[1])]).toBe("second visible file ready");
    expect(result.current.patches[diffPreparationFileKey(diff.files[0])]).toBeUndefined();
  });
  it("publishes the first patch before statistics and prioritizes a newly visible file", async () => {
    const { client, diff, props } = await fixture();
    const reads = diff.files.map(() => deferred<string>());
    const statistics = deferred<DiffFile[]>();
    const stats = vi.spyOn(client, "getReviewDiffStatistics").mockReturnValue(statistics.promise);
    const load = vi.spyOn(client, "getReviewDiffFilePatch").mockImplementation(
      (_site, _repo, _iid, old) => reads[Number(old.match(/\d+/)![0])].promise,
    );
    const { result } = renderHook(() => useDiffPreparation(props));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(stats).not.toHaveBeenCalled();
    let visible!: Promise<string>;
    act(() => { visible = result.current.requestPatch(diff.files[4]); });
    await act(async () => { reads[0].resolve("first ready"); });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    expect(load.mock.calls.map(call => call[3])).toEqual(["file-0.ts", "file-4.ts", "file-1.ts"]);
    expect(result.current.patches[diffPreparationFileKey(diff.files[0])]).toBe("first ready");
    expect(result.current.files[0].additions).toBeNull();
    expect(stats).toHaveBeenCalledWith("site", "repo", "7", diff.selection, diff.refs);
    await act(async () => {
      statistics.resolve(diff.files.map(file => ({ ...file, additions: 12, deletions: 2 })));
      reads[4].resolve("visible ready");
      expect(await visible).toBe("visible ready");
    });
    expect(result.current.files[0].additions).toBe(12);
    expect(result.current.patches[diffPreparationFileKey(diff.files[0])]).toBe("first ready");
  });

  it("pauses hidden tabs, ignores stale completions and drops queued work on revision changes", async () => {
    const { client, diff, props } = await fixture();
    const first = deferred<string>();
    const load = vi.spyOn(client, "getReviewDiffFilePatch").mockReturnValue(first.promise);
    vi.spyOn(client, "getReviewDiffStatistics").mockResolvedValue(diff.files);
    const { result, rerender } = renderHook(
      (value: typeof props) => useDiffPreparation(value), { initialProps: props },
    );
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    rerender({ ...props, active: false });
    await act(async () => { first.resolve("old snapshot"); });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(load).toHaveBeenCalledTimes(1);
    const next: DiffSnapshot = { ...diff, refs: { ...diff.refs, headSha: "c".repeat(40) } };
    load.mockResolvedValue("new snapshot");
    rerender({ ...props, diff: next });
    await waitFor(() => expect(Object.values(result.current.patches)).toContain("new snapshot"));
    expect(Object.values(result.current.patches)).not.toContain("old snapshot");
    for (const call of load.mock.calls.slice(1)) expect(call[7]).toEqual(next.refs);
    expect(load.mock.calls.filter(call => call[7]?.headSha === diff.refs.headSha)).toHaveLength(1);
  });

  it("keeps preparing after a per-file failure and permits an explicit retry", async () => {
    const { client, diff, props } = await fixture(3);
    vi.spyOn(client, "getReviewDiffStatistics").mockRejectedValue(new Error("statistics unavailable"));
    const load = vi.spyOn(client, "getReviewDiffFilePatch")
      .mockRejectedValueOnce(new Error("one bad file"))
      .mockResolvedValue("other file");
    const { result } = renderHook(() => useDiffPreparation(props));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    expect(Object.values(result.current.patches)).toHaveLength(2);
    await act(async () => {
      expect(await result.current.requestPatch(diff.files[0])).toBe("other file");
    });
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("finishes background patches without rerendering the whole file list", async () => {
    const { client, diff, props } = await fixture(40);
    diff.statsPending = false;
    const load = vi.spyOn(client, "getReviewDiffFilePatch").mockResolvedValue("cached content");
    let renders = 0;
    const { result } = renderHook(() => { renders++; return useDiffPreparation(props); });
    const initial = renders;
    await waitFor(() => expect(Object.keys(result.current.patches)).toHaveLength(40));
    expect(renders).toBe(initial);
    expect(await result.current.requestPatch(diff.files[39])).toBe("cached content");
    expect(load).toHaveBeenCalledTimes(40);
  });

  it("limits prefetched string memory while continuing to prepare the remaining native cache", async () => {
    const { client, diff, props } = await fixture(3);
    vi.spyOn(client, "getReviewDiffStatistics").mockResolvedValue(diff.files);
    const load = vi.spyOn(client, "getReviewDiffFilePatch").mockResolvedValue("x".repeat(2_100_000));
    const { result } = renderHook(() => useDiffPreparation(props));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(Object.keys(result.current.patches)).toHaveLength(1));
    await act(async () => { await result.current.requestPatch(diff.files[2]); });
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("batches background prefetch patches after the first file becomes ready", async () => {
    const { client, diff, props } = await fixture(20);
    diff.statsPending = false;
    const single = vi.spyOn(client, "getReviewDiffFilePatch").mockResolvedValue("first patch");
    const batch = vi.spyOn(client, "getReviewDiffFilePatches").mockImplementation(
      async (_site, _repo, _iid, files) =>
        files.map(file => ({
          oldPath: file.oldPath,
          newPath: file.newPath,
          patch: `batched:${file.newPath}`,
        })),
    );
    const { result } = renderHook(() => useDiffPreparation(props));
    await waitFor(() => expect(Object.keys(result.current.patches)).toHaveLength(20));
    expect(single).toHaveBeenCalledTimes(1);
    expect(single.mock.calls[0][3]).toBe("file-0.ts");
    expect(batch).toHaveBeenCalledTimes(2);
    expect(batch.mock.calls[0][3]).toHaveLength(16);
    expect(batch.mock.calls[1][3]).toHaveLength(3);
    expect(result.current.patches[diffPreparationFileKey(diff.files[0])]).toBe("first patch");
    expect(result.current.patches[diffPreparationFileKey(diff.files[19])]).toBe("batched:file-19.ts");
    await act(async () => {
      expect(await result.current.requestPatch(diff.files[19])).toBe("batched:file-19.ts");
    });
    expect(single).toHaveBeenCalledTimes(1);
  });

  it("stops background prefetch batches once the 8 MiB frontend budget is reached while still loading visible files on demand", async () => {
    const { client, diff, props } = await fixture(40);
    diff.statsPending = false;
    const large = "x".repeat(1_100_000);
    const single = vi.spyOn(client, "getReviewDiffFilePatch").mockResolvedValue(large);
    const batch = vi.spyOn(client, "getReviewDiffFilePatches").mockImplementation(
      async (_site, _repo, _iid, files) =>
        files.map(file => ({
          oldPath: file.oldPath,
          newPath: file.newPath,
          patch: large,
        })),
    );
    const { result } = renderHook(() => useDiffPreparation(props));
    await waitFor(() => expect(batch).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(single).toHaveBeenCalledTimes(1);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(Object.keys(result.current.patches).length).toBeLessThanOrEqual(4);
    await act(async () => {
      expect(await result.current.requestPatch(diff.files[39])).toBe(large);
    });
    expect(single).toHaveBeenCalledTimes(2);
    expect(single.mock.calls[1][3]).toBe("file-39.ts");
  });
});
