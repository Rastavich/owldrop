import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  clearSharePending,
  createDropLink,
  getDevices,
  getSharePending,
  getTailcat,
  sendShareFile,
  shareTailcatPending,
} from '../api';
import TailcatPanel, { shareLink } from '../components/TailcatPanel';
import { Progress } from '../components/Controls';
import PageHead from '../components/PageHead';
import QueryStatus from '../components/QueryStatus';
import { sendFileToDevices } from '../transfers';
import { removeSending, toast, transfersStore, useStore } from '../store';
import { copyText, errText, extLabel, fmtSize, isMobileOS, isTaggedTaildropBlock, receiveHint, stamp } from '../utils';
import type { Device, SendTarget } from '../types';

const NO_DEVICES: Device[] = [];

export default function Send() {
  const qc = useQueryClient();
  const devicesQuery = useQuery({ queryKey: ['devices'], queryFn: getDevices });
  const devices = devicesQuery.data ?? NO_DEVICES;
  const { data: pending = [] } = useQuery({ queryKey: ['share'], queryFn: getSharePending });
  const { sending } = useStore(transfersStore, (s) => s);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dragOver, setDragOver] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [tailcatTtl, setTailcatTtl] = useState(60);
  const { data: tailcat } = useQuery({ queryKey: ['tailcat'], queryFn: getTailcat });
  const fileRef = useRef<HTMLInputElement>(null);
  const tagged = devices.filter((d) => isTaggedTaildropBlock(d.taildrop));

  // Default to the first usable device so "send" works out of the box — once:
  // a cleared selection must not come back when the list refreshes.
  const defaulted = useRef(false);
  useEffect(() => {
    if (defaulted.current) return;
    const first =
      devices.find((d) => d.taildrop === 'available' && d.online) ?? devices.find((d) => d.taildrop === 'available');
    if (!first) return;
    defaulted.current = true;
    setSelected(new Set([first.id]));
  }, [devices]);

  // Refresh devices while this tab is open (the route unmounts it elsewhere).
  useEffect(() => {
    const t = window.setInterval(() => qc.invalidateQueries({ queryKey: ['devices'] }), 60000);
    return () => window.clearInterval(t);
  }, [qc]);

  const byId = new Map(devices.map((d) => [d.id, d]));
  const targets: SendTarget[] = [...selected]
    .map((id) => byId.get(id))
    .filter((d): d is Device => !!d && d.taildrop === 'available')
    .map((d) => ({ id: d.id, name: d.name, os: d.os }));
  const targetLabel = targets.length > 2 ? `${targets.length} devices` : targets.map((t) => t.name).join(' and ');
  // Devices you can send to first, online before offline.
  const rank = (d: Device) => (d.taildrop === 'available' ? 0 : 2) + (d.online ? 0 : 1);
  const sorted = [...devices].sort((a, b) => rank(a) - rank(b));

  const handleFiles = (list: FileList | File[]) => {
    for (const f of Array.from(list)) sendFileToDevices(f, targets);
  };

  // Ctrl+V in the Send tab (outside inputs) pastes an image or text as a file.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const dt = e.clipboardData;
      if (!dt) return;
      for (const it of dt.items) {
        if (it.kind === 'file' && it.type.startsWith('image/')) {
          e.preventDefault();
          const f = it.getAsFile();
          if (f) sendPastedImage(f, targets);
          return;
        }
      }
      const text = dt.getData('text/plain');
      if (text && text.trim()) {
        e.preventDefault();
        sendPastedText(text, targets);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [targets]);

  const pasteButton = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        for (const it of items) {
          for (const type of it.types) {
            if (type.startsWith('image/')) {
              const blob = await it.getType(type);
              sendPastedImage(new File([blob], 'pasted', { type }), targets);
              return;
            }
          }
        }
      }
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        sendPastedText(text, targets);
        return;
      }
      toast('Clipboard is empty', undefined, 'err');
    } catch (e) {
      // Browsers only expose clipboard reading on https:// and localhost.
      toast(navigator.clipboard ? "Couldn't read the clipboard: " + errText(e) : 'This browser blocks the paste button here — press Ctrl+V instead', undefined, 'err');
    }
  };

  const sendPending = async (id: string) => {
    if (targets.length === 0) {
      toast('Pick a device first', undefined, 'err');
      return;
    }
    setShareBusy(true);
    try {
      await sendShareFile(
        id,
        targets.map((t) => t.id),
      );
      toast('Sent to ' + targets.map((t) => t.name).join(', '));
      qc.invalidateQueries({ queryKey: ['share'] });
    } catch (e) {
      toast("Couldn't send: " + (e instanceof Error ? e.message : e), undefined, 'err');
      qc.invalidateQueries({ queryKey: ['share'] });
    }
    setShareBusy(false);
  };

  const sendPendingTailcat = async (id: string) => {
    setShareBusy(true);
    try {
      const sh = await shareTailcatPending(id, tailcatTtl);
      const ok = await copyText(shareLink(sh), true);
      toast(ok ? 'tailcat share ready — link copied' : 'tailcat share ready');
    } catch (e) {
      toast("Couldn't start tailcat share: " + (e instanceof Error ? e.message : e), undefined, 'err');
    }
    qc.invalidateQueries({ queryKey: ['share'] });
    qc.invalidateQueries({ queryKey: ['tailcat'] });
    setShareBusy(false);
  };

  const copyBoxDropLink = async () => {
    try {
      const res = await createDropLink('', 60, 0, 4);
      const copied = await copyText(res.shareUrl, true);
      toast(copied ? 'Drop link copied — files sent through it land in this inbox' : 'Drop link created — copy it from the Drop links tab');
    } catch (e) {
      toast("Couldn't create link: " + (e instanceof Error ? e.message : e), undefined, 'err');
    }
  };

  const toggleDevice = (id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return (
    <>
      <PageHead title="Send" sub="Pick one or more devices, then drop files or press Ctrl+V.">
        <button className="btn quiet" disabled={devicesQuery.isFetching} onClick={() => devicesQuery.refetch()}>
          {devicesQuery.isFetching ? 'Refreshing' : 'Refresh'}
        </button>
        <button className="btn" disabled={!targets.length} onClick={() => setSelected(new Set())}>
          Clear
        </button>
        <button
          className="btn"
          disabled={!devicesQuery.data}
          onClick={() => {
            setSelected(new Set(devices.filter((d) => d.taildrop === 'available' && d.online).map((d) => d.id)));
          }}
        >
          All online
        </button>
      </PageHead>

      {pending.length > 0 && (
        <div className="panel stack attention">
          <div className="inline">
            <strong className="ellipsis">Ready to send. Pick a device below.</strong>
            <button
              className="btn quiet sm"
              disabled={shareBusy}
              onClick={() => clearSharePending().then(() => qc.invalidateQueries({ queryKey: ['share'] }))}
            >
              Dismiss
            </button>
          </div>
          {pending.map((f) => (
            <div key={f.id} className="inline">
              <span className="ellipsis">
                {f.name} · {fmtSize(f.size)}
              </span>
              <button className="btn sm primary" disabled={shareBusy} onClick={() => sendPending(f.id)}>
                Send
              </button>
              {tailcat?.installed && (
                <button
                  className="btn sm"
                  disabled={shareBusy}
                  onClick={() => sendPendingTailcat(f.id)}
                  title="Share with someone outside your tailnet (see Send to anyone below)"
                >
                  Send via tailcat
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {!devicesQuery.data ? (
        <QueryStatus query={devicesQuery} what="your devices" />
      ) : devices.length === 0 ? (
        <div className="panel muted">No other devices on your tailnet yet.</div>
      ) : (
        <div className="devices" role="group" aria-label="Send to">
          {sorted.map((d) => (
            <DeviceOption key={d.id} device={d} checked={selected.has(d.id)} onChange={(on) => toggleDevice(d.id, on)} />
          ))}
        </div>
      )}

      {tagged.length > 0 && (
        <p className="note" style={{ marginTop: 10 }}>
          Tailscale can't send to {tagged.length === 1 ? tagged[0].name : tagged.length + ' of your devices'} directly,
          because of a tag or a different owner. To send files there, run Owldrop on that machine and use a drop link created
          on it. To get files from there,{' '}
          <button className="linkbtn" onClick={copyBoxDropLink}>
            copy a drop link to this machine
          </button>
          .
        </p>
      )}

      <div
        className={'drop-zone' + (dragOver ? ' over' : '')}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={(e) => {
          // Moving over a child element fires this too.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
        }}
      >
        <h2>{targets.length ? `Drop files to send to ${targetLabel}` : 'Choose a device above first'}</h2>
        <div className="row-actions">
          <button className="btn primary" disabled={!targets.length} onClick={() => fileRef.current?.click()}>
            Choose files…
          </button>
          <button className="btn" disabled={!targets.length} onClick={pasteButton} title="Send an image or text from the clipboard (Ctrl+V)">
            Paste clipboard
          </button>
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {sending.size > 0 && (
        <div className="list" style={{ marginTop: 14 }}>
          {[...sending.entries()].map(([id, st]) => {
            const dev = st.peerName || byId.get(st.peer)?.name || 'device';
            return (
              <div key={id} className="row">
                <div className="ext">{extLabel(st.name)}</div>
                <div className="meta">
                  <div className="name">{st.name}</div>
                  {st.err ? (
                    <div className="note err">
                      Not sent to {dev}: {st.err}
                    </div>
                  ) : (
                    st.done && (
                      <>
                        <div className="note ok">
                          {isMobileOS(byId.get(st.peer)?.os) ? 'Delivered' : 'Sent'} to {dev}
                        </div>
                        {receiveHint(byId.get(st.peer)?.os) && (
                          <div className="sub">{receiveHint(byId.get(st.peer)?.os)}</div>
                        )}
                      </>
                    )
                  )}
                </div>
                {!st.done && !st.err && <Progress verb={'Sending to ' + dev} done={st.sent} total={st.size} />}
                {st.err && (
                  <div className="actions">
                    <button className="btn sm" onClick={() => removeSending(id)}>
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <TailcatPanel ttl={tailcatTtl} setTtl={setTailcatTtl} />
    </>
  );
}

function DeviceOption({ device: d, checked, onChange }: { device: Device; checked: boolean; onChange: (on: boolean) => void }) {
  const usable = d.taildrop === 'available';
  let state = 'online';
  let hint: string | undefined;
  if (!usable) state = isTaggedTaildropBlock(d.taildrop) ? "can't receive" : d.taildrop;
  else if (!d.online) state = 'offline';
  else if (d.curAddr) {
    state = 'direct';
    hint = 'Direct connection: full speed';
  } else if (d.relay) {
    state = 'relay ' + d.relay;
    hint = `Relayed through Tailscale's ${d.relay} server: may be slower`;
  }
  return (
    <label className={'device' + (usable && checked ? ' on' : '') + (usable ? '' : ' off')} title={hint}>
      <input type="checkbox" checked={usable && checked} disabled={!usable} onChange={(e) => onChange(e.target.checked)} />
      <span className="device-text">
        <span className="name">{d.name}</span>
        <span className="sub">{[d.os, state].filter(Boolean).join(' · ')}</span>
      </span>
    </label>
  );
}

function sendPastedImage(file: File, targets: SendTarget[]) {
  const ext = file.type === 'image/jpeg' ? '.jpg' : file.type === 'image/gif' ? '.gif' : file.type === 'image/webp' ? '.webp' : '.png';
  const name = 'clipboard-' + stamp() + ext;
  sendFileToDevices(new File([file], name, { type: file.type }), targets);
}

function sendPastedText(text: string, targets: SendTarget[]) {
  const name = 'clipboard-' + stamp() + '.txt';
  sendFileToDevices(new File([text], name, { type: 'text/plain' }), targets);
}
