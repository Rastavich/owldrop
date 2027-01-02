// Typed wrapper around the sidecar's REST API. Every mutating call carries
// the session token the server injected into the page (window.__CONFIG__,
// declared in globals.d.ts).
import type { Folder } from './folders';
import type {
  AppConfig,
  BrowseResult,
  Device,
  DropLink,
  FunnelState,
  HistoryEvent,
  HistoryStats,
  MullvadState,
  OutboxItem,
  PageConfig,
  PendingShare,
  ServeState,
  SyncItem,
  TailcatInspect,
  TailcatReceive,
  TailcatShare,
  TailcatState,
  TailscaleState,
  UpdateState,
  WaitingFile,
} from './types';

export const CONFIG: PageConfig = window.__CONFIG__ ?? { token: '', saveDir: '' };

// True when running inside the Wails shell (the window URL carries ?shell=1).
export const IS_SHELL = new URLSearchParams(window.location.search).has('shell');

interface ApiOpts {
  method?: string;
  json?: unknown;
  body?: BodyInit;
}

// After a container rebuild/update the server keeps the same session token
// (it's persisted in config.json), but if the volume was ever lost the
// token embedded in an already-open page goes stale and mutations 403.
// Reload once to pick up the freshly-embedded token; a second 403 in the
// same page is a real error, so we stop retrying rather than loop.
let reloadedOn403 = false;

export async function api<T>(path: string, opts: ApiOpts = {}): Promise<T> {
  const headers: Record<string, string> = { 'X-Owldrop-Token': CONFIG.token };
  if (opts.json !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers,
    body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body,
  });
  if (!res.ok) {
    if (opts.method && opts.method !== 'GET' && res.status === 403 && !reloadedOn403) {
      reloadedOn403 = true;
      window.location.reload();
      return await new Promise<never>(() => {}); // the page is reloading
    }
    // Errors come as {"error": …} or, for rejected input, as plain text.
    const text = await res.text().catch(() => '');
    let msg = text.trim();
    try {
      msg = JSON.parse(text).error;
    } catch {
      /* plain text */
    }
    throw new Error(msg || 'HTTP ' + res.status);
  }
  return (await res.json().catch(() => ({}))) as T;
}

export const getInbox = () => api<{ files: WaitingFile[] }>('/api/inbox').then((r) => r.files);
export const getConfig = () => api<AppConfig>('/api/config');
export const patchConfig = (patch: Partial<AppConfig>) =>
  api<AppConfig>('/api/config', { method: 'POST', json: patch });
export const getMcp = () => api<{ enabled: boolean; url: string; token: string }>('/api/mcp');
export const setMcpEnabled = (enabled: boolean) =>
  api<{ enabled: boolean; url: string; token: string }>('/api/mcp', { method: 'POST', json: { enabled } });
export const rotateMcp = () =>
  api<{ mcpEnabled: boolean; mcpUrl: string; mcpToken: string }>('/api/mcp/rotate', { method: 'POST', json: {} });
export const getDevices = () => api<{ devices: Device[] }>('/api/devices').then((r) => r.devices);
// Settings visibility list — includes hidden devices, each flagged.
export const getDevicesAll = () => api<{ devices: Device[] }>('/api/devices/all').then((r) => r.devices);
export const setDeviceHidden = (id: string, hidden: boolean) =>
  api('/api/devices/hidden', { method: 'POST', json: { id, hidden } });
export const getHistory = () =>
  api<{ events: HistoryEvent[]; stats: HistoryStats }>('/api/history');
export const clearHistory = () => api('/api/history', { method: 'DELETE' });
export const saveInboxFile = (name: string, dir: string, source: string) =>
  api<{ path: string }>('/api/save', { method: 'POST', json: { name, dir, source } });
export const deleteInboxFile = (name: string, source: string) =>
  api('/api/delete', { method: 'POST', json: { name, source } });
// queue = let the server keep the file and retry by itself. It also does that
// when the device is offline, and then answers queued: true.
const sendQuery = (id: string, peer: string, name: string, queue: boolean) =>
  '?' + new URLSearchParams({ id, peer, name, ...(queue && { queue: '1' }) });
export const sendFile = (id: string, peer: string, file: File, queue: boolean) =>
  api<{ queued: boolean }>('/api/send' + sendQuery(id, peer, file.name, queue), { method: 'POST', body: file });
export const sendFolder = (id: string, peer: string, folder: Folder, queue: boolean) => {
  const fd = new FormData();
  for (const { file, path } of folder.files) {
    // The server reads these in order: each file's details, then its data.
    fd.append('path', path);
    fd.append('mtime', String(file.lastModified));
    fd.append('file', file, file.name);
  }
  return api<{ queued: boolean }>('/api/send/folder' + sendQuery(id, peer, folder.name, queue), { method: 'POST', body: fd });
};
export const getOutbox = () => api<{ items: OutboxItem[] }>('/api/outbox').then((r) => r.items);
export const retryOutbox = (id: string) => api('/api/outbox/' + id + '/retry', { method: 'POST' });
export const cancelOutbox = (id: string) => api('/api/outbox/' + id, { method: 'DELETE' });
export const openPath = (path: string) => api('/api/open', { method: 'POST', json: { path } });
export const browse = (path: string) =>
  api<BrowseResult>('/api/browse?path=' + encodeURIComponent(path));
export const mkdir = (path: string, name: string) =>
  api('/api/mkdir', { method: 'POST', json: { path, name } });
