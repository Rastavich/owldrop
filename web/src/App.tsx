import { Link, Outlet, useLocation } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { dismissTailcatIncoming, getDropLinks, getInbox, getOutbox, getTailcat } from './api';
import { connectEvents } from './events';
import DaemonStatus from './components/DaemonStatus';
import ConnectBanner from './components/ConnectBanner';
import UpdateBanner from './components/UpdateBanner';
import UpdatePopup from './components/UpdatePopup';
import ConfirmModal from './components/ConfirmModal';
import FolderPicker from './components/FolderPicker';
import Icon, { type IconName } from './components/Icon';
import ThemeToggle from './components/ThemeToggle';
import Toasts from './components/Toasts';
import { TailcatReceiveModal } from './components/TailcatReceive';
import { openTailcatReceive } from './store';

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: '/', label: 'Inbox', icon: 'inbox' },
  { to: '/send', label: 'Send', icon: 'send' },
  { to: '/history', label: 'History', icon: 'history' },
  { to: '/drops', label: 'Drop links', icon: 'link' },
  { to: '/sync', label: 'Sync', icon: 'sync' },
  { to: '/mullvad', label: 'Mullvad', icon: 'shield' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
];

export default function App() {
  const { data: inbox = [] } = useQuery({ queryKey: ['inbox'], queryFn: getInbox });
  const { data: links = [] } = useQuery({ queryKey: ['droplinks'], queryFn: getDropLinks });
  const { data: outbox = [] } = useQuery({ queryKey: ['outbox'], queryFn: getOutbox });
  const activeLinks = links.filter((l) => !l.expired && !l.revoked && (l.maxUses === 0 || l.uses < l.maxUses)).length;

  useEffect(() => connectEvents(), []);
  // An owldrop:// link that launched the app before this page was open.
  useEffect(() => {
    getTailcat()
      .then((tc) => {
        if (tc.incoming) {
          openTailcatReceive(tc.incoming, true);
          dismissTailcatIncoming().catch(() => {});
        }
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    document.title = inbox.length ? `(${inbox.length}) Owldrop` : 'Owldrop';
  }, [inbox.length]);
  // A file dropped outside a drop zone would make the browser navigate to it.
  useEffect(() => {
    const block = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);
  // On phones the nav is a scrolling tab bar: keep the current tab in view.
  const nav = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    nav.current?.querySelector('.nav-link.active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [pathname, inbox.length, outbox.length, activeLinks]); // badges change the tab widths

  return (
    <div className="app">
      <div className="side">
        <div className="brand">
          <OwlMark />
          Owldrop
        </div>
        <nav className="nav" ref={nav} aria-label="Main">
          {NAV.map(({ to, label, icon }) => (
            <Link
              key={to}
              to={to}
              className={'nav-link' + (to === '/settings' ? ' end' : '')}
              activeProps={{ className: 'active' }}
              // The desktop shell opens /?shell=1; that is still the inbox.
              activeOptions={{ exact: to === '/', includeSearch: false }}
            >
              <Icon name={icon} />
              {label}
              {to === '/' && inbox.length > 0 && <span className="count new">{inbox.length}</span>}
              {to === '/send' && outbox.length > 0 && <span className="count">{outbox.length}</span>}
              {to === '/drops' && activeLinks > 0 && <span className="count">{activeLinks}</span>}
            </Link>
          ))}
        </nav>
        <div className="side-foot">
          <DaemonStatus />
          <ThemeToggle />
        </div>
      </div>

      <div className="content">
        <ConnectBanner />
        <UpdateBanner />
        <main>
          <Outlet />
        </main>
      </div>

      <Toasts />
      <UpdatePopup />
      <ConfirmModal />
      <FolderPicker />
      <TailcatReceiveModal />
    </div>
  );
}

// Same artwork as site/public/favicon.svg and tools/genicon.
function OwlMark() {
  return (
    <svg className="logo" viewBox="0 0 512 512" aria-hidden="true">
      <rect width="512" height="512" rx="112" fill="#1d4a3a" />
      <g transform="translate(0,18)">
        <path d="M148 116 L214 178 L128 190 Z" fill="#f3f2ea" />
        <path d="M364 116 L298 178 L384 190 Z" fill="#f3f2ea" />
        <circle cx="192" cy="240" r="88" fill="#f3f2ea" />
        <circle cx="320" cy="240" r="88" fill="#f3f2ea" />
        <circle cx="192" cy="240" r="36" fill="#10241c" />
        <circle cx="320" cy="240" r="36" fill="#10241c" />
        <circle cx="205" cy="227" r="12" fill="#fff" />
        <circle cx="333" cy="227" r="12" fill="#fff" />
        <path d="M234 302 L278 302 L256 346 Z" fill="#f2b33d" />
      </g>
    </svg>
  );
}
