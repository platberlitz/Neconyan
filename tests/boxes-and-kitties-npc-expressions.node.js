import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { ART_MANIFEST } from '../src/boxes-and-kitties/art/manifest.js';
import { getArtSearchIndex, matchCampaignArt, matchScenarioSprite } from '../src/boxes-and-kitties/art/match.js';
import { resolveActorArt } from '../public/scripts/boxes-and-kitties/shared/actor-art.js';

function syntheticIndex() {
    const base = {
        id: 'sc-crown-of-thistles-wil-harrow',
        chapter: 'genre-high-fantasy',
        kind: 'scenario-sprite',
        scenario: 'crown-of-thistles',
        names: ['wil harrow'],
        focus: { x: 50, y: 18, framing: 'standing' },
        asset: { id: 'sc-crown-of-thistles-wil-harrow', chapter: 'genre-high-fantasy' },
    };
    const pleased = {
        id: 'sc-crown-of-thistles-wil-harrow-pleased',
        chapter: 'genre-high-fantasy',
        kind: 'scenario-sprite-expression',
        asset: { id: 'sc-crown-of-thistles-wil-harrow-pleased', chapter: 'genre-high-fantasy', baseAssetId: base.id, expression: 'pleased' },
    };
    const foe = {
        id: 'sc-crown-of-thistles-hill-troll',
        chapter: 'genre-high-fantasy',
        kind: 'scenario-sprite',
        scenario: 'crown-of-thistles',
        names: ['hill troll'],
        focus: { x: 50, y: 20, framing: 'standing' },
        asset: { id: 'sc-crown-of-thistles-hill-troll', chapter: 'genre-high-fantasy' },
    };
    const foeStruck = {
        id: 'sc-crown-of-thistles-hill-troll-combat-struck',
        chapter: 'genre-high-fantasy',
        kind: 'scenario-sprite-expression',
        asset: { id: 'sc-crown-of-thistles-hill-troll-combat-struck', chapter: 'genre-high-fantasy', baseAssetId: foe.id, expression: 'combat-struck' },
    };
    const byKind = new Map([['scenario-sprite', [base, foe]]]);
    const scenarioExpressionsByBase = new Map([
        [base.id, new Map([['pleased', pleased]])],
        [foe.id, new Map([['combat-struck', foeStruck]])],
    ]);
    return { byKind, scenarioExpressionsByBase };
}

const EXPRESSIONS = [
    'pleased', 'smug', 'flustered', 'worried', 'shocked', 'wince', 'grim', 'thinking', 'laughing', 'proud', 'mourning',
    'combat-ready', 'combat-struck',
].sort();
const ASSET = 'api/boxes-and-kitties/art/asset/';
const WIL = 'sc-crown-of-thistles-wil-harrow';
const TROLL = 'sc-crown-of-thistles-hill-troll';
const PACK = new Set(['genre-high-fantasy']);
const CROWN = { id: 'camp-1', frozen: { genre: 'high-fantasy', scenario: { id: 'crown-of-thistles' }, gm: { id: 'beau', kind: 'bundled' } } };
const STORY_CAST_COUNTS = {
    'kneading-you': 6,
    'twelve-for-supper': 6,
    'the-pale-blue-envelope': 7,
    'noon-at-midnight': 6,
    'doors-at-six': 4,
    'the-parcel-for-nobody': 3,
};

