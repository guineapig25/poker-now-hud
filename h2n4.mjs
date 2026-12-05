// Hand2Note 4 uses a PokerStars-style history with a per-hand metadata line.
const amount = value => Number(Number(value).toFixed(2)).toString();
const money = value => '$' + amount(value);
const bracket = cards => '[' + cards.join(' ') + ']';
const clean = text => text.replace(/[\r\n\t]/g, ' ');
const forcedLive = /^(?:small blind|big blind|(?:missed|missing) big blind|straddle)$/i;

function stableId(value, modulus) {
  let hash = 14695981039346656037n;
  for (const byte of new TextEncoder().encode(value)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n);
  }
  return Number(hash % modulus + 1n);
}

function gameLabel(variant) {
  const [_, game, limit] = /^(.*)\(([^()]*)\)$/.exec(variant) ?? [];
  if (!game) return clean(variant);
  const name = game === 'Holdem' ? "Hold'em"
    : game.replace(/^([56])Card /, '$1 Card ').replace(' H/L', ' Hi/Lo');
  return clean(name + ' ' + limit);
}

function header(table, id, variant, timestamp, dealer, capacity, seats, small, big) {
  const name = 'PokerNow-' + table;
  const metadata = {
    ...(variant === 'Holdem(No Limit)' ? {gt: 'NLTHP'} : {}),
    tn: name,
    tid: stableId(name, 2147483646n),
    pn: Object.fromEntries(seats.map(player => [player.seat - 1, clean(player.name)])),
    pids: Object.fromEntries(seats.map(player => [player.seat - 1, stableId(player.name, 2147483646n)])),
    hwnd: 0,
    room: 'PokerNow',
    ehv: '1.0.0',
  };
  return [
    'PokerStars Hand #' + id + ': ' + gameLabel(variant)
      + ' (' + money(small) + '/' + money(big) + ' USD) - ' + timestamp + ' UTC',
    "Table '" + name + "' " + capacity + '-max Seat #' + dealer + ' is the button',
    ...seats.map(player => 'Seat ' + player.seat + ': ' + clean(player.name) + ' (' + money(player.stack) + ' in chips)'),
    '# ' + JSON.stringify(metadata),
  ];
}

export function renderHand(table, hand) {
  const date = new Date(hand.at);
  const timestamp = date.toISOString().slice(0, 19).replaceAll('-', '/').replace('T', ' ');
  const dealer = hand.players.find(player => player.id === hand.dealerId)?.seat ?? 0;
  const small = hand.actions.find(action => action.kind === 'small blind');
  const big = hand.actions.find(action => action.kind === 'big blind');
  const seats = hand.players.slice().sort((a, b) => a.seat - b.seat);
  const capacity = Math.max(...seats.map(player => player.seat));
  const id = stableId(table + '/' + hand.id, 9007199254740990n);
  const lines = header(table, id, hand.variant, timestamp, dealer, capacity, seats,
    hand.smallBlind ?? small?.amount ?? 0, hand.bigBlind ?? big?.amount ?? 0);
  const paid = new Map();
  const remaining = new Map(seats.map(player => [player.id, player.stack]));
  const collected = new Map();
  const shown = new Map();
  const folded = new Map();
  const boards = new Map();
  let currentStreet = 'PREFLOP';
  let started = false;
  let showdown = false;
  let high = 0;
  let pot = 0;

  function startActions() {
    if (started) return;
    lines.push('*** HOLE CARDS ***');
    if (hand.hero && hand.heroCards.length) {
      lines.push('Dealt to ' + clean(hand.hero) + ' ' + bracket(hand.heroCards));
    }
    started = true;
  }

  function startShowdown() {
    if (showdown) return;
    lines.push('*** SHOW DOWN ***');
    showdown = true;
  }

  for (const action of hand.actions) {
    const name = action.player ? clean(action.player) : '';
    const committed = paid.get(action.id) ?? 0;
    const stack = remaining.get(action.id) ?? 0;
    const allIn = action.allIn ? ' and is all-in' : '';
    if (action.type === 'post') {
      lines.push(name + ': posts ' + action.kind + ' ' + money(action.amount) + allIn);
      if (forcedLive.test(action.kind)) {
        paid.set(action.id, committed + action.amount);
        high = Math.max(high, committed + action.amount);
      }
      pot += action.amount;
      remaining.set(action.id, stack - action.amount);
      continue;
    }

    startActions();
    if (action.type === 'street') {
      const key = /first/i.test(action.board) ? ''
        : /second/i.test(action.board) ? 'SECOND' : /third/i.test(action.board) ? 'THIRD' : action.board.toUpperCase();
      const previous = boards.get(key) ?? (key ? (boards.get('') ?? []).slice(0, action.street === 'TURN' ? 3 : 4) : []);
      const updated = action.street === 'FLOP' ? action.cards : [...previous, ...action.cards];
      boards.set(key, updated);
      lines.push('*** ' + (key ? key + ' ' : '') + action.street + ' *** '
        + (action.street === 'FLOP' ? '' : bracket(previous) + ' ') + bracket(action.cards));
      if (!key && currentStreet !== action.street) {
        paid.clear();
        high = 0;
        currentStreet = action.street;
      }
    } else if (['call', 'bet', 'raise', 'all-in'].includes(action.type)) {
      const total = action.amount ?? committed + stack;
      const delta = Math.max(0, total - committed);
      const type = action.type === 'all-in' ? total <= high ? 'call' : high ? 'raise' : 'bet' : action.type;
      if (type === 'raise') {
        lines.push(name + ': raises ' + money(Math.max(0, total - high)) + ' to ' + money(total) + allIn);
      } else {
        lines.push(name + ': ' + type + 's ' + money(delta) + allIn);
      }
      paid.set(action.id, total);
      high = Math.max(high, total);
      pot += delta;
      remaining.set(action.id, stack - delta);
    } else if (action.type === 'return') {
      if (currentStreet === 'RIVER') startShowdown();
      lines.push('Uncalled bet (' + money(action.amount) + ') returned to ' + name);
      pot -= action.amount;
    } else if (action.type === 'collect') {
      collected.set(action.id, (collected.get(action.id) ?? 0) + action.amount);
    } else if (action.type === 'show') {
      if (action.cards.length) {
        startShowdown();
        shown.set(action.id, action.cards);
        lines.push(name + ': shows ' + bracket(action.cards));
      }
    } else if (action.type === 'fold') {
      folded.set(action.id, currentStreet);
      lines.push(name + ': folds');
    } else if (action.type === 'check') {
      lines.push(name + ': checks');
    } else if (action.type === 'muck') {
      startShowdown();
      lines.push(name + ': mucks hand');
    }
  }

  startActions();
  if (collected.size && currentStreet === 'RIVER') startShowdown();
  for (const player of seats) {
    if (collected.has(player.id)) lines.push(clean(player.name) + ' collected ' + money(collected.get(player.id)) + ' from pot');
  }
  lines.push('*** SUMMARY ***');
  lines.push('Total pot ' + money(pot) + ' | Rake ' + money(hand.rake ?? 0));
  for (const [key, board] of boards) {
    if (board.length) lines.push((key ? key + ' ' : '') + 'Board ' + bracket(board));
  }
  for (const player of seats) {
    const role = [dealer === player.seat && 'button', small?.id === player.id && 'small blind',
      big?.id === player.id && 'big blind'].filter(Boolean).map(role => ' (' + role + ')').join('');
    const prefix = 'Seat ' + player.seat + ': ' + clean(player.name) + role;
    const won = collected.get(player.id);
    const reveal = shown.get(player.id);
    const street = folded.get(player.id);
    let outcome = 'did not show';
    if (street) outcome = street === 'PREFLOP' ? 'folded before Flop' : 'folded on the ' + street[0] + street.slice(1).toLowerCase();
    else if (reveal) outcome = 'showed ' + bracket(reveal) + (won ? ' and won (' + money(won) + ')' : ' and lost');
    else if (won) outcome = 'collected (' + money(won) + ')';
    lines.push(prefix + ' ' + outcome);
  }
  return lines.join('\r\n') + '\r\n\r\n';
}

