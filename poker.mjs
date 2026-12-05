// Normalize Poker Now session-log rows into complete hands.
const player = '"(?<name>.*?) @ (?<id>[^"\\s]+)"';
const seatPattern = new RegExp('#(?<seat>\\d+)\\s+' + player + '\\s*\\((?<stack>[\\d,.]+)\\)', 'g');
const actionPattern = new RegExp('^' + player + '\\s+(?<action>.+)$');
const returnPattern = new RegExp('^Uncalled bet of ([\\d,.]+) returned to ' + player);
const startPattern = /^-- starting hand #(\d+)\s*(?:\(id:\s*([^)]*)\)\s*)?(.+?)\s*\((?:dealer:\s*"(.+?) @ ([^"]+)"|dead button)\)\s*--$/i;
const endPattern = /^-- ending hand #(\d+) --$/i;
const amountPattern = /^([\d,.]+)(?=\s|[.)]|$)/;
const forcedPattern = /^posts\s+(?:(?:a|an|the)\s+)?((?:(?:missing|missed|dead)\s+)?(?:small blind|big blind ante|big blind|straddle|ante))\s+of\s+/i;
const streetPattern = /^(Flop|Turn|River)(?:\s*\(([^)]*)\))?\s*:\s*(.*)$/i;
const suits = {'♠': 's', '♥': 'h', '♦': 'd', '♣': 'c'};

export function username(name) {
  return name.trim().normalize('NFC');
}

export function sizeGroup(count) {
  if (count === 2) return 'HU';
  if (count >= 3 && count <= 6) return '3–6';
  if (count >= 7 && count <= 10) return '7–10';
  return '';
}

