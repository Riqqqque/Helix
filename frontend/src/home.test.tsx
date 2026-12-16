import render from 'preact-render-to-string';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedServer } from './control-api';
import { HomePage, type HomePageProps, WidgetSettings } from './home';
import { defaultHomeWidgets } from './home-layout';

function homeProps(): HomePageProps {
  return {
    overview: null,
    inventory: null,
    servers: [],
    csrfToken: 'sample-token',
    displayName: 'Owner',
    templates: [{
      id: 'sample',
      name: 'Workspace',
      accent: '#abcdef',
      widgets: defaultHomeWidgets.filter((widget) => widget.kind === 'note' || widget.kind === 'servers'),
    }],
    activeHomeId: 'sample',
    syncStatus: 'synced',
    homeFocus: false,
    canManageDocker: false,
    onHomeChange: vi.fn(),
    onHomeFocusToggle: vi.fn(),
    onSessionExpired: vi.fn(),
  };
}

function sampleGame(): ManagedServer {
  return {
    id: 'sample', name: 'Sample', software: 'Paper', version: '26.4', kind: 'minecraft',
    status: 'online', manager: 'helix', playersOnline: 7, maxPlayers: 18, playerCountVerified: false,
    appearance: { kind: 'default', revision: 0 },
  } as ManagedServer;
}

describe('Home', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('keeps the actions and address editor for a single-column shortcut outside the tile', () => {
    const rect = { x: 0, y: 0, w: 1, h: 2 };
    const shortcut = { ...defaultHomeWidgets[0]!, kind: 'shortcut' as const, title: 'Library', layout: rect, url: 'https://example.org/' };
    const change = vi.fn();
    const html = render(<WidgetSettings widget={shortcut} rect={rect} otherHomes={[]} onChange={change}
      onResize={vi.fn()} onCopyToHome={vi.fn()} onCopy={vi.fn()} onRemove={vi.fn()} onClose={vi.fn()} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('Library settings');
    expect(html).toContain('Copy widget');
    expect(html).toContain('Remove widget');
    expect(html).toContain('Web address');
    expect(html).toContain('https://example.org/');
    expect(html).toContain('1 of 12 columns');
    expect(change).not.toHaveBeenCalled();
  });

  it('reports host readings, ignores bind mounts and withholds unverified player counts', () => {
    const props = homeProps();
    const gib = 1024 ** 3;
    const mount = { name: null, fileSystem: null, readOnly: false, removable: false };
    props.overview = {
      hostname: null,
      operatingSystem: null,
      architecture: 'x64',
      kernelVersion: null,
      collectedAtUnixMs: 0,
      uptimeSeconds: 7200,
      helixVersion: '1.2.3',
      cpu: { usagePercent: 21, logicalCores: 8 },
      memory: { totalBytes: 16 * gib, usedBytes: 4 * gib, availableBytes: 12 * gib },
      swap: { usedBytes: 0, totalBytes: 0 },
      network: { availability: 'unavailable', interfaces: [], omittedInterfaces: 0, omittedAddresses: 0 },
      storage: {
        availability: 'available',
        omittedMounts: 0,
        omittedTextFields: 0,
        mounts: [
          { ...mount, mountPoint: '/other', totalBytes: 2048n, usedBytes: 1024n, availableBytes: 1024n },
          { ...mount, mountPoint: '/', totalBytes: BigInt(64 * gib), usedBytes: BigInt(32 * gib), availableBytes: BigInt(32 * gib) },
        ],
      },
    };
    const game = sampleGame();
    props.servers = [game, { ...game, id: 'other', status: 'offline' }];
    const html = render(<HomePage {...props} />);
    expect(html).toContain('1 of 2 servers online');
    expect(html).toContain('Up 2h 0m');
    expect(html).toContain('21%');
    expect(html).toContain('16 GiB');
    expect(html).toContain('64 GiB');
    expect(html).not.toContain('7/18 players');
    expect(html).not.toContain('Backup verified');
    expect(props.onHomeChange).not.toHaveBeenCalled();
    const stale = render(<HomePage {...props} overviewPhase="stale" inventoryPhase="error" />);
    expect(stale).toContain('Host metrics out of date');
    expect(stale).toContain('Inventory unavailable');
    expect(stale).not.toContain('Up 2h 0m');
  });

  it('uses saved artwork and opens the selected server while excluding hidden and forgotten imports', () => {
    vi.stubGlobal('localStorage', {
      getItem(key: string) {
        if (key === 'helix.servers.hidden-imports') return '["amp:aaaaaaaa"]';
        if (key === 'helix.servers.forgotten-imports') return '["amp:bbbbbbbb"]';
        return null;
      },
    });
    const game = sampleGame();
    const props = homeProps();
    props.servers = [
      { ...game, id: 'amp:aaaaaaaa', name: 'Hidden instance' },
      { ...game, id: 'amp:bbbbbbbb', name: 'Forgotten instance' },
      { ...game, id: 'amp:cccccccc', appearance: { kind: 'preset', preset: 'ocean', revision: 1, updatedAtUnixMs: 1 } },
      { ...game, appearance: { kind: 'custom', contentType: 'image/png', width: 128, height: 128, imageUrl: '/sample-icon.png', revision: 1, updatedAtUnixMs: 1 } },
    ];
    const html = render(<HomePage {...props} />);
    expect(html).toContain('2 of 2 servers online');
    expect(html).not.toContain('Hidden instance');
    expect(html).not.toContain('Forgotten instance');
    expect(html).toContain('href="#servers/amp%3Acccccccc"');
    expect(html).toContain('server-artwork--ocean');
    expect(html).toContain('src="/sample-icon.png"');
    expect(html).not.toContain('game-mark--minecraft');
    const disabled = render(<HomePage {...props} serversEnabled={false} />);
    expect(disabled).toContain('Servers are disabled');
    expect(disabled).not.toContain('href="#servers');
    expect(disabled).not.toContain('servers online');
    expect(disabled).not.toContain('sample-icon.png');
  });

  it('distinguishes loading and failed server updates from empty or current results', () => {
    const props = homeProps();
    const loading = render(<HomePage {...props} serversPhase="loading" overviewPhase="loading" />);
    expect(loading).toContain('Loading server status');
    expect(loading).toContain('Loading host metrics');
    expect(loading).not.toContain('No visible servers');
    const error = render(<HomePage {...props} serversPhase="error" />);
    expect(error).toContain('Server status unavailable');
    expect(error).not.toContain('No visible servers');
    props.servers = [{ ...sampleGame(), playerCountVerified: true }];
    const stale = render(<HomePage {...props} serversPhase="stale" />);
    expect(stale).toContain('Server status out of date');
    expect(stale).not.toContain('1 server online');
    expect(stale).not.toContain('7/18 players');
    const refreshing = render(<HomePage {...props} serversPhase="refreshing" />);
    expect(refreshing).toContain('1 server online');
    expect(refreshing).toContain('7/18 players');
  });

  it('keeps recovery visible without data and leaves the full-screen grid free of the summary', () => {
    const props = homeProps();
    props.syncStatus = 'conflict';
    const html = render(<HomePage {...props} />);
    expect(html).toContain('Host metrics unavailable');
    expect(html).not.toContain('servers online');
    expect(html).toContain('Export this Home');
    expect(html).toContain('Expand Notes');
    expect(html).toContain('Scratchpad');
    expect(html).not.toContain(props.csrfToken);
    const focused = render(<HomePage {...props} homeFocus />);
    expect(focused).not.toContain('prism-home-summary');
    expect(focused).toContain('Export this Home');
    expect(focused).toContain('Scratchpad');
  });
});
