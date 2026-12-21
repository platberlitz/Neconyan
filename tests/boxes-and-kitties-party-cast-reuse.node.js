/* global globalThis */
/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-party-reuse-'));
globalThis.DATA_ROOT = dataRoot;
process.on('exit', () => fs.rmSync(dataRoot, { recursive: true, force: true }));

const { beginEvents } = await import('../src/boxes-and-kitties/rules/battle-flow.js');
const { allyMember, buildMember } = await import('../src/boxes-and-kitties/rules/party.js');
const { resolvePartyCastLink } = await import('../src/boxes-and-kitties/party-cast-link.js');
const { applyCampaignAssetOverrides, WORKSHOP_FACES } = await import('../src/boxes-and-kitties/art/store.js');
const { faceSlot } = await import('../src/boxes-and-kitties/art/library.js');
const { findMissingSpriteTarget } = await import('../src/boxes-and-kitties/art/queue.js');
const { travellingAlliesFor } = await import('../src/boxes-and-kitties/prompts/context.js');
const { resolveActorArt } = await import('../public/scripts/boxes-and-kitties/shared/actor-art.js');
const { createCampaign, loadCampaign } = await import('../src/boxes-and-kitties/store/campaign-store.js');
const { workshopRoster } = await import('../src/boxes-and-kitties/service.js');

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const AID = n => {
    let x = n;
    let s = '';
    for (let i = 0; i < 20; i++) {
        s = B32[x % 32] + s;
        x = Math.floor(x / 32);
    }
    return s;
};
const STARTERS = [
    { id: 'alhaitham', name: 'Alhaitham', role: 'starter', archetype: 'striker', avatar: 'alhaitham.png' },
    { id: 'cyno', name: 'Cyno', role: 'starter', archetype: 'support', avatar: 'cyno.png' },
    { id: 'kaveh', name: 'Kaveh', role: 'starter', archetype: 'controller', avatar: 'kaveh.png' },
    { id: 'tighnari', name: 'Tighnari', role: 'starter', archetype: 'striker', avatar: 'tighnari.png' },
    { id: 'wanderer', name: 'Wanderer', role: 'starter', archetype: 'support', avatar: 'wanderer.png' },
];

function makePreparedAssets(campaignId, includeAutoCyno = true) {
    const assets = {};
    const manifest = [];
    let counter = 1;
    for (const starter of STARTERS) {
        for (const face of WORKSHOP_FACES) {
            const assetId = AID(counter++);
            const url = `/api/boxes-and-kitties/campaigns/${campaignId}/assets/${assetId}`;
            const slot = faceSlot(`cast:${starter.id}`, face);
            assets[slot] = {
                assetId,
                url,
                source: 'qig',
                auto: false,
                focalX: 50,
                focalY: 20,
            };
            manifest.push({ id: assetId, url, slot, source: 'qig' });
        }
    }
    if (includeAutoCyno) {
        const autoId = AID(counter++);
        const url = `/api/boxes-and-kitties/campaigns/${campaignId}/assets/${autoId}`;
        assets['party:cyno'] = {
            assetId: autoId,
            url,
            source: 'qig',
            auto: true,
            focalX: 50,
            focalY: 22,
        };
        manifest.push({ id: autoId, url, slot: 'party:cyno', source: 'qig' });
    }
    return { assets, manifest };
}

test('new party starter records persist castId from cast lead', () => {
    const built = buildMember({ id: 'cyno', name: 'Cyno', role: 'support', castId: 'cyno' });
    assert.equal(built.castId, 'cyno');
    const withoutCast = buildMember({ id: 'stranger', name: 'Stranger', role: 'striker' });
    assert.equal('castId' in withoutCast, false);

    const ally = allyMember({ id: 'kaveh', name: 'Kaveh', castId: 'kaveh', role: 'controller' });
    assert.equal(ally.castId, 'kaveh');

    const events = beginEvents(
        { turn: 1 },
        { campaignId: 'c-new-begin', seed: 'seed-1', tierId: 'housecat', genreId: 'high-fantasy', world: { cast: [] } },
        { leads: [{ id: 'alhaitham', name: 'Alhaitham' }, { id: 'cyno', name: 'Cyno' }] },
    );
    const joined = events.filter(e => e.type === 'ally.joined').map(e => e.data.member);
    assert.equal(joined.length, 2);
    assert.equal(joined[0].castId, 'alhaitham');
    assert.equal(joined[1].castId, 'cyno');
});

