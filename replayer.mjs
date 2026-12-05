import {observedVariant, sizeGroup, username} from './poker.mjs';

const variants = {
  th: 'Holdem(No Limit)',
  omaha: 'Omaha(Pot Limit)',
  plo8: 'Omaha H/L(Pot Limit)',
  plo5: '5Card Omaha(Pot Limit)',
  plo5hl: '5Card Omaha H/L(Pot Limit)',
};
const posts = {2: 'big blind', 3: 'small blind', 4: 'missed big blind', 5: 'missed small blind', 6: 'straddle', 13: 'ante'};
const streets = {1: 'FLOP', 2: 'TURN', 3: 'RIVER'};
const boards = ['', '', 'second', 'third'];
const wagers = new Set([1, 7, 8]);
const informational = new Set([14, 17, 18, 20, 21, 22]);

function cardList(raw) {
  if (!Array.isArray(raw)) throw new Error('Invalid cards');
  return raw.filter(card => card !== null).map(card => {
    const match = /^(10|[2-9TJQKA])([shdc♠♥♦♣])$/i.exec(card);
    if (!match) throw new Error('Invalid card');
    const suit = { '♠': 's', '♥': 'h', '♦': 'd', '♣': 'c' }[match[2]] ?? match[2].toLowerCase();
    return (match[1] === '10' ? 'T' : match[1].toUpperCase()) + suit;
  });
}

function chipValue(value, scale) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Invalid chip amount');
  return value / scale;
}

