import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CONFIG, getConfig, getInbox, patchConfig } from '../api';
import { deleteFile, saveFiles } from '../transfers';
import { openDirPicker, openTailcatReceive, toast, transfersStore, useStore } from '../store';
import { errText, extLabel, fileType, fmtAge, fmtSize } from '../utils';
import type { AppConfig, SaveProgress, WaitingFile } from '../types';
import EmptyInbox from './EmptyInbox';
import { Progress, SearchField, Segmented, Switch } from '../components/Controls';
import Icon from '../components/Icon';
import PageHead from '../components/PageHead';
import QueryStatus from '../components/QueryStatus';
import { TailcatReceives } from '../components/TailcatReceive';

type InboxType = 'all' | 'img' | 'vid' | 'doc' | 'other';

const TYPES: [InboxType, string][] = [
  ['all', 'All'],
  ['img', 'Images'],
  ['vid', 'Videos'],
  ['doc', 'Docs'],
  ['other', 'Other'],
];

const NO_FILES: WaitingFile[] = [];

function visibleInbox(inbox: WaitingFile[], filter: string, type: InboxType): WaitingFile[] {
  const q = filter.toLowerCase().trim();
  return inbox.filter((f) => {
    if (type !== 'all' && fileType(f.name) !== type) return false;
    if (q && !f.name.toLowerCase().includes(q)) return false;
    return true;
  });
}

