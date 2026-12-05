import {consumeRows, username} from './poker.mjs';
import {statDeltas} from './stats.mjs';
import {recoverHand} from './legacy.mjs';
import {renderHand, updateHistory} from './h2n4.mjs';

let database;
function db() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('poker-now-seat-stats', 4);
    request.onupgradeneeded = event => {
      const database = request.result;
      if (event.oldVersion < 3) database.createObjectStore('hudStats');
      const transaction = request.transaction;
      let hands;
      if (event.oldVersion === 0) {
        database.createObjectStore('tables');
        database.createObjectStore('stats');
        database.createObjectStore('settings');
        database.createObjectStore('exports');
        hands = database.createObjectStore('hands', {keyPath: ['table', 'id']});
        hands.createIndex('chronological', ['table', 'order']);
      } else {
        hands = transaction.objectStore('hands');
      }
      hands.createIndex('tableNumber', ['table', 'number']);

      if (event.oldVersion !== 1) return;

      // Rewrite previously saved records in place without changing hand IDs or stats.
      const pending = hands.openCursor();
      pending.onsuccess = () => {
        const cursor = pending.result;
        if (!cursor) return;
        const record = cursor.value;
        try {
          cursor.update({...record, text: updateHistory(record.table, record.text)});
          cursor.continue();
        } catch (error) {
          console.error('Hand history conversion failed', error);
          transaction.abort();
        }
      };
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function committed(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error ?? new Error('Database transaction aborted'));
  });
}

export async function read(store, key) {
  return result((await db()).transaction(store).objectStore(store).get(key));
}

export async function set(store, key, value) {
  const transaction = (await db()).transaction(store, 'readwrite');
  const done = committed(transaction);
  transaction.objectStore(store).put(value, key);
  await done;
}

const fileLock = 'poker-now-history-files';
const defaultName = table => 'PokerNow-' + table + '.txt';
const exportName = (state, table) => state?.fileName ?? defaultName(table);
const historyRange = table => IDBKeyRange.bound([table, 0], [table, Number.MAX_SAFE_INTEGER]);

export async function listHistories() {
  const transaction = (await db()).transaction(['tables', 'hands']);
  const tables = transaction.objectStore('tables');
  const index = transaction.objectStore('hands').index('chronological');
  const keys = await result(tables.getAllKeys());
  const histories = await Promise.all(keys.map(async table => {
    const [state, count] = await Promise.all([result(tables.get(table)), result(index.count(historyRange(table)))]);
    return {table, label: exportName(state, table), count};
  }));
  return histories.filter(history => history.count);
}

function validFileName(name) {
  const stem = name.trim().replace(/\.txt$/i, '');
  if (!stem || stem.length > 80 || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(stem)
    || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem)) {
    throw new Error('Enter a valid Windows filename of up to 80 characters.');
  }
  return stem + '.txt';
}

async function findFile(folder, name) {
  try {
    return await folder.getFileHandle(name);
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
    return null;
  }
}

async function historyFolder(directory, create = false) {
  if (!directory || await directory.handle.queryPermission({mode: 'readwrite'}) !== 'granted') return null;
  try {
    return await directory.handle.getDirectoryHandle('Poker Now Seat Stats', {create});
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
    return null;
  }
}

async function identifiesTable(file, table) {
  const header = await (await file.getFile()).slice(0, 8192).text();
  const [first, second] = header.split(/\r?\n/, 2);
  return /^PokerStars Hand #\d+: /.test(first) && Boolean(second?.startsWith("Table 'PokerNow-" + table + "' "));
}

async function locateHistory(table, folder, state, checkpoint) {
  const name = checkpoint?.fileName ?? exportName(state, table);
  const current = await findFile(folder, name);
  if (current && await identifiesTable(current, table)) {
    return {handle: current, name: current.name};
  }
  const aliases = [];
  for await (const [candidate, handle] of folder) {
    if (handle.kind === 'file' && /\.txt$/i.test(candidate)
      && await identifiesTable(handle, table)) aliases.push({handle, name: candidate});
  }
  if (aliases.length > 1) throw new Error('Multiple .txt files match the history for ' + table + '.');
  if (aliases.length) return aliases[0];
  if (current) throw new Error('The filename ' + name + ' belongs to another file.');
  return null;
}

