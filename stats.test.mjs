import assert from 'node:assert/strict';
import test from 'node:test';
import {renderHand} from './h2n4.mjs';
import {recoverHand} from './legacy.mjs';
import {consumeRows} from './poker.mjs';
import {statDeltas} from './stats.mjs';

const holdem = "No Limit Texas Hold'em";
const small = (name, amount = 1) => action(name, 'posts a small blind of ' + amount);
const big = name => action(name, 'posts a big blind of 2');
const action = (name, text) => '"' + name + ' @ ' + name + '" ' + text;
const raise = (name, amount) => action(name, 'raises to ' + amount);
const call = (name, amount) => action(name, 'calls ' + amount);
const bet = (name, amount) => action(name, 'bets ' + amount);
const check = name => action(name, 'checks');
const fold = name => action(name, 'folds');
const collect = (name, amount) => action(name, 'collected ' + amount + ' from pot');
const refund = (name, amount) => 'Uncalled bet of ' + amount + ' returned to "' + name + ' @ ' + name + '"';
const flop = 'Flop: [Ah, Kd, 3h]';
const turn = 'Turn: [Ah, Kd, 3h] [7s]';
const river = 'River: [Ah, Kd, 3h, 7s] [Jc]';
const clocks = Date.UTC(2026, 11, 1) * 100;

function result(lines, names = ['Button', 'Blind'], options = {}) {
  const dealer = options.dead ? 'dead button' : 'dealer: "' + names[0] + ' @ ' + names[0] + '"';
  const seats = names.map((name, i) => '#' + (i + 1) + ' "' + name + ' @ ' + name + '" (' +
    (options.stacks?.[name] ?? 100) + ')').join(' | ');
  const entries = [
    '-- starting hand #7 (id: h7) (' + (options.variant ?? holdem) + ') (' + dealer + ') --',
    'Player stacks: ' + seats,
    ...lines,
    '-- ending hand #7 --',
  ];
  const parsed = consumeRows(entries.map((entry, index) => ({entry, order: clocks + index}))).hands[0];
  assert.ok(parsed);
  const deltas = statDeltas(parsed);
  if (deltas.length) {
    const recovered = recoverHand(renderHand('fixture-table', parsed));
    assert.ok(recovered);
    assert.equal(recovered.variant, parsed.variant);
    assert.equal(recovered.group, parsed.group);
    assert.deepEqual(statDeltas(recovered), deltas, 'Saved history recovery should preserve these HUD contributions');
  }
  return Object.fromEntries(deltas.map(row => [row.name, row.metrics]));
}

const sb = small('Button');
const bb = big('Blind');

test('blind walk and limped showdown separate hands, saw-flop and showdown denominators', () => {
  const walk = result([sb, bb, fold('Button'), refund('Blind', 1), collect('Blind', 2)]);
  assert.deepEqual(walk.Button, {vpip: [0, 1], pfr: [0, 1]});
  assert.deepEqual(walk.Blind, {vpip: [0, 1], pfr: [0, 1]});

  const split = result([
    sb, bb, call('Button', 2), check('Blind'), flop, check('Blind'), check('Button'),
    turn, check('Blind'), check('Button'), river, check('Blind'), check('Button'),
    action('Button', 'shows Ks, Kc'), action('Blind', 'shows Kh, Kd'), collect('Button', 2), collect('Blind', 2),
  ], undefined, {variant: 'Pot Limit Omaha Hi-Lo'});
  assert.deepEqual(split.Button, {vpip: [1, 1], pfr: [0, 1], wtsd: [1, 1], wwsf: [1, 1], wsd: [1, 1]});
  assert.deepEqual(split.Blind, {vpip: [0, 1], pfr: [0, 1], wtsd: [1, 1], wwsf: [1, 1], wsd: [1, 1]});
});

test('exact 3-bets and 4-bets count only when the full raise is available', () => {
  const stats = result([
    sb, bb, raise('Button', 6), raise('Blind', 18), raise('Button', 40),
    raise('Blind', 75), fold('Button'), refund('Blind', 35), collect('Blind', 80),
  ]);
  assert.deepEqual(stats.Blind.threeBet, [1, 1]);
  assert.deepEqual(stats.Button.fourBet, [1, 1]);
  assert.deepEqual(stats.Button.foldThreeBetIP, [0, 1]);
  assert.equal(stats.Blind.fourBet, undefined);
  const limited = result([
    sb, bb, raise('Button', 6), action('Blind', 'calls 5 and go all in'),
    refund('Button', 1), flop, turn, river, collect('Blind', 10),
  ], undefined, {stacks: {Blind: 5}});
  assert.equal(limited.Blind.threeBet, undefined);
  assert.deepEqual(limited.Button.wtsd, [1, 1]);
  assert.deepEqual(limited.Button.wsd, [0, 1]);
  assert.deepEqual(limited.Blind.wsd, [1, 1]);
  assert.equal(limited.Button.cbetSRPIP, undefined);
});