export default function Inbox() {
  const qc = useQueryClient();
  const inboxQuery = useQuery({ queryKey: ['inbox'], queryFn: getInbox });
  const inbox = inboxQuery.data ?? NO_FILES;
  const { data: config } = useQuery({ queryKey: ['config'], queryFn: getConfig });
  const { saving } = useStore(transfersStore, (s) => s);
  const [filter, setFilter] = useState('');
  const [type, setType] = useState<InboxType>('all');
  const [selIdx, setSelIdx] = useState(-1);
  const defaultDir = config?.saveDir ?? CONFIG.saveDir;
  const [dir, setDir] = useState(defaultDir);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => setDir(defaultDir), [defaultDir]);

  const visible = useMemo(() => visibleInbox(inbox, filter, type), [inbox, filter, type]);
  const activeIdx = selIdx >= 0 && selIdx < visible.length ? selIdx : -1;
  const filtered = visible.length !== inbox.length;

  useEffect(() => {
    listRef.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  const clearFilter = () => {
    setFilter('');
    setType('all');
    setSelIdx(-1);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Leave browser shortcuts (Ctrl+S, Ctrl+D, …) and open dialogs alone.
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
      const el = e.target as HTMLElement;
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        if (e.key === 'Escape' && el.id === 'inbox-search') {
          el.blur();
          setFilter('');
          setSelIdx(-1);
        }
        return;
      }
      const selected = visible[activeIdx];
      switch (e.key) {
        case '/':
          e.preventDefault();
          searchRef.current?.focus();
          break;
        case 'j':
        case 'ArrowDown':
          if (!visible.length) return;
          e.preventDefault();
          setSelIdx((i) => (i < 0 ? 0 : Math.min(i + 1, visible.length - 1)));
          break;
        case 'k':
        case 'ArrowUp':
          if (!visible.length) return;
          e.preventDefault();
          setSelIdx((i) => (i < 0 ? 0 : Math.max(i - 1, 0)));
          break;
        case 's':
          if (selected) saveFiles([selected], dir);
          break;
        case 'd':
          if (selected) {
            e.preventDefault();
            deleteFile(selected);
          }
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, activeIdx, dir]);

  const updateConfig = async (patch: Partial<AppConfig>, done: (c: AppConfig) => string) => {
    try {
      const res = await patchConfig(patch);
      qc.setQueryData(['config'], res);
      toast(done(res));
    } catch (e) {
      toast(errText(e), undefined, 'err');
    }
  };

  const typedDir = dir.trim();
  const total = visible.reduce((n, f) => n + Math.max(0, f.size), 0);
  const waiting = `${filtered ? `${visible.length} of ` : ''}${inbox.length} file${inbox.length === 1 ? '' : 's'}`;

  return (
    <>
      <PageHead title="Inbox" sub={inbox.length ? `${waiting} waiting, ${fmtSize(total)}` : 'Nothing waiting'}>
        <button className="btn quiet" onClick={() => openTailcatReceive()} title="Download files someone shared with tailcat">
          Receive via tailcat
        </button>
        {visible.length > 0 && (
          <>
            <button className="btn" onClick={() => openDirPicker(visible)}>
              {filtered ? 'Save shown to' : 'Save all to'}&hellip;
            </button>
            <button className="btn primary" onClick={() => saveFiles(visible, dir)}>
              {filtered ? `Save ${visible.length} shown` : 'Save all'}
            </button>
          </>
        )}
      </PageHead>

      <div className="panel dest">
        <Icon name="folder" />
        <label className="field">
          <span>Save to</span>
          <input
            className="input sm mono grow"
            type="text"
            value={dir}
            onChange={(e) => setDir(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        {typedDir && typedDir !== defaultDir && (
          <button className="btn sm" onClick={() => updateConfig({ saveDir: typedDir }, (c) => 'Default save folder: ' + c.saveDir)}>
            Make default
          </button>
        )}
        <button className="btn sm" onClick={() => openDirPicker(null)}>
          Browse&hellip;
        </button>
        <label className="check auto">
          Auto-save
          <Switch
            label="Auto-save incoming files"
            checked={!!config?.autoSave}
            disabled={!config}
            onChange={(on) =>
              updateConfig({ autoSave: on }, (c) =>
                c.autoSave ? 'Auto-save on — incoming files go straight to ' + c.saveDir : 'Auto-save off',
              )
            }
          />
        </label>
      </div>

      {inbox.length > 0 && (
        <div className="toolbar">
          <SearchField
            ref={searchRef}
            id="inbox-search"
            placeholder="Filter files"
            value={filter}
            onChange={(v) => {
              setFilter(v);
              setSelIdx(-1);
            }}
          />
          <Segmented
            label="File type"
            options={TYPES}
            value={type}
            onChange={(t) => {
              setType(t);
              setSelIdx(-1);
            }}
          />
        </div>
      )}

      <TailcatReceives />

      {!inboxQuery.data ? (
        <QueryStatus query={inboxQuery} what="the inbox" />
      ) : inbox.length === 0 && saving.size === 0 ? (
        <EmptyInbox />
      ) : (
        <div className="list" ref={listRef}>
          {inbox.length > 0 && visible.length === 0 && (
            <div className="row">
              <span className="spacer muted">No files match</span>
              <button className="btn sm" onClick={clearFilter}>
                Clear filter
              </button>
            </div>
          )}
          {visible.map((f, i) => (
            <InboxRow key={(f.source ?? '') + ':' + f.name} file={f} selected={i === activeIdx} dir={dir} saving={saving.get(f.name)} />
          ))}
          {[...saving.entries()].map(([name, st]) =>
            st.done || inbox.some((f) => f.name === name) ? null : <SavingRow key={'sav-' + name} name={name} st={st} />,
          )}
        </div>
      )}
      {inbox.length > 0 && (
        <div className="keys">
          <span>
            <kbd>j</kbd> <kbd>k</kbd> select
          </span>
          <span>
            <kbd>s</kbd> save
          </span>
          <span>
            <kbd>d</kbd> delete
          </span>
          <span>
            <kbd>/</kbd> filter
          </span>
        </div>
      )}
    </>
  );
}

function InboxRow({
  file,
  selected,
  dir,
  saving,
}: {
  file: WaitingFile;
  selected: boolean;
  dir: string;
  saving?: SaveProgress;
}) {
  return (
    <div className={'row' + (selected ? ' selected' : '')}>
      <div className="ext">{extLabel(file.name)}</div>
      <div className="meta">
        <div className="name">{file.name}</div>
        <div className="sub">
          {fmtSize(file.size)} · <span title={new Date(file.arrived).toLocaleString()}>{fmtAge(file.arrived)}</span>
          {file.source === 'link' &&
            (file.request ? ` · for “${file.request}”` : ' · via drop link') + (file.sender ? ` from ${file.sender}` : '')}
          {file.source === 'local' && ' · sent from Owldrop'}
        </div>
      </div>
      {saving && !saving.done ? (
        <Progress verb="Saving" done={saving.written} total={saving.size} />
      ) : (
        <div className="actions">
          <button className="btn sm quiet danger" onClick={() => deleteFile(file)}>
            Delete
          </button>
          <button className="btn sm" onClick={() => openDirPicker([file])}>
            Save to…
          </button>
          <button className="btn sm primary" onClick={() => saveFiles([file], dir)}>
            Save
          </button>
        </div>
      )}
    </div>
  );
}

// A save still running after its file left the inbox list.
function SavingRow({ name, st }: { name: string; st: SaveProgress }) {
  return (
    <div className="row">
      <div className="ext">{extLabel(name)}</div>
      <div className="meta">
        <div className="name">{name}</div>
      </div>
      <Progress verb="Saving" done={st.written} total={st.size} />
    </div>
  );
}
