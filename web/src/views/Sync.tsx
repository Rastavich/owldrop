// Sync: a shared clipboard/scratchpad. Pasted text and uploaded files are
// visible on every device that can open the app (tailnet/LAN) — changes
// arrive live over SSE while the page is open.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import {
  addSyncText,
  clearSync,
  CONFIG,
  deleteSyncItem,
  getSync,
  IS_SHELL,
  uploadSyncFile,
} from '../api';
import Icon from '../components/Icon';
import PageHead from '../components/PageHead';
import QueryStatus from '../components/QueryStatus';
import { confirmDialog, toast } from '../store';
import { copyText, errText, extLabel, fmtAge, fmtSize } from '../utils';
import type { SyncItem } from '../types';

// http(s) links in posted text become clickable in a browser. The desktop
// webview can't open arbitrary links, so there they stay text (use Copy).
function linkify(text: string): ReactNode {
  if (IS_SHELL) return text;
  return text.split(/(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]}])/).map((part, i) =>
    i % 2 ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  );
}

export default function Sync() {
  const queryClient = useQueryClient();
  const syncQuery = useQuery({ queryKey: ['sync'], queryFn: getSync, refetchInterval: 15000 });
  const items = syncQuery.data ?? [];
  const [text, setText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['sync'] });
  const onError = (e: Error) => toast(e.message, undefined, 'err');

  const postText = useMutation({
    mutationFn: addSyncText,
    onSuccess: () => {
      setText('');
      invalidate();
    },
    onError,
  });
  const uploadFile = useMutation({ mutationFn: uploadSyncFile, onSuccess: invalidate, onError });
  const remove = useMutation({ mutationFn: deleteSyncItem, onSuccess: invalidate, onError });
  const clearAll = useMutation({ mutationFn: clearSync, onSuccess: invalidate, onError });

  const post = () => {
    if (text.trim() && !postText.isPending) postText.mutate(text);
  };

  const download = async (it: SyncItem) => {
    try {
      const res = await fetch('/api/sync/file/' + it.id, {
        headers: { 'X-Owldrop-Token': CONFIG.token },
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = it.name ?? 'file';
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) {
      toast(`Couldn't download ${it.name ?? 'file'}: ${errText(e)}`, undefined, 'err');
    }
  };

  return (
    <>
      <PageHead title="Sync" sub="A shared board: what you post shows up on every device that can open this app.">
        {items.length > 0 && (
          <button
            className="btn quiet danger"
            disabled={clearAll.isPending}
            onClick={() =>
              confirmDialog(
                'Clear the board?',
                `This removes ${items.length === 1 ? 'the item' : `all ${items.length} items`} for every device.`,
                'Clear all',
                () => clearAll.mutate(),
              )
            }
          >
            Clear all
          </button>
        )}
      </PageHead>

      <div className="panel stack compose">
        <textarea
          className="input"
          aria-label="Text to post"
          placeholder="Paste text, a link, or a code snippet"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              post();
            }
          }}
          rows={3}
        />
        <div className="inline">
          <button className="btn primary" disabled={!text.trim() || postText.isPending} onClick={post}>
            Post
          </button>
          <button className="btn" disabled={uploadFile.isPending} onClick={() => fileRef.current?.click()}>
            {uploadFile.isPending ? 'Uploading…' : 'Upload file…'}
          </button>
          <span className="keys inline-keys">
            <span>
              <kbd>Ctrl</kbd> <kbd>Enter</kbd> to post
            </span>
          </span>
          <input
            ref={fileRef}
            type="file"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) uploadFile.mutate(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {!syncQuery.data ? (
        <QueryStatus query={syncQuery} what="the board" />
      ) : items.length === 0 ? (
        <div className="panel empty">
          <h2>Nothing on the board yet</h2>
          <p className="note">Post a link from your laptop and pick it up on your phone, or the other way around.</p>
        </div>
      ) : (
        <div className="list">
          {items.map((it) => (
            <div key={it.id} className="row">
              {it.kind === 'file' && <div className="ext">{extLabel(it.name ?? '')}</div>}
              <div className="meta">
                {it.kind === 'text' ? <pre className="pre">{linkify(it.text ?? '')}</pre> : <div className="name">{it.name}</div>}
                <div className="sub">
                  {it.kind === 'file' && fmtSize(it.size ?? 0) + ' · '}
                  <span title={new Date(it.createdAt).toLocaleString()}>{fmtAge(it.createdAt)}</span>
                </div>
              </div>
              <div className="actions">
                {it.kind === 'text' ? (
                  <button className="btn sm" onClick={() => copyText(it.text ?? '')}>
                    Copy
                  </button>
                ) : (
                  <button className="btn sm" onClick={() => download(it)}>
                    Download
                  </button>
                )}
                <button className="btn sm quiet square danger" onClick={() => remove.mutate(it.id)} aria-label="Remove from the board" title="Remove">
                  <Icon name="close" size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
