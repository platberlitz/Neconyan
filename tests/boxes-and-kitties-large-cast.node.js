import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import {
    beginCampaign,
    createDraft,
    rememberDirectories,
    setParty,
    saveCampaignOnce,
    getCampaign,
    loadCampaignFromSave,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { createCastSelection, readCampaignCast } from '../src/boxes-and-kitties/store/cast.js';
import { loadCampaign, readWorld, commitEvents } from '../src/boxes-and-kitties/store/campaign-store.js';
import { createBattle, encounterFor } from '../src/boxes-and-kitties/rules/battle.js';
import { openingContext, turnContext } from '../src/boxes-and-kitties/prompts/context.js';

function makeAccount(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-large-cast-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc ^= buf[i];
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 4, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
    return Buffer.concat([head, data, crcBuf]);
}

function makeCharacterPng(name, description) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(8, 0);
    ihdr.writeUInt32BE(8, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const raw = Buffer.alloc((8 * 4 + 1) * 8, 128);
    for (let y = 0; y < 8; y++) raw[y * (8 * 4 + 1)] = 0;
    const payload = Buffer.from(JSON.stringify({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: { name, description, personality: 'Loyal and sharp.' },
    }), 'utf8').toString('base64');
    const textChunk = pngChunk('tEXt', Buffer.concat([Buffer.from('chara', 'ascii'), Buffer.from([0]), Buffer.from(payload, 'ascii')]));
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', ihdr),
        textChunk,
        pngChunk('IDAT', zlib.deflateSync(raw)),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

test('Unlimited main characters from turn one with House GM companion, Surprise Me, narration, battle 3-fighter cap, act-break swaps and save/reload', async t => {
    const root = makeAccount(t);
    const bkRoot = path.join(root, 'boxes-and-kitties');
    const charsDir = path.join(root, 'characters');
    fs.mkdirSync(charsDir, { recursive: true });
    rememberDirectories(root, { characters: charsDir });

    const names = ['Alder', 'Bramble', 'Clover', 'Damson', 'Eglantine', 'Fennel'];
    const items = names.map((name, idx) => {
        const avatar = `hero-${idx + 1}.png`;
        fs.writeFileSync(path.join(charsDir, avatar), makeCharacterPng(name, `${name} carries a distinct brass lantern.`));
        return { key: avatar, name, role: 'starter' };
    });

    const selection = createCastSelection(bkRoot, { items });
    assert.equal(selection.starterCount, 6);

    // 1. Surprise Me receives all 6 main characters without silently slicing to 2 or 3.
    const surpriseCaptured = [];
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock' },
        directories: { characters: charsDir },
        generate: async req => {
            surpriseCaptured.push(req);
            return {
                text: JSON.stringify({
                    title: 'Six Lanterns at Dawn',
                    pitch: 'A full company steps into the mist.',
                    setting: 'A harbour town at dawn.',
                    playerRole: 'Lead investigator.',
                    objective: 'Save the sluice gates before daybreak.',
                    threat: 'The Canal Watch.',
                }).slice(1),
                model: 'fake',
            };
        },
    });
    t.after(() => testing.setNarrator(null));

    const draftRes = await createDraft(root, {
        surprise: {
            instructions: 'Six companions investigate a flooded lock.',
            setup: {
                gmInStory: true,
                gmId: 'house-beau',
                castSelection: { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash },
            },
        },
    });
    assert.equal(draftRes.status, 201, JSON.stringify(draftRes.body));
    await testing.idle();
    assert.ok(surpriseCaptured.length >= 1, 'Expected Surprise Me model call');
    const surprisePrompt = surpriseCaptured.map(r => (r.messages ?? []).map(m => m.content).join('\n')).join('\n');
    for (const name of names) {
        assert.ok(surprisePrompt.includes(name), `Surprise Me prompt must include ${name} without silent cuts`);
    }

    // 2. Begin campaign with all 6 library main characters + House GM Beau joining in story (7 main characters + Act 1 ally Tam Wren).
    testing.setNarrator({ directories: { characters: charsDir } });
    const begun = await beginCampaign(root, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        gm: 'beau',
        gmInStory: true,
        character: { name: 'Pip', archetype: 'scout' },
        castSelection: { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash },
        accept: true,
    });
    assert.equal(begun.status, 201, JSON.stringify(begun.body));
    await testing.idle();
    const campaignId = begun.body.campaignId;

    const view1 = await getCampaign(root, campaignId);
    assert.equal(view1.state.party.active.length, 3, 'Battle line stays capped at 3 active fighters');
    // 6 Library main characters + House GM Beau + Act 1 scenario ally Tam Wren = 8 total (3 active + 5 camp).
    assert.equal(view1.state.party.reserve.length, 5, 'All remaining 5 travelling allies wait at camp from turn one');
    const allTravellingNames = [...view1.state.party.active, ...view1.state.party.reserve].map(m => m.name);
    for (const name of [...names, 'Beau', 'Tam Wren']) {
        assert.ok(allTravellingNames.includes(name), `Party must include ${name} from turn one (got ${allTravellingNames.join(', ')})`);
    }

    // 3. Opening and continuing narration contexts include ALL 6 starters + Beau + Tam Wren as speakers and cast.
    const loaded = loadCampaign(bkRoot, campaignId);
    const world = readWorld(loaded.dir);
    const cast = readCampaignCast(loaded.dir);
    const loadedBundle = { ...loaded, world, cast, gm: { id: 'house-beau', name: 'Beau' } };
    const openingCtx = openingContext(loadedBundle, 'Opening template');
    const narrationCtx = turnContext(loadedBundle, { choiceLabel: 'Check the quay', tier: 'full-success' }, 'Turn template');
    const openingSpeakerNames = Object.values(openingCtx.names);
    const storySpeakerNames = Object.values(narrationCtx.names);
    for (const name of [...names, 'Beau', 'Tam Wren']) {
        assert.ok(openingSpeakerNames.includes(name), `Opening speakers must include ${name}`);
        assert.ok(storySpeakerNames.includes(name), `Story speakers must include ${name}`);
    }
    for (const name of names) {
        assert.ok(narrationCtx.guests.text.includes(name), `Narration guest/cast block must keep ${name} without silent cuts`);
    }

    // 4. Battle starts with strictly 3 active fighters (+ PC), never dumping camp members onto the battlefield.
    const encounter = encounterFor(world, loaded.state);
    const battle = createBattle({
        encounter,
        state: loaded.state,
        tierId: 'alley-cat',
        genreId: loaded.campaign.frozen.genre,
        ctx: { seed: 'deadbeef0123456789abcdef01234567', turn: 1, act: 1, rollIndex: 0 },
    });
    const allyFighters = Object.values(battle.actors).filter(a => a.side === 'party' && a.id !== 'pc');
    assert.equal(allyFighters.length, 3, 'Battle must keep strictly 3 active ally fighters');

    // 5. At an act break, player can swap camp members into active (up to 3), and 4 active is still rejected.
    commitEvents(bkRoot, campaignId, loaded.state, [
        { type: 'act.completed', turn: loaded.state.turn, data: { act: 1, nextAct: 2, settled: true, offers: [] } },
    ], { at: new Date().toISOString(), campaign: loaded.campaign });

    const atBreak = await getCampaign(root, campaignId);
    const campIds = atBreak.state.party.reserve.map(m => m.id);
    await assert.rejects(
        () => setParty(root, campaignId, {
            seq: atBreak.state.seq,
            active: [atBreak.state.party.active[0].id, campIds[0], campIds[1], campIds[2]],
        }),
        err => err?.status === 409 && err?.code === 'party_full',
    );

    const swapped = await setParty(root, campaignId, {
        seq: atBreak.state.seq,
        active: [campIds[0], campIds[1], campIds[2]],
    });
    const swappedView = swapped.body ?? swapped.view ?? swapped;
    assert.equal(swappedView.state.party.active.length, 3);
    assert.equal(swappedView.state.party.reserve.length, 5);
    assert.deepEqual(swappedView.state.party.active.map(m => m.id), [campIds[0], campIds[1], campIds[2]]);

    // 6. Reloading from disk AND one-time save + load preserves all 8 party members and the swapped line-up.
    const reloaded = await getCampaign(root, campaignId);
    assert.equal(reloaded.state.party.active.length, 3);
    assert.equal(reloaded.state.party.reserve.length, 5);

    const saved = await saveCampaignOnce(root, campaignId, { confirm: true });
    assert.equal(saved.body.save.used, true, JSON.stringify(saved.body.save));
    const resumed = await loadCampaignFromSave(root, campaignId, { confirm: true });
    const resumedId = resumed.body.campaign?.id ?? resumed.body.campaignId;
    assert.ok(resumedId, JSON.stringify(resumed.body));
    const resumedView = await getCampaign(root, resumedId);
    assert.equal(resumedView.state.party.active.length, 3);
    assert.equal(resumedView.state.party.reserve.length, 5);
    assert.deepEqual(
        [...resumedView.state.party.active, ...resumedView.state.party.reserve].map(m => m.name).sort(),
        [...names, 'Beau', 'Tam Wren'].sort(),
    );
});
