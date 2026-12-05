import {exportTable, ingest, profiles, read, reconcileHistoryFiles, set} from './store.mjs';
import {scanInbox} from './inbox.mjs';
import {observedVariant, sizeGroup, variantLabel} from './poker.mjs';

const tableId = /^[A-Za-z0-9_-]{6,80}$/;
const allowedHost = /^(?:www\.)?pokernow\.(?:com|club)$/i;

const requestInterval = 5000;
const defaultCooldown = 60000;
const pacingKey = 'poker-now-log-pacing';
const pollOwners = new Map();

async function paceLogRequest(type, retryAfter, table, tab, foreground) {
  return navigator.locks.request(pacingKey, async () => {
    const state = await read('settings', pacingKey) ?? {nextAt: 0, pausedUntil: 0};
    const now = Date.now();
    if (type === 'log-permit' && (await read('settings', 'history-logging'))?.enabled === false) {
      return {loggingEnabled: false};
    }
    if (type === 'log-rate-limited') {
      const value = typeof retryAfter === 'string' ? retryAfter.trim() : '';
      const target = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
      const wait = Number.isFinite(target) ? Math.max(requestInterval, target - now) : defaultCooldown;
      state.pausedUntil = Math.max(state.pausedUntil, now + wait);
      await set('settings', pacingKey, state);
      return {retryAt: state.pausedUntil, pausedUntil: state.pausedUntil};
    }
    const retryAt = Math.max(state.nextAt, state.pausedUntil);
    if (retryAt > now) return {retryAt, pausedUntil: state.pausedUntil};

    const owner = pollOwners.get(table);
    if (owner && owner.tab !== tab && owner.until > now && (!foreground || owner.foreground)) {
      return {retryAt: Math.min(now + requestInterval, owner.until), pausedUntil: 0};
    }
    pollOwners.set(table, {tab, foreground, until: now + 15000});

    // Reserve the next slot before returning to the requesting table.
    await set('settings', pacingKey, {nextAt: now + requestInterval, pausedUntil: 0});
    return {retryAt: 0, pausedUntil: 0};
  });
}

const visitPrefix = 'table-visit:';
const visitKey = table => visitPrefix + table;

async function withVisit(table, action) {
  const key = visitKey(table);
  return navigator.locks.request(key, async () => {
    const { [key]: visit } = await chrome.storage.session.get(key);
    return action(visit, key);
  });
}

function currentVisit(visit, message, sender) {
  return visit?.tabs[sender.tab?.id] === message.visit && typeof message.visit === 'string';
}

async function removeVisit(table, tab, token) {
  await withVisit(table, async (visit, key) => {
    if (!visit?.tabs[tab] || token && visit.tabs[tab] !== token) return;
    delete visit.tabs[tab];
    if (pollOwners.get(table)?.tab === tab) pollOwners.delete(table);
    if (Object.keys(visit.tabs).length) await chrome.storage.session.set({[key]: visit});
    else await chrome.storage.session.remove(key);
  });
}

function liveSettings(visit, logging, state) {
  return {
    liveId: JSON.stringify([visit.id, logging?.generation ?? null, state?.discardBefore ?? 0]),
    since: Math.max(visit.since, logging?.since ?? 0, state?.discardBefore ?? 0),
  };
}

async function hudProfiles(message, table, state = undefined) {
  state ??= await read('tables', table);
  const variant = observedVariant(message.game) || state?.latest?.variant;
  const group = sizeGroup(message.activeSeats);
  const gameLabel = variantLabel(variant);
  const sizeLabel = group === 'HU' ? group : group ? group + 'max' : '';
  const counts = group && variant ? await profiles(variant, group, message.names) : [];
  return {variant, group, gameLabel, sizeLabel, profiles: counts};
}