async function setFileName(table, directory, name, checkpoint) {
  await writeHands(['tables', 'exports'], async transaction => {
    const tables = transaction.objectStore('tables');
    const state = await result(tables.get(table));
    if (state) tables.put({...state, fileName: name}, table);
    if (directory && checkpoint) transaction.objectStore('exports').put({...checkpoint, fileName: name}, [directory.id, table]);
  });
}

async function reconcileHistory(table, directory, folder, state, checkpoint, {removeMissing = true} = {}) {
  // A legacy checkpoint may refer to a file deleted before two-way sync was enabled.
  const actual = await locateHistory(table, folder, state, checkpoint);
  if (!actual) {
    if (removeMissing && checkpoint?.fileName) await deleteHistoryData(table);
    return null;
  }
  if (actual.name !== state?.fileName || checkpoint && checkpoint.fileName !== actual.name) {
    await setFileName(table, directory, actual.name, checkpoint);
  }
  return actual;
}

export async function reconcileHistoryFiles(onlyTable) {
  return navigator.locks.request('replayer-inbox', () => navigator.locks.request(fileLock, async () => {
    const directory = await read('settings', 'directory');
    const folder = await historyFolder(directory);
    if (!folder) return;
    const tables = onlyTable ? [onlyTable] : (await listHistories()).map(({table}) => table);
    for (const table of tables) {
      const [state, checkpoint] = await Promise.all([read('tables', table), read('exports', [directory.id, table])]);
      if (!checkpoint) continue;
      try {
        await reconcileHistory(table, directory, folder, state, checkpoint);
      } catch (error) {
        console.error('Checking history file for ' + table, error);
      }
    }
  }));
}

export async function renameHistory(table, value) {
  const name = validFileName(value);
  const destination = await navigator.locks.request(fileLock, async () => {
    const state = await read('tables', table);
    if (!state || !(await listHistories()).some(history => history.table === table)) {
      throw new Error('This history has no saved hands.');
    }
    const directory = await read('settings', 'directory');
    const checkpoint = directory ? await read('exports', [directory.id, table]) : null;
    const folder = await historyFolder(directory, true);
    if (directory && !folder) throw new Error('Restore history folder access to rename the file.');
    let needsExport = false;
    if (folder) {
      const current = await locateHistory(table, folder, state, checkpoint);
      if (!current && checkpoint?.fileName) {
        throw new Error('This history’s .txt file was removed.');
      }
      if (current?.name === name) return setFileName(table, directory, name, checkpoint);
      const occupied = await findFile(folder, name);
      if (occupied) {
        if (!current || !await occupied.isSameEntry(current.handle) || !current.handle.move) {
          throw new Error('A file named ' + name + ' already exists.');
        }
        await current.handle.move(name);
      } else if (current) {
        // Local Chrome file handles may lack native move support.
        const content = await current.handle.getFile();
        const target = await folder.getFileHandle(name, {create: true});
        try {
          const writer = await target.createWritable();
          await writer.write(content);
          await writer.close();
          await folder.removeEntry(current.name);
        } catch (error) {
          // Leave the original in place if copying or removing it failed.
          await folder.removeEntry(name).catch(() => {});
          throw error;
        }
      } else {
        needsExport = true;
      }
    }
    await setFileName(table, directory, name, checkpoint);
    return needsExport ? directory : null;
  });
  if (destination && !await exportTable(table, destination)) {
    throw new Error('Restore history folder access to finish saving the renamed file.');
  }
}

const handDeltas = hand => statDeltas(hand).map(({name, hands, metrics}) =>
  ({key: [hand.variant, hand.group, name], hands, metrics}));

