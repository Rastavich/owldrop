// Shared types for the Owldrop API and SSE event stream. Field names match
// the Go server's JSON (server.go, localapi.go, history.go, drops.go).

export interface PageConfig {
  token: string;
  saveDir: string;
}

export interface AppConfig {
  saveDir: string;
  autoSave: boolean;
  lan: boolean;
  lanUrl?: string;
  lanUrls?: string[];
  ntfyTopic?: string; // set = push a phone notification via ntfy after sends
  ntfyServer?: string; // empty = https://ntfy.sh
  notifyArrival: boolean;
  notifySave: boolean;
  notifySend: boolean;
  notifyError: boolean;
  telemetry: boolean; // anonymous usage stats (opt-out)
  trustedDomains?: string[]; // reverse-proxy hostnames approved in Settings
  mcpEnabled?: boolean;
  mcpUrl?: string;
  shortcut?: string; // global show-window shortcut ("" = default Ctrl+Alt+O)
}

export interface Device {
  id: string;
  name: string;
  os: string;
  online: boolean;
  lastSeen?: string;
  taildrop: string; // "available" or a human reason
  relay?: string; // DERP region ("syd") when reached via relay
  curAddr?: string; // direct address when connected directly
  hidden?: boolean; // operator hid it from the Send picker (Settings)
  self?: boolean; // the machine Owldrop runs on
}

// A send the server is holding until its device can take it (outbox.go).
export interface OutboxItem {
  id: string;
  peer: string;
  peerName: string;
  peerOS: string;
  name: string;
  size: number;
  state: 'waiting' | 'sending' | 'failed';
  offline: boolean;
  next: string;
  err?: string;
  sent: number;
}

// A file or folder handed over by the OS, waiting for a device.
export interface PendingShare {
  id: string;
  name: string;
  size: number; // -1 for a folder
  folder: boolean;
}

export interface SendTarget {
  id: string;
  name: string;
  os: string;
  self?: boolean;
}

export interface WaitingFile {
  name: string;
  size: number;
  arrived: string;
  source?: string; // "" = taildrop, "link" = drop link, "local" = sent from this app
  sender?: string;
  request?: string; // the file-request item it answers
}

export type HistoryKind = 'arrived' | 'saved' | 'deleted' | 'sent' | 'send_failed';

export interface HistoryEvent {
  id: string;
  ts: string;
  kind: HistoryKind;
  name: string;
  size: number;
  path?: string;
  peer?: string;
  peerOS?: string;
  source?: string;
}

export interface HistoryStats {
  received: number;
  receivedBytes: number;
  sent: number;
  sentBytes: number;
  failed: number;
}

export interface RequestItem {
  label: string;
  files?: string[]; // inbox names of what was sent for it
}

export interface DropLink {
  token: string;
  name: string;
  expires: string;
  maxUses: number;
  uses: number;
  revoked: boolean;
  expired: boolean;
  url: string;
  publicUrl?: string;
  autoSaveDir?: string;
  ratePerMin: number;
  message?: string;
  items?: RequestItem[]; // set = a file request
}

export interface ServeState {
  enabled: boolean;
  url?: string;
}

export interface FunnelState {
  enabled: boolean;
  url?: string;
}

export interface TailscaleState {
  reachable: boolean;
  connected: boolean;
  loggedIn: boolean;
  installed: boolean; // false = no Tailscale client found on this machine
  backendState: string;
  hint?: string;
}

// One Mullvad VPN server (an exit-node peer carrying location metadata).
export interface MullvadNode {
  id: string;
  ip: string;
  host: string; // short server name, e.g. "au-syd-wg-001"
  country: string;
  countryCode: string;
  city: string;
  cityCode: string;
  online: boolean;
  current: boolean;
  favorite: boolean;
}

export interface MullvadState {
  reachable: boolean;
  hint?: string;
  connected: boolean; // an exit node is selected
  exitOnline: boolean; // the selected exit node is alive
  allowLan: boolean;
  current?: MullvadNode;
  nodes: MullvadNode[];
}

export interface BrowseResult {
  path: string;
  parent?: string;
  dirs: string[];
}

export interface SaveProgress {
  written: number;
  size: number;
  done: boolean;
  path?: string;
  err?: string;
}

export interface SendProgress {
  name: string;
  peer: string;
  peerName: string;
  peerOS: string;
  folder?: boolean;
  sent: number;
  size: number;
  done: boolean;
  err?: string;
}

export type SseEvent =
  | { type: 'inbox'; files: WaitingFile[] }
  | { type: 'devices'; devices: Device[] }
  | {
      type: 'save';
      name: string;
      written: number;
      size: number;
      done?: boolean;
      path?: string;
      err?: string;
    }
  | {
      type: 'send';
      id: string;
      peer: string;
      name: string;
      sent: number;
      size: number;
      done?: boolean;
      err?: string;
    }
  | { type: 'status'; err?: string }
  | { type: 'droplinks'; completed?: boolean; name?: string }
  | { type: 'sync' }
  | { type: 'share'; n?: number }
  | { type: 'outbox' }
  | { type: 'tailcat' }
  | ({ type: 'tcrecv' } & TailcatReceive)
  | { type: 'tcincoming'; addr: string }
  | { type: 'update'; kind: 'available' | 'none' | 'downloading' | 'installed' | 'error'; detail?: unknown };

// One item on the shared Sync board (visible on every device on the tailnet).
export interface SyncItem {
  id: string;
  kind: 'text' | 'file';
  text?: string;
  name?: string;
  size?: number;
  createdAt: string;
}
export interface UpdateState {
  current: string;
  latest?: string;
  available: boolean;
  autoInstall: boolean;
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'installed' | 'error' | 'disabled';
  error?: string;
}

// "Send to anyone": a running `tailcat serve` offering files read-only to
// whoever has the address (see tailcat.go).
export interface TailcatShare {
  id: string;
  addr: string;
  files: { name: string; size: number }[];
  folder?: string;
  command: string;
  createdAt: string;
  expiresAt: string;
}
// An in-app download of someone's tailcat share (tailcat_recv.go).
export interface TailcatReceive {
  id: string;
  dir: string;
  files: number;
  total: number;
  received: number;
  current?: string;
  saved?: string[];
  done: boolean;
  err?: string;
  started: string;
}
export interface TailcatState {
  installed: boolean;
  path: string;
  shares: TailcatShare[];
  receives: TailcatReceive[];
  incoming: string; // address from an owldrop:// link, awaiting the user
}
export interface TailcatInspect {
  addr: string;
  files: { path: string; size: number }[];
  total: number;
}
