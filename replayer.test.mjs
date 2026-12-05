import assert from 'node:assert/strict';
import test from 'node:test';
import {parseReplayer} from './replayer.mjs';

const table = 'fixture-table';
const at = Date.UTC(2026, 11, 1);
const event = (type, seat, value) => ({payload: {type, seat, value}});
const fixture = (number, events) => ({
  id: 'hand-' + number, number: String(number), startedAt: at + number * 30000,
  handVersion: 2, gameType: 'th', dealerSeat: 1,
  players: [{id: 'a', seat: 1, name: 'Ada', stack: 100}, {id: 'b', seat: 2, name: 'Ben', stack: 100}],
  events,
});
const blinds = [event(3, 1, 1), event(2, 2, 2)];
const settlement = [event(11, 1), event(16, 2, 1), event(15), event(10, 2, 2)];
const read = hands => parseReplayer(JSON.stringify({gameId: table, hands}));

test('imports settled hands and skips the current hand in either export order', () => {
  const previous = fixture(251, [...blinds, ...settlement]);
  const current = fixture(252, blinds);
  for (const entries of [[previous, current], [current, previous]]) {
    const parsed = read(entries);
    assert.equal(parsed.table, table);
    assert.deepEqual(parsed.hands.map(hand => hand.number), [251]);
    assert.deepEqual(parsed.inProgress, [252]);
  }
});

test('rejects exports without a safe table identifier in the JSON', () => {
  const hands = [fixture(251, [...blinds, ...settlement])];
  for (const gameId of [undefined, './invalid-table', 123456]) {
    assert.throws(() => parseReplayer(JSON.stringify({gameId, hands})), /valid gameId/);
  }
});

test('reports an unfinished hand before the latest number and a broken settlement', () => {
  assert.throws(() => read([fixture(251, blinds), fixture(252, [...blinds, ...settlement])]), /Hand 251: Hand is incomplete/);
  assert.throws(() => read([fixture(252, [...blinds, event(15)])]), /Hand 252: Hand is incomplete/);
});
