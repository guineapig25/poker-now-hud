import {username, variantLabel} from './poker.mjs';
import {playerBuckets, searchPlayerNames} from './store.mjs';

const input = document.querySelector('#player-search');
const status = document.querySelector('#player-search-status');
const matches = document.querySelector('#player-matches');
const stats = document.querySelector('#player-stats');
const handCount = new Intl.NumberFormat();
const maximumMatches = 30;
let pending;
let request = 0;

const mainStats = [
  ['VPIP', 'vpip'], ['PFR', 'pfr'], ['3-bet', 'threeBet'], ['4-bet', 'fourBet'],
  ['Squeeze', 'squeeze'], ['WTSD', 'wtsd'], ['WSD', 'wsd'], ['WWSF', 'wwsf'],
];
const positionStats = [
  ['Fold to 3-bet after raising', 'foldThreeBet'],
  ['Flop c-bet · SRP', 'cbetSRP'], ['Flop c-bet · 3BP', 'cbet3BP'],
  ['Fold to flop c-bet · SRP', 'foldCbetSRP'], ['Fold to flop c-bet · 3BP', 'foldCbet3BP'],
];

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function rate(metrics, key) {
  const [hits, chances] = metrics[key] ?? [];
  return chances ? Math.round(100 * hits / chances) + '%' : '—';
}

function renderBucket({variant, group, hands, metrics}) {
  const card = element('section');
  card.className = 'player-bucket';
  const header = element('header');
  const tableSize = group === 'HU' ? 'HU' : group + 'max';
  header.append(element('h4', variantLabel(variant) + ' / ' + tableSize),
    element('span', handCount.format(hands) + (hands === 1 ? ' hand' : ' hands')));

  const primary = element('dl');
  primary.className = 'player-primary-stats';
  for (const [label, key] of mainStats) {
    const entry = element('div');
    entry.append(element('dt', label), element('dd', rate(metrics, key)));
    primary.append(entry);
  }

  const position = element('table');
  position.className = 'player-position-stats';
  position.setAttribute('aria-label', 'Position splits for ' + variantLabel(variant) + ' ' + tableSize);
  const headings = position.createTHead().insertRow();
  for (const label of ['Stat', 'IP', 'OOP']) {
    const field = element('th', label);
    field.scope = 'col';
    headings.append(field);
  }
  const rows = position.createTBody();
  for (const [label, key] of positionStats) {
    const row = rows.insertRow();
    const field = element('th', label);
    field.scope = 'row';
    row.append(field, element('td', rate(metrics, key + 'IP')), element('td', rate(metrics, key + 'OOP')));
  }
  card.append(header, primary, position);
  return card;
}

async function showPlayer(name) {
  const current = ++request;
  for (const button of matches.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.textContent === name));
  }
  stats.replaceChildren();
  try {
    const buckets = await playerBuckets(name);
    if (request !== current) return;
    const title = element('h3', name);
    stats.replaceChildren(title, ...(buckets.length
      ? buckets.map(renderBucket) : [element('p', 'No saved hands for this player.')]));
  } catch (error) {
    if (request === current) status.textContent = error.message;
  }
}

async function search(query, current) {
  try {
    const names = await searchPlayerNames(query);
    if (request !== current) return;
    if (!names.length) {
      status.textContent = 'No matching players.';
      return;
    }
    const exact = names.find(name => name === query);
    const shown = names.slice(0, maximumMatches);
    if (exact && !shown.includes(exact)) {
      shown.pop();
      shown.unshift(exact);
    }
    const items = shown.map(name => {
      const item = element('li');
      const button = element('button', name);
      button.type = 'button';
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => showPlayer(name));
      item.append(button);
      return item;
    });
    matches.replaceChildren(...items);
    status.textContent = names.length > shown.length
      ? 'Showing ' + shown.length + ' of ' + names.length + ' matching players.' : '';
    if (exact || names.length === 1) await showPlayer(exact ?? names[0]);
  } catch (error) {
    if (request === current) status.textContent = error.message;
  }
}

input.addEventListener('input', () => {
  clearTimeout(pending);
  const current = ++request;
  const query = username(input.value);
  matches.replaceChildren();
  stats.replaceChildren();
  status.textContent = '';
  if (query) pending = setTimeout(() => search(query, current), 150);
});
