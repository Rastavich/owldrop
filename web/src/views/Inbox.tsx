import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CONFIG, getConfig, getInbox, patchConfig } from '../api';
import { deleteFile, saveFiles } from '../transfers';
import { openDirPicker, openTailcatReceive, toast, transfersStore, useStore } from '../store';
import { chipClass, chipLabel, errText, fileType, fmtAge, fmtSize, pct } from '../utils';
import type { AppConfig, SaveProgress, WaitingFile } from '../types';
import EmptyInbox from './EmptyInbox';
import QueryStatus from '../components/QueryStatus';
import { TailcatReceives } from '../components/TailcatReceive';

type InboxType = 'all' | 'img' | 'vid' | 'doc' | 'other';

const TYPE_LABELS: Record<InboxType, string> = {
  all: 'All',
  img: 'Images',
  vid: 'Videos',
  doc: 'Docs',
  other: 'Other',
};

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

  return (
    <section className="pane">
      <div className="toolbar">
        <div className="dir-field">
          <label htmlFor="save-dir">Save to</label>
          <input id="save-dir" type="text" value={dir} onChange={(e) => setDir(e.target.value)} spellCheck={false} autoComplete="off" />
          {typedDir && typedDir !== defaultDir && (
            <button className="linkbtn" onClick={() => updateConfig({ saveDir: typedDir }, (c) => 'Default save folder: ' + c.saveDir)}>
              Make default
            </button>
          )}
        </div>
        <button className="btn ghost" onClick={() => openDirPicker(null)}>
          Browse…
        </button>
        <button className="btn ghost" onClick={() => openTailcatReceive()} title="Download files someone shared with tailcat">
          Receive via tailcat…
        </button>
      </div>
      <div className="toolbar">
        <label className="check">
          <input
            type="checkbox"
            checked={!!config?.autoSave}
            disabled={!config}
            onChange={(e) =>
              updateConfig({ autoSave: e.target.checked }, (c) =>
                c.autoSave ? 'Auto-save on — incoming files go straight to ' + c.saveDir : 'Auto-save off',
              )
            }
          />
          Auto-save incoming files
        </label>
        {visible.length > 0 && (
          <>
            <span className="spacer" />
            <button className="btn ghost" onClick={() => openDirPicker(visible)}>
              {filtered ? 'Save shown to…' : 'Save all to…'}
            </button>
            <button className="btn" onClick={() => saveFiles(visible, dir)}>
              {filtered ? `Save ${visible.length} shown` : 'Save all'}
            </button>
          </>
        )}
      </div>

      {inbox.length > 0 && (
        <>
          <div className="toolbar searchbar">
            <input
              ref={searchRef}
              id="inbox-search"
              className="search"
              type="search"
              aria-label="Filter files"
              placeholder="Filter files…"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setSelIdx(-1);
              }}
              spellCheck={false}
              autoComplete="off"
            />
            {filtered && (
              <span className="stats">
                {visible.length} of {inbox.length}
              </span>
            )}
          </div>
          <div className="chips" role="group" aria-label="File type">
            {(Object.keys(TYPE_LABELS) as InboxType[]).map((t) => (
              <button
                key={t}
                className={'chip-btn' + (type === t ? ' active' : '')}
                aria-pressed={type === t}
                onClick={() => {
                  setType(t);
                  setSelIdx(-1);
                }}
              >
                {TYPE_LABELS[t]}
              </button>
            ))}
            <span className="hint keys">
              <kbd>j</kbd> <kbd>k</kbd> select · <kbd>s</kbd> save · <kbd>d</kbd> delete · <kbd>/</kbd> filter
            </span>
          </div>
        </>
      )}

      <TailcatReceives />

      {!inboxQuery.data ? (
        <QueryStatus query={inboxQuery} what="the inbox" />
      ) : inbox.length === 0 && saving.size === 0 ? (
        <EmptyInbox />
      ) : (
        <div className="list" ref={listRef}>
          {inbox.length > 0 && visible.length === 0 && (
            <div className="empty small">
              <p className="t">No files match</p>
              <button className="btn ghost mini" onClick={clearFilter}>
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
    </section>
  );
}

function SaveBar({ st }: { st: SaveProgress }) {
  return (
    <div className="bar">
      <div className="track">
        <div className="fill" style={{ width: pct(st.written, st.size) + '%' }} />
      </div>
      <div className="lbl">
        {st.size > 0
          ? `saving… ${fmtSize(st.written)} / ${fmtSize(st.size)} (${pct(st.written, st.size)}%)`
          : `saving… ${fmtSize(st.written)}`}
      </div>
    </div>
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
      <div className={'chip ' + chipClass(file.name)}>{chipLabel(file.name)}</div>
      <div className="meta">
        <div className="name">{file.name}</div>
        <div className="sub">
          {fmtSize(file.size)} · <span title={new Date(file.arrived).toLocaleString()}>{fmtAge(file.arrived)}</span>
          {file.source === 'link' ? (file.sender ? ` · via drop link from ${file.sender}` : ' · via drop link') : ''}
        </div>
      </div>
      {saving && !saving.done ? (
        <SaveBar st={saving} />
      ) : (
        <div className="actions">
          <button className="btn mini danger" onClick={() => deleteFile(file)}>
            Delete
          </button>
          <button className="btn mini" onClick={() => openDirPicker([file])}>
            Save to…
          </button>
          <button className="btn mini primary" onClick={() => saveFiles([file], dir)}>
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
      <div className={'chip ' + chipClass(name)}>{chipLabel(name)}</div>
      <div className="meta">
        <div className="name">{name}</div>
      </div>
      <SaveBar st={st} />
    </div>
  );
}
