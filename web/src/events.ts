// SSE event stream → React Query cache + transient stores. Mirrors the
// original UI's handleEvent, but the shell (Wails) raises native
// notifications instead of the webview, so browser notifications are only
// attempted when NOT running in the shell.
import { dismissTailcatIncoming, IS_SHELL } from './api';
import { queryClient } from './queryClient';
import { openTailcatReceive, toast, transfersStore, updateSaving, updateSending } from './store';
import { fmtSize } from './utils';
import type { OutboxItem, SseEvent, TailcatState } from './types';

let knownNames = new Set<string>();

export function handleSseEvent(ev: SseEvent) {
  switch (ev.type) {
    case 'inbox': {
      const names = new Set(ev.files.map((f) => f.name));
      const fresh = ev.files.filter((f) => !knownNames.has(f.name));
      knownNames = names;
      queryClient.setQueryData(['inbox'], ev.files);
      if (
        fresh.length &&
        document.hidden &&
        !IS_SHELL &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        for (const f of fresh) {
          new Notification(f.name, { body: fmtSize(f.size) + ' — click to open Owldrop' });
        }
      }
      if (location.hash.startsWith('#/history')) {
        queryClient.invalidateQueries({ queryKey: ['history'] });
      }
      break;
    }
    case 'devices':
      queryClient.setQueryData(['devices'], ev.devices);
      break;
    case 'save': {
      const cur = transfersStore.get().saving.get(ev.name);
      if (!cur) break;
      updateSaving(ev.name, {
        written: ev.written,
        size: ev.size,
        done: ev.done ?? cur.done,
        path: ev.path,
        err: ev.err,
      });
      if (location.hash.startsWith('#/history')) {
        queryClient.invalidateQueries({ queryKey: ['history'] });
      }
      break;
    }
    case 'send': {
      const cur = transfersStore.get().sending.get(ev.id);
      if (cur) {
        updateSending(ev.id, {
          sent: ev.sent,
          size: ev.size >= 0 ? ev.size : cur.size,
          done: ev.done ?? cur.done,
          err: ev.err,
        });
      } else {
        const queued = queryClient.getQueryData<OutboxItem[]>(['outbox']) ?? [];
        const item = queued.find((it) => it.id === ev.id);
        if (!item) break;
        if (ev.done && !ev.err) toast(`Sent ${item.name} to ${item.peerName}`);
        else if (ev.done) toast(`Couldn't send ${item.name} to ${item.peerName}: ${ev.err}`, undefined, 'err');
        else queryClient.setQueryData(['outbox'], queued.map((it) => (it.id === ev.id ? { ...it, sent: ev.sent } : it)));
      }
      if (location.hash.startsWith('#/history')) {
        queryClient.invalidateQueries({ queryKey: ['history'] });
      }
      break;
    }
    case 'outbox':
      queryClient.invalidateQueries({ queryKey: ['outbox'] });
      break;
    case 'droplinks':
      queryClient.invalidateQueries({ queryKey: ['droplinks'] });
      if (ev.completed) toast(ev.name ? `${ev.name} has sent everything you asked for` : 'A file request is complete');
      break;
    case 'sync':
      // A device added/removed a board item — every open page refreshes.
      queryClient.invalidateQueries({ queryKey: ['sync'] });
      break;
    case 'share':
      queryClient.invalidateQueries({ queryKey: ['share'] });
      if ((ev.n ?? 0) > 0) toast('File ready to send — pick a device on the Send tab');
      break;
    case 'tailcat':
      queryClient.invalidateQueries({ queryKey: ['tailcat'] });
      break;
    case 'tcrecv': {
      const { type: _t, ...rcv } = ev;
      void _t;
      const prev = queryClient.getQueryData<TailcatState>(['tailcat']);
      const was = prev?.receives.find((r) => r.id === rcv.id);
      if (prev) {
        const receives = was ? prev.receives.map((r) => (r.id === rcv.id ? rcv : r)) : [rcv, ...prev.receives];
        queryClient.setQueryData<TailcatState>(['tailcat'], { ...prev, receives });
      } else {
        queryClient.invalidateQueries({ queryKey: ['tailcat'] });
      }
      if (rcv.done && !was?.done) {
        if (rcv.err && rcv.err !== 'cancelled') toast('tailcat download failed: ' + rcv.err, undefined, 'err');
        else if (!rcv.err) toast(`Received ${rcv.files} file${rcv.files === 1 ? '' : 's'} via tailcat (${fmtSize(rcv.total)})`);
        queryClient.invalidateQueries({ queryKey: ['history'] });
      }
      break;
    }
    case 'tcincoming':
      openTailcatReceive(ev.addr, true);
      dismissTailcatIncoming().catch(() => {});
      break;
    case 'status':
      break;
    case 'update':
      // The popup (and the banner, once it is dismissed) announces a release,
      // and carries the in-progress state on its own — the query refresh does
      // that part. Only outcomes that change what is running get a toast.
      queryClient.invalidateQueries({ queryKey: ['update'] });
      if (ev.kind === 'none') toast('You are on the latest version');
      else if (ev.kind === 'installed') toast('Update installed — restarting…');
      else if (ev.kind === 'error') toast('Update failed: ' + String(ev.detail ?? 'unknown error'), undefined, 'err');
      break;
    default: {
      const _never: never = ev;
      void _never;
    }
  }
}

export function connectEvents(): () => void {
  const es = new EventSource('/events');
  es.onmessage = (e) => {
    try {
      handleSseEvent(JSON.parse(e.data));
    } catch {
      /* malformed frame */
    }
  };
  // EventSource reconnects on error automatically.
  return () => es.close();
}