test('resolvePartyCastLink enforces strict declared-link-first and never matches by name', () => {
    const cast = [
        { id: 'aria-a', name: 'Aria', role: 'starter' },
        { id: 'aria-b', name: 'Aria', role: 'starter' },
        { id: 'cyno', name: 'Cyno', role: 'starter' },
    ];
    // Legacy save with matching frozen id
    assert.equal(resolvePartyCastLink({ id: 'cyno', name: 'Cyno' }, cast)?.id, 'cyno');
    // Declared valid castId always wins
    assert.equal(resolvePartyCastLink({ id: 'aria-a', castId: 'aria-b', name: 'Aria' }, cast)?.id, 'aria-b');
    // Conflicting declared castId never falls back to id or name
    assert.equal(resolvePartyCastLink({ id: 'cyno', castId: 'missing-card', name: 'Cyno' }, cast), null);
    // Different id with same name never links by name
    assert.equal(resolvePartyCastLink({ id: 'aria-c', name: 'Aria' }, cast), null);
    // House GM never matches a cast card
    assert.equal(resolvePartyCastLink({ id: 'cyno', gm: 'beau', name: 'Beau' }, cast), null);
});

test('existing save with 5 unlinked starters deduplicates in Workshop, preserves auto art, resolves 14/14 sprites, and queues zero duplicates', async () => {
    const acctRoot = path.join(dataRoot, 'acct-reuse');
    const root = path.join(acctRoot, 'boxes-and-kitties');
    fs.mkdirSync(root, { recursive: true });
    const campaignId = 'abcdefghijklmnopqrst';

    const { assets, manifest } = makePreparedAssets(campaignId, true);
    const members = {};
    for (const starter of STARTERS) {
        // Legacy save: NO castId on party members!
        members[starter.id] = { id: starter.id, name: starter.name, role: starter.archetype };
    }

    const campaign = createCampaign(root, {
        id: campaignId,
        title: 'Reuse Test',
        frozen: {
            genre: 'high-fantasy',
            gm: { id: 'beau', kind: 'bundled', name: 'Beau' },
            pc: { name: 'Kris' },
        },
        world: { cast: [], locations: [] },
        cast: { members: STARTERS },
        initialState: {
            turn: 1,
            act: 1,
            mode: 'story',
            status: 'active',
            clocks: { extra: {} },
            met: [],
            party: { active: STARTERS.map(s => s.id), reserve: [], members },
            assets,
            assetsManifest: manifest,
            table: { useArtPacks: false },
        },
    });

    const roster = await workshopRoster(acctRoot, { campaignId: campaign.id });
    const partyPeople = roster.groups.find(g => g.id === 'party')?.people || [];
    const castPeople = roster.groups.find(g => g.id === 'cast')?.people || [];

    // Zero duplication: all 5 appear ONLY under party, none duplicated under supporting cast.
    const starterParty = partyPeople.filter(p => STARTERS.some(s => p.key === `party:${s.id}`));
    assert.equal(starterParty.length, 5, 'all 5 starters must appear under Party');
    assert.equal(castPeople.length, 0, 'prepared starters must not be duplicated under Supporting cast');
    for (const p of starterParty) {
        assert.equal(p.have, 14, `${p.key} should show 14/14 prepared sprites (got ${p.have})`);
        assert.equal(Object.keys(p.faces).length, 14);
        assert.ok(p.faces.neutral?.url, `${p.key} should keep prepared neutral face`);
        assert.equal(p.lib?.kind, 'character', `${p.key} should keep character Library link`);
    }

    // Saved auto duplicate for Cyno is NOT deleted from disk.
    const loaded = loadCampaign(root, campaignId);
    const saved = loaded.state;
    assert.ok(saved.assets['party:cyno']?.assetId, 'auto duplicate stays preserved on disk');

    // Runtime art resolution prefers prepared non-auto cast:cyno:* over auto party:cyno.
    const baseArt = { actorSprites: {}, actorFocus: {}, useArtPacks: false };
    const { art: applied } = applyCampaignAssetOverrides({ state: saved, art: baseArt });
    assert.equal(applied.assignedSlots['party:cyno']?.auto, true);

    const viewObj = {
        state: saved,
        cast: { members: STARTERS },
        art: applied,
        frozen: { gm: { id: 'beau' } },
    };
    const cynoNeutral = resolveActorArt(viewObj, { id: 'cyno', name: 'Cyno', kind: 'party' });
    assert.equal(cynoNeutral.url, saved.assets['cast:cyno'].url);
    const cynoPleased = resolveActorArt(viewObj, { id: 'cyno', name: 'Cyno', kind: 'party' }, { expression: 'pleased' });
    assert.equal(cynoPleased.url, saved.assets['cast:cyno:pleased'].url);

    // Deliberate manual override on party:cyno wins on neutral, while pleased still reuses cast:cyno:pleased.
    const manualUrl = `/api/boxes-and-kitties/campaigns/${campaignId}/assets/${AID(999)}`;
    const manualAssets = {
        ...saved.assets,
        'party:cyno': {
            ...saved.assets['party:cyno'],
            assetId: AID(999),
            url: manualUrl,
            auto: false,
            source: 'upload',
        },
    };
    const manualState = { ...saved, assets: manualAssets };
    const { art: manualApplied } = applyCampaignAssetOverrides({ state: manualState, art: baseArt });
    const manualView = { ...viewObj, state: manualState, art: manualApplied };
    assert.equal(resolveActorArt(manualView, { id: 'cyno', name: 'Cyno', kind: 'party' }).url, manualUrl);
    assert.equal(
        resolveActorArt(manualView, { id: 'cyno', name: 'Cyno', kind: 'party' }, { expression: 'pleased' }).url,
        saved.assets['cast:cyno:pleased'].url,
    );

    // Queue sees all 5 starters as already covered by prepared cast art -> ZERO duplicate requests!
    const missing = findMissingSpriteTarget(root, campaignId, loaded.world, saved, loaded.campaign, { dataRoot });
    assert.equal(missing, null, `expected no duplicate sprite target to be queued, got ${JSON.stringify(missing)}`);

    // Prompt travellingAlliesFor exposes castId + fromLibraryCast on old saves.
    const allies = travellingAlliesFor(saved, loaded.world, { members: STARTERS });
    const cynoAlly = allies.find(a => a.memberId === 'cyno');
    assert.equal(cynoAlly?.castId, 'cyno');
    assert.equal(cynoAlly?.fromLibraryCast, true);
});