// Existing profile records contain rendered text rather than the original log.
export function updateHistory(table, text) {
  if (text.startsWith('PokerStars Hand #')) return text;
  const lines = text.trimEnd().split(/\r?\n/);
  const initial = /^Hand #(\d+) - (.+) - \$([\d.]+)\/\$([\d.]+) - (.+) UTC$/.exec(lines[0]);
  const layout = /^.+ (\d+)-max Seat #(\d+) is the button$/.exec(lines[1]);
  if (!initial || !layout) throw new Error('Unrecognized saved hand');
  const [, id, variant, small, big, timestamp] = initial;
  const [, capacity, dealer] = layout;
  const seats = [];
  let row = 2;
  for (; row < lines.length; row++) {
    const seat = /^Seat (\d+): (.+) \(([\d.]+)\)$/.exec(lines[row]);
    if (!seat) break;
    seats.push({seat: Number(seat[1]), name: seat[2], stack: Number(seat[3])});
  }
  const output = header(table, id, variant, timestamp, dealer, capacity, seats, small, big);
  const wins = [];
  let summary = false;
  let showdown = false;
  for (const line of lines.slice(row)) {
    if (line === '*** SUMMARY ***') summary = true;
    if (summary) {
      const winner = /^(Seat \d+: )(.+?)((?: \([^()]+\))*) (collected|showed \[[^\]]+\] and won) ([\d.]+)$/.exec(line);
      if (winner) {
        const [, prefix, name, roles, result, value] = winner;
        wins.push(name + ' collected ' + money(value) + ' from pot');
        output.push(prefix + name + roles + ' ' + result + ' (' + money(value) + ')');
      } else {
        output.push(line.replace(/^Total pot ([\d.]+)$/, (_, value) => 'Total pot ' + money(value) + ' | Rake $0')
          .replace('folded on the Pre-Flop', 'folded before Flop'));
      }
      continue;
    }
    const returned = /^Uncalled bet \(([\d.]+)\) returned to (.+)$/.exec(line);
    if (returned) {
      output.push('Uncalled bet (' + money(returned[1]) + ') returned to ' + returned[2]);
      continue;
    }
    const actor = seats.find(player => line.startsWith(player.name + ' ') &&
      /^(?:posts|raises|calls|bets|folds|checks|shows|mucks)\b/.test(line.slice(player.name.length + 1)));
    if (!actor) {
      output.push(line);
      continue;
    }
    const action = line.slice(actor.name.length + 1);
    if (!showdown && /^(?:shows|mucks)\b/.test(action)) {
      output.push('*** SHOW DOWN ***');
      showdown = true;
    }
    const formatted = /^(?:posts|raises|calls|bets)\b/.test(action)
      ? action.replace(/^posts the /, 'posts ').replace(/[\d.]+/g, money)
      : action.replace(/^mucks$/, 'mucks hand');
    output.push(actor.name + ': ' + formatted);
  }
  output.splice(output.indexOf('*** SUMMARY ***'), 0, ...wins);
  return output.join('\r\n') + '\r\n\r\n';
}
