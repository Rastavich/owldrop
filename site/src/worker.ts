// Owldrop site worker: serves the static marketing site, ingests anonymous
// app telemetry into D1 (/api/t), counts downloads via redirects (/dl), and
// renders a token-protected stats dashboard (/stats).

export interface Env {
  DB: D1Database;
  STATS_TOKEN: string; // secret: ?token= for /stats
  ASSETS: Fetcher;
}

// The only telemetry event names the app may report.
const EVENT_NAMES = new Set([
  'heartbeat',
  'file_received',
  'file_saved',
  'file_deleted',
  'file_sent',
  'send_failed',
  'drop_link_created',
  'drop_link_used',
  'drop_link_failed',
  'sync_item_added',
  'tailcat_received',
]);

const SUCCESS_EVENTS = "('file_received','file_sent','sync_item_added','drop_link_used')";

// /dl?platform=... → real artifact URL (raw.githubusercontent). Logged as a
// download event; 'nix' redirects to the install repo (the nix command on
// the site can't be counted any other way).
const DOWNLOADS: Record<string, string> = {
  windows:
    'https://raw.githubusercontent.com/Rastavich/owldrop-install/main/updates/owldrop-windows-amd64.exe',
  mac: 'https://raw.githubusercontent.com/Rastavich/owldrop-install/main/updates/owldrop-darwin-universal.zip',
  linux_deb:
    'https://raw.githubusercontent.com/Rastavich/owldrop-install/main/updates/owldrop-linux-amd64.deb',
  linux_rpm:
    'https://raw.githubusercontent.com/Rastavich/owldrop-install/main/updates/owldrop-linux-x86_64.rpm',
  linux_deb_2404:
    'https://raw.githubusercontent.com/Rastavich/owldrop-install/main/updates/owldrop-linux-amd64-webkit41.deb',
  linux_rpm_2404:
    'https://raw.githubusercontent.com/Rastavich/owldrop-install/main/updates/owldrop-linux-x86_64-webkit41.rpm',
  nix: 'https://github.com/Rastavich/owldrop-install',
};

const ID_RE = /^[0-9a-f]{32}$/;

// Rows sent by released apps: no site downloads, no local dev builds.
const APP_ROWS = "install_id != 'site' AND version != 'dev'";

const BOT_UA = /bot|crawl|spider|slurp|preview|headless|lighthouse/i;

// isPersonDownloading reports whether a /dl hit looks like someone following
// the link. Browsers mark a followed link with Sec-Fetch-Mode: navigate;
// crawlers that only fake a browser user agent usually don't. curl and wget
// count, since people install the packages that way.
function isPersonDownloading(request: Request): boolean {
  const ua = request.headers.get('user-agent') ?? '';
  if (BOT_UA.test(ua)) return false;
  return /^(curl|wget)\//i.test(ua) || request.headers.get('sec-fetch-mode') === 'navigate';
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/t' && request.method === 'POST') {
        return ingest(request, env);
      }
      if (url.pathname === '/dl' && request.method === 'GET') {
        return download(request, url, env);
      }
      if (url.pathname === '/stats' || url.pathname === '/stats/') {
        return stats(url, env);
      }
    } catch (e) {
      // Surface the real exception in Workers Logs (wrangler tail) instead
      // of swallowing it — 1101s here are invisible otherwise.
      console.error('owldrop worker exception:', e instanceof Error ? e.message + ' @ ' + e.stack : String(e));
      return json({ error: 'internal' }, 500);
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

// esc HTML-escapes a value interpolated into the stats page. Telemetry
// fields (version, platform) are attacker-controlled, so every string cell
// must be escaped (stored-XSS hardening).
function esc(s: unknown): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// dayStart returns the start of the current UTC day in unix seconds, for
// per-day rate caps.
function dayStart(): number {
  return Math.floor(Date.now() / 86400000) * 86400;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// --- ingest ---------------------------------------------------------------

interface IngestBody {
  install_id?: string;
  version?: string;
  platform?: string;
  events?: { name?: string; ts?: number }[];
}

async function ingest(request: Request, env: Env): Promise<Response> {
  // Cap the body before parsing so a huge JSON can't burn memory/CPU.
  const len = Number(request.headers.get('content-length') ?? 0);
  if (len > 64 * 1024) return json({ error: 'body too large' }, 413);
  let body: IngestBody;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'bad json' }, 400);
  }
  const installID = body.install_id ?? '';
  if (!ID_RE.test(installID)) return json({ error: 'bad install_id' }, 400);
  const version = String(body.version ?? '').slice(0, 32);
  // Dev builds up to 0.12.0 still report; accept and discard.
  if (version === 'dev') return new Response(null, { status: 204 });
  // Per-install daily write cap: one spamming client can't exhaust the D1
  // free-tier quota or inflate the stats.
  const today = dayStart();
  const seen = await env.DB
    .prepare('SELECT COUNT(*) AS n FROM events WHERE install_id = ? AND ts >= ?')
    .bind(installID, today)
    .first<Count>();
  if ((seen?.n ?? 0) > 1000) return json({ error: 'rate limited' }, 429);
  const platform = String(body.platform ?? '').slice(0, 16);
  const events = (body.events ?? []).slice(0, 100);
  if (events.length === 0) return json({ error: 'no events' }, 400);

  const now = Math.floor(Date.now() / 1000);
  const rows = events
    .filter((e) => EVENT_NAMES.has(e.name ?? ''))
    .map((e) => {
      const ts = Number(e.ts);
      return [Number.isFinite(ts) && ts > 0 ? Math.min(ts, now) : now, installID, e.name, platform, version] as const;
    });
  if (rows.length === 0) return json({ error: 'no valid events' }, 400);

  const stmt = env.DB.prepare('INSERT INTO events (ts, install_id, name, platform, version) VALUES (?, ?, ?, ?, ?)');
  await env.DB.batch(rows.map((r) => stmt.bind(...r)));
  return new Response(null, { status: 204 });
}

