import { dismissToast, toastsStore, useStore } from '../store';

export default function Toasts() {
  const toasts = useStore(toastsStore, (s) => s);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={'toast ' + t.kind + (t.out ? ' out' : '')}>
          <span className="toast-msg">{t.msg}</span>
          {t.actions?.map((a) => (
            <button
              key={a.label}
              className="toast-act"
              onClick={() => {
                a.fn();
                dismissToast(t.id);
              }}
            >
              {a.label}
            </button>
          ))}
          <button className="btn x" onClick={() => dismissToast(t.id)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
