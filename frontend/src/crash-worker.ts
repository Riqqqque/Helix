import { analyzeCrash } from './crash-analysis';
import type { CrashInput } from './crash-sources';

self.onmessage = ({ data }: MessageEvent<CrashInput>) => {
  self.postMessage(analyzeCrash(data.text, data.oomKilled));
};
