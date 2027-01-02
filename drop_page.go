package main

import (
	"html/template"
	"net/http"
	"time"
)

// handleDropPage serves the public upload page. The URL token is the auth.
func (s *server) handleDropPage(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "no-store")      // a request's progress changes
	h.Set("Referrer-Policy", "no-referrer") // the URL is the credential
	token := dropTokenFromPath(r.URL.Path)
	if ok, msg := s.drops.usable(token); !ok {
		dropGonePage.Execute(w, msg)
		return
	}
	l := s.drops.get(token)
	// Only what the visitor may know: how many files an item has, not which.
	type item struct {
		Label    string
		Received int
	}
	page := struct {
		Name, Message, Expires string
		Items                  []item
		Missing                int
	}{Name: l.Name, Message: l.Message, Expires: l.Expires.UTC().Format(time.RFC3339), Missing: l.missing()}
	for _, it := range l.Items {
		page.Items = append(page.Items, item{it.Label, len(it.Files)})
	}
	dropPage.Execute(w, page)
}

var dropGonePage = template.Must(template.New("gone").Parse(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Drop link</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<body style="font:16px/1.5 system-ui,sans-serif;background:#f5f7f5;color:#16211b;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box">
<p style="max-width:40ch;text-align:center">{{.}}</p></body></html>`))

// dropPage is the minimal public page at /drop/<token>: one drop area, or a
// checklist when the link is a file request.
var dropPage = template.Must(template.New("drop").Parse(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>{{if .Items}}Files requested{{else}}Send a file{{end}}</title>
<style>
:root{color-scheme:light;--text:#16211b;--muted:#56635b;--line:#d5dcd7;--brand:#1f6b4b;--red:#b3362a}
*{box-sizing:border-box}
body{margin:0;background:#f5f7f5;color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.card{width:100%;max-width:480px;background:#fff;border:1px solid var(--line);border-radius:12px;padding:28px}
.card.request{max-width:560px}
.mark{display:block;width:40px;height:40px;margin-bottom:18px}
h1{margin:0 0 4px;font-size:24px;line-height:1.25;letter-spacing:-.02em}
.meta{color:var(--muted);font-size:14px;margin:0 0 22px;overflow-wrap:anywhere}
.meta b{color:var(--text)}
.message{margin:0 0 22px;white-space:pre-wrap;overflow-wrap:anywhere}
.drop{display:block;width:100%;font:inherit;color:inherit;background:#f5f7f5;border:1.5px dashed #9fb0a5;border-radius:10px;padding:40px 18px;cursor:pointer;transition:border-color .12s,background .12s}
.drop:hover,.drop.over{border-color:var(--brand);background:#e9f2ed}
button:focus-visible{outline:2px solid var(--brand);outline-offset:3px}
button:disabled{opacity:.55;cursor:default}
.drop span{display:block;color:var(--muted);font-size:14px}
.drop .t{color:var(--text);font-size:16px;font-weight:600}
.items{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:10px;overflow:hidden}
.item{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;padding:14px 16px}
.item+.item{border-top:1px solid var(--line)}
.item.over{background:#e9f2ed}
.item .what{flex:1 1 200px;min-width:0;overflow-wrap:anywhere}
.item .label{font-weight:600}
.item .state{color:var(--muted);font-size:14px}
.item.done .state{color:var(--brand)}
.item .state.err{color:var(--red)}
.item button{font:inherit;font-size:15px;font-weight:600;min-height:40px;padding:0 16px;border-radius:7px;border:1px solid var(--brand);background:var(--brand);color:#fff;cursor:pointer}
.item.done button{background:#fff;color:var(--text);border-color:#b8c4bc}
.item .bar{flex-basis:100%;margin-top:8px}
.note{color:var(--muted);font-size:14px;margin:16px 0 0}
#status{margin-top:16px;font-size:14px;min-height:22px;overflow-wrap:anywhere}
#status.ok{color:var(--brand);font-weight:600}
#status.err{color:var(--red)}
.bar{height:6px;border-radius:3px;background:#e1e7e3;overflow:hidden;margin-top:16px;display:none}
.bar.on{display:block}
.bar .fill{height:100%;width:0;background:var(--brand);transition:width .15s}
</style>
</head>
<body>
<div class="card{{if .Items}} request{{end}}">
  <svg class="mark" viewBox="0 0 512 512" aria-hidden="true"><rect width="512" height="512" rx="112" fill="#1d4a3a"/><g transform="translate(0,18)"><path d="M148 116 214 178 128 190ZM364 116 298 178 384 190Z" fill="#f3f2ea"/><circle cx="192" cy="240" r="88" fill="#f3f2ea"/><circle cx="320" cy="240" r="88" fill="#f3f2ea"/><circle cx="192" cy="240" r="36" fill="#10241c"/><circle cx="320" cy="240" r="36" fill="#10241c"/><path d="M234 302H278L256 346Z" fill="#f2b33d"/></g></svg>
  <h1>{{if .Items}}Files requested{{else}}Send a file{{end}}</h1>
  <p class="meta">{{if .Name}}{{if .Items}}For{{else}}Link for{{end}} <b>{{.Name}}</b> · {{end}}Expires <time id="expires" datetime="{{.Expires}}"></time></p>
  {{- if .Message}}
  <p class="message">{{.Message}}</p>
  {{- end}}
  {{- if .Items}}
  <ul class="items">
    {{- range $i, $it := .Items}}
    <li class="item{{if .Received}} done{{end}}" data-item="{{$i}}">
      <div class="what">
        <div class="label" id="label-{{$i}}">{{.Label}}</div>
        <div class="state" role="status">{{if eq .Received 0}}Not sent yet{{else if eq .Received 1}}Received{{else}}Received, {{.Received}} files{{end}}</div>
      </div>
      <button type="button" class="pick" aria-describedby="label-{{$i}}">{{if .Received}}Send another{{else}}Choose files{{end}}</button>
    </li>
    {{- end}}
  </ul>
  {{- else}}
  <button type="button" class="drop pick" id="drop">
    <span class="t">Choose files</span>
    <span>or drop files or a folder here</span>
  </button>
  {{- end}}
  <input type="file" id="file" multiple hidden>
  <div class="bar" id="bar"><div class="fill" id="fill"></div></div>
  <div id="status" role="status"{{if and .Items (eq .Missing 0)}} class="ok"{{end}}>{{if and .Items (eq .Missing 0)}}Everything has been received. You can close this page.{{end}}</div>
  {{- if .Items}}
  <p class="note">Files go straight to the computer of the person who sent you this link. Nobody can open or download them from this page.</p>
  {{- end}}
</div>
<script>
const token = location.pathname.split('/')[2];
const input = document.getElementById('file');
const drop = document.getElementById('drop'); // null on a request
const items = Array.from(document.querySelectorAll('.item')); // empty on a plain link
const picks = Array.from(document.querySelectorAll('.pick'));
const status = document.getElementById('status');
const bar = document.getElementById('bar');
const fill = document.getElementById('fill');
const expires = document.getElementById('expires');
// In the visitor's own time zone.
expires.textContent = new Date(expires.dateTime).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
let busy = false;
let picking = null; // the checklist item the file dialog was opened for
function setStatus(msg, kind) { status.textContent = msg; status.className = kind || ''; }
function setState(item, msg, kind) { const el = item.querySelector('.state'); el.textContent = msg; el.className = 'state ' + (kind || ''); }
for (const b of picks) b.addEventListener('click', () => { picking = b.closest('.item'); input.click(); });
input.addEventListener('change', e => { send(Array.from(e.target.files, file => ({ file, path: file.name })), picking); e.target.value = ''; });
// Where a drop at this element belongs: its checklist item, or the only one.
function itemAt(el) { return el.closest('.item') || (items.length === 1 ? items[0] : null); }
function highlight(el) { for (const x of [drop, ...items]) if (x) x.classList.toggle('over', x === el); }
// The whole page accepts drops: a miss would make the browser open the file.
document.addEventListener('dragover', e => { e.preventDefault(); highlight(drop || itemAt(e.target)); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) highlight(null); });
document.addEventListener('drop', async e => {
  e.preventDefault();
  highlight(null);
  if (busy) return;
  const item = itemAt(e.target);
  if (items.length && !item) {
    setStatus('Drop the files onto the item they are for.', 'err');
    return;
  }
  // Entries must be read before the first await: the event's data is gone after.
  const entries = Array.from(e.dataTransfer.items, i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  const files = [];
  try {
    for (const entry of entries) await walk(entry, files);
  } catch (err) {
    setStatus('Could not read the dropped files: ' + err.message, 'err');
    return;
  }
  if (files.length) send(files, item);
  else if (entries.length) setStatus('That folder is empty.', 'err');
});
// walk collects every file under a dropped file or folder, with its path.
async function walk(entry, out) {
  const path = entry.fullPath.replace(/^\//, '');
  if (entry.isFile) {
    out.push({ file: await new Promise((ok, no) => entry.file(ok, no)), path });
    return;
  }
  const reader = entry.createReader();
  for (;;) { // readEntries returns the list in chunks
    const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
    if (!batch.length) return;
    for (const child of batch) await walk(child, out);
  }
}
async function send(files, item) {
  if (!files.length || busy) return;
  const fd = new FormData();
  for (const { file, path } of files) {
    // Go's multipart parser strips paths from part filenames, so the folder
    // structure travels in a parallel 'path' field; the server re-zips it.
    fd.append('file', file, file.name);
    fd.append('path', path);
  }
  const what = files.length > 1 ? files.length + ' files' : files[0].file.name;
  const say = (msg, kind) => item ? setState(item, msg, kind) : setStatus(msg, kind);
  busy = true; // one upload at a time: each uses up the link
  for (const b of picks) b.disabled = true;
  setStatus('');
  say('Uploading ' + what + '…');
  if (item) item.append(bar);
  fill.style.width = '0';
  bar.classList.add('on');
  try {
    const res = await upload(fd, item);
    if (item) received(item, res.received);
    else setStatus('Sent! ' + what + ' arrived. You can close this page.', 'ok');
  } catch (e) {
    say(e.message, 'err');
  }
  bar.classList.remove('on');
  for (const b of picks) b.disabled = false;
  busy = false;
}
function upload(fd, item) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/drop/' + token + '/upload' + (item ? '?item=' + item.dataset.item : ''));
    xhr.upload.onprogress = e => { if (e.lengthComputable) fill.style.width = Math.round(e.loaded * 100 / e.total) + '%'; };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 200) resolve(data);
      else reject(new Error(data.error || 'upload failed (' + xhr.status + ')'));
    };
    xhr.onerror = () => reject(new Error('The connection was lost. Please try again.'));
    xhr.send(fd);
  });
}
function received(item, n) {
  item.classList.add('done');
  setState(item, n > 1 ? 'Received, ' + n + ' files' : 'Received');
  item.querySelector('.pick').textContent = 'Send another';
  const left = items.filter(x => !x.classList.contains('done')).length;
  if (left) setStatus(left === 1 ? '1 item to go.' : left + ' items to go.');
  else setStatus('Everything has been received. You can close this page.', 'ok');
}
</script>
</body>
</html>`))
