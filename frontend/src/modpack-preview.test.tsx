import { afterEach, describe, expect, it, vi } from 'vitest';
import render from 'preact-render-to-string';
import { ModpackPreview, previewBlock, previewSummary, startPreview } from './modpack-preview';

const detail = {
  id: 'helix:test', name: 'Server', software: 'NeoForge', status: 'stopped', busyWith: null, pendingChanges: 0,
  modpack: { provider: 'curseforge', projectId: '222', projectTitle: 'Pack', versionId: '123',
    versionName: 'Initial', versionNumber: '1.0', minecraftVersion: '1.21.1', loader: 'neoforge', loaderVersion: '21.1.1' },
} as const;
const candidate = { id: '456', versionNumber: '1.1' };
afterEach(() => vi.unstubAllGlobals());

describe('Modpack update trial', () => {
  it('requires an explicit test action and explains what is isolated', () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    const html = render(<ModpackPreview csrfToken="csrf" detail={detail} candidate={candidate}
      onClose={() => {}} onSessionExpired={() => {}} />);
    expect(html).toContain('fresh offline world');
    expect(html).toContain('Start isolated test');
    expect(request).not.toHaveBeenCalled();
  });

  it('refuses running, pending, busy and stale targets without dispatch', async () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    for (const overrides of [{ status: 'online' as const }, { pendingChanges: 1 }, { busyWith: 'backup' }, { modpack: null }]) {
      await expect(startPreview({ ...detail, ...overrides }, candidate, 'csrf')).rejects.toThrow();
    }
    expect(previewBlock(detail, { ...candidate, id: detail.modpack.versionId })).not.toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('pins the installed and candidate versions and uses only the preview endpoint', async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ job_id: 'preview' }));
    vi.stubGlobal('fetch', request);
    expect(await startPreview(detail, candidate, 'csrf')).toMatchObject({ id: 'preview', kind: 'server_modpack_preview' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toBe('/api/v1/servers/helix%3Atest/modpack-preview');
    const options = request.mock.calls[0]?.[1] as RequestInit;
    expect(options.method).toBe('POST');
    expect(JSON.parse(String(options.body))).toEqual({ installed_version_id: '123', version_id: '456' });
  });

  it('keeps clone tests separate and requires explicit world opt-in', async () => {
    const request = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ job_id: 'test' })));
    vi.stubGlobal('fetch', request);
    for (const include of [false, true]) {
      expect((await startPreview(detail, null, 'csrf', include)).kind).toBe('server_clone_trial');
      const [url, init] = request.mock.calls.at(-1) as [string, RequestInit];
      expect(url).toBe('/api/v1/servers/helix%3Atest/clone-trial');
      expect(JSON.parse(String(init.body))).toEqual({ include_world: include });
      const result = { instance_id: detail.id, removed: true, included_world: include, copied_files: 44 };
      expect(previewSummary(result, detail, null, include)).toContain('44 files');
      expect(previewSummary(result, detail, null, !include)).toBeNull();
    }
    await expect(startPreview({ ...detail, software: 'Paper' }, null, 'csrf', true)).rejects.toThrow();
    await expect(startPreview(detail, candidate, 'csrf', true)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('reports success only for this server and exact non-activating trial', () => {
    const result = { fresh_world: true, updated: false, instance_id: detail.id, installed_version_id: '123', version_id: '456',
      managed_files: 187, local_files: 5, excluded_files: 2, warnings: 1 };
    expect(previewSummary(result, detail, candidate)).toContain('187 managed files');
    for (const change of [{ updated: true }, { fresh_world: false }, { instance_id: 'other' }, { version_id: '987' }, { warnings: -1 }]) {
      expect(previewSummary({ ...result, ...change }, detail, candidate)).toBeNull();
    }
  });
});
