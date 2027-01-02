// Save/delete/send operations shared by the views. Progress lives in the
// transfers store; the SSE stream keeps it moving.
import { deleteInboxFile, saveInboxFile, sendFile, sendFolder } from './api';
import { openPathWithWarning } from './components/ConfirmModal';
import type { Folder } from './folders';
import { queryClient } from './queryClient';
import { confirmDialog, putSaving, putSending, removeSaving, removeSending, toast, transfersStore, updateSaving, updateSending } from './store';
import type { SendTarget, WaitingFile } from './types';
import { dirName, errText, isMobileOS, receiveHint, uuid } from './utils';

function dropFromInbox(file: WaitingFile) {
  queryClient.setQueryData<WaitingFile[]>(['inbox'], (files = []) => files.filter((f) => f.name !== file.name));
  queryClient.invalidateQueries({ queryKey: ['history'] });
}

async function save(file: WaitingFile, dir: string): Promise<{ path: string } | { err: string }> {
  putSaving(file.name, { written: 0, size: file.size, done: false });
  try {
    const { path } = await saveInboxFile(file.name, dir, file.source ?? '');
    updateSaving(file.name, { done: true, path });
    dropFromInbox(file);
    return { path };
  } catch (e) {
    const err = errText(e);
    updateSaving(file.name, { done: true, err });
    return { err };
  } finally {
    window.setTimeout(() => removeSaving(file.name), 2500);
  }
}

// saveFiles saves one after another and reports once at the end.
export async function saveFiles(files: WaitingFile[], dir: string) {
  const todo = files.filter((f) => !transfersStore.get().saving.has(f.name));
  if (!todo.length) return;
  const paths: string[] = [];
  const failed: { name: string; err: string }[] = [];
  for (const f of todo) {
    const res = await save(f, dir);
    if ('path' in res) paths.push(res.path);
    else failed.push({ name: f.name, err: res.err });
  }
  if (paths.length) {
    const reveal = { label: 'Show in folder', fn: () => openPathWithWarning(dirName(paths[0])) };
    if (paths.length === 1) toast('Saved ' + todo.find((f) => !failed.some((x) => x.name === f.name))!.name, [{ label: 'Open', fn: () => openPathWithWarning(paths[0]) }, reveal]);
    else toast(`Saved ${paths.length} files to ${dirName(paths[0])}`, reveal);
  }
  if (failed.length) {
    const what = failed.length === 1 ? failed[0].name : `${failed.length} files`;
    toast(`Couldn't save ${what}: ${failed[0].err}`, undefined, 'err');
  }
}

export function deleteFile(file: WaitingFile) {
  confirmDialog('Delete this file?', file.name + "\n\nIt hasn't been saved, so it can't be recovered.", 'Delete', async () => {
    try {
      await deleteInboxFile(file.name, file.source ?? '');
      dropFromInbox(file);
      toast(`Deleted ${file.name}`);
    } catch (e) {
      toast(`Couldn't delete ${file.name}: ${errText(e)}`, undefined, 'err');
    }
  });
}

interface SendJob {
  name: string;
  size: number;
  folder?: boolean;
  post: (id: string, peer: string, queue: boolean) => Promise<{ queued: boolean }>;
}

// Failed sends, kept so Retry still has the file.
const failedSends = new Map<string, { job: SendJob; target: SendTarget }>();

export function queuedToast(name: string, devices: string) {
  toast(`${devices} can't be reached right now. ${name} is queued and goes out by itself.`);
}

async function startSend(job: SendJob, t: SendTarget, queue: boolean) {
  const id = uuid();
  putSending(id, { name: job.name, peer: t.id, peerName: t.name, peerOS: t.os, folder: job.folder, sent: 0, size: job.size, done: false });
  try {
    const { queued } = await job.post(id, t.id, queue);
    if (queued) {
      // From here on it is the server's: the outbox lists it.
      await queryClient.invalidateQueries({ queryKey: ['outbox'] });
      removeSending(id);
      if (!queue) queuedToast(job.name, t.name);
      return;
    }
    updateSending(id, { done: true });
    // For phones, say where the file landed: people go hunting for it.
    const mobile = !t.self && isMobileOS(t.os);
    if (t.self) toast(`${job.name} is in the inbox on ${t.name}`);
    else toast(`${mobile ? 'Delivered' : 'Sent'} ${job.name} to ${t.name}` + (mobile ? ` — ${receiveHint(t.os)}` : ''));
    queryClient.invalidateQueries({ queryKey: ['history'] });
    window.setTimeout(() => removeSending(id), 5000);
  } catch (e) {
    // A failed send stays listed until retried or dismissed.
    const err = errText(e);
    failedSends.set(id, { job, target: t });
    updateSending(id, { done: true, err });
    toast(`Failed to send ${job.name} to ${t.name}: ${err}`, undefined, 'err');
  }
}

function sendToDevices(job: SendJob, targets: SendTarget[]) {
  if (!targets.length) {
    toast('Pick a device to send to first', undefined, 'err');
    return;
  }
  for (const t of targets) startSend(job, t, false);
}

export function sendFileToDevices(file: File, targets: SendTarget[]) {
  sendToDevices({ name: file.name, size: file.size, post: (id, peer, queue) => sendFile(id, peer, file, queue) }, targets);
}

export function sendFolderToDevices(folder: Folder, targets: SendTarget[]) {
  if (!folder.files.length) {
    toast(`${folder.name} is empty`, undefined, 'err');
    return;
  }
  const size = folder.files.reduce((n, f) => n + f.file.size, 0);
  sendToDevices({ name: folder.name + '.zip', size, folder: true, post: (id, peer, queue) => sendFolder(id, peer, folder, queue) }, targets);
}

// Retry hands the file to the server's queue, which keeps trying by itself.
export function retrySend(id: string) {
  const failed = failedSends.get(id);
  dismissSend(id);
  if (failed) startSend(failed.job, failed.target, true);
}

export function dismissSend(id: string) {
  failedSends.delete(id);
  removeSending(id);
}
