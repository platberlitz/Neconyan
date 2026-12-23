import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { HOUSE_BONDS, houseBond } from '../src/boxes-and-kitties/content/kamige-house-bonds.js';
import { bondContext, bondLines } from '../src/boxes-and-kitties/prompts/kamige-bonds.js';
import { createAvatar, GM_AVATAR_ID, hostMissing } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { KAMIGE_TABLES } from '../src/boxes-and-kitties/rules/tables/kamige-v1.js';
import { publicKamige } from '../src/boxes-and-kitties/store/public-kamige.js';
import { authoredKamige, kamigeSkeleton } from '../src/boxes-and-kitties/worldgen/kamige.js';
import { newKamige, nextCard, playKamige } from './boxes-and-kitties-kamige-fixture.js';

const GMS = { beau: 'Beau', bella: 'Bella', 'mecha-kris': 'Mecha-Kris' };
const INPUT = {
    genreId: 'cosy-mystery',
    premise: { setting: 'A small harbour town.', playerRole: 'The new shopkeeper.', objective: 'Keep the shop.', threat: 'The lease.' },
    title: 'The Test Shop',
    pitch: 'A shop to keep.',
    seed: 'kamige-house',
    intensity: 'mild',
};
const PLAIN = authoredKamige(INPUT, {}, null, { lengthId: 'standard' }).world;

/** The stock story with a house Game Master as one of the people to follow. */
function withHost(id, { gm = { id, name: GMS[id] }, edit = () => {} } = {}) {
    const [other] = PLAIN.sealed.cast;
    const people = [{ id: GM_AVATAR_ID, name: GMS[id] }, { id: other.id, name: other.name }];
    const written = structuredClone(kamigeSkeleton({ lengthId: 'standard', people, places: PLAIN.sealed.locations.map(place => place.id) }));
    const { person, route } = houseBond(id, { meters: written.meters });
    written.people = { [GM_AVATAR_ID]: person };
    if (gm) written.gm = gm;
    written.routes.routes.find(entry => entry.npc === GM_AVATAR_ID).when = route.when;
    for (const scene of written.chart.scenes.filter(entry => entry.kind === 'free-time')) {
        const option = scene.decisions[0].options.find(entry => entry.id === GM_AVATAR_ID);
        if (!option) continue;
        option.npc = GM_AVATAR_ID;
        scene.present = [...new Set([...scene.present, GM_AVATAR_ID])];
    }
    edit(written);
    return authoredKamige(INPUT, {}, written, { lengthId: 'standard' });
}

function begin(world, id) {
    const play = newKamige({ world, lengthId: 'standard', tierId: 'housecat' });
    const avatar = createAvatar({ id, displayName: GMS[id], avatarNpc: {} }, { tierId: 'housecat', genreId: 'cosy-mystery' });
    play.state = play.step(play.state, [{ type: 'avatar.joined', turn: play.state.turn, data: { avatar } }]);
    return play;
}

const follow = world => (cards, state) => nextCard(state, world, answers => answers.find(card => card.decision.option === GM_AVATAR_ID)
    ?? answers.find(card => card.decision.option === 'stay') ?? answers.at(-1));

