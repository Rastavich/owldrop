import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { browse, CONFIG, mkdir as mkdirApi, patchConfig } from '../api';
import { saveFiles } from '../transfers';
import { closeDirPicker, pickerStore, toast, useStore } from '../store';
import { errText } from '../utils';
import Modal from './Modal';

export default function FolderPicker() {
  const open = useStore(pickerStore, (s) => s.open);
  return open ? <Picker /> : null; // mounted per use, so every open starts fresh
}

function Picker() {
  const { files } = useStore(pickerStore, (s) => s);
  const qc = useQueryClient();
  const [path, setPath] = useState(() => qc.getQueryData<{ saveDir: string }>(['config'])?.saveDir || CONFIG.saveDir);
  const [typed, setTyped] = useState(path);
  const [newName, setNewName] = useState<string | null>(null); // null = field hidden
  const [err, setErr] = useState('');

  const { data: listing, error, isPending } = useQuery({
    queryKey: ['browse', path],
    queryFn: () => browse(path),
    retry: false,
  });

  // The server cleans the path up (~, trailing slashes): show what it uses.
  useEffect(() => {
    if (listing) setTyped(listing.path);
  }, [listing]);

  const go = (p: string) => {
    setErr('');
    setTyped(p);
    setPath(p);
  };

  const useDir = async () => {
    let dir: string;
    try {
      dir = (await browse(typed.trim() || path)).path;
    } catch (e) {
      setErr(errText(e));
      return;
    }
    if (files) {
      closeDirPicker();
      saveFiles(files, dir);
      return;
    }
    try {
      const res = await patchConfig({ saveDir: dir });
      qc.setQueryData(['config'], res);
      closeDirPicker();
      toast('Default save folder: ' + res.saveDir);
    } catch (e) {
      setErr(errText(e));
    }
  };

  const createDir = async () => {
    const name = newName?.trim();
    if (!name) return;
    try {
      await mkdirApi(path, name);
      setNewName(null);
      setErr('');
      qc.invalidateQueries({ queryKey: ['browse', path] });
    } catch (e) {
      setErr(errText(e));
    }
  };

  const rows: { name: string; path: string }[] = [];
  if (listing) {
    const sep = listing.path.includes('\\') ? '\\' : '/';
    const base = listing.path.endsWith(sep) ? listing.path : listing.path + sep;
    if (listing.parent) rows.push({ name: '..', path: listing.parent });
    for (const d of listing.dirs) rows.push({ name: d, path: base + d });
  }
  const problem = err || (error ? errText(error) : '');
  const title = !files ? 'Default save folder' : files.length === 1 ? 'Save ' + files[0].name + ' to…' : `Save ${files.length} files to…`;

  return (
    <Modal
      title={title}
      onClose={closeDirPicker}
      foot={
        <>
          {newName !== null ? (
            <>
              <input
                id="dir-new-name"
                type="text"
                aria-label="New folder name"
                placeholder="folder name…"
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') createDir();
                  else if (e.key === 'Escape') {
                    e.preventDefault(); // only leave the field, not the dialog
                    setNewName(null);
                  }
                }}
              />
              <button className="btn ghost" disabled={!newName.trim()} onClick={createDir}>
                Create
              </button>
            </>
          ) : (
            <button className="btn ghost" disabled={!listing} onClick={() => setNewName('')}>
              New folder…
            </button>
          )}
          <span className="spacer" />
          <button className="btn ghost" onClick={closeDirPicker}>
            Cancel
          </button>
          <button className="btn" onClick={useDir}>
            {files ? 'Save here' : 'Use this folder'}
          </button>
        </>
      }
    >
      <input
        id="dir-path"
        type="text"
        aria-label="Folder path"
        data-autofocus
        spellCheck={false}
        autoComplete="off"
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          setErr('');
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && typed.trim()) go(typed.trim());
        }}
      />
      {problem && (
        <p className="tc-err" role="alert">
          {problem}
        </p>
      )}
      <div className="dir-list">
        {rows.map((r) => (
          <button key={r.name} className="dir-row" onClick={() => go(r.path)} aria-label={r.name === '..' ? 'Parent folder' : r.name}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path
                d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </svg>
            <span>{r.name}</span>
          </button>
        ))}
        {isPending && <p className="dir-note loading">Loading…</p>}
        {listing && listing.dirs.length === 0 && <p className="dir-note">No folders in here.</p>}
      </div>
    </Modal>
  );
}
