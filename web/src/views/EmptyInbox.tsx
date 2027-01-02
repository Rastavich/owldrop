import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { createDropLink, getPhoneAccess } from '../api';
import { copyText } from '../utils';
import { toast } from '../store';

export default function EmptyInbox() {
  const qc = useQueryClient();
  const { data: phone } = useQuery({ queryKey: ['phone'], queryFn: getPhoneAccess });
  const [busy, setBusy] = useState(false);

  const dropTest = async () => {
    setBusy(true);
    try {
      const res = await createDropLink({ name: 'Try Owldrop', ttlMinutes: 60, maxUses: 1, ratePerMin: 0 });
      const token = res.link.token;
      const fd = new FormData();
      fd.append(
        'file',
        new Blob(['Hello from Owldrop.\nThis file landed in your inbox.\n'], { type: 'text/plain' }),
        'owldrop-hello.txt',
      );
      const up = await fetch('/drop/' + token + '/upload', { method: 'POST', body: fd });
      if (!up.ok) {
        const err = await up.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || 'upload failed');
      }
      toast('Test file is in your inbox — Save or Delete it');
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['droplinks'] });
    } catch (e) {
      toast("Couldn't drop a test file: " + (e instanceof Error ? e.message : e), undefined, 'err');
    }
    setBusy(false);
  };

  const mintLink = async () => {
    setBusy(true);
    try {
      const res = await createDropLink({ name: '', ttlMinutes: 60, maxUses: 0, ratePerMin: 4 });
      if (await copyText(res.shareUrl, true)) {
        toast(res.publicUrl ? 'Public drop link copied' : 'Drop link copied — it only works on your own network until public access is on');
      } else {
        toast('Drop link created — copy it from the Drop links tab');
      }
      qc.invalidateQueries({ queryKey: ['droplinks'] });
    } catch (e) {
      toast("Couldn't create link: " + (e instanceof Error ? e.message : e), undefined, 'err');
    }
    setBusy(false);
  };

  const phoneUrl = phone?.url || '';

  return (
    <div className="panel empty">
      <h2>Your inbox is empty</h2>
      <p className="note">Files sent to this machine with Taildrop or a drop link wait here until you save them.</p>
      <div className="empty-actions">
        <button className="btn primary" disabled={busy} onClick={dropTest}>
          Try it with a test file
        </button>
        <button className="btn" disabled={busy} onClick={mintLink}>
          Copy a drop link
        </button>
        <Link to="/sync" className="btn">
          Post something on Sync
        </Link>
      </div>
      {phoneUrl ? (
        <div className="phone">
          {/* Same-origin PNG: CSP is img-src 'self' data: — blob: URLs render as a blank box. */}
          <img src={'/api/qr?u=' + encodeURIComponent(phoneUrl)} width={132} height={132} alt="QR code to open Owldrop on your phone" />
          <div>
            <h2>Open on your phone</h2>
            <p className="note">On the same tailnet, scan the code or visit:</p>
            <code>{phoneUrl}</code>
            <div>
              <button className="btn sm" onClick={() => copyText(phoneUrl)}>
                Copy URL
              </button>
            </div>
          </div>
        </div>
      ) : (
        <p className="note" style={{ marginTop: 20 }}>
          To send from a phone browser, turn on <strong>LAN mode</strong> in{' '}
          <Link to="/settings">Settings</Link>. Public HTTPS on your <code>*.ts.net</code> name is drop links only — the
          QR uses your tailnet IP instead.
        </p>
      )}
    </div>
  );
}