describe('House bonds', () => {
    for (const id of Object.keys(GMS)) {
        it(`follows ${GMS[id]} to the end of their own route`, () => {
            const built = withHost(id);
            assert.deepEqual(built.errors, []);
            const play = playKamige(begin(built.world, id), follow(built.world));
            assert.equal(play.state.kamige.route, GM_AVATAR_ID);
            assert.equal(play.log.find(entry => entry.type === 'ending.triggered').data.id, `end-${GM_AVATAR_ID}-good`);
            const opened = play.log.filter(entry => entry.type === 'heart.opened').map(entry => entry.data.event);
            assert.deepEqual(opened, HOUSE_BONDS[id].events.slice(0, opened.length).map(entry => entry.id));
            assert.ok(opened.length >= 2, opened.join());
        });
    }

    it('needs to be told which Game Master a story bonds', () => {
        const { ok, errors } = withHost('beau', { gm: null });
        assert.equal(ok, false);
        assert.ok(errors.some(error => /npc-gm-avatar:person-unknown/.test(error)), errors.join());
    });

    it('begins only with the Game Master the story bonds', () => {
        const { world } = withHost('beau');
        assert.equal(hostMissing(world, 'beau'), null);
        assert.equal(hostMissing(world, 'bella'), 'Beau');
        assert.equal(hostMissing(PLAIN, 'bella'), null);
    });

    it('only lets a heart event reveal that person\'s own tastes', () => {
        const { errors } = withHost('beau', { edit: written => {
            written.people[GM_AVATAR_ID].events[0].effects.push({ type: 'bond.reveal', npc: GM_AVATAR_ID, like: 'reckless' });
        } });
        assert.ok(errors.some(error => /beau-rehearsal:effects/.test(error)), errors.join());
    });

    it('shows and briefs the Game Master once, in their own words', () => {
        const { world } = withHost('mecha-kris');
        const play = begin(world, 'mecha-kris');
        const scene = publicKamige(play.state, world).bonds.filter(bond => bond.npc === GM_AVATAR_ID);
        assert.equal(scene.length, 1);
        const lines = bondLines(bondContext(play.state, world, { id: GM_AVATAR_ID, name: 'Mecha-Kris' }));
        assert.equal(lines.filter(line => line.startsWith('Mecha-Kris and the player character')).length, 1);
        assert.ok(lines.some(line => line.includes(HOUSE_BONDS['mecha-kris'].lines.stranger)));
    });

    it('ends the Game Master\'s bond scenes when the Game Master dies', () => {
        const { world } = withHost('beau');
        const play = begin(world, 'beau');
        play.state = play.step(play.state, [{ type: 'avatar.harmed', turn: play.state.turn, data: { now: 0, alive: false } }]);
        assert.equal(play.state.avatar.alive, false);
        assert.equal(play.state.npcs[GM_AVATAR_ID].alive, false);
    });

    it('drops the Trust half where a story has no Trust', () => {
        const { route, person } = houseBond('beau', { meters: [{ id: 'love', name: 'Love', role: 'closeness' }] });
        assert.deepEqual(route.when, { all: [{ stage: true, npc: GM_AVATAR_ID, op: '>=', value: 'friendly' }] });
        assert.deepEqual(person.start, { love: 0 });
        assert.ok(person.events.flatMap(entry => entry.effects).every(effect => effect.type !== 'meter.add' || effect.meter === 'love'));
    });

    it('names the player as Bella would, or not at all', () => {
        const meters = [{ id: 'heart', role: 'closeness' }];
        assert.match(houseBond('bella', { meters, address: 'my lady' }).person.lines.close, /^That was competent, my lady\./);
        assert.match(houseBond('bella', { meters }).person.lines.close, /^That was competent\./);
    });

    it('keeps each voice', () => {
        const kaomoji = /[(（][^()（）a-z]*[^\x20-\x7e][^()（）a-z]*[)）]/;
        const stages = [...KAMIGE_TABLES.stages, ...KAMIGE_TABLES.coldStages].map(stage => stage.id).sort();
        for (const [id, sheet] of Object.entries(HOUSE_BONDS)) {
            assert.deepEqual(Object.keys(sheet.lines).sort(), stages, id);
            for (const line of Object.values(sheet.lines)) assert.equal(kaomoji.test(line), id === 'beau', `${id}: ${line}`);
            assert.ok(!JSON.stringify(sheet).includes('\u2014'), id);
        }
        const kris = Object.values(HOUSE_BONDS['mecha-kris'].lines).join(' ');
        assert.match(kris, /\b(shit|hell|damn|fuck)/i);
        assert.doesNotMatch(Object.values(HOUSE_BONDS.bella.lines).join(' '), /\b(shit|fuck)/i);
    });
});
