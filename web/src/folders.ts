// Reading folders out of a drop or a folder input. Each top-level folder is
// sent as one zip, which the server builds.

export interface Folder {
  name: string;
  files: { file: File; path: string }[]; // path includes the folder name
}

/** What was dropped: loose files, and folders with everything inside them. */
export async function readDrop(dt: DataTransfer): Promise<{ files: File[]; folders: Folder[] }> {
  // Both lists must be read before the first await: the event's data is gone after.
  const loose = Array.from(dt.files);
  const entries = Array.from(dt.items, (i) => (i.kind === 'file' ? i.webkitGetAsEntry?.() : null)).filter((e) => !!e);
  if (!entries.some((e) => e.isDirectory)) return { files: loose, folders: [] };
  const files: File[] = [];
  const folders: Folder[] = [];
  for (const e of entries) {
    if (e.isDirectory) {
      const folder: Folder = { name: e.name, files: [] };
      await walk(e as FileSystemDirectoryEntry, e.name, folder.files);
      folders.push(folder);
    } else {
      files.push(await entryFile(e as FileSystemFileEntry));
    }
  }
  return { files, folders };
}

const entryFile = (e: FileSystemFileEntry) => new Promise<File>((ok, no) => e.file(ok, no));

async function walk(dir: FileSystemDirectoryEntry, path: string, out: Folder['files']) {
  const reader = dir.createReader();
  for (;;) {
    // readEntries returns the list in chunks.
    const batch = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
    if (!batch.length) return;
    for (const e of batch) {
      const p = path + '/' + e.name;
      if (e.isDirectory) await walk(e as FileSystemDirectoryEntry, p, out);
      else out.push({ file: await entryFile(e as FileSystemFileEntry), path: p });
    }
  }
}

/** The folder chosen in an <input webkitdirectory>. */
export function inputFolder(list: FileList): Folder | null {
  const files = Array.from(list, (file) => ({ file, path: file.webkitRelativePath || file.name }));
  return files.length ? { name: files[0].path.split('/')[0], files } : null;
}

export const canPickFolder = 'webkitdirectory' in HTMLInputElement.prototype;
