import { describe, expect, it, vi } from 'vitest';
import render from 'preact-render-to-string';
import type { HostInventory } from './control-api';
import { defaultHomeWidgets, normalizeHomeWidgets } from './home-layout';
import { discoverServices, serviceApp, ServicePicker } from './home-services';

const address = '10.23.45.67';
const host = {
  interfaces: [{ name: 'eth0', state: 'up', addresses: [{ address }] }],
  listeners: [{ protocol: 'tcp', address: '0.0.0.0', port: 32400, process: 'Plex Media Serv' }],
} as HostInventory;
const container = {
  name: 'photos', image: 'ghcr.io/immich-app/immich-server:release',
  ports: '0.0.0.0:8345->2283/tcp, [::]:8345->2283/tcp', running: true,
};

describe('local service discovery', () => {
  it('matches a known listening process and mapped Docker ports, deduplicating each endpoint', () => {
    const found = discoverServices(host, [
      container,
      { ...container, name: 'requests', image: 'ghcr.io/seerr-team/seerr:latest', ports: address + ':5055->5055/tcp' },
      { ...container, name: 'media', image: 'plexinc/pms-docker', ports: '0.0.0.0:32400->32400/tcp' },
    ]);
    expect(found.map((item) => item.url)).toEqual([
      'http://' + address + ':8345/', 'http://' + address + ':32400/web', 'http://' + address + ':5055/',
    ]);
    expect(found[1]?.listening).toBe(true);
    expect(found[0]?.listening).toBe(false);
    expect(discoverServices(host, [])[0]?.app.title).toBe('Plex');
  });
  it('requires a matching private binding, TCP, a running container and a known image', () => {
    const listeners = host.listeners.map((socket) => ({ ...socket, process: null }));
    expect(discoverServices({ ...host, listeners }, [
      { ...container, ports: '127.0.0.1:2283->2283/tcp' },
      { ...container, ports: '10.23.45.68:2283->2283/tcp' },
      { ...container, ports: '0.0.0.0:2283->2283/udp' },
      { ...container, ports: '0.0.0.0:70000->2283/tcp' },
      { ...container, ports: '2283/tcp' },
      { ...container, image: 'immich-machine-learning:latest' },
      { ...container, running: false },
    ])).toEqual([]);
  });
  it('skips public addresses, container bridges and malformed bindings', () => {
    const interfaces = [
      { name: 'eth0', addresses: [{ address: '203.0.113.4' }, { address: '10.1.1.2@invalid' }] },
      { name: 'docker0', addresses: [{ address: '172.17.0.1' }] },
      { name: 'eth1', addresses: [{ address: 'fd12::1' }] },
    ] as HostInventory['interfaces'];
    expect(discoverServices({ ...host, interfaces }, [container]).map((item) => item.url))
      .toEqual(['http://[fd12::1]:8345/']);
  });
  it('uses inline icons and keeps existing shortcuts intact, including custom icons', () => {
    const widgets = normalizeHomeWidgets([{ ...defaultHomeWidgets[0]!, kind: 'shortcut', content: 'local-service:plex',
      title: 'Movies', url: 'http://' + address + ':32400/web/', icon: 'https://example.org/custom.png' }]);
    expect(serviceApp(widgets[0]!)?.title).toBe('Plex');
    const html = render(<ServicePicker services={discoverServices(host, [container])} widgets={widgets}
      close={vi.fn()} pin={vi.fn()} full={false} note={null} />);
    expect(html).toContain('Pinned Plex');
    expect(html).toContain('Pin Immich');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('href=');
    expect(widgets[0]?.icon).toBe('https://example.org/custom.png');
  });
});
