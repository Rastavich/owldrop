import type { UseQueryResult } from '@tanstack/react-query';
import { errText } from '../utils';

// What a view shows while it has no data: a loading line, or the error with a
// retry. Without it, a failed request looks like an empty list.
export default function QueryStatus({ query, what }: { query: UseQueryResult<unknown>; what: string }) {
  if (query.isError) {
    return (
      <div className="list load-error" role="alert">
      <div className="row">
        <div className="meta">
          <div className="name">Couldn't load {what}</div>
          <div className="sub">{errText(query.error)}</div>
        </div>
        <div className="actions">
          <button className="btn sm" disabled={query.isFetching} onClick={() => query.refetch()}>
            Retry
          </button>
        </div>
      </div>
      </div>
    );
  }
  return <p className="muted loading">Loading…</p>;
}