test('distinct same-name cast members keep completely isolated sprites', () => {
    const campaignId = 'bcdefghijklmnopqrstu';
    const cast = [
        { id: 'aria-1', name: 'Aria', role: 'starter' },
        { id: 'aria-2', name: 'Aria', role: 'starter' },
    ];
    const assets = {
        'cast:aria-1': { assetId: AID(1), url: `/api/boxes-and-kitties/campaigns/${campaignId}/assets/${AID(1)}`, source: 'qig', auto: false },
        'cast:aria-2': { assetId: AID(2), url: `/api/boxes-and-kitties/campaigns/${campaignId}/assets/${AID(2)}`, source: 'qig', auto: false },
    };
    const state = { party: { members: { 'aria-1': { id: 'aria-1', name: 'Aria' }, 'aria-2': { id: 'aria-2', name: 'Aria' } } }, assets };
    const { art } = applyCampaignAssetOverrides({ state, art: { actorSprites: {}, actorFocus: {}, useArtPacks: false } });
    const view = { state, cast: { members: cast }, art };
    assert.equal(resolveActorArt(view, { id: 'aria-1', name: 'Aria', kind: 'party' }).url, assets['cast:aria-1'].url);
    assert.equal(resolveActorArt(view, { id: 'aria-2', name: 'Aria', kind: 'party' }).url, assets['cast:aria-2'].url);
});

test('explicit conflicting castId never borrows cast:<party id>, and prepared neutral never masks an existing auto expression', () => {
    const campaignId = 'cdefghijklmnopqrstuv';
    const assets = {
        'cast:cyno': { assetId: AID(1), url: `/api/boxes-and-kitties/campaigns/${campaignId}/assets/${AID(1)}`, source: 'qig', auto: false },
        'party:cyno:pleased': { assetId: AID(2), url: `/api/boxes-and-kitties/campaigns/${campaignId}/assets/${AID(2)}`, source: 'qig', auto: true },
    };
    const conflictState = {
        party: { members: { cyno: { id: 'cyno', castId: 'other-missing-card', name: 'Cyno' } } },
        assets,
    };
    const { art: conflictArt } = applyCampaignAssetOverrides({ state: conflictState, art: { actorSprites: {}, actorFocus: {}, useArtPacks: false } });
    const conflictResolved = resolveActorArt({ state: conflictState, cast: { members: [{ id: 'cyno', name: 'Cyno' }] }, art: conflictArt }, { id: 'cyno', kind: 'party' });
    assert.equal(conflictResolved.url, '', 'conflicting castId must never fall back to cast:cyno');

    // Same member without conflicting castId: prepared neutral does NOT mask auto party:cyno:pleased.
    const linkedState = {
        party: { members: { cyno: { id: 'cyno', name: 'Cyno' } } },
        assets,
    };
    const { art: linkedArt } = applyCampaignAssetOverrides({ state: linkedState, art: { actorSprites: {}, actorFocus: {}, useArtPacks: false } });
    const linkedView = { state: linkedState, cast: { members: [{ id: 'cyno', name: 'Cyno' }] }, art: linkedArt };
    assert.equal(resolveActorArt(linkedView, { id: 'cyno', kind: 'party' }).url, assets['cast:cyno'].url);
    assert.equal(resolveActorArt(linkedView, { id: 'cyno', kind: 'party' }, { expression: 'pleased' }).url, assets['party:cyno:pleased'].url);
});
