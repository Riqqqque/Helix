import { getDirectory, readTextFile, type DirectoryListing, type NativeServerDetail } from './control-api';
import { getServerLogHistory, type ConsoleHistoryEntry } from './server-history-api';
import { REPORT_LIMIT } from './crash-analysis';

export interface CrashInput {
  text: string;
  label: string;
  limited: boolean;
  oomKilled: boolean;
}

export class ReportError extends Error {}

export function retainedOutput(entries: readonly ConsoleHistoryEntry[], hasMore: boolean, oomKilled: boolean): CrashInput {
  const output: string[] = [];
  let remaining = REPORT_LIMIT;
  let limited = hasMore;
  const encoder = new TextEncoder();
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.kind === 'boot') {
      limited = false;
      break;
    }
    if (entry.kind !== 'output') continue;
    const size = encoder.encode(entry.text).length + (output.length ? 1 : 0);
    if (size > remaining) {
      limited = true;
      break;
    }
    remaining -= size;
    output.push(entry.text);
  }
  return { text: output.reverse().join('\n'), label: 'Recent console output', limited, oomKilled };
}

export function newestCrashReport(list: DirectoryListing, directory: string) {
  if (list.path !== directory || list.hasMore || list.omittedEntries > 0) {
    throw new ReportError('The report list is incomplete. Choose a specific report from your computer instead.');
  }
  const reports = list.entries.filter(entry => entry.kind === 'file' &&
    /^crash-\d{4}-\d{2}-\d{2}_\d{2}\.\d{2}\.\d{2}-server\.txt$/u.test(entry.name));
  // Standard Minecraft names sort by crash timestamp, even after a restore.
  const report = reports.sort((a, b) => b.name.localeCompare(a.name))[0];
  if (!report) throw new ReportError('No server crash report found. Try the console or a local log.');
  if (report.path !== directory + '/' + report.name || report.restricted || report.symlinkTarget !== null) {
    throw new ReportError('This report is unavailable. Check the server’s Files permissions.');
  }
  validateLength(report.sizeBytes);
  return report;
}

function validateLength(bytes: number) {
  if (bytes < 1) throw new ReportError('The selected report is empty.');
  if (bytes > REPORT_LIMIT) throw new ReportError('Reports can be up to 1 MiB. Save a smaller excerpt around the first error.');
}

export function reportInput(text: string, label: string): CrashInput {
  validateLength(new TextEncoder().encode(text).length);
  if (text.includes('\0') || !text.trim()) throw new ReportError('Select a plain text report with readable output.');
  return { text, label, limited: false, oomKilled: false };
}

export async function readCrashInput(
  source: 'console' | 'report' | File,
  server: Pick<NativeServerDetail, 'id' | 'dataPath' | 'containerState'>,
  csrfToken: string,
  signal: AbortSignal,
): Promise<CrashInput> {
  signal.throwIfAborted();
  if (source === 'console') {
    const page = await getServerLogHistory(server.id, csrfToken, null, 500, signal);
    return retainedOutput(page.entries, page.hasMore, server.containerState.OOMKilled === true);
  }
  if (source === 'report') {
    const directory = server.dataPath.replace(/\/$/u, '') + '/crash-reports';
    const list = await getDirectory(directory, csrfToken, null, 200, signal);
    const report = newestCrashReport(list, directory);
    signal.throwIfAborted();
    const file = await readTextFile(report.path, csrfToken);
    if (file.path !== report.path || file.modifiedUnixMs !== report.modifiedUnixMs || file.sizeBytes !== report.sizeBytes) {
      throw new ReportError('The crash report changed during the read. Scan again.');
    }
    return reportInput(file.content, report.name);
  }
  if (!/\.(?:txt|log)$/iu.test(source.name)) throw new ReportError('Select a .txt or .log file.');
  validateLength(source.size);
  const bytes = await source.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ReportError('Use an uncompressed UTF-8 text report.');
  }
  return reportInput(text, 'Local file');
}
