import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BUNDLED_SCENARIO_IDS, scenarioCard } from '../src/boxes-and-kitties/scenarios.js';
import { beginCampaign, listScenarios, testing } from '../src/boxes-and-kitties/service.js';
import { loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { readCampaignCast } from '../src/boxes-and-kitties/store/cast.js';
import { openingContext, turnContext, travellingAlliesFor } from '../src/boxes-and-kitties/prompts/context.js';
import openingModule from '../src/boxes-and-kitties/modules/opening.js';
import narrationModule from '../src/boxes-and-kitties/modules/narration.js';

function makeAccount(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-act1-allies-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

test('all 13 bundled scenarios integrate their Act 1 ally across authored beats, setup preview, template fallback, opening and continuing story prompts without duplicates or early reveals', async t => {
    assert.equal(BUNDLED_SCENARIO_IDS.length, 13, 'Expected all 13 bundled scenarios');
    const root0 = makeAccount(t);
    const cards = new Map((await listScenarios(root0)).bundled.map(card => [card.id, card]));

    for (const scenarioId of BUNDLED_SCENARIO_IDS) {
        const root = makeAccount(t);
        const bkRoot = path.join(root, 'boxes-and-kitties');
        const card = cards.get(scenarioId);
        assert.ok(card, `Scenario card missing for ${scenarioId}`);
        assert.ok(Array.isArray(card.startingAllies) && card.startingAllies.length >= 1, `${scenarioId}: Setup preview must expose Act 1 startingAllies`);

        const begun = await beginCampaign(root, {
            scenarioId,
            tier: 'alley-cat',
            length: 'short',
            gmId: 'house-beau',
            character: { name: 'Rowan', archetype: 'scout' },
            accept: true,
        });
        await testing.idle();
        assert.equal(begun.status, 201, `${scenarioId}: beginCampaign failed (${JSON.stringify(begun.body)})`);

        const loaded = loadCampaign(bkRoot, begun.body.campaignId);
        const world = readWorld(loaded.dir);
        const cast = readCampaignCast(loaded.dir);
        const act1Allies = (world.sealed?.allies ?? []).filter(a => Number(a.joinsAct) === 1);
        const laterAllies = (world.sealed?.allies ?? []).filter(a => Number(a.joinsAct) > 1);
        const act1LocId = world.sealed?.start ?? world.sealed?.locations?.[0]?.id;
        const hiddenRecruits = (world.sealed?.cast ?? []).filter(c => c.recruitable && c.location !== act1LocId);

        assert.ok(act1Allies.length >= 1, `${scenarioId}: expected at least one Act 1 ally`);
        assert.deepEqual(
            card.startingAllies.map(a => a.id),
            act1Allies.map(a => a.id),
            `${scenarioId}: Setup preview must expose ONLY Act 1 allies`,
        );

        const beat0 = world.sealed?.acts?.[0]?.beats?.[0] ?? '';
        const openingTemplate = loaded.state.opening?.text ?? '';
        const bundle = { ...loaded, world, cast, gm: { id: 'house-beau', name: 'Beau' } };
        const openCtx = openingContext(bundle, openingTemplate);
        const turnCtx = turnContext(bundle, { action: 'Look around', line: 'You take stock of the scene.', outcome: 'full-success' }, 'Fallback turn.');
        const openMsgs = openingModule.buildMessages(openCtx).messages.map(m => m.content).join('\n');
        const turnMsgs = narrationModule.buildMessages(turnCtx).messages.map(m => m.content).join('\n');

        assert.ok(beat0.length > 0 && beat0.length <= 160, `${scenarioId}: Act 1 beat 0 must fit within 160 chars (got ${beat0.length})`);

        for (const ally of act1Allies) {
            assert.ok(beat0.includes(ally.name), `${scenarioId}: Act 1 beat 0 must mention ${ally.name} (got: ${beat0})`);
            assert.ok(openingTemplate.includes(ally.name), `${scenarioId}: template fallback opening must mention ${ally.name} (got: ${openingTemplate})`);
            assert.equal(
                openingTemplate.split(ally.name).length - 1,
                1,
                `${scenarioId}: template fallback opening must not duplicate ${ally.name}`,
            );
            assert.ok(openCtx.openingCast.some(m => m.id === ally.id && m.name === ally.name), `${scenarioId}: openingCast must include ${ally.name} with id ${ally.id}`);
            assert.ok(openCtx.speakers[ally.id]?.alive === true, `${scenarioId}: opening speakers must include ${ally.id}`);
            assert.equal(openCtx.names[ally.id], ally.name, `${scenarioId}: opening speaker name must match ${ally.name}`);
            assert.ok(openCtx.history.scene.includes('Travelling with you:'), `${scenarioId}: opening scene must list Travelling with you`);
            assert.ok(openCtx.history.scene.includes(`${ally.name} (speaker id ${ally.id}, ${ally.role}`), `${scenarioId}: opening scene must include ${ally.name} with speaker id ${ally.id} and role ${ally.role}`);
            assert.doesNotMatch(openCtx.history.scene, /Present: nobody else/, `${scenarioId}: opening scene must not say nobody else when ${ally.name} is with you`);
            assert.ok(openMsgs.includes(ally.name) && openMsgs.includes(ally.id), `${scenarioId}: opening prompt must include ${ally.name} and ${ally.id}`);
            assert.ok(turnCtx.history.scene.includes(`${ally.name} (speaker id ${ally.id}, ${ally.role}`), `${scenarioId}: continuing story scene must include ${ally.name} with speaker id ${ally.id} and role ${ally.role}`);
            assert.ok(turnMsgs.includes(ally.name) && turnMsgs.includes(ally.id), `${scenarioId}: continuing story prompt must include ${ally.name} and ${ally.id}`);
        }

        // No early reveals of later-act allies or distant recruitable NPCs in Setup preview, beat 0, template fallback, or opening prompt.
        for (const secret of [...laterAllies, ...hiddenRecruits]) {
            assert.ok(!card.startingAllies.some(a => a.name === secret.name), `${scenarioId}: Setup preview must not reveal ${secret.name} early`);
            assert.ok(!beat0.includes(secret.name), `${scenarioId}: Act 1 beat 0 must not reveal ${secret.name} early`);
            assert.ok(!openingTemplate.includes(secret.name), `${scenarioId}: opening fallback must not reveal ${secret.name} early`);
            assert.ok(!openCtx.openingCast.some(m => m.name === secret.name), `${scenarioId}: openingCast must not reveal ${secret.name} early`);
        }
    }

    // Sealed scenarios must not expose startingAllies in scenarioCard.
    const sealed = scenarioCard({
        id: 'sealed-test',
        source: 'user',
        title: 'Sealed',
        pitch: 'Hidden.',
        genre: 'cozy-mystery',
        length: 'short',
        cover: null,
        prebuiltWorld: 'the-lantern-below',
        spoilerSealed: true,
    });
    assert.equal(sealed.startingAllies, undefined);
});

test('continuing story prompts respect party changes (death, departure, recruited world NPC deduplication)', async t => {
    const root = makeAccount(t);
    const bkRoot = path.join(root, 'boxes-and-kitties');
    const begun = await beginCampaign(root, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        gmId: 'house-beau',
        character: { name: 'Rowan', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const loaded = loadCampaign(bkRoot, begun.body.campaignId);
    const world = readWorld(loaded.dir);
    const tamMemberId = loaded.state.party.active[0];
    assert.equal(loaded.state.party.members[tamMemberId].name, 'Tam Wren');

    // 1. If Tam Wren dies, Tam is dropped from Travelling with you and moved to deadNames.
    const deadState = structuredClone(loaded.state);
    deadState.party.members[tamMemberId].alive = false;
    deadState.party.members[tamMemberId].status = 'dead';
    const deadCtx = turnContext({ ...loaded, state: deadState, world, gm: { id: 'house-beau', name: 'Beau' } }, { line: 'Quiet quay.', outcome: 'full-success' }, 'Fallback.');
    assert.equal(travellingAlliesFor(deadState, world).length, 0);
    assert.ok(!deadCtx.history.scene.includes('Tam Wren'), `Dead ally must not appear in scene: ${deadCtx.history.scene}`);
    assert.ok(deadCtx.deadNames.includes('Tam Wren'), 'Dead ally must be in deadNames');

    // 2. If Tam Wren parts company (removed from active/reserve), Tam is omitted from Travelling with you.
    const partedState = structuredClone(loaded.state);
    partedState.party.active = [];
    partedState.party.reserve = [];
    partedState.party.members[tamMemberId].status = 'parted';
    const partedCtx = turnContext({ ...loaded, state: partedState, world, gm: { id: 'house-beau', name: 'Beau' } }, { line: 'Quiet quay.', outcome: 'full-success' }, 'Fallback.');
    assert.ok(!partedCtx.history.scene.includes('Tam Wren'), `Parted ally must not appear in scene: ${partedCtx.history.scene}`);

    // 3. If a world NPC (Ada Marsh) is both in npcsPresent AND recruited into the party, Ada appears ONCE (no duplicate).
    const dupState = structuredClone(loaded.state);
    dupState.scene.npcsPresent = ['ada'];
    dupState.party.active.push('ally-ada');
    dupState.party.members['ally-ada'] = {
        id: 'ally-ada',
        npcId: 'ada',
        name: 'Ada Marsh',
        role: 'support',
        alive: true,
    };
    const dupCtx = turnContext({ ...loaded, state: dupState, world, gm: { id: 'house-beau', name: 'Beau' } }, { line: 'Harbour talk.', outcome: 'full-success' }, 'Fallback.');
    assert.equal(dupCtx.history.scene.split('Ada Marsh').length - 1, 1, `Recruited NPC must not be duplicated in scene: ${dupCtx.history.scene}`);
});
