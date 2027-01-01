import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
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
import { Segmented, Setting, Switch } from '../components/Controls';
import ExternalLink from '../components/ExternalLink';
import PageHead from '../components/PageHead';
import QueryStatus from '../components/QueryStatus';
import { confirmDialog, openDirPicker, toast } from '../store';
import { setTheme, useThemeChoice } from '../theme';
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
  const themeChoice = useThemeChoice();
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
      <>
        <PageHead title="Settings" />
        <QueryStatus query={configQuery} what="settings" />
      </>
    );
  }

  const mcpOn = mcp?.enabled ?? !!config.mcpEnabled;
  const mcpUrl = mcp?.url ?? config.mcpUrl ?? '';
  const domainsText = (config.trustedDomains ?? []).join('\n');
  const toggle = (
    key: 'notifyArrival' | 'notifySave' | 'notifySend' | 'notifyError' | 'autoSave' | 'telemetry',
    title: string,
    desc?: ReactNode,
  ) => (
    <Setting title={title} control={<Switch label={title} checked={config[key]} onChange={(on) => patch({ [key]: on })} />}>
      {desc}
    </Setting>
  );

  return (
    <>
      <PageHead title="Settings" />

      <Group title="Saving files">
        <Setting
          title="Save folder"
          control={
            <button className="btn" onClick={() => openDirPicker(null)}>
              Change&hellip;
            </button>
          }
        >
          <code>{config.saveDir}</code>
        </Setting>
        {toggle('autoSave', 'Auto-save', 'Save incoming files to this folder as soon as they arrive.')}
      </Group>

      <Group title="Notifications">
        {toggle('notifyArrival', 'A file arrives')}
        {toggle('notifySave', 'A save finishes')}
        {toggle('notifySend', 'A send finishes')}
        {toggle('notifyError', 'Something goes wrong')}
        <Setting title="Push to your phone">
          Get a push on your phone when you send it a file. Install the free <b>ntfy</b> app and subscribe to the topic you
          enter here. Pick a name nobody would guess: anyone who knows it can read the notifications. Sent through{' '}
          <code>{config.ntfyServer || 'https://ntfy.sh'}</code>.
        </Setting>
        <div className="setting-body">
          <div className="inline">
            <input
              className="input mono grow"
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
                <button className="btn" disabled={ntfyBusy} onClick={sendNtfyTest}>
                  {ntfyBusy ? 'Sending' : 'Test'}
                </button>
                <button className="btn quiet" onClick={() => patch({ ntfyTopic: '' }, 'Phone notifications off')}>
                  Turn off
                </button>
              </>
            )}
          </div>
        </div>
      </Group>

      <Group title="Open from other devices">
        <Setting
          title="HTTPS on my tailnet"
          control={
            <Switch label="HTTPS on my tailnet" checked={!!serve?.enabled} disabled={!serve || serveBusy} onChange={toggleServe} />
          }
        >
          A secure https:// address only your tailnet can reach. Uses Tailscale Serve and needs MagicDNS.
        </Setting>
        {serve?.enabled && serve.url && (
          <div className="setting-body">
            <CopyValue value={serve.url} />
          </div>
        )}
        <Setting
          title="LAN mode"
          control={
            <Switch
              label="LAN mode: any device on my network"
              checked={config.lan}
              onChange={(on) => patch({ lan: on }, 'Applying LAN mode — reload the page if it disconnects')}
            />
          }
        >
          Any device on my network can open the app.
          <div className="note warn">
            <b>Only on networks you trust.</b> LAN mode listens on every network interface. Any device that can reach this
            machine, including others on public Wi-Fi, can open the app, save or open files, and change Tailscale settings.
          </div>
        </Setting>
        {config.lan && (
          <div className="setting-body">
            {(config.lanUrls ?? (config.lanUrl ? [config.lanUrl] : [])).map((u) => (
              <CopyValue key={u} value={u} />
            ))}
          </div>
        )}
        <Setting
          title="Agent access (MCP)"
          control={<Switch label="Agent access (MCP)" checked={mcpOn} disabled={mcpBusy} onChange={toggleMcp} />}
        >
          Let AI agents on my tailnet send and receive files.
        </Setting>
        {mcpOn && (
          <div className="setting-body">
            <CopyValue label="URL" value={mcpUrl} />
            {mcp?.token && <CopyValue label="Token" value={mcp.token} secret />}
            <div>
              <button
                className="btn sm"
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
                Replace token&hellip;
              </button>
            </div>
          </div>
        )}
        <Setting title="Reverse proxy domains">
          Only needed if you serve Owldrop through your own proxy. List its hostnames, one per line; subdomains are included.
          Every page on a listed domain gets the same trust as this app.
        </Setting>
        <div className="setting-body">
          <textarea
            className="input mono"
            rows={2}
            aria-label="Trusted domains"
            spellCheck={false}
            placeholder="drop.example.com"
            value={domainsEdit ?? domainsText}
            onChange={(e) => setDomainsEdit(e.target.value)}
          />
          {domainsEdit !== null && domainsEdit !== domainsText && (
            <div className="inline">
              <button className="btn primary" onClick={saveDomains}>
                Save domains
              </button>
              <button className="btn" onClick={() => setDomainsEdit(null)}>
                Cancel
              </button>
            </div>
          )}
        </div>
      </Group>

      <Group title="Devices on the Send page">
        <Setting title="Show these devices">
          Uncheck a device to leave it out of Send and the tray menu. It can still send files to you.
        </Setting>
        <div className="setting-body">
          {!devicesQuery.data ? (
            <QueryStatus query={devicesQuery} what="devices" />
          ) : devicesQuery.data.length === 0 ? (
            <p className="note">No other devices on your tailnet yet.</p>
          ) : (
            <div className="device-vis">
              {devicesQuery.data.map((d) => (
                <label key={d.id} className="check">
                  <input
                    type="checkbox"
                    checked={!d.hidden}
                    disabled={devicesBusy === d.id}
                    onChange={(e) => toggleHidden(d, !e.target.checked)}
                  />
                  <span className="ellipsis">
                    {d.name} {d.os && <span className="muted">{d.os}</span>}
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
      </Group>

      <Group title="Appearance">
        <Setting
          title="Theme"
          wrap
          control={
            <Segmented
              label="Theme"
              options={[
                ['system', 'System'],
                ['light', 'Light'],
                ['dark', 'Dark'],
              ]}
              value={themeChoice}
              onChange={setTheme}
            />
          }
        >
          Applies to this device only.
        </Setting>
      </Group>

      <Group title="Keyboard">
        <Setting
          wrap
          title="Show Owldrop from anywhere"
          control={
            <input
              className="input mono"
              type="text"
              aria-label="Show Owldrop from anywhere"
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
          }
        >
          Desktop app only. Write it like <code>CmdOrCtrl+Shift+Space</code>; leave empty for the default.
        </Setting>
        <Setting title="In the app">
          <kbd>j</kbd> <kbd>k</kbd> select, <kbd>s</kbd> save, <kbd>d</kbd> delete, <kbd>/</kbd> filter. On Send,{' '}
          <kbd>Ctrl</kbd> <kbd>V</kbd> sends the clipboard.
        </Setting>
      </Group>

      <Group title="Privacy">
        {toggle(
          'telemetry',
          'Share anonymous usage stats',
          'App version, operating system, a random install ID and event names like “file sent”. Never file names, contents or who you share with. Apart from this, only what you send or share leaves this machine.',
        )}
      </Group>

      <Group title="About">
        <Setting
          wrap
          title="Updates"
          control={
            update &&
            update.state !== 'disabled' && (
              <>
                <button className="btn" onClick={checkForUpdates} disabled={updateBusy || update.state === 'downloading'}>
                  Check for updates
                </button>
                {update.available && update.autoInstall && (
                  <button className="btn primary" onClick={doInstallUpdate} disabled={updateBusy || update.state === 'downloading'}>
                    Download &amp; install
                  </button>
                )}
                {update.available && !update.autoInstall && (
                  <ExternalLink className="btn primary" href={DOWNLOAD_URL}>
                    Get the latest version
                  </ExternalLink>
                )}
              </>
            )
          }
        >
          <span role="status">
            {update?.state === 'disabled' ? 'This build does not check for updates.' : `You're on version ${update?.current ?? '?'}.`}
            {update?.latest && update.available ? ` Version ${update.latest} is available.` : ''}
            {update?.state === 'downloading' ? ' Downloading it now.' : ''}
            {update?.state === 'error' ? ` ${update.error ?? 'Update failed'}` : ''}
          </span>
        </Setting>
        <Setting title="Support Owldrop">
          Owldrop is free, public drop links included. If it saves you time,{' '}
          <ExternalLink href="https://ko-fi.com/X8X51XKA5G">buy me a coffee</ExternalLink>.
        </Setting>
      </Group>
    </>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="group">
      <div className="group-head">
        <h2>{title}</h2>
      </div>
      <div className="list">{children}</div>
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
    <div className="field">
      {label && <span>{label}</span>}
      <span className="url">{shown ? value : '••••••••••••'}</span>
      {secret && (
        <button className="btn sm quiet" onClick={() => setShown(!shown)}>
          {shown ? 'Hide' : 'Show'}
        </button>
      )}
      <button className="btn sm" aria-label={'Copy ' + (label ?? value)} onClick={() => copyText(value)}>
        Copy
      </button>
    </div>
  );
}