export const getDropLinks = () => api<{ links: DropLink[] }>('/api/droplinks').then((r) => r.links);
export type NewDropLink = { name: string; ttlMinutes: number } & (
  | { maxUses: number; ratePerMin: number }
  | { message: string; items: string[] } // a file request
);
export const createDropLink = (link: NewDropLink) =>
  api<{ url: string; publicUrl?: string; shareUrl: string; link: DropLink }>('/api/droplinks', {
    method: 'POST',
    json: link,
  });
export const reopenRequestItem = (token: string, item: number) =>
  api('/api/droplinks/' + token + '/reopen', { method: 'POST', json: { item } });
export const revokeDropLink = (token: string) =>
  api('/api/droplinks/' + token + '/revoke', { method: 'POST', json: {} });
export const getFunnel = () => api<FunnelState>('/api/funnel');
export const setFunnel = (enabled: boolean) =>
  api<FunnelState>('/api/funnel', { method: 'POST', json: { enabled } });
export const getServe = () => api<ServeState>('/api/serve');
export const setServe = (enabled: boolean) =>
  api<ServeState>('/api/serve', { method: 'POST', json: { enabled } });
export const setDropLinkAutoSave = (token: string, dir: string) =>
  api<{ ok: boolean; autoSaveDir: string }>('/api/droplinks/' + token + '/autosave', {
    method: 'POST',
    json: { dir },
  });
export const getTailscaleState = () => api<TailscaleState>('/api/tailscale');
export const downloadTailscale = () => api('/api/tailscale/download', { method: 'POST' });
export const testNtfy = () => api('/api/ntfy/test', { method: 'POST' });
export const openExternal = (url: string) => api('/api/open-external', { method: 'POST', json: { url } });
export const tailscaleUp = () => api('/api/tailscale/up', { method: 'POST', json: {} });
export const getMullvad = () => api<MullvadState>('/api/mullvad');
export const connectMullvad = (id: string) =>
  api('/api/mullvad/connect', { method: 'POST', json: { id } });
export const setMullvadFavorite = ({ id, favorite }: { id: string; favorite: boolean }) =>
  api('/api/mullvad/favorite', { method: 'POST', json: { id, favorite } });
export const disconnectMullvad = () => api('/api/mullvad/disconnect', { method: 'POST', json: {} });
export const setMullvadLan = (allow: boolean) =>
  api('/api/mullvad/lan', { method: 'POST', json: { allow } });
export const getSync = () => api<{ items: SyncItem[] }>('/api/sync').then((r) => r.items);
export const addSyncText = (text: string) =>
  api<SyncItem>('/api/sync', { method: 'POST', json: { text } });
export const uploadSyncFile = (file: File) => {
  const fd = new FormData();
  fd.append('file', file, file.name);
  return api<SyncItem>('/api/sync/file', { method: 'POST', body: fd });
};
export const deleteSyncItem = (id: string) => api('/api/sync/' + id, { method: 'DELETE' });
export const clearSync = () => api('/api/sync', { method: 'DELETE' });
export const getUpdateState = () => api<UpdateState>('/api/update');
export const checkUpdate = () => api<UpdateState>('/api/update/check', { method: 'POST', json: {} });
export const installUpdate = () => api('/api/update/install', { method: 'POST', json: {} });
export const getPhoneAccess = () => api<{ url: string }>('/api/phone');
export const getSharePending = () =>
  api<{ files: PendingShare[] }>('/api/share').then((r) => r.files);
// The desktop app's own folder dialog; empty when cancelled.
export const pickFolder = () =>
  api<{ files: PendingShare[] }>('/api/share/pick-folder', { method: 'POST' }).then((r) => r.files);
export const clearSharePending = () => api('/api/share', { method: 'DELETE' });
export const sendShareFile = (id: string, peers: string[]) =>
  api<{ queued: string[] }>('/api/share/send', { method: 'POST', json: { id, peers } });
// Carries share addresses (credentials): the server guards it with
// guardToken, and api() always sends the session token.
export const getTailcat = () => api<TailcatState>('/api/tailcat');
export const createTailcatShare = (files: File[], ttlMinutes: number) => {
  const fd = new FormData();
  for (const f of files) fd.append('file', f, f.name);
  return api<TailcatShare>('/api/tailcat/shares?ttl=' + ttlMinutes, { method: 'POST', body: fd });
};
export const shareTailcatPending = (pending: string, ttlMinutes: number) =>
  api<TailcatShare>('/api/tailcat/shares?ttl=' + ttlMinutes, { method: 'POST', json: { pending } });
export const stopTailcatShare = (id: string) => api('/api/tailcat/shares/' + id, { method: 'DELETE' });
export const inspectTailcat = (input: string) =>
  api<TailcatInspect>('/api/tailcat/inspect', { method: 'POST', json: { input } });
// total = the size the preview showed; the server refuses a share that grew.
export const receiveTailcat = (addr: string, dir: string, total: number) =>
  api<TailcatReceive>('/api/tailcat/receive', { method: 'POST', json: { addr, dir, total } });
// Cancels a running download; dismisses a finished one.
export const dropTailcatReceive = (id: string) => api('/api/tailcat/receive/' + id, { method: 'DELETE' });
export const dismissTailcatIncoming = () => api('/api/tailcat/incoming', { method: 'DELETE' });

// Shareable link for a tailcat share. The address rides in the #fragment,
// which browsers never send to the server: owldrop.app/r only ever sees
// "/r". The page hands it to Owldrop (owldrop://) or shows the CLI command.
export const tailcatLink = (addr: string, path: string) =>
  'https://owldrop.app/r#' + addr + ':' + encodeURIComponent(path);
