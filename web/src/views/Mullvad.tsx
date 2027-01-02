// Mullvad: route this machine's internet traffic through a Mullvad VPN exit
// node. Mullvad servers show up in the tailnet as exit-node peers; the
// server lists them from LocalAPI status and switches via EditPrefs — the
// same machinery `tailscale set --exit-node` drives.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { connectMullvad, disconnectMullvad, getMullvad, setMullvadFavorite, setMullvadLan } from '../api';
import { SearchField, Switch } from '../components/Controls';
import Icon from '../components/Icon';
import PageHead from '../components/PageHead';
import QueryStatus from '../components/QueryStatus';
import { toast } from '../store';
import type { MullvadNode } from '../types';

// Chip label for one server. Mullvad hosts are "<cc>-<city>-<type>-<num>"
// ("de-fra-wg-001": WireGuard relay #1 in Frankfurt). The row already gives
// country and city, so chips keep the meaningful tail ("wg-001") — the
// protocol type plus server number that Mullvad's own server list uses. A
// city's lone server keeps its full host name.
function serverChipLabel(n: MullvadNode, servers: MullvadNode[]): string {
  if (servers.length === 1) return n.host || n.city;
  const prefix = `${n.countryCode.toLowerCase()}-${n.cityCode.toLowerCase()}-`;
  return n.host.startsWith(prefix) ? n.host.slice(prefix.length) : n.host || n.city;
}

function FavoriteButton({ node, onToggle }: { node: MullvadNode; onToggle: (v: { id: string; favorite: boolean }) => void }) {
  return (
    <button
      className="star"
      aria-label={`Favourite ${node.host}`}
      aria-pressed={node.favorite}
      title={node.favorite ? 'Remove from favourites' : 'Add to favourites'}
      onClick={() => onToggle({ id: node.id, favorite: !node.favorite })}
    >
      <Icon name="star" size={14} />
    </button>
  );
}

