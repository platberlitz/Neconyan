import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { actOnItem, itemVerbs, resealOffered } from '../src/boxes-and-kitties/rules/items.js';
import { FIDDLING_LINE, POCKETS_MAX, REFUSALS } from '../src/boxes-and-kitties/rules/tables/adventure-v1.js';
import { SKILLS } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { INVENTORY_SLOTS, TARGET_MAX } from '../src/boxes-and-kitties/rules/constants.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { commitEvents, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, campaignFile, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { commit, newGame, startBattle } from './boxes-and-kitties-play-harness.js';

const tonic = (key = 'tonic-1') => ({ key, name: 'Salt tonic', tags: ['consumable'], uses: 1, consumable: 'heal-8' });
const thing = (key, name, consumable, tags = ['consumable']) => ({ key, name, tags, uses: 1, consumable });

function adventureGame({ tierId = 'alley-cat', seedText = 'items' } = {}) {
    const { game, state } = newGame({ tierId, seedText });
    const enabled = commit(state, [{ type: 'adventure.enabled', turn: state.turn, data: { ...adventureTerms(), source: 'opt-in', requestId: 'on' } }], game);
    return { game, state: enabled };
}

function grant(state, game, items, extra = []) {
    return commit(state, [{
        type: 'effects.applied',
        turn: state.turn,
        data: { stage: 'item', effects: [...items.map(item => ({ type: 'item.add', item })), ...extra] },
    }], game);
}

/** Runs an item action as the service does: the action, then cards sealed again when the odds moved. */
function act(state, game, input) {
    const acted = actOnItem(state, game, { requestId: `r${state.seq}`, ...input });
    const resealed = resealOffered(tm.applyPreview(state, acted.events, game.at), game);
    const events = [...acted.events, ...(resealed ? [resealed] : [])];
    return { ...acted, resealed, state: commit(state, events, game) };
}

function verb(state, game, key, id) {
    const item = [...state.sheet.inventory, ...(state.adventure?.pockets || [])].find(entry => entry.key === key);
    return itemVerbs(state, item, { tierId: game.tierId, world: game.world }).find(entry => entry.id === id);
}

function refusedWith(code, run) {
    assert.throws(run, error => error.code === code, `expected ${code}`);
}

function nextTurn(state, game, index = 0) {
    const chosen = tm.choose(state, game, { seq: state.seq, choiceId: state.choices.offered[index].id });
    return { chosen, state: tm.turnJob(chosen.after, game).after };
}

function rollOf(chosen) {
    return chosen.events.find(event => event.type === 'roll.resolved').data;
}

