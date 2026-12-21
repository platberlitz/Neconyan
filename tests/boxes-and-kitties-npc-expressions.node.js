import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { matchCampaignArt, matchScenarioSprite } from '../src/boxes-and-kitties/art/match.js';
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
        baseId: base.id,
        expression: 'pleased',
        chapter: 'genre-high-fantasy',
        kind: 'scenario-sprite-expression',
        asset: { id: 'sc-crown-of-thistles-wil-harrow-pleased', chapter: 'genre-high-fantasy' },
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
        baseId: foe.id,
        expression: 'combat-struck',
        chapter: 'genre-high-fantasy',
        kind: 'scenario-sprite-expression',
        asset: { id: 'sc-crown-of-thistles-hill-troll-combat-struck', chapter: 'genre-high-fantasy' },
    };
    const byKind = new Map([['scenario-sprite', [base, foe]]]);
    const scenarioExpressionsByBase = new Map([
        [base.id, new Map([['pleased', pleased]])],
        [foe.id, new Map([['combat-struck', foeStruck]])],
    ]);
    return { byKind, scenarioExpressionsByBase };
}

describe('Boxes & Kitties prebuilt NPC expressions', () => {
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
