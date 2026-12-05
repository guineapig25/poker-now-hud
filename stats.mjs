// Each metric is [successes, opportunities]. A missing metric has no sample.
const epsilon = 1e-8;
const decisions = new Set(['fold', 'check', 'call', 'bet', 'raise', 'all-in']);
const wagers = new Set(['call', 'bet', 'raise', 'all-in']);

function mark(player, metric, success) {
  player.metrics[metric] ??= [Number(Boolean(success)), 1];
}

const ableToAct = player => !player.folded && !player.allIn;
const more = (a, b) => a > b + epsilon;
const equal = (a, b) => Math.abs(a - b) <= epsilon;

function position(player, opponent) {
  if (!player?.position || !opponent?.position || player === opponent) return '';
  return player.position > opponent.position ? 'IP' : 'OOP';
}

function wagerTotal(player, action, price) {
  if (!wagers.has(action.type)) {
    return action.type === 'check' && more(price, player.paid) ? null : player.paid;
  }
  const maximum = player.paid + player.stack;
  const total = action.type === 'all-in' ? maximum : action.amount;
  if (action.type === 'all-in' && action.amount != null
    && !equal(action.amount, maximum) && !equal(action.amount, player.stack)) return null;
  if (!Number.isFinite(total) || !more(total, player.paid) || more(total, maximum)) return null;
  if (action.allIn && !equal(total, maximum)) return null;
  if (action.type === 'call' && (more(total, price) || (more(price, total) && !equal(total, maximum)))) return null;
  if ((action.type === 'raise' || action.type === 'bet') && !more(total, price)) return null;
  return total;
}

function applyDecision(player, action, total) {
  if (action.type === 'fold') player.folded = true;
  if (!wagers.has(action.type)) return;
  const chips = total - player.paid;
  player.stack -= chips;
  player.committed += chips;
  player.paid = total;
  if (action.allIn || !more(player.stack, 0)) player.allIn = true;
}

function applyReturn(player, amount) {
  if (!Number.isFinite(amount) || !more(amount, 0) || more(amount, player.paid)) return false;
  player.paid -= amount;
  player.committed -= amount;
  player.stack += amount;
  if (!player.folded) player.allIn = !more(player.stack, 0);
  return true;
}

function canRaise(player, players, price, minimum) {
  if (more(price + minimum, player.paid + player.stack)) return false;
  if (player.actedAt !== undefined && more(minimum, price - player.actedAt)) return false;
  return players.some(other => other !== player && ableToAct(other) && more(other.paid + other.stack, price));
}

function settled(players) {
  const live = players.filter(player => !player.folded);
  if (live.length < 2) return true;
  const high = Math.max(...live.map(player => player.paid));
  return live.every(player => player.allIn || equal(player.paid, high));
}

function preflop(hand, roster, actions) {
  const players = [...roster.values()];
  const fixedLimit = hand.variant.endsWith('(Limit)');
  const coldCallers = new Set();
  let price = 0;
  let minimum = 0;
  let raises = 0;
  let fullPrice = 0;
  let opener;
  let aggressor;
  let shortRaise = false;
  let bomb = false;

  for (const action of actions) {
    const actor = roster.get(action.id);
    if (action.type === 'post') {
      if (!actor || !more(action.amount, 0) || more(action.amount, actor.stack)) return null;
      actor.stack -= action.amount;
      actor.committed += action.amount;
      actor.allIn = Boolean(action.allIn) || !more(actor.stack, 0);
      if (/^(small blind|big blind|(?:missed|missing) big blind|straddle)$/.test(action.kind)) {
        actor.paid += action.amount;
        price = Math.max(price, actor.paid);
        minimum = Math.max(minimum, action.amount);
      }
      if (action.kind === 'bomb pot bet') bomb = true;
      continue;
    }
    if (action.type === 'return') {
      if (!actor || !applyReturn(actor, action.amount)) return null;
      price = Math.max(...players.map(player => player.paid));
      continue;
    }
    if (!decisions.has(action.type)) continue;
    if (!actor || !ableToAct(actor)) return null;
    const total = wagerTotal(actor, action, price);
    if (total === null) return null;
    const raise = wagers.has(action.type) && more(total, price);
    const fullRaise = raise && !more(minimum, total - price);
    if (raise && !fullRaise && !action.allIn && more(actor.paid + actor.stack, total)) return null;

    if (!fixedLimit && !bomb && raises > 0 && raises < 3 && more(price, actor.paid)
      && canRaise(actor, players, price, minimum)) {
      mark(actor, raises === 1 ? 'threeBet' : 'fourBet', fullRaise);
      if (raises === 1 && coldCallers.size && !coldCallers.has(actor.id)) {
        mark(actor, 'squeeze', fullRaise);
      }
    }
    if (!fixedLimit && raises === 2 && actor === opener && equal(price, fullPrice) && more(price, actor.paid)) {
      const relative = position(actor, aggressor);
      if (relative) mark(actor, 'foldThreeBet' + relative, action.type === 'fold');
    }

    if (wagers.has(action.type)) {
      if (raises === 1 && !raise && !actor.vpip && equal(total, price)) coldCallers.add(actor.id);
      actor.vpip = true;
      actor.calledFinalRaise = !raise && Boolean(aggressor);
    }
    if (raise) {
      actor.pfr = true;
      if (fullRaise) {
        raises += 1;
        if (raises === 1) opener = actor;
        minimum = total - price;
        fullPrice = total;
        shortRaise = false;
        for (const player of players) player.calledFinalRaise = false;
      } else {
        shortRaise = true;
      }
      price = total;
      aggressor = actor;
    }
    applyDecision(actor, action, total);
    actor.actedAt = price;
  }

  if (!bomb) {
    for (const player of players) {
      mark(player, 'vpip', player.vpip);
      mark(player, 'pfr', player.pfr);
    }
  }
  const pot = !bomb && !shortRaise && !fixedLimit ? {1: 'SRP', 2: '3BP'}[raises] : undefined;
  return {aggressor, pot};
}

