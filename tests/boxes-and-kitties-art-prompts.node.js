import test from 'node:test';
import assert from 'node:assert/strict';

import { buildSceneBackgroundPrompt, buildSpritePrompt } from '../src/boxes-and-kitties/art/qig.js';
import { matchCampaignArt } from '../src/boxes-and-kitties/art/match.js';
import { GENRES } from '../src/boxes-and-kitties/genres.js';

const SUMERU = {
    id: 'cmp-sumeru',
    frozen: {
        schema: 2,
        worldMode: 'custom',
        rulesKit: 'open-table',
        stylePack: null,
        genre: 'open-table',
        wardrobeGenre: null,
        scenario: { id: 'scn-sumeru', source: 'custom' },
        gm: { kind: 'house', id: 'beau', companion: 'beau' },
    },
};
const WORLD = {
    public: {
        title: 'Sumeru City',
        setting: 'A rainforest city of scholars built into the roots of a vast sacred tree.',
    },
    sealed: { locations: [{ id: 'loc-akademiya', name: 'The Akademiya' }] },
};
const STATE = { scene: { location: 'loc-akademiya', locationName: 'The Akademiya', title: 'Late lecture' } };

const PACK_WORDS = Object.values(GENRES).flatMap(pack => [pack.id, pack.label]).filter(Boolean);

test('a custom world draws its own place, never a genre pack', () => {
    const bg = buildSceneBackgroundPrompt({ campaign: SUMERU, world: WORLD, state: STATE });
    assert.doesNotMatch(bg.prompt, /Akademiya|Sumeru|Late lecture/, 'a name in the prompt can end up painted');
    assert.match(bg.prompt, /sacred tree/);
    for (const word of [...PACK_WORDS, 'open-table', 'Open Table', 'cozy tabletop fantasy']) {
        assert.ok(!bg.prompt.includes(word), `background prompt borrowed '${word}'`);
    }
});

test('a custom world sprite uses the world setting, never a genre pack', () => {
    const sprite = buildSpritePrompt({
        campaign: SUMERU,
        world: WORLD,
        actorName: 'Nahida',
        actorRole: 'Dendro Archon',
        expression: 'curious',
    });
    assert.match(sprite.prompt, /Nahida \(Dendro Archon\)/);
    assert.match(sprite.prompt, /sacred tree/);
    assert.doesNotMatch(sprite.prompt, /Sumeru/);
    for (const word of [...PACK_WORDS, 'open-table', 'Open Table', 'cozy tabletop fantasy']) {
        assert.ok(!sprite.prompt.includes(word), `sprite prompt borrowed '${word}'`);
    }
});

test('a pack campaign still names its genre in prompts', () => {
    const noir = { frozen: { genre: 'noir-detective', scenario: { id: 'x' } } };
    const bg = buildSceneBackgroundPrompt({ campaign: noir, world: WORLD, state: STATE });
    assert.match(bg.prompt, /Genre and mood: noir-detective\./);
});

test('a custom world with packs installed shows a neutral stage, no pack portraits and the classic GM', () => {
    const chapters = new Set(['gm', 'covers', ...Object.keys(GENRES).map(id => `genre-${id}`)]);
    const art = matchCampaignArt({
        campaign: SUMERU,
        state: {
            ...STATE,
            party: { active: ['ally-1'], reserve: [], members: { 'ally-1': { id: 'ally-1', name: 'Tighnari', role: 'ally' } } },
            cast: [{ id: 'npc-1', name: 'Alhaitham', role: 'scribe' }],
        },
        world: WORLD,
        installedChapters: chapters,
        useArtPacks: true,
    });
    assert.equal(art.sceneBg, null);
    assert.equal(art.sceneBgSource, 'none');
    assert.equal(art.cover, null);
    const borrowed = Object.keys(art.actorSprites ?? {}).filter(key => !key.startsWith('gm:'));
    assert.deepEqual(borrowed, []);
    for (const url of Object.values(art.actorSprites ?? {})) {
        assert.ok(!/noir|detective|fedora/i.test(String(url)), `GM wears a pack outfit: ${url}`);
    }
});
