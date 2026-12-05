import {deleteHistory, exportTable, listHistories, read, reconcileHistoryFiles, renameHistory, set} from './store.mjs';
import {scanInbox} from './inbox.mjs';

const showHud = document.querySelector('#show-hud');
const logHands = document.querySelector('#log-hands');
const choose = document.querySelector('#choose');
const sync = document.querySelector('#sync');
const status = document.querySelector('#status');
const historyStatus = document.querySelector('#history-status');
const historyList = document.querySelector('#histories');
let directory;
let lastHistories;

async function showHistories(message) {
  const histories = await listHistories();
  const fingerprint = JSON.stringify(histories);
  if (message !== undefined || lastHistories !== fingerprint) {
    historyStatus.textContent = message || (histories.length ? '' : 'No saved hands yet.');
  }
  if (lastHistories === fingerprint) return;
  lastHistories = fingerprint;
  historyList.replaceChildren(...histories.map(({table, label, count}) => {
    const item = document.createElement('li');
    const details = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = label;
    const countLabel = document.createElement('small');
    countLabel.textContent = table + ' · ' + count + (count === 1 ? ' hand' : ' hands');
    details.append(name, countLabel);
    const actions = document.createElement('div');
    actions.className = 'actions';
    const rename = document.createElement('button');
    rename.textContent = 'Rename';
    rename.setAttribute('aria-label', 'Rename ' + name.textContent);
    rename.addEventListener('click', () => {
      const next = window.prompt('Rename this history and its .txt file.', label);
      if (next !== null) changeHistory(rename, async () => {
        await renameHistory(table, next);
        return 'Table history renamed.';
      });
    });
    const remove = document.createElement('button');
    remove.textContent = 'Delete';
    remove.setAttribute('aria-label', 'Delete ' + name.textContent);
    remove.addEventListener('click', () => {
      if (!window.confirm('Delete the saved hands for ' + name.textContent
        + ' and its .txt file? This also removes those hands from HUD stats.')) return;
      changeHistory(remove, async () => {
        const summary = await deleteHistory(table);
        return 'Deleted ' + summary.removed + (summary.removed === 1 ? ' saved hand.' : ' saved hands.')
          + (summary.unrecovered ? ' Older hands with unrecoverable stats kept in other histories: ' + summary.unrecovered + '.' : '');
      });
    });
    actions.append(rename, remove);
    item.append(details, actions);
    return item;
  }));
}

async function changeHistory(button, action) {
  button.disabled = true;
  try {
    await showHistories(await action());
  } catch (error) {
    historyStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function describe() {
  if (!directory) {
    status.textContent = 'No folder selected. Captured hands are stored in Chrome.';
    return;
  }
  const granted = await directory.handle.queryPermission({mode: 'readwrite'}) === 'granted';
  status.textContent = granted
    ? 'Saving in ' + directory.handle.name + ' / Poker Now Seat Stats. Drop Replayer downloads into JSON Inbox there.'
    : 'Restore folder access to resume writing history files.';
  choose.textContent = granted ? 'Change folder' : 'Restore folder access';
  sync.disabled = false;
}

function showImport(summary) {
  if (summary?.files) {
    status.textContent += ' · ' + summary.added + ' hands imported, ' + summary.duplicates + ' duplicates skipped';
    if (summary.inProgress) status.textContent += ' · ' + summary.inProgress
      + (summary.inProgress === 1 ? ' in-progress hand skipped' : ' in-progress hands skipped');
  }
  if (summary?.errors.length) status.textContent += ' · JSON kept: ' + summary.errors.join(' · ');
}

async function syncAll() {
  choose.disabled = true;
  sync.disabled = true;
  try {
    if (await directory.handle.requestPermission({mode: 'readwrite'}) !== 'granted') {
      throw new Error('Chrome did not grant folder access.');
    }
    await reconcileHistoryFiles();
    const imported = await scanInbox();
    const tables = await listHistories();
    status.textContent = 'Syncing ' + tables.length + ' tables…';
    for (const {table} of tables) await exportTable(table, directory, {repair: true});
    await describe();
    status.textContent += ' · ' + tables.length + ' tables synced';
    showImport(imported);
    await showHistories();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    choose.disabled = false;
    sync.disabled = false;
  }
}

choose.addEventListener('click', async () => {
  try {
    if (directory && choose.textContent === 'Restore folder access') {
      await syncAll();
      return;
    }
    const handle = await window.showDirectoryPicker({id: 'poker-now-hand-histories', mode: 'readwrite'});
    if (!directory || !await handle.isSameEntry(directory.handle)) {
      directory = {id: crypto.randomUUID(), handle};
      await set('settings', 'directory', directory);
    }
    await syncAll();
  } catch (error) {
    if (error.name !== 'AbortError') status.textContent = error.message;
  }
});

logHands.addEventListener('change', async () => {
  const enabled = logHands.checked;
  logHands.disabled = true;
  try {
    await set('settings', 'history-logging', {enabled, since: Date.now(), generation: crypto.randomUUID()});
  } catch (error) {
    logHands.checked = !enabled;
    status.textContent = error.message;
  } finally {
    logHands.disabled = false;
  }
});

showHud.addEventListener('change', async () => {
  const visible = showHud.checked;
  showHud.disabled = true;
  try {
    await set('settings', 'hud-display', visible);
  } catch (error) {
    showHud.checked = !visible;
    status.textContent = error.message;
  } finally {
    showHud.disabled = false;
  }
});

sync.addEventListener('click', syncAll);
window.addEventListener('focus', () => {
  reconcileHistoryFiles().then(() => showHistories()).catch(error => { historyStatus.textContent = error.message; });
});
setInterval(() => {
  if (!document.hidden) showHistories().catch(error => { historyStatus.textContent = error.message; });
}, 5000);
try {
  logHands.checked = (await read('settings', 'history-logging'))?.enabled !== false;
  logHands.disabled = false;
  showHud.checked = (await read('settings', 'hud-display')) !== false;
  showHud.disabled = false;
  directory = await read('settings', 'directory');
  await describe();
  await reconcileHistoryFiles();
  const lastImport = await read('settings', 'last-inbox-scan');
  if (directory && lastImport?.directoryId === directory.id) showImport(lastImport);
  await showHistories();
} catch (error) {
  status.textContent = error.message;
}