// --- download counting ----------------------------------------------------

async function download(request: Request, url: URL, env: Env): Promise<Response> {
  const platform = (url.searchParams.get('platform') ?? '').toLowerCase();
  // Object.hasOwn: DOWNLOADS[platform] would otherwise walk the prototype
  // chain (platform=constructor → truthy → 500).
  if (!Object.hasOwn(DOWNLOADS, platform)) return new Response('unknown platform', { status: 404 });
  const target = DOWNLOADS[platform];
  if (!isPersonDownloading(request)) return Response.redirect(target, 302);
  // Count downloads only while under a generous daily cap so a bot can't
  // burn the D1 write quota; the redirect still works either way.
  const today = dayStart();
  const seen = await env.DB
    .prepare("SELECT COUNT(*) AS n FROM events WHERE install_id = 'site' AND ts >= ?")
    .bind(today)
    .first<Count>();
  if ((seen?.n ?? 0) <= 5000) {
    const now = Math.floor(Date.now() / 1000);
    await env.DB
      .prepare('INSERT INTO events (ts, install_id, name, platform, version) VALUES (?, ?, ?, ?, ?)')
      .bind(now, 'site', 'download', platform, '')
      .run();
  }
  return Response.redirect(target, 302);
}

// --- stats dashboard ------------------------------------------------------

interface Count {
  n: number;
}

// One merged day-by-day row: all views keyed by date are folded into this.
interface DayRow {
  d: string;
  dau: number; // distinct installs with any event
  received: number;
  sent: number;
  sync: number; // sync items added
  drop_used: number; // drop-link uploads used
  drop_created: number;
  downloads: number;
  new_installs: number; // first-ever event seen that day
}