async function collectDeltas(stats, totals, deltas, direction) {
  for (const {key, hands, metrics} of deltas) {
    const serialized = JSON.stringify(key);
    let entry = totals.get(serialized);
    if (!entry) {
      const value = await result(stats.get(key)) ?? {hands: 0, metrics: {}};
      entry = {key, value};
      totals.set(serialized, entry);
    }
    entry.value.hands += hands * direction;
    for (const [metric, [hits, chances]] of Object.entries(metrics)) {
      const pair = entry.value.metrics[metric] ??= [0, 0];
      pair[0] += hits * direction;
      pair[1] += chances * direction;
      if (!pair[1]) delete entry.value.metrics[metric];
    }
  }
}

export async function deleteHistory(table) {
  return navigator.locks.request('replayer-inbox', () => navigator.locks.request(fileLock, async () => {
    const directory = await read('settings', 'directory');
    const state = await read('tables', table);
    const checkpoint = directory ? await read('exports', [directory.id, table]) : null;
    if (checkpoint && await directory.handle.queryPermission({mode: 'readwrite'}) !== 'granted') {
      throw new Error('Restore history folder access to delete the .txt file.');
    }
    const folder = await historyFolder(directory);
    const file = folder && await locateHistory(table, folder, state, checkpoint);
    if (file) await folder.removeEntry(file.name);
    return deleteHistoryData(table);
  }));
}

async function deleteHistoryData(table) {
  return writeHands(['tables', 'hands', 'hudStats', 'exports'], async transaction => {
      const hands = transaction.objectStore('hands');
      const tables = transaction.objectStore('tables');
      const stats = transaction.objectStore('hudStats');
      const exports = transaction.objectStore('exports');
      const removed = await result(hands.index('chronological').getAll(historyRange(table)));
      if (!removed.length) return {removed: 0, unrecovered: 0};
      for (const hand of removed) hands.delete([table, hand.id]);
      const previous = await result(tables.get(table));
      tables.put({discardBefore: Date.now(), historyRevision: (previous?.historyRevision ?? 0) + 1}, table);
      const checkpoints = await result(exports.getAllKeys());
      for (const key of checkpoints) {
        if (key[1] === table) exports.delete(key);
      }

      const totals = new Map();
      let unrecovered = 0;
      if (removed.some(hand => !hand.deltas)) {
        // A legacy hand's original contribution is unknown. Rebuild from the retained hands
        // so there is no residual count from the deleted table.
        stats.clear();
        const retained = hands.openCursor();
        for (let cursor = await result(retained); cursor; cursor = await result(retained)) {
          const hand = cursor.value;
          if (!hand.deltas) {
            const recovered = recoverHand(hand.text);
            hand.deltas = recovered ? handDeltas(recovered) : [];
            if (!hand.deltas.length) unrecovered++;
            cursor.update(hand);
          }
          await collectDeltas(stats, totals, hand.deltas, 1);
          cursor.continue();
        }
      } else {
        for (const hand of removed) await collectDeltas(stats, totals, hand.deltas, -1);
      }
      for (const {key, value} of totals.values()) {
        if (value.hands > 0) stats.put(value, key);
        else stats.delete(key);
      }
      return {removed: removed.length, unrecovered};
    });
}