function postflop(roster, actions, {aggressor, pot}, rake) {
  const players = [...roster.values()];
  const sawFlop = players.filter(player => !player.folded);
  const winners = new Set();
  let payouts = 0;
  if (sawFlop.length < 2 || !settled(players)) return false;
  const flopPositions = sawFlop.filter(ableToAct);
  let street = '';
  let price = 0;
  let cbet;
  let firstFlopDecision = true;

  for (const action of actions) {
    if (action.type === 'street') {
      if (street === action.street || action.board && !/first/i.test(action.board)) continue;
      if (!settled(players) && street) return false;
      const expected = {'': 'FLOP', FLOP: 'TURN', TURN: 'RIVER'}[street];
      if (action.street !== expected) return false;
      street = action.street;
      price = 0;
      for (const player of players) player.paid = 0;
      continue;
    }

    const actor = roster.get(action.id);
    if (action.type === 'collect') {
      if (!actor || actor.folded || !more(action.amount, 0)) return false;
      winners.add(actor.id);
      payouts += action.amount;
      continue;
    }
    if (action.type === 'return') {
      if (!actor || !applyReturn(actor, action.amount)) return false;
      price = Math.max(...players.map(player => player.paid));
      continue;
    }
    if (!decisions.has(action.type)) continue;
    if (!actor || !ableToAct(actor)) return false;
    const total = wagerTotal(actor, action, price);
    if (total === null) return false;
    const bet = wagers.has(action.type) && more(total, price);

    if (pot && street === 'FLOP') {
      if (actor === aggressor && firstFlopDecision) {
        firstFlopDecision = false;
        const rivals = flopPositions.filter(player => player !== actor);
        const relative = rivals.map(player => position(actor, player));
        if (rivals.length && relative.every(Boolean) && !more(price, 0)
          && rivals.some(ableToAct)) {
          mark(actor, 'cbet' + pot + (relative.every(value => value === 'IP') ? 'IP' : 'OOP'), bet);
          if (bet) cbet = {actor, price: total};
        }
      } else if (cbet && actor !== cbet.actor && actor.calledFinalRaise && equal(price, cbet.price)) {
        const relative = position(actor, cbet.actor);
        if (relative) mark(actor, 'foldCbet' + pot + relative, action.type === 'fold');
      }
    }

    applyDecision(actor, action, total);
    if (bet) price = total;
  }

  const remaining = sawFlop.filter(player => !player.folded);
  const showdown = remaining.length > 1;
  if (!equal(payouts + rake, players.reduce((total, player) => total + player.committed, 0))) return false;
  if (!winners.size || !remaining.length || (showdown && (street !== 'RIVER' || !settled(players)))) return false;
  for (const player of sawFlop) {
    mark(player, 'wtsd', showdown && !player.folded);
    mark(player, 'wwsf', winners.has(player.id));
    if (showdown && !player.folded) mark(player, 'wsd', winners.has(player.id));
  }
  return true;
}

export function statDeltas(hand) {
  if (hand.unrecognizedAction) return [];
  const rake = hand.rake ?? 0;
  const dealer = hand.players.find(player => player.id === hand.dealerId);
  const roster = new Map(hand.players.map(player => [player.id, {
    id: player.id, name: player.name, stack: player.stack, paid: 0, committed: 0,
    folded: false, allIn: false, metrics: {},
    position: dealer ? (player.seat - dealer.seat + 10) % 10 || 10 : 0,
  }]));
  if (roster.size !== hand.players.length || [...roster.values()].some(player => !more(player.stack, 0))) return [];
  const flop = hand.actions.findIndex(action => action.type === 'street' && action.street === 'FLOP');
  const beforeFlop = flop < 0 ? hand.actions : hand.actions.slice(0, flop);
  const context = preflop(hand, roster, beforeFlop);
  if (!context) return [];
  if (flop >= 0 && !postflop(roster, hand.actions.slice(flop), context, rake)) return [];
  if (flop < 0) {
    if (beforeFlop.some(action => action.type === 'street')) return [];
    const players = [...roster.values()];
    const survivor = players.filter(player => !player.folded);
    if (survivor.length !== 1) return [];
    const payouts = beforeFlop.filter(action => action.type === 'collect');
    if (!payouts.length || payouts.some(action => action.id !== survivor[0].id || !more(action.amount, 0))
      || !equal(payouts.reduce((total, action) => total + action.amount, rake),
        players.reduce((total, player) => total + player.committed, 0))) return [];
  }
  const nameCounts = new Map();
  for (const {name} of roster.values()) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  return [...roster.values()].filter(player => nameCounts.get(player.name) === 1)
    .map(({name, metrics}) => ({name, hands: 1, metrics}));
}
