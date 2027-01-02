import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  createDropLink,
  getDropLinks,
  getFunnel,
  type NewDropLink,
  reopenRequestItem,
  revokeDropLink,
  setDropLinkAutoSave,
  setFunnel,
} from '../api';
import { Segmented, Setting, Switch } from '../components/Controls';
import Icon from '../components/Icon';
import PageHead from '../components/PageHead';
import QueryStatus from '../components/QueryStatus';
import { toast } from '../store';
import { copyText, errText, fmtAge } from '../utils';
import type { DropLink } from '../types';

type Mode = 'link' | 'request';

const MODES: [Mode, string][] = [
  ['link', 'Drop link'],
  ['request', 'Request files'],
];

type LinkState = 'active' | 'revoked' | 'expired' | 'used';

function linkState(l: DropLink): LinkState {
  if (l.revoked) return 'revoked';
  if (l.expired || new Date(l.expires).getTime() <= Date.now()) return 'expired';
  if (l.maxUses > 0 && l.uses >= l.maxUses) return 'used';
  return 'active';
}

/** How much of a file request has arrived. */
function progress(l: DropLink): string {
  const items = l.items ?? [];
  const got = items.filter((it) => it.files?.length).length;
  return got === items.length ? 'All received' : `${got} of ${items.length} received`;
}