test('fold to 3-bet samples only the opener facing the 3-bet, split by position', () => {
  const ip = result([sb, bb, raise('Button', 6), raise('Blind', 18), fold('Button'), refund('Blind', 12), collect('Blind', 12)]);
  assert.deepEqual(ip.Button.foldThreeBetIP, [1, 1]);
  assert.deepEqual(ip.Button.fourBet, [0, 1]);
  assert.equal(ip.Blind.foldThreeBetIP, undefined);
  const oop = result([
    small('Small'), big('Big'), fold('Button'), raise('Small', 6), raise('Big', 18),
    fold('Small'), refund('Big', 12), collect('Big', 12),
  ], ['Button', 'Small', 'Big']);
  assert.deepEqual(oop.Small.foldThreeBetOOP, [1, 1]);
  assert.equal(oop.Button.foldThreeBetOOP, undefined);
  const cold4 = result([
    small('Small'), big('Big'), raise('Button', 6), raise('Small', 18), raise('Big', 40),
    fold('Button'), fold('Small'), refund('Big', 22), collect('Big', 42),
  ], ['Button', 'Small', 'Big']);
  assert.deepEqual(cold4.Big.fourBet, [1, 1]);
  assert.equal(cold4.Button.foldThreeBetIP, undefined);
});

test('squeeze requires an opener, a cold call, and the chance to reraise', () => {
  const names = ['Button', 'Small', 'Big', 'Early'];
  const stats = result([
    small('Small'), big('Big'), raise('Early', 6), call('Button', 6), raise('Small', 24),
    fold('Big'), fold('Early'), fold('Button'), refund('Small', 18), collect('Small', 20),
  ], names);
  assert.deepEqual(stats.Small.squeeze, [1, 1]);
  assert.deepEqual(stats.Small.threeBet, [1, 1]);
  assert.equal(stats.Button.squeeze, undefined);
  const declines = result([
    small('Small'), big('Big'), raise('Early', 6), call('Button', 6), fold('Small'), fold('Big'),
    flop, bet('Early', 5), fold('Button'), refund('Early', 5), collect('Early', 15),
  ], names);
  assert.deepEqual(declines.Small.squeeze, [0, 1]);
  assert.deepEqual(declines.Big.squeeze, [0, 1]);
});

for (const [pot, ip, pre, amount] of [
  ['SRP', true, [raise('Button', 6), call('Blind', 6)], 12],
  ['SRP', false, [call('Button', 2), raise('Blind', 6), call('Button', 6)], 12],
  ['3BP', true, [call('Button', 2), raise('Blind', 6), raise('Button', 18), call('Blind', 18)], 36],
  ['3BP', false, [raise('Button', 6), raise('Blind', 18), call('Button', 18)], 36],
]) {
  const bettor = ip ? 'Button' : 'Blind';
  const defender = ip ? 'Blind' : 'Button';
  const side = ip ? 'IP' : 'OOP';
  const other = ip ? 'OOP' : 'IP';
  test(pot + ' flop c-bet ' + side + ' and fold to c-bet ' + other, () => {
    const stats = result([
      sb, bb, ...pre, flop, ...(ip ? [check(defender)] : []), bet(bettor, 5),
      fold(defender), refund(bettor, 5), collect(bettor, amount),
    ]);
    assert.deepEqual(stats[bettor]['cbet' + pot + side], [1, 1]);
    assert.deepEqual(stats[defender]['foldCbet' + pot + other], [1, 1]);
    assert.equal(stats[bettor]['cbet' + pot + other], undefined);
    assert.equal(stats[defender]['foldCbet' + pot + side], undefined);
    assert.deepEqual(stats[bettor].wwsf, [1, 1]);
    assert.deepEqual(stats[defender].wwsf, [0, 1]);
    assert.deepEqual(stats[bettor].wtsd, [0, 1]);
  });
}

