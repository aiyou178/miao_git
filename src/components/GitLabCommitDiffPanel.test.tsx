import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PlatformProvider } from '../platform/MiaoGitPlatform';
import { FakePlatform } from '../test/fakePlatform';
import { GitLabCommitDiffPanel } from './GitLabCommitDiffPanel';
import { isGitLabCommitRoute } from './gitlabCommitRoute';

const request = { requestId: 'history-commit', connectionId: 'site', pageId: 'main', url: `https://gitlab.example.test/team/miaogit/-/commit/${'b'.repeat(40)}` };

describe('repository commit diffs', () => {
  it('loads without a merge request, supports whitespace, context and unified rendering', async () => {
    const platform = new FakePlatform();
    const resolveMr = vi.spyOn(platform, 'resolveGitLabMergeRequest');
    const load = vi.spyOn(platform, 'getGitLabCommitDiff');
    const patch = vi.spyOn(platform, 'getGitLabCommitFilePatch');
    const handled = vi.fn();
    const exit = vi.fn();
    render(<PlatformProvider platform={platform}><GitLabCommitDiffPanel request={request} onRouteHandled={handled} onExit={exit} /></PlatformProvider>);
    expect(await screen.findByRole('region', { name: 'Local commit diff' })).toBeVisible();
    expect(screen.getByText('Repository history commit')).toBeVisible();
    expect(resolveMr).not.toHaveBeenCalled();
    expect(handled).toHaveBeenCalledWith({ request, ok: true });
    fireEvent.click(screen.getByRole('button', { name: 'More context' }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith('site', '42', 'b'.repeat(40), 'src/main.ts', 'src/main.ts', 23, false));
    fireEvent.change(screen.getByLabelText('Diff view mode'), { target: { value: 'unified' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ignore whitespace' }));
    await waitFor(() => expect(load).toHaveBeenLastCalledWith('site', request.url, true));
    expect(await screen.findByRole('region', { name: 'Local commit diff' })).toBeVisible();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(exit).toHaveBeenCalledOnce();
  });

  it('reports initial loading failures so the shell can fall back to GitLab', async () => {
    const platform = new FakePlatform();
    vi.spyOn(platform, 'getGitLabCommitDiff').mockRejectedValue(new Error('Commit unavailable'));
    const handled = vi.fn();
    render(<PlatformProvider platform={platform}><GitLabCommitDiffPanel request={request} onRouteHandled={handled} onExit={vi.fn()} /></PlatformProvider>);
    await waitFor(() => expect(handled).toHaveBeenCalledWith({ request, ok: false, error: 'Error: Commit unavailable' }));
  });

  it('previews an image added by a root commit without loading a missing old side', async () => {
    const platform = new FakePlatform();
    const value = await platform.getGitLabCommitDiff('site', request.url);
    vi.spyOn(platform, 'getGitLabCommitDiff').mockResolvedValue({
      ...value,
      commit: { ...value.commit, parentIds: [] },
      diff: { ...value.diff, files: [{ oldPath: 'image.png', newPath: 'image.png', changeKind: 'added', binary: true, tooLarge: false }] },
    });
    const blob = vi.spyOn(platform, 'getGitLabCommitFileBlob');
    render(<PlatformProvider platform={platform}><GitLabCommitDiffPanel request={request} onRouteHandled={vi.fn()} onExit={vi.fn()} /></PlatformProvider>);
    expect(await screen.findByRole('img', { name: 'new version of image.png' })).toBeVisible();
    expect(blob).toHaveBeenCalledExactlyOnceWith('site', '42', 'b'.repeat(40), 'image.png', 'new');
  });

  it('ignores a stale commit load when another commit is selected', async () => {
    const platform = new FakePlatform();
    let finish!: (value: Awaited<ReturnType<FakePlatform['getGitLabCommitDiff']>>) => void;
    const pending = new Promise<Awaited<ReturnType<FakePlatform['getGitLabCommitDiff']>>>((resolve) => { finish = resolve; });
    const value = await platform.getGitLabCommitDiff('site', request.url);
    vi.spyOn(platform, 'getGitLabCommitDiff').mockReturnValueOnce(pending).mockResolvedValueOnce({ ...value, commit: { ...value.commit, title: 'Newer selection' } });
    const handled = vi.fn();
    const view = render(<PlatformProvider platform={platform}><GitLabCommitDiffPanel request={request} onRouteHandled={handled} onExit={vi.fn()} /></PlatformProvider>);
    const next = { ...request, requestId: 'new-selection', url: request.url.replace('b'.repeat(40), 'c'.repeat(40)) };
    view.rerender(<PlatformProvider platform={platform}><GitLabCommitDiffPanel request={next} onRouteHandled={handled} onExit={vi.fn()} /></PlatformProvider>);
    await screen.findByText('Newer selection');
    await act(async () => finish(value));
    expect(screen.queryByText('Repository history commit')).not.toBeInTheDocument();
    expect(handled).toHaveBeenCalledTimes(1);
    expect(handled).toHaveBeenCalledWith({ request: next, ok: true });
  });

  it('recognizes commit pages while leaving history and MR pages alone', () => {
    expect(isGitLabCommitRoute(request.url)).toBe(true);
    expect(isGitLabCommitRoute(request.url.slice(0, -33) + '?view=parallel#file')).toBe(true);
    for (const url of ['invalid', 'https://gitlab.example.test/team/app/-/commits/main', 'https://gitlab.example.test/team/app/-/commit/not-a-sha', 'https://gitlab.example.test/team/app/-/merge_requests/2/diffs']) expect(isGitLabCommitRoute(url)).toBe(false);
  });
});