async function stats(url: URL, env: Env): Promise<Response> {
  if (url.searchParams.get('token') !== env.STATS_TOKEN) {
    return json({ error: 'forbidden' }, 401);
  }
  // ?days= controls the window (clamped to 7–365, default 30): whole UTC
  // days, ending with today.
  const raw = parseInt(url.searchParams.get('days') ?? '', 10);
  const days = Number.isFinite(raw) ? Math.min(365, Math.max(7, raw)) : 30;
  const today = dayStart();
  const since = today - (days - 1) * 86400;

  const [daily, downloads, newInstalls, installs, active, versions, repeat, downloadDaily] = await Promise.all([
    // Any event counts towards DAU, not just heartbeats: apps up to 0.12.0
    // send a heartbeat only at launch and then stay in the tray for weeks.
    env.DB.prepare(
      `SELECT date(ts, 'unixepoch') AS d,
              COUNT(DISTINCT install_id) AS dau,
              SUM(CASE WHEN name = 'file_received' THEN 1 ELSE 0 END) AS received,
              SUM(CASE WHEN name = 'file_sent' THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN name = 'sync_item_added' THEN 1 ELSE 0 END) AS sync,
              SUM(CASE WHEN name = 'drop_link_used' THEN 1 ELSE 0 END) AS drop_used,
              SUM(CASE WHEN name = 'drop_link_created' THEN 1 ELSE 0 END) AS drop_created
       FROM events WHERE ${APP_ROWS} AND ts >= ?
       GROUP BY d ORDER BY d`,
    ).bind(since).all<Omit<DayRow, 'downloads' | 'new_installs'>>(),
    env.DB.prepare(
      `SELECT platform, COUNT(*) AS n FROM events WHERE name = 'download'
       AND ts >= ? GROUP BY platform ORDER BY n DESC`,
    ).bind(since).all<Count & { platform: string }>(),
    // True "new installs per day": each install's first-ever event, bucketed
    // by day and restricted to the window.
    env.DB.prepare(
      `SELECT date(m, 'unixepoch') AS d, COUNT(*) AS n FROM (
         SELECT install_id, MIN(ts) AS m FROM events
         WHERE ${APP_ROWS} GROUP BY install_id
       ) t WHERE m >= ? GROUP BY d ORDER BY d`,
    ).bind(since).all<{ d: string; n: number }>(),
    // Every install ever, those first seen in the window, and how many of
    // the latter have completed a transfer.
    env.DB.prepare(
      `SELECT COUNT(*) AS total,
              SUM(m >= ?1) AS fresh,
              SUM(m >= ?1 AND ok) AS activated
       FROM (
         SELECT MIN(ts) AS m, MAX(name IN ${SUCCESS_EVENTS}) AS ok FROM events
         WHERE ${APP_ROWS} GROUP BY install_id
       )`,
    ).bind(since).first<{ total: number; fresh: number | null; activated: number | null }>(),
    env.DB.prepare(
      `SELECT COUNT(DISTINCT install_id) AS n FROM events WHERE ${APP_ROWS} AND ts >= ?`,
    ).bind(since).first<Count>(),
    // One row per install, on the version it reported last: SQLite takes a
    // bare column (version) from the row that supplied MAX(ts).
    env.DB.prepare(
      `SELECT version, COUNT(*) AS n, date(MAX(m), 'unixepoch') AS last FROM (
         SELECT version, MAX(ts) AS m FROM events
         WHERE ${APP_ROWS} AND version != '' GROUP BY install_id
       ) GROUP BY version ORDER BY n DESC, version DESC LIMIT 20`,
    ).all<Count & { version: string; last: string }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS active, SUM(used_days >= 2) AS repeated FROM (
         SELECT COUNT(DISTINCT date(ts, 'unixepoch')) AS used_days FROM events
         WHERE ${APP_ROWS} AND ts >= ? GROUP BY install_id
       )`,
    ).bind(today - 13 * 86400).first<{ active: number; repeated: number | null }>(),
    env.DB.prepare(
      `SELECT date(ts, 'unixepoch') AS d, COUNT(*) AS n FROM events
       WHERE name = 'download' AND ts >= ?
       GROUP BY d ORDER BY d`,
    ).bind(since).all<{ d: string; n: number }>(),
  ]);

  // Merge the date-keyed views into one row per day.
  const byDay = new Map<string, DayRow>();
  const day = (d: string): DayRow => {
    let r = byDay.get(d);
    if (!r) byDay.set(d, (r = { d, dau: 0, received: 0, sent: 0, sync: 0, drop_used: 0, drop_created: 0, downloads: 0, new_installs: 0 }));
    return r;
  };
  for (const x of daily.results ?? []) Object.assign(day(x.d), x);
  for (const x of downloadDaily.results ?? []) day(x.d).downloads = x.n;
  for (const x of newInstalls.results ?? []) day(x.d).new_installs = x.n;
  // List quiet days as zeros too, starting at the first day with data.
  const first = [...byDay.keys()].sort()[0];
  const daySeries: DayRow[] = [];
  for (let t = since; t <= today; t += 86400) {
    const d = new Date(t * 1000).toISOString().slice(0, 10);
    if (first && d >= first) daySeries.push(day(d));
  }

  return html(
    statsPage({
      daySeries,
      downloads: downloads.results ?? [],
      installs: installs?.total ?? 0,
      active: active?.n ?? 0,
      versions: versions.results ?? [],
      funnel: {
        new_installs: installs?.fresh ?? 0,
        activated: installs?.activated ?? 0,
        active_14d: repeat?.active ?? 0,
        repeat_14d: repeat?.repeated ?? 0,
      },
      days,
      token: env.STATS_TOKEN,
    }),
  );
}

// --- rendering ------------------------------------------------------------

function table(title: string, headers: string[], rows: (string | number)[][]): string {
  const head = headers.map((h) => `<th>${esc(h)}</th>`).join('');
  const body = rows
    .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`)
    .join('');
  return `<h2>${esc(title)}</h2><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function statsPage(d: {
  daySeries: DayRow[];
  downloads: { platform: string; n: number }[];
  installs: number; // ever
  active: number; // in the window
  versions: { version: string; n: number; last: string }[];
  funnel: { new_installs: number; activated: number; active_14d: number; repeat_14d: number };
  days: number;
  token: string;
}): string {
  const dayRows = d.daySeries.map((r) => [r.d, r.dau, r.received, r.sent, r.sync, r.drop_used, r.drop_created, r.downloads, r.new_installs]);
  const dlRows = d.downloads.map((r) => [r.platform, r.n]);
  const verRows = d.versions.map((r) => [r.version, r.n, r.last]);
  const range = `<p class="muted">Range: ${[7, 14, 30, 60, 90]
    .map((n) => `<a class="${n === d.days ? 'sel' : ''}" href="/stats?days=${n}&amp;token=${esc(d.token)}">${n}d</a>`)
    .join(' · ')}</p>`;
  const f = d.funnel;
  const sum = (pick: (r: DayRow) => number) => d.daySeries.reduce((n, r) => n + pick(r), 0);
  const pct = (num: number, den: number) => (den > 0 ? Math.round((num * 100) / den) + '%' : '—');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Owldrop stats</title>
<style>
  @font-face { font-family: "Schibsted Grotesk"; font-weight: 400 900; src: url("/fonts/schibsted-grotesk-latin.woff2") format("woff2"); }
  body { margin: 0 auto; max-width: 1080px; background: #fff; color: #16211b; font: 15px/1.6 "Schibsted Grotesk", system-ui, sans-serif; padding: 32px; }
  h1 { font-size: 26px; letter-spacing: -.02em; }
  h2 { font-size: 17px; margin: 36px 0 8px; }
  table { border-collapse: collapse; min-width: 360px; }
  th, td { text-align: left; padding: 7px 18px 7px 0; border-bottom: 1px solid #d5dcd7; }
  th { color: #56635b; font-weight: 600; }
  .big { font-size: 28px; font-weight: 700; color: #1f6b4b; }
  .funnel { display: flex; flex-wrap: wrap; gap: 28px; margin: 16px 0 8px; }
  .funnel div { min-width: 140px; }
  .funnel .lbl { font-weight: 600; }
  .muted { color: #56635b; }
  .muted a { color: #1f6b4b; margin: 0 4px; }
  .muted a.sel { color: #16211b; font-weight: 700; text-decoration: none; }
</style></head><body>
<h1>Owldrop — usage stats</h1>
<p><span class="big">${esc(d.active)}</span> installs active in the last ${d.days} days · ${esc(d.installs)} ever seen (distinct anonymous install ids, dev builds excluded)</p>
${range}
<h2>Activation funnel (last ${d.days} days)</h2>
<p class="muted">File send is infrequent — judge activation (first successful transfer) and 14-day repeat, not daily opens.</p>
<div class="funnel">
  <div><div class="lbl">Downloads</div><div class="big">${esc(sum((r) => r.downloads))}</div></div>
  <div><div class="lbl">New installs</div><div class="big">${esc(f.new_installs)}</div><div class="muted">first seen in this range</div></div>
  <div><div class="lbl">Activated (any success)</div><div class="big">${esc(f.activated)}</div><div class="muted">${esc(pct(f.activated, f.new_installs))} of new installs · file / sync / drop-link</div></div>
  <div><div class="lbl">14-day repeat</div><div class="big">${esc(f.repeat_14d)}</div><div class="muted">${esc(pct(f.repeat_14d, f.active_14d))} of ${esc(f.active_14d)} installs active in the last 14 days, used on 2+ of them</div></div>
</div>
<p class="muted">Downloads recorded before bot filtering was added include crawlers.</p>
<h2>Jobs (last ${d.days} days)</h2>
<div class="funnel">
  <div><div class="lbl">Files transferred</div><div class="big">${esc(sum((r) => r.received + r.sent))}</div></div>
  <div><div class="lbl">Sync items</div><div class="big">${esc(sum((r) => r.sync))}</div></div>
  <div><div class="lbl">Drop-link uploads</div><div class="big">${esc(sum((r) => r.drop_used))}</div></div>
</div>
<p class="muted">Apps up to 0.12.0 also count files from drop links as received.</p>
${table(`Day by day (last ${d.days} days)`, ['date', 'DAU', 'received', 'sent', 'sync', 'drop uploads', 'drop links created', 'downloads', 'new installs'], dayRows)}
${table(`Downloads by platform (last ${d.days} days)`, ['platform', 'count'], dlRows)}
${table('Versions in the wild (latest per install)', ['version', 'installs', 'last seen (UTC)'], verRows)}
</body></html>`;
}

function html(body: string): Response {
  return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}
