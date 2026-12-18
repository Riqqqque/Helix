import { render } from 'preact-render-to-string';
import { expect, it, vi } from 'vitest';
import { PlayerAnalyticsPanel, ServerFiles, ServerTransferCard, serverTool } from './server-tool-route';

it('shares in-flight tools across navigations, retries errors and renders only current props', async () => {
  const panel = ({ id }: { id: string }) => <span>{id}</span>;
  const fetch = vi.fn(async () => panel).mockRejectedValueOnce(new Error('offline'));
  const Tool = serverTool('test', fetch);
  expect(render(<Tool id="first" />)).toContain('Loading test');
  Tool.preload();
  await expect(Tool.load()).rejects.toThrow('offline');
  expect(fetch).toHaveBeenCalledTimes(1);
  await Promise.all([Tool.load(), Tool.load()]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(render(<Tool id="next" />)).toBe('<span>next</span>');
});

it('loads each server tool from its own module', async () => {
  for (const tool of [ServerFiles, PlayerAnalyticsPanel, ServerTransferCard]) {
    expect(typeof await tool.load()).toBe('function');
  }
});