describe('Boxes & Kitties items, any time', () => {
    it('a tonic heals at once, free of a turn, one quick use a turn on Alley Cat and two on Housecat', () => {
        for (const [tierId, max] of [['alley-cat', 1], ['housecat', 2]]) {
            const { game, state: start } = adventureGame({ tierId });
            let state = grant(start, game, [tonic('t1'), tonic('t2'), tonic('t3')], [{ type: 'health', value: -30 }]);
            const before = state.sheet.health.now;
            const turn = state.turn;
            for (let used = 0; used < max; used++) {
                const out = act(state, game, { verb: 'use', itemKey: `t${used + 1}` });
                assert.equal(out.outcome.result, 'applied');
                state = out.state;
            }
            assert.equal(state.turn, turn, 'an item use takes no turn');
            assert.equal(state.phase, 'awaiting-choice');
            assert.equal(state.sheet.health.now, before + 8 * max, tierId);
            assert.equal(state.sheet.inventory.length, 3 - max, 'each tonic is spent');
            assert.deepEqual(verb(state, game, `t${max + 1}`, 'use'), { id: 'use', enabled: false, reason: 'No quick use left this turn' });
            refusedWith('item_unavailable', () => actOnItem(state, game, { verb: 'use', itemKey: `t${max + 1}`, requestId: 'late' }));
            const next = nextTurn(state, game).state;
            assert.equal(verb(next, game, `t${max + 1}`, 'use').enabled, true, 'the quick use comes back next turn');
        }
    });

    it('a remedy the hero does not need stays in the bag with a reason', () => {
        const { game, state: start } = adventureGame();
        const state = grant(start, game, [tonic(), thing('cure', 'Antidote', 'cure:poisoned')]);
        assert.equal(verb(state, game, 'tonic-1', 'use').reason, 'You do not need it now');
        assert.equal(verb(state, game, 'cure', 'use').reason, 'You do not need it now');
        refusedWith('item_unavailable', () => actOnItem(state, game, { verb: 'use', itemKey: 'tonic-1', requestId: 'x' }));
    });

    it('a primer seals the offered cards again with its bonus, touches no reroll, and the next check spends it', () => {
        const { game, state: start } = adventureGame();
        const state = grant(start, game, [thing('brew', 'Strong brew', 'boost-15')]);
        const before = structuredClone(state.choices);
        const out = act(state, game, { verb: 'use', itemKey: 'brew' });
        assert.ok(out.resealed, 'the cards are sealed again');
        const after = out.state;
        assert.deepEqual(after.adventure.primed, [{ source: 'brew', value: 15, left: 1 }]);
        assert.deepEqual(after.choices.offered.map(card => card.id), before.offered.map(card => card.id));
        for (const key of ['set', 'turnRerollsUsed', 'campaignRerollsUsed', 'burned']) assert.deepEqual(after.choices[key], before[key], key);
        after.choices.offered.forEach((card, index) => {
            assert.ok(card.modifiers.some(mod => mod.source === 'primed:brew' && mod.value === 15), card.id);
            assert.equal(card.target, Math.min(TARGET_MAX, before.offered[index].target + 15), card.id);
        });
        assert.equal(resealOffered(after, game), null, 'the new numbers are what a fresh seal gives');
        const { chosen, state: next } = nextTurn(after, game);
        assert.ok(rollOf(chosen).check.modifiers.some(mod => mod.source === 'primed:brew'));
        assert.deepEqual(next.adventure.primed, []);
    });

    it('a focus primer helps only its own skill group, for two checks', () => {
        const { game, state: start } = adventureGame();
        const state = grant(start, game, [thing('speech', 'Rehearsed speech', 'focus-10:social')]);
        const after = act(state, game, { verb: 'use', itemKey: 'speech' }).state;
        assert.deepEqual(after.adventure.primed, [{ source: 'speech', value: 10, group: 'social', left: 2 }]);
        for (const card of after.choices.offered) {
            const helped = card.modifiers.some(mod => mod.source === 'primed:speech');
            assert.equal(helped, SKILLS[card.skill]?.group === 'social', card.skill);
        }
    });

    it('an Edge rolls two dice and keeps the lower; a Setback keeps the higher', () => {
        for (const [edge, keep, pick] of [['edge', 'lower', Math.min], ['setback', 'higher', Math.max]]) {
            const { game, state: start } = adventureGame({ seedText: `edge-${edge}` });
            let state;
            if (edge === 'edge') {
                state = grant(start, game, [thing('bone', 'Lucky bone die', 'luck-die')]);
                state = act(state, game, { verb: 'use', itemKey: 'bone' }).state;
                assert.ok(state.choices.offered.every(card => card.edge === 'edge'), 'cards show the Edge');
            } else {
                state = commit(start, [{ type: 'item.acted', turn: start.turn, data: { action: 'use', key: 'curse', result: 'applied', prime: [{ source: 'curse', edge: 'setback', left: 1 }], turn: start.turn } }], game);
            }
            const { chosen, state: next } = nextTurn(state, game);
            const data = rollOf(chosen);
            assert.deepEqual(data.pair.slots, ['check', 'check:b']);
            assert.deepEqual(data.pair.rolls, data.pair.slots.map(slot => rollFor(game.seed, game.campaignId, state.turn, slot)));
            assert.equal(data.pair.keep, keep);
            assert.equal(data.roll, pick(...data.pair.rolls));
            assert.equal(data.check.edge, edge);
            assert.deepEqual(data.check.dice, data.pair.rolls);
            assert.equal(data.check.dice[data.check.kept], data.roll);
            assert.equal(data.check.margin, data.target - data.roll);
            assert.deepEqual(next.adventure.primed, [], 'the Edge or Setback is spent');
        }
    });

    it('a second luck die waits while an Edge is held', () => {
        const { game, state: start } = adventureGame({ tierId: 'housecat' });
        let state = grant(start, game, [thing('a', 'Lucky bone die', 'luck-die'), thing('b', 'Lucky bone die', 'luck-die')]);
        state = act(state, game, { verb: 'use', itemKey: 'a' }).state;
        assert.equal(verb(state, game, 'b', 'use').reason, 'You already hold an Edge');
    });

    it('a ward takes one Doom off a time or exposure cost, once', () => {
        let compared = 0;
        for (let n = 0; n < 240 && compared < 3; n++) {
            const plain = adventureGame({ seedText: `ward-${n >> 2}` });
            const base = grant(plain.state, plain.game, [thing('charm', 'Charm against delay', 'ward-1')]);
            const card = n % 4;
            if (card >= base.choices.offered.length) continue;
            const without = nextTurn(base, plain.game, card).chosen;
            const doom = without.events.filter(event => event.type === 'effects.applied')
                .flatMap(event => event.data.effects).filter(effect => effect.type === 'doom' && effect.value > 0 && ['time', 'exposure'].includes(effect.source));
            if (!doom.length) continue;
            compared++;
            const warded = act(base, plain.game, { verb: 'use', itemKey: 'charm' }).state;
            assert.deepEqual(warded.adventure.primed, [{ source: 'charm', ward: 1, left: 1 }]);
            const withWard = nextTurn(warded, plain.game, card).chosen;
            assert.equal(rollOf(withWard).ward, 'charm');
            assert.equal(rollOf(withWard).roll, rollOf(without).roll, 'a ward never changes the roll');
            assert.equal(withWard.after.clocks.doom.now, without.after.clocks.doom.now - 1, `seed ward-${n >> 2} card ${card}`);
            assert.deepEqual(withWard.after.adventure.primed, [], 'the ward is spent');
        }
        assert.ok(compared >= 3, 'found rolls that cost Doom');
    });

    it('an insight reveals the next hidden fact, and a shortcut moves the goal once an act', () => {
        const { game, state: start } = adventureGame({ tierId: 'housecat' });
        let state = grant(start, game, [thing('map', 'Folded map scrap', 'insight-1'), thing('s1', 'Back way', 'shortcut-1'), thing('s2', 'Back way', 'shortcut-1')]);
        const hidden = game.world.sealed.facts.find(fact => fact.hidden && !state.revealedFacts.includes(fact.id)).id;
        state = act(state, game, { verb: 'use', itemKey: 'map' }).state;
        assert.ok(state.revealedFacts.includes(hidden));
        const objective = state.clocks.objective.now;
        state = act(state, game, { verb: 'use', itemKey: 's1' }).state;
        assert.equal(state.clocks.objective.now, objective + 1);
        const next = nextTurn(state, game).state;
        assert.equal(verb(next, game, 's2', 'use').reason, 'One shortcut each act');
    });

    it('a gift wins one point of goodwill from each person once an act; other verbs explain themselves', () => {
        const { game, state: start } = adventureGame();
        let state = grant(start, game, [thing('g1', 'Tin of good biscuits', 'gift', ['consumable', 'gift']), thing('g2', 'Tin of good biscuits', 'gift', ['consumable', 'gift'])]);
        assert.equal(verb(state, game, 'g1', 'give').reason, 'Nobody here to give it to');
        state = commit(state, [{ type: 'scene.updated', turn: state.turn, data: { scene: { npcsPresent: ['ada'] } } }], game);
        assert.equal(verb(state, game, 'g1', 'use').reason, 'Give it to someone');
        const before = state.npcs.ada.disposition;
        const given = act(state, game, { verb: 'give', itemKey: 'g1', npc: 'ada' });
        assert.equal(given.outcome.result, 'applied');
        assert.equal(given.state.npcs.ada.disposition, before + 1);
        const again = act(given.state, game, { verb: 'give', itemKey: 'g2', npc: 'ada' });
        assert.equal(again.outcome.result, 'refused');
        assert.equal(again.state.npcs.ada.disposition, before + 1);
        assert.ok(again.state.sheet.inventory.some(item => item.key === 'g2'), 'a refused gift stays in the bag');
        refusedWith('no_target', () => actOnItem(again.state, game, { verb: 'give', itemKey: 'g2', npc: 'martin', requestId: 'm' }));
    });

    it('combining two stock items makes one; a wrong pairing gets a dry refusal, and three wrong tries end the fiddling', () => {
        const { game, state: start } = adventureGame();
        let state = grant(start, game, [
            { key: 'rope', name: 'Tarred rope', tags: ['tool'] },
            { key: 'hook', name: 'Iron hook', tags: ['tool'] },
            { key: 'glass', name: 'Brass spyglass', tags: ['tool'] },
            { key: 'coat', name: 'Oilskin coat', tags: ['clothing'] },
        ]);
        const made = act(state, game, { verb: 'combine', itemKey: 'rope', withKey: 'hook' });
        assert.equal(made.outcome.result, 'matched');
        assert.equal(made.outcome.made, 'Grappling line');
        const keys = made.state.sheet.inventory.map(item => item.key);
        assert.ok(!keys.includes('rope') && !keys.includes('hook'), 'both parts are used up');
        const line = made.state.sheet.inventory.find(item => item.name === 'Grappling line');
        assert.deepEqual(line.bonus, { skill: 'athletics', value: 5 });
        assert.equal(made.state.adventure.quick.used, 0, 'combining is not a quick use');
        state = made.state;
        for (let wrong = 1; wrong <= 3; wrong++) {
            const out = act(state, game, { verb: 'combine', itemKey: 'glass', withKey: 'coat' });
            assert.equal(out.outcome.result, 'no-match');
            assert.ok(REFUSALS.includes(out.outcome.line));
            state = out.state;
            assert.equal(state.adventure.quick.wrong, wrong);
        }
        assert.deepEqual(verb(state, game, 'glass', 'combine'), { id: 'combine', enabled: false, reason: FIDDLING_LINE });
        refusedWith('item_unavailable', () => actOnItem(state, game, { verb: 'combine', itemKey: 'glass', withKey: 'coat', requestId: 'f' }));
        assert.equal(verb(nextTurn(state, game).state, game, 'glass', 'combine').enabled, true, 'the tries come back next turn');
    });

    it('keeps eight gear slots; extra gear is left behind and key items past twelve still go in the pockets', () => {
        const { game, state: start } = adventureGame();
        const gear = Array.from({ length: INVENTORY_SLOTS + 1 }, (_, n) => ({ key: `g${n}`, name: `Crate ${n}`, tags: ['tool'] }));
        const keys = Array.from({ length: POCKETS_MAX + 1 }, (_, n) => ({ key: `k${n}`, name: `Brass key ${n}`, tags: ['key'], kind: 'key' }));
        const state = grant(start, game, [...gear, ...keys]);
        assert.equal(state.sheet.inventory.length, INVENTORY_SLOTS);
        assert.deepEqual(state.adventure.leftBehind.map(item => item.name ?? item), [`Crate ${INVENTORY_SLOTS}`]);
        assert.equal(state.adventure.pockets.length, POCKETS_MAX + 1);
        assert.ok(state.adventure.pockets.some(item => item.key === `k${POCKETS_MAX}`), 'the thirteenth key item is kept');
        const lost = commit(state, [{ type: 'effects.applied', turn: state.turn, data: { stage: 'outcome', effects: [{ type: 'item.lose', key: 'k0' }] } }], game);
        assert.ok(lost.adventure.pockets.some(item => item.key === 'k0'), 'a gear stake never takes a key item');
        assert.equal(verb(lost, game, 'k0', 'use').reason, 'Show it, or use it on something');
    });

    it('waits for a settled table and for campaigns with the adventure rules', () => {
        const { game, state: start } = adventureGame();
        const state = grant(start, game, [tonic()], [{ type: 'health', value: -10 }]);
        const narrating = tm.choose(state, game, { seq: state.seq, choiceId: state.choices.offered[0].id }).after;
        refusedWith('not_settled', () => actOnItem(narrating, game, { verb: 'use', itemKey: 'tonic-1', requestId: 'n' }));
        const plain = newGame({ seedText: 'items' });
        const off = grant(plain.state, plain.game, [tonic()], [{ type: 'health', value: -10 }]);
        refusedWith('adventure_off', () => actOnItem(off, plain.game, { verb: 'use', itemKey: 'tonic-1', requestId: 'o' }));
        refusedWith('no_item', () => actOnItem(state, game, { verb: 'use', itemKey: 'nothing', requestId: 'z' }));
    });

    it('in a battle a fitting remedy heals the fighter, one quick use a round, and other items wait', () => {
        const { game, state: start } = adventureGame();
        let state = grant(start, game, [tonic('t1'), tonic('t2'), thing('steady', 'Calming tea', 'steady-3'), { key: 'rope', name: 'Tarred rope', tags: ['tool'] }]);
        state = startBattle({ game, state }, 'quay-wreckers');
        assert.equal(state.mode, 'battle');
        const fight = state.battle.frame === 'fight';
        const fitting = fight ? 't1' : 'steady';
        const hurt = structuredClone(state);
        const pc = hurt.battle.actors.pc;
        pc.hp = Math.max(1, pc.hp - 10);
        const out = act(hurt, game, { verb: 'use', itemKey: fitting });
        assert.equal(out.outcome.result, 'applied');
        assert.ok(out.state.battle.actors.pc.hp > pc.hp, 'the fighter heals in the battle');
        assert.equal(out.state.mode, 'battle');
        assert.equal(verb(out.state, game, 't2', 'use').reason, 'No quick use left this round');
        assert.equal(verb(out.state, game, 'rope', 'combine').reason, 'Not in the middle of a fight');
    });

    it('a primer in a battle seals the round\'s cards again, so the shown odds are the odds the check rolls', () => {
        const { game, state: start } = adventureGame();
        let state = grant(start, game, [thing('brew', 'Strong brew', 'boost-15'), thing('lucky', 'Lucky die', 'luck-die')]);
        state = startBattle({ game, state }, 'quay-wreckers');
        const before = structuredClone(state.choices);
        const checked = before.offered.filter(card => card.card && Number.isInteger(card.target));
        assert.ok(checked.length > 0, 'the round deals checked cards');
        assert.ok(checked.every(card => !card.modifiers.some(mod => String(mod.source).startsWith('primed:'))));
        const out = act(state, game, { verb: 'use', itemKey: 'brew' });
        assert.ok(out.resealed, 'the battle cards are sealed again');
        assert.equal(out.resealed.data.round, state.battle.round);
        const after = out.state;
        assert.deepEqual(after.choices.offered.map(card => card.id), before.offered.map(card => card.id), 'the same cards');
        assert.deepEqual(after.battle.deck, before.battle?.deck ?? state.battle.deck, 'no new deal');
        for (const card of after.choices.offered) {
            const old = before.offered.find(entry => entry.id === card.id);
            if (!Number.isInteger(old.target)) {
                assert.equal(card.target, old.target, `${card.id} has no check`);
                continue;
            }
            assert.ok(card.modifiers.some(mod => mod.source === 'primed:brew' && mod.value === 15), card.id);
            // +15, inside the target floor and ceiling.
            assert.ok(card.target > old.target && card.target <= Math.min(TARGET_MAX, old.target + 15), card.id);
            assert.ok(card.chance > old.chance, card.id);
        }
        assert.equal(resealOffered(after, game), null, 'the new numbers are what a fresh seal gives');
        // The check the round rolls is the check the card showed, and it spends the primer.
        const card = after.choices.offered.find(entry => Number.isInteger(entry.target) && entry.card?.type !== 'power');
        const chosen = tm.choose(after, game, { seq: after.seq, choiceId: card.id });
        const round = chosen.events.find(event => event.type === 'battle.round-resolved');
        const pcCheck = round.data.actions.find(action => action?.check && action.check.modifiers?.some(mod => mod.source === 'primed:brew'));
        assert.ok(pcCheck, 'the player\'s check carries the primer');
        assert.equal(pcCheck.check.target, card.target);
        const spent = commit(after, chosen.events, game);
        assert.deepEqual(spent.adventure.primed, []);
        // A luck die: the next round's cards carry the Edge, and the stale round's reseal is ignored.
        const told = commit(spent, tm.turnJob(spent, game).events, game);
        assert.equal(told.mode, 'battle', 'the fight goes on to round two');
        assert.equal(told.phase, 'awaiting-choice');
        assert.equal(told.battle.round, state.battle.round + 1);
        const lucky = act(told, game, { verb: 'use', itemKey: 'lucky' });
        const odds = lucky.state.choices.offered.filter(entry => Number.isInteger(entry.target));
        assert.ok(odds.length && odds.every(entry => entry.edge === 'edge'), 'the round\'s cards carry the Edge');
        const stale = commit(told, [{ ...out.resealed, data: { ...out.resealed.data, turn: told.turn, set: told.choices.set } }], game);
        assert.deepEqual(stale.choices.offered, told.choices.offered, 'an older round never changes this round\'s cards');
    });
});