export default function Mullvad() {
  const queryClient = useQueryClient();
  const mvQuery = useQuery({ queryKey: ['mullvad'], queryFn: getMullvad, refetchInterval: 10000 });
  const mv = mvQuery.data;
  const [query, setQuery] = useState('');
  const [country, setCountry] = useState(''); // '' = all

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['mullvad'] });
    queryClient.invalidateQueries({ queryKey: ['tailscale'] });
  };
  const onErr = (e: Error) => toast(e.message, undefined, 'err');

  const connect = useMutation({ mutationFn: connectMullvad, onSuccess: invalidate, onError: onErr });
  const disconnect = useMutation({ mutationFn: disconnectMullvad, onSuccess: invalidate, onError: onErr });
  const setLan = useMutation({ mutationFn: setMullvadLan, onSuccess: invalidate, onError: onErr });
  const favorite = useMutation({ mutationFn: setMullvadFavorite, onSuccess: invalidate, onError: onErr });

  const countries = useMemo(() => [...new Set(mv?.nodes.map((n) => n.country))].sort((a, b) => a.localeCompare(b)), [mv]);
  const favorites = useMemo(
    () =>
      (mv?.nodes ?? [])
        .filter((n) => n.favorite)
        .sort((a, b) => a.country.localeCompare(b.country) || a.city.localeCompare(b.city) || a.host.localeCompare(b.host)),
    [mv],
  );

  // country → city → servers in that city. Many Mullvad servers share one
  // city; only the host code tells them apart.
  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byCountry = new Map<string, Map<string, MullvadNode[]>>();
    for (const n of mv?.nodes ?? []) {
      if (country && n.country !== country) continue;
      if (q && !`${n.country} ${n.countryCode} ${n.city} ${n.cityCode} ${n.host}`.toLowerCase().includes(q)) continue;
      const cities = byCountry.get(n.country) ?? new Map<string, MullvadNode[]>();
      const servers = cities.get(n.city) ?? [];
      servers.push(n);
      cities.set(n.city, servers);
      byCountry.set(n.country, cities);
    }
    return [...byCountry.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([country, cities]) => ({
        country,
        code: [...cities.values()][0]?.[0]?.countryCode ?? '',
        cities: [...cities.entries()].sort(([a], [b]) => a.localeCompare(b)),
      }));
  }, [mv, query, country]);

  const shown = grouped.reduce((n, g) => n + g.cities.reduce((m, [, servers]) => m + servers.length, 0), 0);

  return (
    <>
      <PageHead title="Mullvad" sub="Send this machine's internet traffic through a Mullvad VPN server." />

      {!mv && <QueryStatus query={mvQuery} what="Mullvad servers" />}
      {mv && !mv.reachable && <div className="panel muted">{mv.hint || 'tailscaled isn’t running.'}</div>}
      {mv?.reachable && (
        <>
          <div className="panel exit-status">
            <span className={'inline spacer ' + (mv.connected ? (mv.exitOnline ? 'ok' : 'err') : '')}>
              <span className="dot" />
              {mv.connected
                ? mv.current
                  ? `${mv.current.city} · ${mv.current.host}${mv.exitOnline ? '' : ' (unreachable)'}`
                  : 'Custom exit node'
                : 'Not using an exit node'}
            </span>
            {mv.connected && (
              <button className="btn sm" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
                {disconnect.isPending ? 'Disconnecting…' : 'Disconnect'}
              </button>
            )}
            <label className="check" title="Keep access to printers, file shares and other local devices while connected">
              Keep local network access
              <Switch label="Keep local network access while connected" checked={mv.allowLan} disabled={setLan.isPending} onChange={(on) => setLan.mutate(on)} />
            </label>
          </div>

          {favorites.length > 0 && (
            <section className="country favorites">
              <h2>Favourites</h2>
              <div className="list">
                {favorites.map((n) => (
                  <div key={n.id} className="row">
                    <FavoriteButton node={n} onToggle={favorite.mutate} />
                    <div className="meta">
                      <div className="name">
                        {n.city}, {n.country}
                      </div>
                      <div className="sub">{n.host}</div>
                    </div>
                    <div className="actions">
                      {n.current ? (
                        <span className="ok">Connected</span>
                      ) : (
                        <button
                          className="btn sm"
                          aria-label={`Connect to ${n.host}`}
                          disabled={connect.isPending || !n.online}
                          onClick={() => connect.mutate(n.id)}
                        >
                          {connect.isPending && connect.variables === n.id ? 'Connecting…' : n.online ? 'Connect' : 'Offline'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {mv.nodes.length === 0 ? (
            <div className="panel empty">
              <h2>No Mullvad servers available</h2>
              <p className="note">They appear here once the Mullvad add-on is enabled for your tailnet in the Tailscale admin console.</p>
            </div>
          ) : (
            <div className="toolbar">
              <select className="select" aria-label="Country" value={country} onChange={(e) => setCountry(e.target.value)}>
                <option value="">All countries</option>
                {countries.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
              <SearchField placeholder="Filter by city or server" value={query} onChange={setQuery} />
              <span className="muted">
                {shown} server{shown === 1 ? '' : 's'} in {grouped.length} countr{grouped.length === 1 ? 'y' : 'ies'}
              </span>
            </div>
          )}

          {mv.nodes.length > 0 && shown === 0 && (
            <div className="panel muted">
              No servers match “{query.trim()}”{country && ` in ${country}`}.{' '}
              {country && (
                <button className="linkbtn" onClick={() => setCountry('')}>
                  Search all countries
                </button>
              )}
            </div>
          )}
          {grouped.map(({ country, code, cities }) => (
            <section key={country} className="country">
              <h2>
                {country} <span className="muted">{code}</span>
              </h2>
              <div className="list">
                {cities.map(([city, servers]) => (
                  <div key={city} className="row city">
                    <span className="name">{city}</span>
                    <div className="servers">
                      {servers.map((n) => (
                        <span key={n.id} className={'server' + (n.current ? ' current' : '')}>
                          <button
                            aria-pressed={n.current}
                            disabled={n.current || connect.isPending || !n.online}
                            title={(n.current ? 'Currently connected — ' : 'Connect via ') + n.host + (n.ip ? ` (${n.ip})` : '')}
                            onClick={() => connect.mutate(n.id)}
                          >
                            {serverChipLabel(n, servers)}
                            {connect.isPending && connect.variables === n.id ? ' — connecting…' : ''}
                            {!n.online && !n.current ? ' (offline)' : ''}
                          </button>
                          <FavoriteButton node={n} onToggle={favorite.mutate} />
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </>
      )}
    </>
  );
}
