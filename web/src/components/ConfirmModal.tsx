import { closeConfirm, confirmDialog, confirmStore, toast, useStore } from '../store';
import { openPath } from '../api';
import { errText, riskyPath } from '../utils';
import Modal from './Modal';

export default function ConfirmModal() {
  const c = useStore(confirmStore, (s) => s);
  if (!c.open) return null;
  return (
    <Modal
      title={c.title}
      className="compact"
      onClose={closeConfirm}
      foot={
        <>
          <span className="spacer" />
          <button className="btn ghost" data-autofocus onClick={closeConfirm}>
            Cancel
          </button>
          <button
            className="btn destructive"
            onClick={() => {
              const fn = c.onYes;
              closeConfirm();
              fn?.();
            }}
          >
            {c.yesLabel}
          </button>
        </>
      }
    >
      <p className="confirm-text">{c.text}</p>
    </Modal>
  );
}

// Open a path, asking first when the extension can execute code. Every Open
// button goes through here so the README's "risky file" safety promise holds.
export function openPathWithWarning(path: string) {
  const doOpen = () => {
    openPath(path).catch((e) => toast("Couldn't open " + path + ': ' + errText(e), undefined, 'err'));
  };
  if (riskyPath(path)) {
    confirmDialog(
      'Open risky file?',
      path + '\n\nThis file type can run code on your machine. Only open it if you trust where it came from.',
      'Open anyway',
      doOpen,
    );
  } else {
    doOpen();
  }
}
