import {observedVariant, sizeGroup, username} from './poker.mjs';

// Older installations saved the H2N4 transcript without the original stat deltas.
export function recoverHand(text) {
  const lines = text.split(/\r?\n/);
  const variant = observedVariant(/^PokerStars Hand #\d+: (.+) \(\$[\d.]+\/\$[\d.]+ USD\)/.exec(lines[0])?.[1]);
  const dealer = /-max Seat #(\d+) is the button$/.exec(lines[1])?.[1];
  const summary = lines.indexOf('*** SUMMARY ***');
  const rake = /^Total pot \$[\d.]+ \| Rake \$([\d.]+)$/.exec(lines[summary + 1])?.[1];
  if (!variant || !dealer || summary < 0 || rake === undefined) return;
  const players = [];
  let index = 2;
  for (; index < summary; index++) {
    const seat = /^Seat (\d+): (.+) \(\$([\d.]+) in chips\)$/.exec(lines[index]);
    if (!seat) break;
    players.push({id: seat[1], seat: Number(seat[1]), name: username(seat[2]), stack: Number(seat[3])});
  }
  const group = sizeGroup(players.length);
  const ids = new Map(players.map(player => [player.name, player.id]));
  if (!group || ids.size !== players.length) return;
  const actions = [];
  const paid = new Map();
  for (; index < summary; index++) {
    const line = lines[index];
    if (/^# |^\*\*\* (?:HOLE CARDS|SHOW DOWN) \*\*\*$|^Dealt to /.test(line)) continue;
    const street = /^\*\*\* (?:(SECOND|THIRD) )?(FLOP|TURN|RIVER) \*\*\* (?:.* )?\[([^\]]+)\]$/.exec(line);
    if (street) {
      if (!street[1]) paid.clear();
      actions.push({type: 'street', board: street[1] ?? '', street: street[2], cards: street[3].split(' ')});
      continue;
    }
    const refund = /^Uncalled bet \(\$([\d.]+)\) returned to (.+)$/.exec(line);
    const award = /^(.+) collected \$([\d.]+) from pot$/.exec(line);
    if (refund || award) {
      const id = ids.get(refund?.[2] ?? award[1]);
      if (!id) return;
      const amount = Number(refund?.[1] ?? award[2]);
      if (refund) paid.set(id, (paid.get(id) ?? 0) - amount);
      actions.push({type: refund ? 'return' : 'collect', id, amount});
      continue;
    }
    const action = /^(.+): (posts .+|raises .+|calls .+|bets .+|checks|folds|shows .+|mucks hand)$/.exec(line);
    const id = ids.get(action?.[1]);
    if (!id) return;
    const allIn = action[2].endsWith(' and is all-in');
    const verb = action[2].replace(/ and is all-in$/, '');
    if (/^(shows |mucks )/.test(verb)) continue;
    if (verb === 'folds' || verb === 'checks') {
      actions.push({type: verb.slice(0, -1), id});
      continue;
    }
    const post = /^posts (.+) \$([\d.]+)$/.exec(verb);
    const raise = /^raises \$[\d.]+ to \$([\d.]+)$/.exec(verb);
    const wager = /^(calls|bets) \$([\d.]+)$/.exec(verb);
    const prior = paid.get(id) ?? 0;
    if (post) {
      const [, kind, chips] = post;
      const amount = Number(chips);
      if (/^(small blind|big blind|(?:missed|missing) big blind|straddle)$/.test(kind)) paid.set(id, prior + amount);
      actions.push({type: 'post', id, kind, amount, allIn});
    } else if (raise || wager) {
      const amount = raise ? Number(raise[1]) : prior + Number(wager[2]);
      actions.push({type: raise ? 'raise' : wager[1].slice(0, -1), id, amount, allIn});
      paid.set(id, amount);
    } else {
      return;
    }
  }
  return {variant, group, dealerId: dealer, players, actions, rake: Number(rake)};
}