function parseHand(raw, playerId, isLatest) {
  const {id, handVersion, gameType, events} = raw;
  const number = Number(raw.number);
  const start = Number(raw.startedAt);
  const variant = Object.hasOwn(variants, gameType) ? variants[gameType] : observedVariant(gameType);
  if (handVersion !== 2 || typeof id !== 'string' || !id.trim() || !variant
    || !Number.isSafeInteger(number) || number < 1 || !Number.isSafeInteger(start) || start < 1e12
    || !Number.isSafeInteger(start * 100) || !Array.isArray(events) || !Array.isArray(raw.players)) {
    throw new Error('Unsupported or invalid hand details');
  }
  // Poker Now stores cent games in integer cents.
  const scale = raw.cents ? 100 : 1;
  const players = raw.players.map(player => {
    const seat = Number(player.seat);
    if (!Number.isInteger(seat) || seat < 1 || seat > 10 || typeof player.name !== 'string'
      || !player.name.trim() || typeof player.id !== 'string' || !player.id) throw new Error('Invalid player');
    return {id: player.id, seat, name: username(player.name), stack: chipValue(player.stack, scale)};
  });
  const bySeat = new Map(players.map(player => [player.seat, player]));
  const group = sizeGroup(players.length);
  if (!group || bySeat.size !== players.length || new Set(players.map(player => player.id)).size !== players.length) {
    throw new Error('Invalid seats');
  }
  const hero = players.find(player => player.id === playerId);
  const heroCards = hero ? cardList(raw.players.find(player => player.id === playerId).hand ?? []) : [];
  const actions = [];
  const paid = new Map();
  const revealed = new Map();
  let street = '';
  let finished = false;
  let hasPayout = false;
  let rake = 0;
  let pot = 0;
  let awarded = 0;
  for (const {payload: event} of events) {
    const {type} = event;
    if (type === 15) {
      finished = true;
      continue;
    }
    if (informational.has(type)) continue;
    if (type === 19) {
      rake += chipValue(event.value, scale);
      continue;
    }
    if (type === 9) {
      const run = Number(event.run ?? 1);
      const next = streets[event.turn];
      const cards = cardList(event.cards);
      if (!next || !Number.isInteger(run) || run < 1 || run >= boards.length
        || cards.length !== (next === 'FLOP' ? 3 : 1)) throw new Error('Invalid board');
      if (run === 1 && next !== street) {
        paid.clear();
        street = next;
      }
      actions.push({type: 'street', street: next, board: boards[run], cards});
      continue;
    }
    const player = bySeat.get(Number(event.seat));
    if (!player) throw new Error('Unsupported event ' + type + ' or invalid seat');
    const subject = {id: player.id, player: player.name};
    if (type === 12) {
      const cards = [...new Set([...(revealed.get(player.id) ?? []), ...cardList(event.cards)])];
      revealed.set(player.id, cards);
      if (cards.length) actions.push({...subject, type: 'show', cards});
    } else if (type === 0 || type === 11) {
      actions.push({...subject, type: type === 0 ? 'check' : 'fold'});
    } else if (Object.hasOwn(posts, type) || wagers.has(type) && event.bombPot) {
      const kind = posts[type] ?? 'bomb pot bet';
      const amount = chipValue(event.value, scale);
      if (type === 2 || type === 3 || type === 4 || type === 6) paid.set(player.id, (paid.get(player.id) ?? 0) + amount);
      pot += amount;
      actions.push({...subject, type: 'post', kind, amount, allIn: event.allIn === true});
    } else if (wagers.has(type)) {
      const amount = chipValue(event.value, scale);
      const high = Math.max(0, ...paid.values());
      const delta = amount - (paid.get(player.id) ?? 0);
      if (delta <= 0) throw new Error('Wager did not increase the chips in play');
      pot += delta;
      paid.set(player.id, amount);
      actions.push({...subject, type: amount <= high ? 'call' : high ? 'raise' : 'bet', amount, allIn: event.allIn === true});
    } else if (type === 10 || type === 16) {
      const amount = chipValue(event.value, scale);
      if (type === 16) {
        const prior = paid.get(player.id) ?? 0;
        if (amount - prior > 1e-8) throw new Error('Uncalled bet exceeds the wager');
        paid.set(player.id, prior - amount);
        pot -= amount;
      } else {
        hasPayout = true;
        awarded += amount;
      }
      actions.push({...subject, type: type === 10 ? 'collect' : 'return', amount});
    } else {
      throw new Error('Unsupported Replayer event ' + type);
    }
  }
  // A download taken mid-hand can include the live hand without settlement events.
  if (isLatest && !finished && !hasPayout && actions.some(action => action.type === 'post')) return null;
  if (!finished || awarded <= 0) {
    throw new Error('Hand is incomplete');
  }
  if (Math.abs(pot - awarded - rake) > 1e-8) throw new Error('Pot and payouts do not balance');
  return {
    id: id.trim(), number, at: new Date(start).toISOString(), order: start * 100,
    variant, group, dealerId: bySeat.get(Number(raw.dealerSeat))?.id, players, actions,
    hero: hero?.name, heroCards, rake,
    smallBlind: chipValue(raw.smallBlind ?? 0, scale), bigBlind: chipValue(raw.bigBlind ?? 0, scale),
  };
}

export function parseReplayer(text) {
  const data = JSON.parse(text);
  const table = data?.gameId;
  if (typeof table !== 'string' || !/^[A-Za-z0-9_-]{6,80}$/.test(table)
    || !Array.isArray(data.hands) || !data.hands.length) {
    throw new Error('Expected a Poker Now Replayer export with a valid gameId and hands');
  }
  const latest = data.hands.reduce((highest, raw) => {
    const number = Number(raw?.number);
    return Number.isSafeInteger(number) ? Math.max(highest, number) : highest;
  }, 0);
  const hands = [];
  const inProgress = [];
  for (const raw of data.hands) {
    try {
      const number = Number(raw?.number);
      const hand = parseHand(raw, data.playerId, number === latest);
      if (hand) hands.push(hand);
      else inProgress.push(number);
    } catch (error) {
      throw new Error('Hand ' + (raw?.number ?? '?') + ': ' + error.message);
    }
  }
  return {table, hands, inProgress: [...new Set(inProgress)]};
}