async function handle(message, sender) {
  const url = new URL(sender.url);
  // Chrome's sender URL can still be the document's initial URL after pushState.
  const table = message.table;
  if (sender.frameId !== 0 || typeof table !== 'string' || !tableId.test(table)
    || url.protocol !== 'https:' || !allowedHost.test(url.hostname)) {
    throw new Error('Unsupported Poker Now table');
  }
  if (message.type === 'log-permit' || message.type === 'log-rate-limited') {
    return paceLogRequest(message.type, message.retryAfter, table, sender.tab?.id, message.foreground === true);
  }
  if (message.type === 'hud-layout') {
    return await read('settings', ['hud-layout', table]) ?? [];
  }
  if (message.type === 'save-hud-layout') {
    const {name, change} = message;
    if (typeof name !== 'string' || !name || name.length > 128 || !change) throw new Error('Invalid HUD layout');
    const patch = {};
    if (typeof change.expanded === 'boolean') patch.expanded = change.expanded;
    for (const axis of ['x', 'y']) {
      if (Number.isFinite(change[axis])) patch[axis] = Math.max(-20000, Math.min(20000, Math.round(change[axis])));
    }
    return navigator.locks.request('hud-layout:' + table, async () => {
      const key = ['hud-layout', table];
      const layouts = new Map(await read('settings', key) ?? []);
      layouts.set(name, {...layouts.get(name), ...patch});
      await set('settings', key, [...layouts]);
      return {};
    });
  }
  if (message.type === 'leave') {
    await removeVisit(table, sender.tab?.id, message.visit);
    return {};
  }
  if (message.type === 'cursor') {
    const tab = sender.tab?.id;
    if (!Number.isInteger(tab) || typeof message.visit !== 'string' || !Number.isSafeInteger(message.since)) {
      throw new Error('Invalid table visit');
    }
    return withVisit(table, async (visit, key) => {
      if (!currentVisit(visit, message, sender)) {
        visit ??= {id: crypto.randomUUID(), since: Math.min(message.since, Date.now()), tabs: {}};
        visit.tabs[tab] = message.visit;
        await chrome.storage.session.set({[key]: visit});
      }
      const [state, logging, display] = await Promise.all([
        read('tables', table), read('settings', 'history-logging'), read('settings', 'hud-display'),
      ]);
      const live = liveSettings(visit, logging, state);
      const previous = state?.live?.id === live.liveId ? state.live : null;
      return {
        ...live, showHud: display !== false,
        cursor: previous?.cursor ?? 0,
        nextHand: previous?.nextHand ?? null,
        knownHand: state?.live?.nextHand ?? state?.nextHand ?? state?.latest?.handNumber,
        loggingEnabled: logging?.enabled !== false,
        loggingGeneration: logging?.generation ?? null,
      };
    });
  }
  if (message.type === 'hud-profiles') return hudProfiles(message, table);
  if (message.rows?.length) {
    await reconcileHistoryFiles(table);
    await withVisit(table, async visit => {
      if (!currentVisit(visit, message, sender)) return;
      const [logging, state] = await Promise.all([read('settings', 'history-logging'), read('tables', table)]);
      const live = liveSettings(visit, logging, state);
      if (message.liveId !== live.liveId) return;
      await ingest(table, message.rows, message.hero, message.loggingGeneration, live.liveId, live.since, message.requestedHand);
    });
  }
  if (message.type === 'ingest') return {};
  if (message.type === 'sync') {
    const [state, logging, display] = await Promise.all([
      read('tables', table), read('settings', 'history-logging'), read('settings', 'hud-display'),
    ]);
    const data = display !== false ? await hudProfiles(message, table, state) : {profiles: []};
    let disk = '';
    try {
      const directory = await read('settings', 'directory');
      if (directory) {
        if (!await exportTable(table, directory)) disk = 'Reopen settings to restore folder access.';
      } else {
        disk = 'Choose a folder in the extension settings to save .txt histories.';
      }
    } catch (error) {
      disk = 'History file: ' + error.message;
    }
    return {...data, disk, savedLiveId: state?.live?.saved ? state.live.id : null, showHud: display !== false, loggingEnabled: logging?.enabled !== false,
      loggingGeneration: logging?.generation ?? null};
  }
  throw new Error('Unsupported request');
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!['log-permit', 'log-rate-limited', 'hud-layout', 'save-hud-layout', 'hud-profiles', 'cursor', 'leave', 'ingest', 'sync'].includes(message?.type)) return false;
  handle(message, sender).then(
    value => reply({value}),
    error => reply({error: error.message}),
  );
  return true;
});

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

async function leaveTab(tab) {
  const visits = await chrome.storage.session.get(null);
  await Promise.all(Object.entries(visits)
    .filter(([key, visit]) => key.startsWith(visitPrefix) && visit.tabs[tab])
    .map(([key, visit]) => removeVisit(key.slice(visitPrefix.length), tab, visit.tabs[tab])));
}

chrome.tabs.onRemoved.addListener(tab => leaveTab(tab).catch(console.error));
chrome.tabs.onUpdated.addListener((tab, change) => {
  if (change.status === 'loading') leaveTab(tab).catch(console.error);
});

const inboxAlarm = 'replayer-inbox';
function scheduleInbox() {
  return navigator.locks.request('replayer-inbox-alarm', async () => {
    if (!await chrome.alarms.get(inboxAlarm)) await chrome.alarms.create(inboxAlarm, {periodInMinutes: 1});
  });
}

function scanReplayerFiles() {
  return reconcileHistoryFiles().then(() => scanInbox()).catch(error => console.error('History folder:', error));
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === inboxAlarm) scanReplayerFiles();
});
chrome.runtime.onStartup.addListener(scanReplayerFiles);
chrome.runtime.onInstalled.addListener(scanReplayerFiles);
scheduleInbox().catch(console.error);