async function addHands(transaction, table, completed, hero) {
  const hands = transaction.objectStore('hands');
  const byOrder = hands.index('chronological');
  const byNumber = hands.index('tableNumber');
  const stats = transaction.objectStore('hudStats');
  const totals = new Map();
  let added = 0;
  let earliest = Infinity;
  for (const hand of completed) {
    const number = Number(hand.number);
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid Poker Now hand number');
    const startedAt = Date.parse(hand.at);
    const [exact, numbered] = await Promise.all([
      result(hands.get([table, hand.id])), result(byNumber.getKey([table, number])),
    ]);
    if (exact?.number !== undefined && exact.number !== number) {
      throw new Error('Conflicting Poker Now hand ID ' + hand.id);
    }
    // Both ingest paths use this transaction. A hand number is table-local and
    // identifies the same hand even when the sources report different IDs or times.
    if (numbered) continue;
    if (exact) {
      hands.put({...exact, number});
      continue;
    }

    const text = renderHand(table, {...hand, hero: hand.hero ?? hero});
    const roster = seatLines(text);
    // Old records lack table-local hand numbers. Search both historical timestamp units.
    const candidates = [];
    for (const scale of [100, 1]) {
      candidates.push(...await result(byOrder.getAll(IDBKeyRange.bound(
        [table, (startedAt - 5000) * scale], [table, (startedAt + 5001) * scale], false, true,
      ))));
    }
    // Older records only kept the original ID, order and text. Require an agreeing transcript
    // before merging a legacy record with a different ID.
    const legacy = candidates.filter(record => record.number === undefined
      && (record.id === String(number)
        || Math.abs((record.order > 1e13 ? record.order / 100 : record.order) - startedAt) < 1000
          && seatLines(record.text) === roster));
    if (legacy.length) {
      if (legacy.length === 1 && seatLines(legacy[0].text) === roster
        && bettingLines(legacy[0].text) === bettingLines(text)) {
        hands.put({...legacy[0], number});
        continue;
      }
      throw new Error('Cannot safely match hand ' + number + ' to an older saved history');
    }
    const deltas = handDeltas(hand);
    hands.add({table, id: hand.id, order: hand.order, number, text, deltas});
    earliest = Math.min(earliest, hand.order);
    added++;
    await collectDeltas(stats, totals, deltas, 1);
  }
  for (const {key, value} of totals.values()) stats.put(value, key);
  return {added, earliest};
}

function seatLines(text) {
  return text.split(/\r?\n/).filter(line => /^Seat \d+: .* in chips\)$/.test(line)).join('\n');
}

function bettingLines(text) {
  return text.split('*** SUMMARY ***')[0].split(/\r?\n/).filter(line =>
    /: (?:posts |calls |bets |raises |checks$|folds$)|^Uncalled bet | collected .* from pot$|^\*\*\* (?:FLOP|TURN|RIVER) /.test(line),
  ).join('\n');
}

async function writeHands(stores, write) {
  const transaction = (await db()).transaction(stores, 'readwrite');
  const done = committed(transaction);
  try {
    const value = await write(transaction);
    await done;
    return value;
  } catch (error) {
    try { transaction.abort(); } catch {}
    await done.catch(() => {});
    throw error;
  }
}

export async function importHands(table, hands) {
  return writeHands(['tables', 'hands', 'hudStats'], async transaction => {
    const tables = transaction.objectStore('tables');
    const previous = await result(tables.get(table));
    const {added} = await addHands(transaction, table, hands);
    if (added) tables.put({...previous, historyRevision: (previous?.historyRevision ?? 0) + 1}, table);
    return added;
  });
}

export async function ingest(table, rows, hero, loggingGeneration, liveId, since, requestedHand) {
  return writeHands(['tables', 'hands', 'hudStats', 'settings'], async transaction => {
    const logging = await result(transaction.objectStore('settings').get('history-logging'));
    if (logging?.enabled === false || (logging?.generation ?? null) !== loggingGeneration) return;
    const tables = transaction.objectStore('tables');
    const previous = await result(tables.get(table));
    if (since < (previous?.discardBefore ?? 0)) return;
    const live = previous?.live?.id === liveId ? previous.live : null;
    if (requestedHand && requestedHand < (live?.nextHand ?? 1)) return;
    const fresh = rows.filter(row => row.order > (live?.cursor ?? 0));
    if (!fresh.length) return;
    const {open, latest, nextHand, hands} = consumeRows(fresh, {
      open: live?.open, latest: previous?.latest, nextHand: live?.nextHand ?? requestedHand ?? 1,
    });
    const eligible = hands.filter(hand => Date.parse(hand.endedAt) >= since);
    const chronological = transaction.objectStore('hands').index('chronological');
    const last = eligible.length ? await result(chronological.openKeyCursor(
      IDBKeyRange.bound([table, 0], [table, Number.MAX_SAFE_INTEGER]), 'prev',
    )) : null;
    const lastOrder = last?.key[1] ?? -Infinity;
    const {earliest} = await addHands(transaction, table, eligible, hero);
    const revision = (previous?.historyRevision ?? 0) + Number(earliest <= lastOrder);
    tables.put({...previous, historyRevision: revision, latest,
      live: {id: liveId, cursor: fresh.at(-1).order, nextHand, open, saved: live?.saved || eligible.length > 0},
    }, table);
  });
}

