import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type KeyboardEvent } from 'react';
import {
  checkUpdate,
  getConfig,
  getDevicesAll,
  getMcp,
  getServe,
  getUpdateState,
  patchConfig,
  rotateMcp,
  setDeviceHidden,
  setMcpEnabled,
  setServe,
  testNtfy,
} from '../api';
import ExternalLink from '../components/ExternalLink';
import QueryStatus from '../components/QueryStatus';
import { confirmDialog, openDirPicker, toast } from '../store';
import type { AppConfig, Device } from '../types';
import { DOWNLOAD_URL, installInPlace } from '../updates';
import { copyText, errText } from '../utils';

export default function Settings() {
  const qc = useQueryClient();
  const configQuery = useQuery({ queryKey: ['config'], queryFn: getConfig });
  const config = configQuery.data;
  const { data: mcp } = useQuery({ queryKey: ['mcp'], queryFn: getMcp });
  const { data: update } = useQuery({ queryKey: ['update'], queryFn: getUpdateState });
  const { data: serve } = useQuery({ queryKey: ['serve'], queryFn: getServe });
  // Includes hidden devices (each flagged) so the visibility list can unhide.
  const devicesQuery = useQuery({ queryKey: ['devices-all'], queryFn: getDevicesAll });
  const [devicesBusy, setDevicesBusy] = useState<string | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [ntfyBusy, setNtfyBusy] = useState(false);
  const [serveBusy, setServeBusy] = useState(false);
  const [mcpBusy, setMcpBusy] = useState(false);

  const toggleServe = async (want: boolean) => {
    setServeBusy(true);
    try {
      const res = await setServe(want);
      qc.setQueryData(['serve'], res);
      toast(want ? 'HTTPS on — ' + (res.url ?? 'your address') + ' is live on your tailnet' : 'HTTPS off');
    } catch (e) {
      qc.invalidateQueries({ queryKey: ['serve'] });
      toast('HTTPS: ' + errText(e), undefined, 'err');
    }
    setServeBusy(false);
  };

  const toggleMcp = async (enabled: boolean) => {
    setMcpBusy(true);
    try {
      const res = await setMcpEnabled(enabled);
      qc.setQueryData(['mcp'], res);
      qc.setQueryData<AppConfig>(['config'], (current) =>
        current ? { ...current, mcpEnabled: res.enabled, mcpUrl: res.url } : current,
      );
    } catch (e) {
      qc.invalidateQueries({ queryKey: ['mcp'] });
      toast(errText(e), undefined, 'err');
    } finally {
      setMcpBusy(false);
    }
  };

  const rotateMcpToken = async () => {
    setMcpBusy(true);
    try {
      const res = await rotateMcp();
      qc.setQueryData(['mcp'], { enabled: res.mcpEnabled, url: res.mcpUrl, token: res.mcpToken });
      qc.setQueryData<AppConfig>(['config'], (current) =>
        current ? { ...current, mcpEnabled: res.mcpEnabled, mcpUrl: res.mcpUrl } : current,
      );
      toast('Token replaced — update your agent config');
    } catch (e) {
      toast(errText(e), undefined, 'err');
    } finally {
      setMcpBusy(false);
    }
  };

  const [ntfyTopicEdit, setNtfyTopicEdit] = useState<string | null>(null);
  const [domainsEdit, setDomainsEdit] = useState<string | null>(null);
  const [shortcutEdit, setShortcutEdit] = useState<string | null>(null);

  const patch = async (body: Partial<AppConfig>, okMsg?: string) => {
    try {
      const res = await patchConfig(body);
      qc.setQueryData(['config'], res);
      if (okMsg) toast(okMsg);
    } catch (e) {
      qc.invalidateQueries({ queryKey: ['config'] });
      toast(errText(e), undefined, 'err');
    }
  };

  const toggleHidden = async (d: Device, hidden: boolean) => {
    setDevicesBusy(d.id);
    try {
      await setDeviceHidden(d.id, hidden);
      qc.invalidateQueries({ queryKey: ['devices-all'] });
      qc.invalidateQueries({ queryKey: ['devices'] });
      toast(hidden ? `"${d.name}" hidden from Send` : `"${d.name}" shown in Send`);
    } catch (e) {
      toast(errText(e), undefined, 'err');
    } finally {
      setDevicesBusy(null);
    }
  };

  const saveDomains = async () => {
    const text = domainsEdit ?? (config?.trustedDomains ?? []).join('\n');
    const list = text
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    await patch({ trustedDomains: list }, list.length ? 'Trusted domains saved — reach it via that hostname' : 'Trusted domains cleared');
    setDomainsEdit(null);
  };

  const checkForUpdates = async () => {
    setUpdateBusy(true);
    try {
      const st = await checkUpdate();
      qc.setQueryData(['update'], st);
      if (st.available) toast('Version ' + st.latest + ' is available');
      else toast('You are on the latest version (' + st.current + ')');
    } catch (e) {
      toast('Update check failed: ' + errText(e), undefined, 'err');
    }
    setUpdateBusy(false);
  };

  const sendNtfyTest = async () => {
    setNtfyBusy(true);
    try {
      await testNtfy();
      toast('Test notification sent — check your phone');
    } catch (e) {
      toast(errText(e), undefined, 'err');
    }
    setNtfyBusy(false);
  };

  const doInstallUpdate = async () => {
    setUpdateBusy(true);
    // A started install restarts the app, so only a failure re-enables the button.
    if (!(await installInPlace())) setUpdateBusy(false);
  };

  if (!config) {
    return (
      <section className="pane">
        <QueryStatus query={configQuery} what="settings" />
      </section>
    );
  }

  const mcpOn = mcp?.enabled ?? !!config.mcpEnabled;
  const mcpUrl = mcp?.url ?? config.mcpUrl ?? '';
  const domainsText = (config.trustedDomains ?? []).join('\n');
  const toggle = (key: 'notifyArrival' | 'notifySave' | 'notifySend' | 'notifyError' | 'autoSave' | 'telemetry', label: string) => (
    <label className="check">
      <input type="checkbox" checked={config[key]} onChange={(e) => patch({ [key]: e.target.checked })} />
      {label}
    </label>
  );

  return (
    <section className="pane settings">
      <div className="settings-cols">
        <div className="set-card">
          <h3>Saving files</h3>
          <div className="field-row">
            <span className="path-value">{config.saveDir}</span>
            <button className="btn ghost mini" onClick={() => openDirPicker(null)}>
              Change…
            </button>
          </div>
          {toggle('autoSave', 'Save incoming files here automatically')}
        </div>

        <div className="set-card">
          <h3>Notifications</h3>
          {toggle('notifyArrival', 'A file arrives')}
          {toggle('notifySave', 'A save finishes')}
          {toggle('notifySend', 'A send finishes')}
          {toggle('notifyError', 'Something goes wrong')}
        </div>

        <div className="set-card">
          <h3>Phone notifications</h3>
          <p className="sub2">
            Get a push on your phone when you send it a file. Install the free <b>ntfy</b> app and subscribe to the topic you
            enter here. Pick a name nobody would guess: anyone who knows it can read the notifications.
          </p>
          <div className="field-row">
            <input
              className="search"
              type="text"
              aria-label="ntfy topic"
              placeholder="e.g. owldrop-mine-x9k2"
              value={ntfyTopicEdit ?? config.ntfyTopic ?? ''}
              onChange={(e) => setNtfyTopicEdit(e.target.value)}
              onBlur={() => {
                if (ntfyTopicEdit !== null && ntfyTopicEdit !== (config.ntfyTopic ?? '')) {
                  patch({ ntfyTopic: ntfyTopicEdit }, ntfyTopicEdit.trim() ? 'Phone notifications on' : 'Phone notifications off');
                }
                setNtfyTopicEdit(null);
              }}
              onKeyDown={blurOnEnter}
              spellCheck={false}
              autoComplete="off"
            />
            {config.ntfyTopic && (
              <>
                <button className="btn ghost" disabled={ntfyBusy} onClick={sendNtfyTest}>
                  {ntfyBusy ? 'Sending…' : 'Test'}
                </button>
                <button className="btn ghost" onClick={() => patch({ ntfyTopic: '' }, 'Phone notifications off')}>
                  Turn off
                </button>
              </>
            )}
          </div>
          <p className="sub2">
            Sent through <code>{config.ntfyServer || 'https://ntfy.sh'}</code>.
          </p>
        </div>

        <div className="set-card">
          <h3>Devices on the Send tab</h3>
          <p className="sub2">Uncheck a device to leave it out of the Send tab and the tray menu. It can still send files to you.</p>
          {!devicesQuery.data ? (
            <QueryStatus query={devicesQuery} what="devices" />
          ) : devicesQuery.data.length === 0 ? (
            <p className="sub2">No other devices on your tailnet yet.</p>
          ) : (
            <div className="device-vis-list">
              {devicesQuery.data.map((d) => (
                <label key={d.id} className="check">
                  <input
                    type="checkbox"
                    checked={!d.hidden}
                    disabled={devicesBusy === d.id}
                    onChange={(e) => toggleHidden(d, !e.target.checked)}
                  />
                  <span>
                    {d.name}
                    {d.os ? ` · ${d.os}` : ''}
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="set-card">
          <h3>Keyboard</h3>
          <p className="sub2 keylist">
            <span><kbd>j</kbd> <kbd>k</kbd> select</span>
            <span><kbd>s</kbd> save</span>
            <span><kbd>d</kbd> delete</span>
            <span><kbd>/</kbd> filter</span>
            <span><kbd>Ctrl</kbd> <kbd>V</kbd> on Send: send the clipboard</span>
          </p>
          <label className="field">
            <span>Show Owldrop from anywhere</span>
            <input
              className="search"
              type="text"
              placeholder="CmdOrCtrl+Alt+O"
              value={shortcutEdit ?? config.shortcut ?? ''}
              onChange={(e) => setShortcutEdit(e.target.value)}
              onBlur={() => {
                if (shortcutEdit !== null && shortcutEdit !== (config.shortcut ?? '')) {
                  patch({ shortcut: shortcutEdit }, 'Shortcut saved — active within 15 seconds');
                }
                setShortcutEdit(null);
              }}
              onKeyDown={blurOnEnter}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <p className="sub2">
            Desktop app only. Write it like <code>CmdOrCtrl+Shift+Space</code>; leave empty for the default.
          </p>
        </div>

        <div className="set-card">
          <h3>Updates</h3>
          <p className="sub2" role="status">
            {update?.state === 'disabled' ? 'This build does not check for updates.' : `You're on version ${update?.current ?? '…'}`}
            {update?.latest && update.available ? `. Version ${update.latest} is available` : ''}
            {update?.state === 'downloading' ? ' — downloading…' : ''}
            {update?.state === 'error' ? ` — ${update.error ?? 'update failed'}` : ''}
          </p>
          {update && update.state !== 'disabled' && (
            <div className="field-row">
              <button className="btn ghost" onClick={checkForUpdates} disabled={updateBusy || update.state === 'downloading'}>
                Check for updates
              </button>
              {update.available && update.autoInstall && (
                <button className="btn" onClick={doInstallUpdate} disabled={updateBusy || update.state === 'downloading'}>
                  Download &amp; install
                </button>
              )}
              {update.available && !update.autoInstall && (
                <ExternalLink className="btn" href={DOWNLOAD_URL}>
                  Get the latest version
                </ExternalLink>
              )}
            </div>
          )}
        </div>

        <div className="set-card">
          <h3>Open from other devices</h3>
          <label className="check">
            <input
              type="checkbox"
              checked={!!serve?.enabled}
              disabled={!serve || serveBusy}
              onChange={(e) => toggleServe(e.target.checked)}
            />
            Secure https:// address on my tailnet
          </label>
          {serve?.enabled && serve.url && <CopyValue value={serve.url} />}
          <p className="sub2">Only your tailnet can reach it. Uses Tailscale Serve and needs MagicDNS.</p>
          <hr />
          <label className="check">
            <input
              type="checkbox"
              checked={config.lan}
              onChange={(e) => patch({ lan: e.target.checked }, 'Applying LAN mode — reload the page if it disconnects')}
            />
            LAN mode: any device on my network
          </label>
          {config.lan && (config.lanUrls ?? (config.lanUrl ? [config.lanUrl] : [])).map((u) => <CopyValue key={u} value={u} />)}
          <p className="sub2 warn-text">
            <b>Only on networks you trust.</b> LAN mode listens on every network interface. Any device that can reach this
            machine, including others on public Wi-Fi, can open the app, save or open files, and change Tailscale settings.
          </p>
        </div>

        <div className="set-card">
          <h3>Agent access (MCP)</h3>
          <label className="check">
            <input type="checkbox" checked={mcpOn} disabled={mcpBusy} onChange={(e) => toggleMcp(e.target.checked)} />
            Let AI agents on my tailnet send and receive files
          </label>
          {mcpOn && (
            <>
              <CopyValue label="URL" value={mcpUrl} />
              {mcp?.token && <CopyValue label="Token" value={mcp.token} secret />}
              <div className="field-row">
                <button
                  className="btn ghost mini"
                  disabled={mcpBusy}
                  onClick={() =>
                    confirmDialog(
                      'Replace the agent token?',
                      'Agents using the current token lose access until you give them the new one.',
                      'Replace token',
                      rotateMcpToken,
                    )
                  }
                >
                  Replace token…
                </button>
              </div>
            </>
          )}
        </div>

        <div className="set-card">
          <h3>Reverse proxy domains</h3>
          <p className="sub2">
            Only needed if you serve Owldrop through your own proxy. List its hostnames, one per line; subdomains are
            included. Every page on a listed domain gets the same trust as this app.
          </p>
          <textarea
            className="search"
            rows={2}
            aria-label="Trusted domains"
            spellCheck={false}
            placeholder="drop.example.com"
            value={domainsEdit ?? domainsText}
            onChange={(e) => setDomainsEdit(e.target.value)}
          />
          {domainsEdit !== null && domainsEdit !== domainsText && (
            <div className="field-row">
              <button className="btn" onClick={saveDomains}>
                Save domains
              </button>
              <button className="btn ghost" onClick={() => setDomainsEdit(null)}>
                Cancel
              </button>
            </div>
          )}
        </div>

        <div className="set-card">
          <h3>Privacy</h3>
          {toggle('telemetry', 'Share anonymous usage stats')}
          <p className="sub2">
            App version, operating system, a random install ID and event names like “file sent”. Never file names, contents or
            who you share with.
          </p>
        </div>

        <div className="set-card">
          <h3>Support Owldrop</h3>
          <p className="sub2">
            Owldrop is free, public drop links included. If it saves you time,{' '}
            <ExternalLink href="https://ko-fi.com/X8X51XKA5G">buy me a coffee</ExternalLink>.
          </p>
        </div>
      </div>
    </section>
  );
}

function blurOnEnter(e: KeyboardEvent<HTMLInputElement>) {
  if (e.key === 'Enter') e.currentTarget.blur();
}

// A read-only value with a Copy button; secrets stay masked until shown.
function CopyValue({ value, label, secret = false }: { value: string; label?: string; secret?: boolean }) {
  const [shown, setShown] = useState(!secret);
  return (
    <div className="dl-url-row">
      {label && <span className="dl-url-label">{label}</span>}
      <span className="dl-url">{shown ? value : '••••••••••••'}</span>
      {secret && (
        <button className="dl-copy" onClick={() => setShown(!shown)}>
          {shown ? 'Hide' : 'Show'}
        </button>
      )}
      <button className="dl-copy" aria-label={'Copy ' + (label ?? value)} onClick={() => copyText(value)}>
        Copy
      </button>
    </div>
  );
}
