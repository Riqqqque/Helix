import { ApiError, expectArray, expectNumber, expectRecord, requestJson } from './api';
import {
  MAX_HOME_TEMPLATES, MAX_TOTAL_WIDGETS, MAX_WIDGETS_PER_HOME, normalizeHomeWidgets, type HomeTemplate, type HomeWidget,
} from './home-layout';
import { parseDashboardPreferencesRecord } from './preferences-api';

const historyPath = '/api/v1/settings/preferences/history';
const context = 'Home history';

export interface HomeVersion {
  revision: number;
  updatedAtUnixMs: number;
}

export function parseHomeHistory(value: unknown): HomeVersion[] {
  const versions = expectArray(expectRecord(value, context), 'versions', context, 64);
  let previous = Infinity;
  return versions.map((item) => {
    const record = expectRecord(item, context);
    const revision = expectNumber(record, 'revision', context, { integer: true, minimum: 1 });
    if (revision >= previous) throw new ApiError('Home versions are out of order.');
    previous = revision;
    return {
      revision,
      updatedAtUnixMs: expectNumber(record, 'updatedAtUnixMs', context, {
        integer: true, minimum: 0, maximum: 8_640_000_000_000_000,
      }),
    };
  });
}

export function listHomeVersions(csrfToken: string, signal: AbortSignal) {
  return requestJson(historyPath, parseHomeHistory, { csrfToken, signal });
}

export function readHomeVersion(version: HomeVersion, csrfToken: string, signal: AbortSignal) {
  return requestJson(`${historyPath}/${version.revision}`, (raw) => {
    const record = parseDashboardPreferencesRecord(raw);
    if (record.revision !== version.revision || record.updatedAtUnixMs !== version.updatedAtUnixMs) {
      throw new ApiError('This Home version changed. Refresh history.');
    }
    return record.preferences.homeTemplates;
  }, { csrfToken, signal });
}

export function sameHomeValue(a: HomeTemplate | HomeWidget, b: HomeTemplate | HomeWidget | undefined) {
  return JSON.stringify(a) === JSON.stringify(b);
}

type Plan = { homes: HomeTemplate[]; problem?: never } | { problem: string; homes?: never };

// A single-widget restore preserves the current grid. Deleted widgets are placed
// automatically so their old position cannot displace another widget.
export function planHomeRestore(
  homes: readonly HomeTemplate[], saved: HomeTemplate, widget?: HomeWidget,
): Plan {
  const current = homes.find((home) => home.id === saved.id);
  if (!current && homes.length >= MAX_HOME_TEMPLATES) {
    return { problem: 'There is no room for another Home. Free a Home slot first.' };
  }
  let target = saved;
  if (widget) {
    const widgets = current?.widgets ?? [];
    const existing = widgets.find((entry) => entry.id === widget.id);
    if (existing && existing.kind !== widget.kind) {
      return { problem: 'A different widget now has this ID. Restore the entire Home or copy the content manually.' };
    }
    if (!existing && widgets.length >= MAX_WIDGETS_PER_HOME) {
      return { problem: 'This Home is full. Free a widget slot first.' };
    }
    const restored = { ...widget };
    if (existing?.layout) restored.layout = existing.layout;
    else delete restored.layout;
    if (existing?.mobileOrder !== undefined) restored.mobileOrder = existing.mobileOrder;
    else delete restored.mobileOrder;
    // Use the same canonical field order as the preferences API, including
    // when this slot gained desktop positioning after the version was saved.
    const item = normalizeHomeWidgets([restored])[0]!;
    target = {
      ...(current ?? saved),
      widgets: existing
        ? widgets.map((entry) => entry.id === widget.id ? item : entry)
        : [...widgets, item],
    };
  }
  if (sameHomeValue(target, current)) return { problem: 'This version already matches your Home.' };
  const next = current ? homes.map((home) => home.id === saved.id ? target : home) : [...homes, target];
  if (next.reduce((total, home) => total + home.widgets.length, 0) > MAX_TOTAL_WIDGETS) {
    return { problem: 'There are too many widgets across your Homes. Free a widget slot first.' };
  }
  return { homes: next };
}
