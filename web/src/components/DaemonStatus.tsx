import { useQuery } from '@tanstack/react-query';
import { getTailscaleState } from '../api';

// Tailnet connection status. Reads the same /api/tailscale query as the
// ConnectBanner (shared cache, polled every few seconds), so it reflects
// `tailscale down` / logged out — not just daemon reachability.
const SHORT: Record<string, string> = {
  NeedsLogin: 'Not logged in',
  NoState: 'Not logged in',
  NeedsMachineAuth: 'Awaiting approval',
  Stopped: 'Tailscale stopped',
  Starting: 'Connecting…',
};

export default function DaemonStatus() {
  const { data } = useQuery({
    queryKey: ['tailscale'],
    queryFn: getTailscaleState,
    refetchInterval: (q) => (q.state.data?.connected ? 10000 : 5000),
    retry: false,
  });

  let cls = '';
  let msg = 'Checking Tailscale…';
  if (data?.connected) {
    cls = ' ok';
    msg = 'Tailnet connected';
  } else if (data) {
    cls = ' err';
    msg = data.reachable ? SHORT[data.backendState] || 'Not connected' : 'Tailscale unreachable';
  }

  return (
    <div className={'conn' + cls} role="status">
      <span className="dot" />
      <span>{msg}</span>
    </div>
  );
}