export function gameVariant(description) {
  const label = description
    .replace(/^\((.*)\)$/, '$1')
    .trim().replace(/\s+/g, ' ');
  const lower = label.toLowerCase();
  const split = /hi\s*[/–-]?\s*lo|high\s*[/–-]?\s*low|omaha\s*\/\s*8|plo[456]?8|\bo8\b/.test(lower);
  const count = /([456])[\s-]*cards?/.exec(lower)?.[1]
    ?? /\bplo([456])/.exec(lower)?.[1] ?? '4';
  const limit = /no[\s-]*limit|\bnl(?:he|o)?\b/.test(lower) ? 'No Limit'
    : /pot[\s-]*limit|\bplo/.test(lower) ? 'Pot Limit'
    : /\blimit\b/.test(lower) ? 'Limit' : null;
  if (/omaha|\bplo|\bo8\b/.test(lower)) {
    const name = (count === '4' ? '' : count + 'Card ') + 'Omaha' + (split ? ' H/L' : '');
    return name + '(' + (limit ?? 'Pot Limit') + ')';
  }
  if (/short[\s-]*deck|6\+/.test(lower)) return 'Short Deck(' + (limit ?? 'No Limit') + ')';
  if (/hold[\s'’]*em|\bnlhe\b/.test(lower)) return 'Holdem(' + (limit ?? 'No Limit') + ')';
  return label;
}

export function observedVariant(label) {
  if (!label) return '';
  const prefix = label.split(/~|\b\d+(?:[.,]\d+)?\s*\/\s*\d+/)[0].trim();
  const token = prefix.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (['nl', 'nlh', 'nlhe'].includes(token)) return 'Holdem(No Limit)';
  const omaha = /^plo([456])?(hi|hl|hilo|lo|8)?$/.exec(token);
  if (omaha) {
    const cards = omaha[1] && omaha[1] !== '4' ? omaha[1] + 'Card ' : '';
    const split = omaha[2] && omaha[2] !== 'hi' ? ' H/L' : '';
    return cards + 'Omaha' + split + '(Pot Limit)';
  }
  const variant = gameVariant(prefix);
  return /^(?:(?:[56]Card )?Omaha(?: H\/L)?|Holdem|Short Deck)\((?:No Limit|Pot Limit|Limit)\)$/.test(variant) ? variant : '';
}

export function variantLabel(variant) {
  if (variant === 'Holdem(No Limit)') return 'NL';
  const omaha = /^(?:([56])Card )?Omaha( H\/L)?\(Pot Limit\)$/.exec(variant ?? '');
  if (omaha) return 'PLO' + (omaha[1] ?? '') + (omaha[2] ? ' Hi-Lo' : '');
  return variant ?? '';
}

function number(text) {
  return Number(text?.replaceAll(',', '') ?? 0);
}

function cards(text) {
  return [...text.matchAll(/(10|[2-9TJQKA])([shdc♠♥♦♣])(?!\w)/gi)]
    .map(([, rank, suit]) => (rank === '10' ? 'T' : rank.toUpperCase()) + (suits[suit] ?? suit.toLowerCase()));
}

function rowDate(row) {
  return Number.isFinite(Date.parse(row.at)) ? row.at : new Date(row.order > 1e13 ? row.order / 100 : row.order).toISOString();
}

export function consumeRows(rows, prior) {
  let open = prior?.open ?? null;
  let latest = prior?.latest ?? null;
  let nextHand = prior?.nextHand ?? Number(open?.number ?? 1);
  const hands = [];
  for (const row of rows) {
    const entry = row.entry.trim();
    const start = startPattern.exec(entry);
    if (start) {
      nextHand = Math.max(nextHand, Number(start[1]));
      open = {
        number: start[1],
        id: start[2]?.trim() || 'log:' + start[1] + ':' + row.order,
        at: rowDate(row),
        order: row.order,
        variant: gameVariant(start[3]),
        dealerId: start[5],
        players: [],
        entries: [],
      };
      continue;
    }
    const end = endPattern.exec(entry);
    if (end) {
      nextHand = Math.max(nextHand, Number(end[1]) + 1);
      if (open && end[1] === open.number) {
        if (sizeGroup(open.players.length)) hands.push({...finish(open), endedAt: rowDate(row)});
        open = null;
      }
      continue;
    }
    if (!open) continue;

    if (entry.startsWith('Player stacks:')) {
      open.players = [...entry.matchAll(seatPattern)].map(({groups: seat}) => ({
        seat: Number(seat.seat),
        name: username(seat.name),
        id: seat.id,
        stack: number(seat.stack),
      }));
      if (sizeGroup(open.players.length)) {
        if (Number(open.number) >= (latest?.handNumber ?? 0)) {
          latest = {variant: open.variant, group: sizeGroup(open.players.length), handNumber: Number(open.number)};
        }
      }
      continue;
    }

    open.entries.push(entry);
  }
  return {open, latest, nextHand, hands};
}

function finish(hand) {
  const byId = new Map(hand.players.map(player => [player.id, player]));
  const actions = [];
  let heroCards = [];
  let unrecognizedAction = false;
  for (const entry of hand.entries) {
    const street = streetPattern.exec(entry);
    if (street) {
      const sections = [...street[3].matchAll(/\[([^\]]+)\]/g)];
      actions.push({
        type: 'street',
        street: street[1].toUpperCase(),
        board: street[2] || '',
        cards: cards(sections.at(-1)?.[1] ?? street[3]),
      });
      continue;
    }
    if (entry.startsWith('Your hand is ')) {
      heroCards = cards(entry);
      continue;
    }
    const returned = returnPattern.exec(entry);
    if (returned) {
      actions.push({
        type: 'return',
        player: byId.get(returned.groups.id)?.name ?? username(returned.groups.name),
        id: returned.groups.id,
        amount: number(returned[1]),
      });
      continue;
    }
    const parsed = actionPattern.exec(entry);
    if (!parsed) continue;
    const {id, name, action} = parsed.groups;
    const subject = {id, player: byId.get(id)?.name ?? username(name)};
    const allIn = /\ball[ -]in\b/i.test(action);
    const forced = forcedPattern.exec(action);
    if (forced) {
      actions.push({...subject, type: 'post', kind: forced[1].toLowerCase(), amount: number(amountPattern.exec(action.slice(forced[0].length))?.[1]), allIn});
      continue;
    }
    const wager = /^(calls|bets|raises to|collected|posts a bet of)\s+([\d,.]+)/i.exec(action);
    if (wager) {
      const types = {calls: 'call', bets: 'bet', 'raises to': 'raise', collected: 'collect', 'posts a bet of': 'post'};
      const verb = wager[1].toLowerCase();
      const forcedBomb = /\(bomb pot bet\)/i.test(action) || verb === 'posts a bet of';
      actions.push({...subject, type: forcedBomb ? 'post' : types[verb], kind: forcedBomb ? 'bomb pot bet' : undefined, amount: number(wager[2]), allIn});
      continue;
    }
    if (/^(folds|checks)\b/.test(action)) {
      actions.push({...subject, type: action.startsWith('folds') ? 'fold' : 'check'});
    } else if (/^shows\b/.test(action)) {
      actions.push({...subject, type: 'show', cards: cards(action)});
    } else if (/^(mucks|does not show|chooses not to show|decided to not show)\b/.test(action)) {
      actions.push({...subject, type: 'muck'});
    } else if (/^(?:goes|go) all[ -]in\b/i.test(action)) {
      const value = /with\s+([\d,.]+)/.exec(action);
      actions.push({...subject, type: 'all-in', amount: value ? number(value[1]) : null, allIn: true});
    } else if (/^(?:posts|calls|bets|raises|folds|checks|collected|go(?:es)? all)\b/i.test(action)) {
      unrecognizedAction = true;
    }
  }

  const {entries, ...header} = hand;
  return {...header, actions, heroCards, unrecognizedAction, group: sizeGroup(hand.players.length)};
}
