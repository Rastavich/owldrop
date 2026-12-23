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
import QueryStatus from '../components/QueryStatus';
import { sendFileToDevices } from '../transfers';
import { removeSending, toast, transfersStore, useStore } from '../store';
import { chipClass, chipLabel, copyText, errText, fmtSize, isMobileOS, isTaggedTaildropBlock, pct, receiveHint, stamp } from '../utils';
import type { Device, SendTarget } from '../types';

const NO_DEVICES: Device[] = [];

export default function Send() {
  const qc = useQueryClient();
  const devicesQuery = useQuery({ queryKey: ['devices'], queryFn: getDevices });
  const devices = devicesQuery.data ?? NO_DEVICES;
  const { data: pending = [] } = useQuery({ queryKey: ['share'], queryFn: getSharePending });
  const { sending } = useStore(transfersStore, (s) => s);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [popoverOpen, setPopoverOpen] = useState(false);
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
  const pickerLabel = targets.length
    ? targets.map((t) => t.name).join(', ') + (targets.length > 1 ? ` (${targets.length})` : '')
    : 'Choose devices…';

  // Close the popover on outside clicks and Escape.
  useEffect(() => {
    if (!popoverOpen) return;
    const onDoc = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.picker-wrap')) setPopoverOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    document.addEventListener('click', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [popoverOpen]);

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
    <section className="pane">
      <div className="toolbar">
        <div className="dir-field picker-wrap">
          <span id="send-to">Send to</span>
          <button
            className="picker-btn"
            aria-labelledby="send-to send-to-value"
            aria-expanded={popoverOpen}
            disabled={!devicesQuery.data}
            onClick={() => setPopoverOpen((v) => !v)}
          >
            <span id="send-to-value">{pickerLabel}</span>
          </button>
          {popoverOpen && (
            <div className="popover">
              <div className="popover-list">
                {devices.length === 0 && <p className="dir-note">No other devices on your tailnet yet.</p>}
                {devices.map((d) => {
                  const usable = d.taildrop === 'available';
                  const taggedPeer = isTaggedTaildropBlock(d.taildrop);
                  return (
                    <label
                      key={d.id}
                      className={'popover-item' + (usable ? '' : taggedPeer ? ' tagged' : ' disabled')}
                    >
                      <input
                        type="checkbox"
                        checked={usable && selected.has(d.id)}
                        disabled={!usable}
                        onChange={(e) => toggleDevice(d.id, e.target.checked)}
                      />
                      <span className="pv-name">
                        {d.name}
                        <span className="muted">
                          {d.os ? ' · ' + d.os : ''}
                          {!d.online ? ' · offline' : usable || taggedPeer ? '' : ' · ' + d.taildrop}
                        </span>
                        {taggedPeer && (
                          <span className="tagged-hint">
                            Tagged or owned by someone else, so Tailscale won't Taildrop to it. To send it files, run
                            Owldrop on it and use a drop link created there.
                          </span>
                        )}
                      </span>
                      {usable && d.online && d.curAddr && (
                        <span className="badge transport" title="Direct connection: full speed">
                          direct
                        </span>
                      )}
                      {usable && d.online && !d.curAddr && d.relay && (
                        <span className="badge transport relay" title={`Relayed through Tailscale's ${d.relay} server: may be slower`}>
                          relay {d.relay}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
              <div className="popover-foot">
                <button
                  className="btn ghost mini"
                  onClick={() => {
                    setSelected(new Set(devices.filter((d) => d.taildrop === 'available' && d.online).map((d) => d.id)));
                  }}
                >
                  All online
                </button>
                <button className="btn ghost mini" onClick={() => setSelected(new Set())}>
                  Clear
                </button>
                <span className="spacer" />
                <button className="btn mini primary" onClick={() => setPopoverOpen(false)}>
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
        <button className="btn ghost" disabled={devicesQuery.isFetching} onClick={() => devicesQuery.refetch()}>
          {devicesQuery.isFetching ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {!devicesQuery.data && <QueryStatus query={devicesQuery} what="your devices" />}

      {pending.length > 0 && (
        <div className="share-banner">
          <p className="t">Shared from the OS — pick a device and send</p>
          {pending.map((f) => (
            <div key={f.id} className="share-row">
              <span className="name">
                {f.name} · {fmtSize(f.size)}
              </span>
              <button className="btn mini" disabled={shareBusy} onClick={() => sendPending(f.id)}>
                Send
              </button>
              {tailcat?.installed && (
                <button
                  className="btn mini"
                  disabled={shareBusy}
                  onClick={() => sendPendingTailcat(f.id)}
                  title="Share with someone outside your tailnet (see Send to anyone below)"
                >
                  Send via tailcat
                </button>
              )}
            </div>
          ))}
          <button className="btn ghost mini" disabled={shareBusy} onClick={() => clearSharePending().then(() => qc.invalidateQueries({ queryKey: ['share'] }))}>
            Dismiss
          </button>
        </div>
      )}

      {tagged.length > 0 && (
        <p className="note">
          Tailscale can't send to {tagged.length === 1 ? tagged[0].name : tagged.length + ' of your devices'} directly. To get
          files from there,{' '}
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
        <svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <path
            d="M14 36a9.5 9.5 0 1 1 1.4-18.9A12 12 0 0 1 39 19a9 9 0 0 1-2 17H14z"
            stroke="#8a93a8"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
          <path d="M24 30.5v-11m0 0-4.2 4.2M24 19.5l4.2 4.2" stroke="#8a93a8" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <p className="t">Drop files here to send them</p>
        <div className="drop-actions">
          <button className="btn" onClick={() => fileRef.current?.click()}>
            Choose files…
          </button>
          <button className="btn ghost" onClick={pasteButton} title="Send an image or text from the clipboard (Ctrl+V)">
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
        <p className="sub">
          {targets.length ? `They go to ${targets.map((t) => t.name).join(', ')} right away.` : 'Choose a device above first.'}
        </p>
      </div>

      {sending.size > 0 && (
        <div className="list sends">
          {[...sending.entries()].map(([id, st]) => {
            const dev = st.peerName || byId.get(st.peer)?.name || 'device';
            return (
              <div key={id} className="row">
                <div className={'chip ' + chipClass(st.name)}>{chipLabel(st.name)}</div>
                <div className="meta">
                  <div className="name">{st.name}</div>
                  {st.err ? (
                    <div className="sub" style={{ color: 'var(--red)' }}>
                      Not sent to {dev}: {st.err}
                    </div>
                  ) : (
                    st.done && (
                      <>
                        <div className="sub" style={{ color: 'var(--green)' }}>
                          ✓ {isMobileOS(byId.get(st.peer)?.os) ? 'Delivered' : 'Sent'} to {dev}
                        </div>
                        {receiveHint(byId.get(st.peer)?.os) && (
                          <div className="sub">{receiveHint(byId.get(st.peer)?.os)}</div>
                        )}
                      </>
                    )
                  )}
                </div>
                {!st.done && !st.err && (
                  <div className="bar">
                    <div className="track">
                      <div className="fill" style={{ width: pct(st.sent, st.size) + '%' }} />
                    </div>
                    <div className="lbl">
                      {st.size > 0
                        ? `sending to ${dev}… ${fmtSize(st.sent)} / ${fmtSize(st.size)} (${pct(st.sent, st.size)}%)`
                        : `sending to ${dev}… ${fmtSize(st.sent)}`}
                    </div>
                  </div>
                )}
                {st.err && (
                  <div className="actions">
                    <button className="btn mini" onClick={() => removeSending(id)}>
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
    </section>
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