export default function Drops() {
  const qc = useQueryClient();
  const linksQuery = useQuery({ queryKey: ['droplinks'], queryFn: getDropLinks });
  const links = linksQuery.data ?? [];
  const { data: funnel } = useQuery({ queryKey: ['funnel'], queryFn: getFunnel });
  const [mode, setMode] = useState<Mode>('link');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [wanted, setWanted] = useState('');
  const [requestTtl, setRequestTtl] = useState(3 * 1440);
  const [ttl, setTtl] = useState(60);
  const [single, setSingle] = useState(true);
  const [ratePerMin, setRatePerMin] = useState(0);
  const [creating, setCreating] = useState(false);
  const [funnelBusy, setFunnelBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [, tick] = useState(0);
  const refresh = () => qc.invalidateQueries({ queryKey: ['droplinks'] });

  // Keep "expires in" and the use counts current while the tab is open.
  useEffect(() => {
    const t = window.setInterval(() => {
      tick((n) => n + 1);
      refresh();
    }, 15000);
    return () => window.clearInterval(t);
  }, []);

  const items = wanted.split('\n').filter((l) => l.trim());

  const create = async () => {
    setCreating(true);
    const link: NewDropLink =
      mode === 'request'
        ? { name: name.trim(), ttlMinutes: requestTtl, message, items }
        : { name: name.trim(), ttlMinutes: ttl, maxUses: single ? 1 : 0, ratePerMin };
    try {
      const res = await createDropLink(link);
      setName('');
      setMessage('');
      setWanted('');
      const copied = await copyText(res.shareUrl, true);
      const what = mode === 'request' ? 'Request link' : res.publicUrl ? 'Public link' : 'Link';
      toast(what + (copied ? ' created and copied' : ' created') + (res.publicUrl ? '' : ' — it only works on your own network until public access is on'));
      refresh();
    } catch (e) {
      toast("Couldn't create link: " + errText(e), undefined, 'err');
    }
    setCreating(false);
  };

  const toggleFunnel = async (want: boolean) => {
    setFunnelBusy(true);
    try {
      const res = await setFunnel(want);
      qc.setQueryData(['funnel'], res);
      refresh();
      toast(want ? 'Public access on — drop links now work over the internet' : 'Public access off');
    } catch (e) {
      qc.invalidateQueries({ queryKey: ['funnel'] });
      toast("Couldn't change public access: " + errText(e), undefined, 'err');
    }
    setFunnelBusy(false);
  };

  const active = links.filter((l) => linkState(l) === 'active');
  const archived = links.filter((l) => linkState(l) !== 'active');

  return (
    <>
      <PageHead title="Drop links" sub="Send someone a link and they can drop files into your inbox from any browser." />

      <div className="link-mode">
        <Segmented label="Kind of link" options={MODES} value={mode} onChange={setMode} />
      </div>
      <form
        className="panel new-link"
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <label className="stacked grow">
          <span>{mode === 'request' ? 'Who from (optional)' : 'From (optional)'}</span>
          <input
            className="input"
            type="text"
            placeholder={mode === 'request' ? 'They see this name on the page' : 'Who will use it'}
            value={name}
            onChange={(e) => setName(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        {mode === 'request' ? (
          <>
            <label className="stacked">
              <span>Expires after</span>
              <select className="select" value={requestTtl} onChange={(e) => setRequestTtl(Number(e.target.value))}>
                <option value="1440">1 day</option>
                <option value="4320">3 days</option>
                <option value="10080">7 days</option>
              </select>
            </label>
            <label className="stacked full">
              <span>What you need, one per line</span>
              <textarea
                className="input"
                rows={3}
                placeholder={'Passport scan\nSigned lease'}
                value={wanted}
                onChange={(e) => setWanted(e.target.value)}
              />
            </label>
            <label className="stacked full">
              <span>Message (optional)</span>
              <textarea
                className="input"
                rows={2}
                maxLength={2000}
                placeholder="Say who you are and what the files are for"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </label>
            <span className="note spacer">The link works while this computer is on and Owldrop is running.</span>
          </>
        ) : (
          <>
            <label className="stacked">
              <span>Expires after</span>
              <select className="select" value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
                <option value="5">5 minutes</option>
                <option value="60">1 hour</option>
                <option value="1440">1 day</option>
              </select>
            </label>
            <label className="stacked">
              <span>Upload limit</span>
              <select className="select" value={ratePerMin} onChange={(e) => setRatePerMin(Number(e.target.value))}>
                <option value="0">No limit</option>
                <option value="1">1 per minute</option>
                <option value="3">3 per minute</option>
                <option value="5">5 per minute</option>
                <option value="10">10 per minute</option>
              </select>
            </label>
            <label className="check" title="The link stops working after one upload, which can hold several files">
              <input type="checkbox" checked={single} onChange={(e) => setSingle(e.target.checked)} /> One upload only
            </label>
          </>
        )}
        <button className="btn primary" type="submit" disabled={creating || (mode === 'request' && !items.length)}>
          {creating ? 'Creating…' : mode === 'request' ? 'Create request' : 'Create link'}
        </button>
      </form>

      <div className="list" style={{ marginTop: 12 }}>
        <Setting
          title="Public access (Tailscale Funnel)"
          control={
            <Switch
              label="Public access (Tailscale Funnel)"
              checked={!!funnel?.enabled}
              disabled={!funnel || funnelBusy}
              onChange={toggleFunnel}
            />
          }
        >
          {funnel?.enabled
            ? 'Links work for anyone on the internet, no Tailscale needed. Only the drop pages are exposed, never this app.'
            : 'Off: links only open on devices that can already reach this machine. Turn on to let anyone with a link send you files. Only the drop pages are exposed, never this app.'}
        </Setting>
      </div>

      <section className="group">
      <div className="group-head">
        <h2>Active links</h2>
      </div>

      {!linksQuery.data ? (
        <QueryStatus query={linksQuery} what="your drop links" />
      ) : (
        <>
          <div className="list">
            {active.map((l) => (
              <LinkCard key={l.token} link={l} showPublic={!!funnel?.enabled} onChange={refresh} />
            ))}
            {active.length === 0 && (
              <div className="row muted">No active links. Create one above and it's copied for you, ready to paste into a chat.</div>
            )}
          </div>
          {archived.length > 0 && (
            <>
              <button
                className="btn quiet sm"
                style={{ margin: '10px 0' }}
                aria-expanded={showArchived}
                onClick={() => setShowArchived(!showArchived)}
              >
                {showArchived ? 'Hide' : 'Show'} old links ({archived.length})
              </button>
              {showArchived && (
                <div className="list">
                  {archived.map((l) => (
                    <div key={l.token} className="link-item dead">
                      <div className="inline">
                        <span className="ellipsis">{l.name || (l.items ? 'File request' : 'Unnamed link')}</span>
                        <span>
                          {l.items && progress(l) + ' · '}
                          {l.items && l.revoked ? 'closed' : linkState(l)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
      </section>
    </>
  );
}

function LinkCard({ link: l, showPublic, onChange }: { link: DropLink; showPublic: boolean; onChange: () => void }) {
  const saved = l.autoSaveDir ?? '';
  const [dir, setDir] = useState<string | null>(null); // null = not being edited
  const current = dir ?? saved;

  const saveRule = async () => {
    try {
      const res = await setDropLinkAutoSave(l.token, current.trim());
      setDir(null);
      onChange();
      toast(res.autoSaveDir ? 'Files from this link will be saved to ' + res.autoSaveDir : 'Auto-save turned off for this link');
    } catch (e) {
      toast('Auto-save: ' + errText(e), undefined, 'err');
    }
  };

  const revoke = async () => {
    try {
      await revokeDropLink(l.token);
      toast(l.items ? 'Request closed' : 'Link revoked');
      onChange();
    } catch (e) {
      toast(`Couldn't ${l.items ? 'close request' : 'revoke link'}: ` + errText(e), undefined, 'err');
    }
  };

  const askAgain = async (item: number, label: string) => {
    try {
      await reopenRequestItem(l.token, item);
      toast(`“${label}” is marked as missing again. Let ${l.name || 'them'} know to open the link once more.`);
      onChange();
    } catch (e) {
      toast("Couldn't ask again: " + errText(e), undefined, 'err');
    }
  };

  const urls: [string, string][] = [['Local', l.url]];
  if (showPublic && l.publicUrl) urls.unshift(['Public', l.publicUrl]);

  return (
    <div className="link-item">
      <div className="inline">
        <strong className="ellipsis">{l.name || (l.items ? 'File request' : 'Unnamed link')}</strong>
        <span className="note">
          Expires {fmtAge(l.expires)} ·{' '}
          {l.items ? progress(l) : l.maxUses > 0 ? `${l.uses} of ${l.maxUses} used` : `${l.uses} upload${l.uses === 1 ? '' : 's'}`}
          {l.ratePerMin > 0 && ` · max ${l.ratePerMin}/min`}
        </span>
        <button className="btn sm quiet danger" onClick={revoke}>
          {l.items ? 'Close' : 'Revoke'}
        </button>
      </div>
      {l.items && (
        <ul className="checklist">
          {l.items.map((it, i) => (
            <li key={i} className={it.files?.length ? 'got' : undefined}>
              <span className="mark" role="img" aria-label={it.files?.length ? 'Received' : 'Missing'}>
                {!!it.files?.length && <Icon name="check" size={12} />}
              </span>
              <span className="what">
                {it.label} {!!it.files?.length && <span className="files">{it.files.join(', ')}</span>}
              </span>
              {!!it.files?.length && (
                <button className="btn sm quiet" onClick={() => askAgain(i, it.label)} aria-label={`Ask for ${it.label} again`}>
                  Ask again
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {urls.map(([label, url]) => (
        <div key={label} className="field">
          <span>{label}</span>
          <span className="url">{url}</span>
          <button className="btn sm" aria-label={`Copy ${label.toLowerCase()} link`} onClick={() => copyText(url)}>
            Copy
          </button>
        </div>
      ))}
      <form
        className="field"
        onSubmit={(e) => {
          e.preventDefault();
          saveRule();
        }}
      >
        <label htmlFor={'rule-' + l.token}>Auto-save</label>
        <input
          id={'rule-' + l.token}
          className="input sm mono grow"
          type="text"
          placeholder="Folder for files from this link (off)"
          value={current}
          onChange={(e) => setDir(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
        {current.trim() !== saved && (
          <button className="btn sm" type="submit">
            Save
          </button>
        )}
      </form>
    </div>
  );
}
