import {exportTable, importHands, read, set} from './store.mjs';
import {parseReplayer} from './replayer.mjs';

const exportName = /^poker-now-hands-game-([A-Za-z0-9_-]{6,80})(?: \(\d+\))?\.json$/i;

export async function scanInbox() {
  return navigator.locks.request('replayer-inbox', async () => {
    const directory = await read('settings', 'directory');
    if (!directory || await directory.handle.queryPermission({mode: 'readwrite'}) !== 'granted') return;
    const folder = await directory.handle.getDirectoryHandle('Poker Now Seat Stats', {create: true});
    const inbox = await folder.getDirectoryHandle('JSON Inbox', {create: true});
    const summary = {files: 0, added: 0, duplicates: 0, inProgress: 0, errors: []};
    for await (const [name, handle] of inbox) {
      const table = exportName.exec(name)?.[1];
      if (!table || handle.kind !== 'file') continue;
      try {
        const original = await handle.getFile();
        const text = await original.text();
        const {hands, inProgress} = parseReplayer(text, table);
        if (!hands.length) throw new Error('This download contains only an in-progress hand.');
        const added = await importHands(table, hands);
        if (!await exportTable(table, directory, {rewrite: true})) {
          throw new Error('Restore history folder access');
        }
        const current = await inbox.getFileHandle(name);
        const currentFile = await current.getFile();
        if (!await current.isSameEntry(handle) || currentFile.lastModified !== original.lastModified
          || await currentFile.text() !== text) throw new Error('File changed during import. It will be checked again.');
        await inbox.removeEntry(name);
        summary.files++;
        summary.added += added;
        summary.duplicates += hands.length - added;
        summary.inProgress += inProgress.length;
      } catch (error) {
        summary.errors.push(name + ' — ' + error.message);
      }
    }
    if (summary.files || summary.errors.length) {
      await set('settings', 'last-inbox-scan', {...summary, directoryId: directory.id});
    }
    return summary;
  });
}
