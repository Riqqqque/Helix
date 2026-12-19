import { useEffect, useState } from 'preact/hooks';
import type { RecoveryCenter } from './recovery-center';
import type { HealthCenter } from './health-center';
import type { ActivityCenter } from './activity-center';
import type { FunctionComponent } from 'preact';
import { PageHead } from './dashboard-ui';

function deferred<P extends object>(title: string, load: () => Promise<FunctionComponent<P>>) {
  return function Route(props: P) {
    const [Page, setPage] = useState<FunctionComponent<P> | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (failed) return;
      let active = true;
      void load().then(component => {
        if (active) setPage(() => component);
      }, () => { if (active) setFailed(true); });
      return () => { active = false; };
    }, [failed]);
    if (Page) return <Page {...props} />;
    return <div class="page"><PageHead title={title} detail={failed ? 'Page could not load.' : 'Loading ' + title + '…'} />
      {failed && <button class="button" type="button" onClick={() => setFailed(false)}>Try again</button>}</div>;
  };
}

export const RecoveryRoute = deferred<Parameters<typeof RecoveryCenter>[0]>('Recovery', async () => (await import('./recovery-center')).RecoveryCenter);
export const HealthRoute = deferred<Parameters<typeof HealthCenter>[0]>('Health', async () => (await import('./health-center')).HealthCenter);
export const ActivityRoute = deferred<Parameters<typeof ActivityCenter>[0]>('Activity', async () => (await import('./activity-center')).ActivityCenter);