async function startServer(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-items-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        request.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { accountRoot, root: featureRoot(accountRoot), url };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, data: type.includes('json') ? await response.json() : await response.text() };
}

const records = (root, id) => fs.readFileSync(campaignFile(campaignDir(root, id), 'events.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map(line => JSON.parse(line));

test('an item use through the real route heals, lists its verbs, replays safely and refuses a stale table', async t => {
    const srv = await startServer(t);
    const begun = await call(srv.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'short', character: { name: 'Pip', archetype: 'scout' }, accept: true,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.data));
    const id = begun.data.campaignId;
    await testing.idle();
    const loaded = loadCampaign(srv.root, id);
    const hurt = commitEvents(srv.root, id, loaded.state, [{
        type: 'effects.applied',
        turn: loaded.state.turn,
        data: { stage: 'item', effects: [{ type: 'item.add', item: tonic() }, { type: 'health', value: -12 }] },
    }], { campaign: loaded.campaign });

    const view = await call(srv.url, 'GET', `/campaigns/${id}`);
    const listed = view.data.state.adventure.items.find(item => item.key === 'tonic-1');
    assert.equal(listed.kind, 'remedy');
    assert.deepEqual(listed.verbs.map(entry => entry.id), ['use', 'combine', 'show', 'give', 'use-on']);
    assert.equal(listed.verbs[0].enabled, true);
    assert.ok(!JSON.stringify(view.data.state.adventure).includes('"sealed"'));

    const body = { seq: hurt.seq, requestId: 'use-1', verb: 'use', itemKey: 'tonic-1' };
    const used = await call(srv.url, 'POST', `/campaigns/${id}/item`, body);
    assert.equal(used.status, 200, JSON.stringify(used.data));
    assert.equal(used.data.result.result, 'applied');
    assert.equal(used.data.duplicate, false);
    assert.equal(used.data.state.sheet.health.now, Math.min(hurt.sheet.health.max, hurt.sheet.health.now + 8));
    assert.equal(used.data.state.adventure.quick.left, 0);
    const count = records(srv.root, id).length;

    const replay = await call(srv.url, 'POST', `/campaigns/${id}/item`, body);
    assert.equal(replay.status, 200, JSON.stringify(replay.data));
    assert.equal(replay.data.duplicate, true);
    assert.equal(records(srv.root, id).length, count, 'a replay writes nothing');

    const stale = await call(srv.url, 'POST', `/campaigns/${id}/item`, { ...body, requestId: 'use-2' });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code ?? stale.data.error, 'stale_seq');

    const unknown = await call(srv.url, 'POST', `/campaigns/${id}/item`, { ...body, seq: used.data.seq, requestId: 'use-3', verb: 'eat' });
    assert.equal(unknown.status, 400);
});