test('donk leads remove the aggressor’s opportunity, while checking behind counts a missed c-bet', () => {
  const lead = result([
    sb, bb, raise('Button', 6), call('Blind', 6), flop, bet('Blind', 4), fold('Button'),
    refund('Blind', 4), collect('Blind', 12),
  ]);
  assert.equal(lead.Button.cbetSRPIP, undefined);
  assert.equal(lead.Button.foldCbetSRPIP, undefined);
  const checks = result([
    sb, bb, raise('Button', 6), call('Blind', 6), flop, check('Blind'), check('Button'),
    turn, check('Blind'), check('Button'), river, check('Blind'), check('Button'), collect('Blind', 12),
  ]);
  assert.deepEqual(checks.Button.cbetSRPIP, [0, 1]);
  assert.deepEqual(checks.Button.wtsd, [1, 1]);
  assert.deepEqual(checks.Button.wsd, [0, 1]);
});

test('a flop raise ends direct fold-to-c-bet opportunities for players yet to act', () => {
  const stats = result([
    small('Small'), big('Big'), call('Button', 2), raise('Small', 6), call('Big', 6), call('Button', 6),
    flop, bet('Small', 5), raise('Big', 20), fold('Button'), fold('Small'), refund('Big', 15), collect('Big', 28),
  ], ['Button', 'Small', 'Big']);
  assert.deepEqual(stats.Small.cbetSRPOOP, [1, 1]);
  assert.deepEqual(stats.Big.foldCbetSRPIP, [0, 1]);
  assert.equal(stats.Button.foldCbetSRPIP, undefined);
});

test('a short increase does not create a full 3-bet or a fold-to-3-bet opportunity', () => {
  const stats = result([
    small('Small'), big('Big'), raise('Button', 6), action('Small', 'raises to 8 and go all in'),
    call('Big', 8), fold('Button'), flop, check('Big'), turn, check('Big'), river, check('Big'),
    collect('Big', 22),
  ], ['Button', 'Small', 'Big'], {stacks: {Small: 8}});
  assert.equal(stats.Small.threeBet, undefined);
  assert.equal(stats.Button.foldThreeBetIP, undefined);
  assert.equal(stats.Big.fourBet, undefined);
  assert.deepEqual(stats.Big.threeBet, [0, 1]);
  assert.equal(stats.Big.cbet3BPOOP, undefined);
});

test('a dead button suppresses position splits and an unfinished outcome gives no sample', () => {
  const dead = result([
    sb, bb, raise('Button', 6), call('Blind', 6), flop, check('Blind'), bet('Button', 4), fold('Blind'),
    refund('Button', 4), collect('Button', 12),
  ], undefined, {dead:true});
  assert.equal(dead.Button.cbetSRPIP, undefined);
  assert.equal(dead.Button.cbetSRPOOP, undefined);
  assert.deepEqual(dead.Button.wwsf, [1, 1]);
  assert.deepEqual(result([sb, bb, raise('Button', 6), action('Blind', 'calls unknown'), flop]), {});
  assert.deepEqual(result([sb, bb, raise('Button', 6), call('Blind', 6), flop, check('Blind'), check('Button')]), {});
});

test('a full reraise remains available to an unacted player after a short all-in', () => {
  const stats = result([
    small('Small'), big('Big'), raise('Button', 6), action('Small', 'raises to 8 and go all in'),
    raise('Big', 12), fold('Button'), refund('Big', 4), flop, turn, river, collect('Big', 22),
  ], ['Button', 'Small', 'Big'], {stacks: {Small: 8}});
  assert.deepEqual(stats.Big.threeBet, [1, 1]);
  assert.deepEqual(stats.Button.foldThreeBetIP, [1, 1]);
  assert.equal(stats.Small.threeBet, undefined);
});

test('a partially reported payout cannot enter the sample', () => {
  const stats = result([sb, bb, call('Button', 2), check('Blind'), flop, check('Blind'), check('Button'),
    turn, check('Blind'), check('Button'), river, check('Blind'), check('Button'), collect('Button', 2)]);
  assert.deepEqual(stats, {});
});

test('an earlier limper who calls the open is not a cold caller for the squeeze sample', () => {
  const names = ['Button', 'Small', 'Big', 'Early', 'Middle'];
  const stats = result([
    small('Small'), big('Big'), call('Early',2), call('Middle',2), raise('Button',6),
    fold('Small'), fold('Big'), call('Early',6), raise('Middle',18), fold('Button'), fold('Early'),
    refund('Middle',12), collect('Middle',21),
  ], names);
  assert.deepEqual(stats.Middle.threeBet, [1, 1]);
  assert.equal(stats.Middle.squeeze, undefined);
});