export async function profiles(variant, group, names) {
  const transaction = (await db()).transaction('hudStats');
  const stats = transaction.objectStore('hudStats');
  return Promise.all(names.map(name => result(stats.get([variant, group, username(name)]))));
}

export async function searchPlayerNames(query) {
  const stats = (await db()).transaction('hudStats').objectStore('hudStats');
  const keys = await result(stats.getAllKeys());
  const names = new Set(keys.map(([, , name]) => name));
  const needle = username(query).toLowerCase();
  const matches = [...names].map(name => ({name, offset: name.toLowerCase().indexOf(needle)}))
    .filter(match => match.offset >= 0)
    .sort((a, b) => a.offset - b.offset || a.name.localeCompare(b.name));
  return matches.map(match => match.name);
}

export async function playerBuckets(name) {
  const stats = (await db()).transaction('hudStats').objectStore('hudStats');
  const keys = (await result(stats.getAllKeys())).filter(([, , player]) => player === name);
  const buckets = await Promise.all(keys.map(async key => {
    const [variant, group] = key;
    const counters = await result(stats.get(key));
    return {variant, group, hands: counters.hands, metrics: counters.metrics};
  }));
  return buckets.filter(bucket => bucket.hands > 0).sort((a, b) => b.hands - a.hands);
}

export async function exportTable(table, directory, {repair = false, rewrite = false} = {}) {
  if (!directory || await directory.handle.queryPermission({mode: 'readwrite'}) !== 'granted') {
    return false;
  }
  return navigator.locks.request(fileLock, async () => {
    const folder = await historyFolder(directory, true);
    if (!folder) return false;
    const checkpointKey = [directory.id, table];
    const prior = await read('exports', checkpointKey);
    const priorState = await read('tables', table);
    let existingFile = null;
    if (prior) {
      existingFile = await reconcileHistory(table, directory, folder, priorState, prior, {removeMissing: false});
      if (!existingFile && prior.fileName) {
        if (rewrite) throw new Error('The managed .txt was removed. Sync histories before retrying this import.');
        return true;
      }
    }

    const savedCheckpoint = await read('exports', checkpointKey);
    const snapshot = (await db()).transaction(['tables', 'hands']);
    const state = await result(snapshot.objectStore('tables').get(table));
    const revision = state?.historyRevision ?? 0;
    const checkpoint = !rewrite && savedCheckpoint?.format === 'h2n4' && (savedCheckpoint.revision ?? 0) === revision
      ? savedCheckpoint : null;
    const index = snapshot.objectStore('hands').index('chronological');
    const lower = checkpoint?.order ?? 0;
    const pending = await result(index.getAll(IDBKeyRange.bound([table, lower], [table, Number.MAX_SAFE_INTEGER], true)));
    if (!pending.length && (!repair || !checkpoint)) return true;
    const name = exportName(state, table);
    const previousFile = existingFile?.handle ?? await findFile(folder, name);
    if (previousFile && !existingFile && !await identifiesTable(previousFile, table)) {
      throw new Error('The filename ' + name + ' belongs to another file.');
    }
    const file = previousFile ?? await folder.getFileHandle(name, {create: true});
    const existing = await file.getFile();
    let position = checkpoint?.bytes ?? 0;
    let records = pending;
    if (existing.size < position) {
      const index = (await db()).transaction('hands').objectStore('hands').index('chronological');
      records = await result(index.getAll(IDBKeyRange.bound([table, 0], [table, Number.MAX_SAFE_INTEGER])));
      position = 0;
    }
    if (!records.length) return true;
    const payload = new Blob(records.map(record => record.text), {type: 'text/plain'});
    const stream = await file.createWritable({keepExistingData: position > 0});
    try {
      await stream.write({type: 'write', position, data: payload});
      await stream.truncate(position + payload.size);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
    // Replaying an interrupted write at the same byte offset replaces its suffix.
    await set('exports', checkpointKey, {order: records.at(-1).order, bytes: position + payload.size, format: 'h2n4', revision, fileName: name});
    return true;
  });
}
