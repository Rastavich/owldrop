import type { ReactNode } from 'react';
import { IS_SHELL, openExternal } from '../api';
import { toast } from '../store';
import { errText } from '../utils';

// A link that leaves the app. The desktop webview can't open one itself, so
// there the server hands it to the system browser (allowlisted hosts only);
// everywhere else it is a plain link that opens on the device in use.
export default function ExternalLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className={className}
      target="_blank"
      rel="noopener"
      onClick={(e) => {
        if (!IS_SHELL) return;
        e.preventDefault();
        openExternal(href).catch((err) => toast('Could not open the link: ' + errText(err), undefined, 'err'));
      }}
    >
      {children}
    </a>
  );
}