describe('Boxes & Kitties prebuilt NPC expressions', () => {
    it('finds all 13 pictures of each of the 94 characters in the shipped manifest', () => {
        const cast = JSON.parse(fs.readFileSync(new URL('./fixtures/boxes-and-kitties/prebuilt-scenario-cast-94.json', import.meta.url), 'utf8'));
        const people = [...cast.preservedCrownOfThistles8, ...cast.newScenario86];
        const installedChapters = new Set(ART_MANIFEST.chapters.map(chapter => chapter.id));
        assert.equal(people.length, 94);
        const storyCast = Object.values(STORY_CAST_COUNTS).reduce((sum, count) => sum + count, 0);
        assert.equal(getArtSearchIndex().scenarioExpressionsByBase.size, 94 + storyCast + 9, 'including story casts and the nine Workroom portraits');
        for (const { name, scenarioId } of people) {
            const hit = matchScenarioSprite({ actor: { name }, scenarioId, installedChapters });
            assert.deepEqual(Object.keys(hit.expressions ?? {}).sort(), EXPRESSIONS, `${scenarioId}: ${name}`);
            for (const [expression, url] of Object.entries(hit.expressions)) assert.equal(url, `${ASSET}${hit.assetId}-${expression}`);
        }
    });

    it('finds the neutral picture and all expected expressions for every story-pack character', () => {
        const { people } = JSON.parse(fs.readFileSync(new URL('../scripts/boxes-and-kitties-pack-details.json', import.meta.url), 'utf8'));
        const feelings = EXPRESSIONS.filter(name => !name.startsWith('combat-'));
        assert.deepEqual(Object.fromEntries(Object.entries(people).map(([id, cast]) => [id, cast.length])), STORY_CAST_COUNTS);
        for (const [scenarioId, cast] of Object.entries(people)) {
            const expected = scenarioId === 'the-pale-blue-envelope' ? EXPRESSIONS : feelings;
            for (const { id, name, head, neutralSuffix = '' } of cast) {
                const chapter = `story-${scenarioId}`;
                const neutral = `${id}${neutralSuffix}`;
                const hit = matchScenarioSprite({ actor: { name }, scenarioId, installedChapters: new Set([chapter]) });
                assert.equal(hit.assetId, neutral);
                assert.equal(hit.url, `${ASSET}${neutral}`);
                assert.deepEqual(Object.keys(hit.expressions ?? {}).sort(), expected, name);
                for (const expression of expected) assert.equal(hit.expressions[expression], `${ASSET}${id}-${expression}`, `${name}: ${expression}`);
                const rows = ART_MANIFEST.assets.filter(asset => asset.id === neutral || asset.baseAssetId === neutral);
                assert.deepEqual(rows.map(row => row.id).sort(), [neutral, ...expected.map(expression => `${id}-${expression}`)].sort(), name);
                assert.ok(rows.every(row => row.chapter === chapter), `${name} stays in their story pack`);
                assert.ok(rows.every(row => row.head.top === head.top && row.head.h === head.h), `${name} keeps one size and place`);
                assert.equal(matchScenarioSprite({ actor: { name }, scenarioId, installedChapters: new Set(['covers-stories']) }), null);
            }
        }
    });

    it('gives every face the same saved head box, so a figure keeps its size and place', () => {
        const { actorSprites, actorFocus } = matchCampaignArt({
            campaign: CROWN, state: { cast: { wil: { id: 'wil', name: 'Wil Harrow' } } }, installedChapters: PACK,
        });
        assert.equal(actorSprites['cast:wil'], `${ASSET}${WIL}`);
        assert.ok(actorFocus['cast:wil'].headH > 0);
        for (const expression of EXPRESSIONS.filter(name => !name.startsWith('combat'))) {
            assert.equal(actorSprites[`cast:wil:${expression}`], `${ASSET}${WIL}-${expression}`);
            assert.deepEqual(actorFocus[`cast:wil:${expression}`], actorFocus['cast:wil'], expression);
        }
    });

    it('lists combat pictures only for people a fight can need, since the browser fetches those at once', () => {
        const combat = (state) => {
            const { actorSprites, actorFocus } = matchCampaignArt({ campaign: CROWN, state, installedChapters: PACK });
            const slots = Object.keys(actorSprites).filter(slot => /^(?:cast|party|enemy):.+:combat/.test(slot)).sort();
            for (const slot of slots) assert.deepEqual(actorFocus[slot], actorFocus[slot.replace(/:combat.*/, '')], slot);
            return slots;
        };
        const party = { active: ['wil'], members: { wil: { id: 'wil', name: 'Wil Harrow' } } };
        assert.deepEqual(combat({ cast: { wil: { id: 'wil', name: 'Wil Harrow' } } }), []);
        assert.deepEqual(combat({ party }), ['party:wil:combat-ready']);
        const actors = { wil: { id: 'wil', name: 'Wil Harrow', side: 'party', hp: 9, hpMax: 10 }, troll: { id: 'troll', name: 'Hill Troll', side: 'foe', hp: 9, hpMax: 10 } };
        assert.deepEqual(combat({ party, battle: { actors } }), ['enemy:troll:combat-ready', 'enemy:troll:combat-struck', 'party:wil:combat-ready', 'party:wil:combat-struck']);
    });

    it('shows combat faces in battle by health, and the neutral face again afterwards', () => {
        const face = (troll, wil, { closing = false, installedChapters = PACK } = {}) => {
            const battle = {
                actors: {
                    troll: { id: 'troll', name: 'Hill Troll', side: 'foe', kind: 'enemy', hpMax: 10, ...troll },
                    wil: { id: 'wil', name: 'Wil Harrow', side: 'party', kind: 'member', hpMax: 10, ...wil },
                },
            };
            const art = matchCampaignArt({
                campaign: CROWN,
                state: {
                    party: { active: ['wil'], members: { wil: { id: 'wil', name: 'Wil Harrow' } } },
                    ...(closing ? { current: { battleClose: { snapshot: battle } } } : { battle }),
                },
                installedChapters,
            });
            const view = { art, state: { party: { members: [{ id: 'wil', name: 'Wil Harrow' }] } } };
            const show = (actor, expression = '') => resolveActorArt(view, actor, { battle: true, expression }).url.split('/').pop();
            return { troll: show(battle.actors.troll), wil: show(battle.actors.wil), says: show(battle.actors.wil, 'neutral'), smug: show(battle.actors.troll, 'smug') };
        };
        // The healthy troll's raised club pushes its face out of the battle frame, so it keeps the neutral picture.
        assert.deepEqual(face({ hp: 10 }, { hp: 5 }), { troll: TROLL, wil: `${WIL}-combat-ready`, says: WIL, smug: `${TROLL}-smug` });
        assert.deepEqual(face({ hp: 4 }, { hp: 9, downed: { dying: 1 } }), { troll: `${TROLL}-combat-struck`, wil: `${WIL}-combat-struck`, says: WIL, smug: `${TROLL}-smug` });
        assert.equal(face({ hp: 0 }, { hp: 9 }, { closing: true }).troll, `${TROLL}-combat-struck`);
        assert.equal(face({ hp: 9 }, { hp: 9 }, { installedChapters: new Set() }).wil, '');

        const after = matchCampaignArt({
            campaign: CROWN, state: { party: { active: ['wil'], members: { wil: { id: 'wil', name: 'Wil Harrow' } } } }, installedChapters: PACK,
        });
        assert.equal(after.actorSprites['party:wil'], `${ASSET}${WIL}`);
    });

    it('keeps the neutral picture only for the guard poses the battle card cuts through the face', () => {
        const kept = { ready: [], struck: [] };
        for (const base of ART_MANIFEST.assets.filter(asset => asset.kind === 'scenario-sprite-expression' && asset.expression === 'combat-ready')) {
            for (const [pose, hp] of [['ready', 10], ['struck', 4]]) {
                const { actorSprites } = matchCampaignArt({
                    campaign: { ...CROWN, frozen: { ...CROWN.frozen, scenario: { id: base.scenario } } },
                    state: { battle: { actors: { foe: { id: 'foe', name: base.names[0], side: 'foe', kind: 'enemy', hp, hpMax: 10 } } } },
                    installedChapters: new Set([base.chapter]),
                });
                const shown = actorSprites['enemy:foe'];
                if (shown === `${ASSET}${base.baseAssetId}`) kept[pose].push(base.baseAssetId);
                else assert.equal(shown, `${ASSET}${base.baseAssetId}-combat-${pose}`);
            }
        }
        assert.deepEqual(kept.ready.sort(), ['sc-ashfall-road-sparrow', TROLL, 'sc-salt-and-thunder-mister-barnacle']);
        assert.deepEqual(kept.struck, []);
    });

    it('attaches installed expression variants without altering base neutral matching', () => {
        const index = syntheticIndex();
        const hit = matchScenarioSprite({
            actor: { name: 'Wil Harrow' },
            scenarioId: 'crown-of-thistles',
            installedChapters: new Set(['genre-high-fantasy']),
            useArtPacks: true,
            index,
        });
        assert.equal(hit.assetId, 'sc-crown-of-thistles-wil-harrow');
        assert.deepEqual(hit.expressions, {
            pleased: 'api/boxes-and-kitties/art/asset/sc-crown-of-thistles-wil-harrow-pleased',
        });

        const noneInstalled = matchScenarioSprite({
            actor: { name: 'Wil Harrow' },
            scenarioId: 'crown-of-thistles',
            installedChapters: new Set(),
            useArtPacks: true,
            index,
        });
        assert.equal(noneInstalled, null);
    });

    it('populates actorSprites expression slots in matchCampaignArt and resolves them in resolveActorArt', () => {
        const index = syntheticIndex();
        const matched = matchCampaignArt({
            campaign: {
                id: 'camp-1',
                frozen: {
                    genre: 'high-fantasy',
                    scenario: { id: 'crown-of-thistles' },
                    gm: { id: 'beau', kind: 'bundled' },
                },
            },
            state: {
                cast: { wil: { id: 'wil', name: 'Wil Harrow' } },
                battle: { enemies: [{ id: 'troll', name: 'Hill Troll' }] },
            },
            installedChapters: new Set(['genre-high-fantasy']),
            useArtPacks: true,
            artIndex: index,
        });
        assert.equal(matched.actorSprites['cast:wil'], 'api/boxes-and-kitties/art/asset/sc-crown-of-thistles-wil-harrow');
        assert.equal(matched.actorSprites['cast:wil:pleased'], 'api/boxes-and-kitties/art/asset/sc-crown-of-thistles-wil-harrow-pleased');
        assert.equal(matched.actorSprites['enemy:troll:combat-struck'], 'api/boxes-and-kitties/art/asset/sc-crown-of-thistles-hill-troll-combat-struck');

        const view = { art: matched, cast: { members: [{ id: 'wil', name: 'Wil Harrow' }] } };
        const pleased = resolveActorArt(view, { id: 'wil', name: 'Wil Harrow', role: 'cast' }, { expression: 'pleased' });
        assert.equal(pleased.url, '/api/boxes-and-kitties/art/asset/sc-crown-of-thistles-wil-harrow-pleased');
        assert.deepEqual(pleased.focal, { x: 50, y: 18, framing: 'standing' });

        const missingExpr = resolveActorArt(view, { id: 'wil', name: 'Wil Harrow', role: 'cast' }, { expression: 'shocked' });
        assert.equal(missingExpr.url, '/api/boxes-and-kitties/art/asset/sc-crown-of-thistles-wil-harrow');

        const foeHit = resolveActorArt(view, { id: 'troll', name: 'Hill Troll', side: 'foe' }, { expression: 'combat-struck' });
        assert.equal(foeHit.url, '/api/boxes-and-kitties/art/asset/sc-crown-of-thistles-hill-troll-combat-struck');
        assert.deepEqual(foeHit.focal, { x: 50, y: 20, framing: 'standing' });

        // Manual overrides always beat pack expressions (matching applyCampaignAssetOverrides).
        const customUrl = '/api/boxes-and-kitties/campaigns/aaaaaaaaaaaaaaaaaaaa/cast/c-0123456789abcdef0123/portrait';
        const overridden = resolveActorArt({
            ...view,
            art: {
                ...matched,
                actorSprites: {
                    ...matched.actorSprites,
                    'cast:wil': customUrl,
                },
                assignedSlots: { 'cast:wil': { url: customUrl } },
            },
        }, { id: 'wil', name: 'Wil Harrow', role: 'cast' }, { expression: 'pleased' });
        assert.equal(overridden.source, 'override');
        assert.equal(overridden.url, customUrl);
    });
});
