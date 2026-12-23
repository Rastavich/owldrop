// Save/delete/send operations shared by the views. Progress lives in the
// transfers store; the SSE stream keeps it moving.
import { deleteInboxFile, saveInboxFile, sendFile as sendFileApi } from './api';
import { openPathWithWarning } from './components/ConfirmModal';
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

export function sendFileToDevices(file: File, targets: SendTarget[]) {
  if (!targets.length) {
    toast('Pick a device to send to first', undefined, 'err');
    return;
  }
  for (const t of targets) {
    const id = uuid();
    putSending(id, { name: file.name, peer: t.id, peerName: t.name, sent: 0, size: file.size, done: false });
    (async () => {
      try {
        await sendFileApi(id, t.id, file.name, file);
        updateSending(id, { done: true });
        // For phones, say where the file landed: people go hunting for it.
        const mobile = isMobileOS(t.os);
        toast(`${mobile ? 'Delivered' : 'Sent'} ${file.name} to ${t.name}` + (mobile ? ` — ${receiveHint(t.os)}` : ''));
        queryClient.invalidateQueries({ queryKey: ['history'] });
        window.setTimeout(() => removeSending(id), 5000);
      } catch (e) {
        // A failed send stays listed until dismissed.
        const err = errText(e);
        updateSending(id, { done: true, err });
        toast(`Failed to send ${file.name} to ${t.name}: ${err}`, undefined, 'err');
      }
    })();
  }
}
