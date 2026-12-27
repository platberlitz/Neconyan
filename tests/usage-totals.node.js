import assert from 'node:assert/strict';
import test from 'node:test';

import { groupRows, rowCost, rowsWithin, sumRows } from '../public/scripts/usage/totals.js';

const row = values => ({
    day: '2026-12-27', feature: 'Roleplay', provider: 'openrouter', model: 'cat', preset: 'Director',
    replies: 1, counted: 1, input: 1_000_000, output: 500_000, cached: 0, reasoning: 0,
    costed: 0, cost: 0, timed: 1, time: 2000, waited: 1, wait: 500, ...values,
});
const prices = { openrouter: { cat: { input: 2, output: 4 } } };

test('a period includes today and stops at its first day', () => {
    const rows = ['2026-12-20', '2026-12-21', '2026-12-27'].map(day => row({ day }));
    const now = new Date(2026, 11, 27, 12);
    assert.deepEqual(rowsWithin(rows, 7, now).map(item => item.day), ['2026-12-21', '2026-12-27']);
    assert.equal(rowsWithin(rows, 0, now).length, 3);
});

test('a listed price gives an estimate, a sent cost is used as it is and the rest stays unknown', () => {
    const estimate = rowCost(row(), prices);
    assert.equal(estimate.cost, 4);
    assert.ok(estimate.estimated);
    assert.equal(estimate.unpriced, 0);

    const sent = rowCost(row({ costed: 1, cost: 0.25 }), prices);
    assert.equal(sent.cost, 0.25);
    assert.ok(!sent.estimated);
    assert.equal(sent.unpriced, 0);

    const unknown = rowCost(row({ model: 'dog' }), prices);
    assert.equal(unknown.cost, 0);
    assert.equal(unknown.unpriced, 1);
});

test('totals add up and replies without figures are not priced at zero', () => {
    const total = sumRows([row(), row({ counted: 0, input: 0, output: 0 })], prices);
    assert.equal(total.replies, 2);
    assert.equal(total.counted, 1);
    assert.equal(total.input, 1_000_000);
    assert.equal(total.cost, 4);
    assert.equal(total.unpriced, 1);
});

test('models stay apart by provider and days run newest first', () => {
    const rows = [row({ day: '2026-12-26' }), row(), row({ provider: 'nanogpt' })];
    assert.equal(groupRows(rows, 'model', prices).length, 2);
    assert.deepEqual(groupRows(rows, 'day', prices).map(group => group.name), ['2026-12-27', '2026-12-26']);
});
