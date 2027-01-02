import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  cancelOutbox,
  clearSharePending,
  createDropLink,
  getDevices,
  getOutbox,
  getSharePending,
  getTailcat,
  IS_SHELL,
  pickFolder,
  retryOutbox,
  sendShareFile,
  shareTailcatPending,
} from '../api';
import TailcatPanel, { shareLink } from '../components/TailcatPanel';
import { Progress } from '../components/Controls';
import PageHead from '../components/PageHead';
import QueryStatus from '../components/QueryStatus';
import { canPickFolder, inputFolder, readDrop } from '../folders';
import { dismissSend, queuedToast, retrySend, sendFileToDevices, sendFolderToDevices } from '../transfers';
import { putSending, removeSending, toast, transfersStore, useStore } from '../store';
import { copyText, errText, extLabel, fmtAge, fmtSize, isMobileOS, isTaggedTaildropBlock, receiveHint, stamp } from '../utils';
import type { Device, OutboxItem, PendingShare, SendProgress, SendTarget } from '../types';

const NO_DEVICES: Device[] = [];
// A daemon may report an offline device as unable to receive; it only has to wait.
const canReceive = (d: Device) => d.taildrop === 'available' || d.taildrop === 'offline';

export default function Send() {
  const qc = useQueryClient();
  const devicesQuery = useQuery({ queryKey: ['devices'], queryFn: getDevices });
  // The desktop window sits on this machine already, so it doesn't offer it.
  const devices = (devicesQuery.data ?? NO_DEVICES).filter((d) => !d.self || !IS_SHELL);
  const { data: outbox = [] } = useQuery({ queryKey: ['outbox'], queryFn: getOutbox });
  const { data: pending = [] } = useQuery({ queryKey: ['share'], queryFn: getSharePending });
  const { sending } = useStore(transfersStore, (s) => s);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dragOver, setDragOver] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [tailcatTtl, setTailcatTtl] = useState(60);
  const { data: tailcat } = useQuery({ queryKey: ['tailcat'], queryFn: getTailcat });
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const tagged = devices.filter((d) => isTaggedTaildropBlock(d.taildrop));

  // Default to the first usable device so "send" works out of the box — once:
  // a cleared selection must not come back when the list refreshes.
  const defaulted = useRef(false);
  useEffect(() => {
    if (defaulted.current) return;
    const others = devices.filter((d) => canReceive(d) && !d.self);
    const first = others.find((d) => d.online) ?? others[0] ?? devices.find((d) => d.self);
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
    .filter((d): d is Device => !!d && canReceive(d))
    .map((d) => ({ id: d.id, name: d.name, os: d.os, self: d.self }));
  const offline = targets.filter((t) => !byId.get(t.id)?.online).map((t) => t.name);
  const targetLabel = targets.length > 2 ? `${targets.length} devices` : targets.map((t) => t.name).join(' and ');
  // This machine, then devices you can send to, online before offline.
  const rank = (d: Device) => (d.self ? -1 : (canReceive(d) ? 0 : 2) + (d.online ? 0 : 1));
  const sorted = [...devices].sort((a, b) => rank(a) - rank(b));

  const handleFiles = (list: FileList | File[]) => {
    for (const f of Array.from(list)) sendFileToDevices(f, targets);
  };

  const handleDrop = async (dt: DataTransfer) => {
    try {
      const { files, folders } = await readDrop(dt);
      handleFiles(files);
      for (const f of folders) sendFolderToDevices(f, targets);
    } catch (e) {
      toast("Couldn't read what you dropped: " + errText(e), undefined, 'err');
    }
  };

  const chooseFolder = async () => {
    if (!IS_SHELL) {
      folderRef.current?.click();
      return;
    }
    try {
      for (const f of await pickFolder()) await sendPending(f);
    } catch (e) {
      toast("Couldn't open the folder: " + errText(e), undefined, 'err');
    }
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

  const sendPending = async (f: PendingShare) => {
    if (targets.length === 0) {
      toast('Pick a device first', undefined, 'err');
      return;
    }
    setShareBusy(true);
    // The server reports progress under these ids.
    const rows = targets.map((_, i) => `share-${f.id}-${i}`);
    targets.forEach((t, i) =>
      putSending(rows[i], { name: f.name, peer: t.id, peerName: t.name, peerOS: t.os, folder: f.folder, sent: 0, size: f.size, done: false }),
    );
    try {
      const { queued } = await sendShareFile(
        f.id,
        targets.map((t) => t.id),
      );
      const sent = targets.filter((t) => !queued.includes(t.id));
      const waits = targets.filter((t) => queued.includes(t.id));
      if (sent.length) toast(`Sent ${f.name} to ` + sent.map((t) => t.name).join(', '));
      if (waits.length) queuedToast(f.name, waits.map((t) => t.name).join(', '));
    } catch (e) {
      toast(`Couldn't send ${f.name}: ` + errText(e), undefined, 'err');
    }
    rows.forEach(removeSending);
    qc.invalidateQueries({ queryKey: ['share'] });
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
      const res = await createDropLink({ name: '', ttlMinutes: 60, maxUses: 0, ratePerMin: 4 });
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
      <PageHead title="Send" sub="Pick one or more devices, then drop files or folders, or press Ctrl+V.">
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
            setSelected(new Set(devices.filter((d) => canReceive(d) && d.online && !d.self).map((d) => d.id)));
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
                {f.name} · {f.folder ? 'folder' : fmtSize(f.size)}
              </span>
              <button className="btn sm primary" disabled={shareBusy} onClick={() => sendPending(f)}>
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
          if (e.dataTransfer.files.length) handleDrop(e.dataTransfer);
        }}
      >
        <h2>{targets.length ? `Drop files or folders to send to ${targetLabel}` : 'Choose a device above first'}</h2>
        {offline.length > 0 && (
          <p className="note">
            {offline.length > 2 ? `${offline.length} of them are` : offline.join(' and ') + (offline.length > 1 ? ' are' : ' is')} offline.
            Owldrop keeps the files and sends them when {offline.length > 1 ? "they're" : "it's"} back.
          </p>
        )}
        <div className="row-actions">
          <button className="btn primary" disabled={!targets.length} onClick={() => fileRef.current?.click()}>
            Choose files…
          </button>
          {(IS_SHELL || canPickFolder) && (
            <button className="btn" disabled={!targets.length || shareBusy} onClick={chooseFolder} title="Sent as a zip file">
              Choose folder…
            </button>
          )}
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
          <input
            ref={folderRef}
            type="file"
            {...{ webkitdirectory: '' }}
            hidden
            onChange={(e) => {
              const folder = inputFolder(e.target.files!);
              if (folder) sendFolderToDevices(folder, targets);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {sending.size + outbox.length > 0 && (
        <div className="list" style={{ marginTop: 14 }}>
          {[...sending.entries()].map(([id, st]) => (
            <SendingRow key={id} id={id} st={st} self={!!byId.get(st.peer)?.self} />
          ))}
          {outbox.map((it) => (
            <OutboxRow key={it.id} item={it} />
          ))}
        </div>
      )}

      <TailcatPanel ttl={tailcatTtl} setTtl={setTailcatTtl} />
    </>
  );
}

function SendingRow({ id, st, self }: { id: string; st: SendProgress; self: boolean }) {
  const hint = self ? null : receiveHint(st.peerOS);
  return (
    <div className="row">
      <div className="ext">{extLabel(st.name)}</div>
      <div className="meta">
        <div className="name">{st.name}</div>
        {st.err ? (
          <div className="note err">
            Not sent to {st.peerName}: {st.err}
          </div>
        ) : (
          st.done && (
            <>
              <div className="note ok">
                {self || isMobileOS(st.peerOS) ? 'Delivered' : 'Sent'} to {st.peerName}
              </div>
              {hint && <div className="sub">{hint}</div>}
            </>
          )
        )}
      </div>
      {!st.done &&
        (st.folder && st.sent === 0 ? (
          <span className="note">Zipping the folder…</span>
        ) : (
          <Progress verb={'Sending to ' + st.peerName} done={st.sent} total={st.size} />
        ))}
      {st.err && (
        <div className="actions">
          <button className="btn sm quiet" onClick={() => dismissSend(id)}>
            Dismiss
          </button>
          <button className="btn sm" onClick={() => retrySend(id)}>
            Retry
          </button>
        </div>
      )}
    </div>
  );
}

// A send the server holds: it goes out without this page.
function OutboxRow({ item }: { item: OutboxItem }) {
  const qc = useQueryClient();
  const act = async (fn: (id: string) => Promise<unknown>) => {
    try {
      await fn(item.id);
    } catch (e) {
      toast(errText(e), undefined, 'err');
    }
    qc.invalidateQueries({ queryKey: ['outbox'] });
  };
  const sending = item.state === 'sending';
  const failed = item.state === 'failed';
  return (
    <div className="row">
      <div className="ext">{extLabel(item.name)}</div>
      <div className="meta">
        <div className="name">{item.name}</div>
        {failed ? (
          <div className="note err">
            Not sent to {item.peerName}: {item.err}
          </div>
        ) : (
          !sending && (
            <div className="sub" title={item.err}>
              {fmtSize(item.size)} ·{' '}
              {item.offline
                ? `waiting for ${item.peerName} to come online`
                : item.err
                  ? `last try to ${item.peerName} failed, next ${new Date(item.next).getTime() > Date.now() ? fmtAge(item.next) : 'any moment'}`
                  : `next in line for ${item.peerName}`}
            </div>
          )
        )}
      </div>
      {sending && <Progress verb={'Sending to ' + item.peerName} done={item.sent} total={item.size} />}
      <div className="actions">
        <button className="btn sm quiet" onClick={() => act(cancelOutbox)}>
          {failed ? 'Remove' : 'Cancel'}
        </button>
        {!sending && (
          <button className="btn sm" onClick={() => act(retryOutbox)}>
            {failed ? 'Retry' : 'Try now'}
          </button>
        )}
      </div>
    </div>
  );
}

function DeviceOption({ device: d, checked, onChange }: { device: Device; checked: boolean; onChange: (on: boolean) => void }) {
  const usable = canReceive(d);
  let state = 'online';
  let hint: string | undefined;
  if (d.self) {
    state = 'this machine';
    hint = "Goes to this machine's inbox";
  } else if (!usable) state = isTaggedTaildropBlock(d.taildrop) ? "can't receive" : d.taildrop;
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
