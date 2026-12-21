import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
    EXPRESSIONS,
    EXPRESSION_ALIASES,
    normaliseExpression,
    parseNarration,
    renderLines,
} from '../src/boxes-and-kitties/prompts/narration-format.js';
import { createStoryStreamParser } from '../src/boxes-and-kitties/story-stream.js';
import openingModule from '../src/boxes-and-kitties/modules/opening.js';
import narrationModule from '../src/boxes-and-kitties/modules/narration.js';
import battleNarrationModule from '../src/boxes-and-kitties/modules/battle-narration.js';
import epilogueModule from '../src/boxes-and-kitties/modules/epilogue.js';
import { dialogueReplyModule, parseDialogueReply, cleanReply } from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { narrationReactionModule, battleImpactModule } from '../src/boxes-and-kitties/modules/story-pieces.js';
import {
    BK_AUTO_SPRITE_PER_TURN_MAX,
    createCampaignArtQueue,
} from '../src/boxes-and-kitties/art/queue.js';
import {
    putLibraryFace,
    personaNoteOutfit,
    findLibrarySet,
} from '../src/boxes-and-kitties/art/library.js';
import {
    saveCampaignAsset,
    assignCampaignAssetSlot,
} from '../src/boxes-and-kitties/art/store.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import {
    loadCampaign,
    commitEvents,
    readPersona,
    writePersona,
    readWorld,
} from '../src/boxes-and-kitties/store/campaign-store.js';
import { writeGmPack, gmDir, newGmId } from '../src/boxes-and-kitties/gms.js';
import { GM_SCHEMA } from '../src/boxes-and-kitties/content/gm-packs.js';
import {
    beginCampaign as begin,
    testing,
    getCampaign,
} from '../src/boxes-and-kitties/service.js';

function makeAccount(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-expr-auto-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function tinyPngBuffer() {
    return Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
        'base64',
    );
}

const QIG_READY = {
    enabled: true,
    provider: 'gptimage',
    gptImageKey: 'test-key',
    gptImageModel: 'gpt-image-1',
    size: '1024x1024',
};

test('all story, battle, opening, epilogue and dialogue prompts name the 12 expressions and have no bad examples', () => {
    const baseCtx = {
        world: { title: 'Test', setting: 'Harbour', tone: 'grounded', premise: 'A fog rolls in.' },
        state: {
            act: 1,
            turn: 1,
            character: { name: 'Wren', archetype: 'scout' },
            party: [{ id: 'p-1', name: 'Mina', role: 'ally', status: 'standing' }],
            scene: { title: 'Pier', location: 'pier' },
            clocks: { objective: { now: 0, max: 5 }, doom: { now: 0, max: 6 } },
            battle: { round: 1, maxRounds: 6, actors: [] },
        },
        ruling: {
            outcome: 'success',
            choiceTitle: 'Step forward',
            battle: 'Round 1: Wren strikes Pier Rat for 4 damage.',
        },
        speakers: [{ id: 'npc-ada', name: 'Ada', role: 'ally' }],
        npc: { id: 'npc-ada', name: 'Ada', role: 'dockmaster', voice: 'dry' },
        line: { text: 'What happened here?', gist: 'The ferry ran late.' },
        ending: { kind: 'triumph', title: 'Dawn' },
        gm: { displayName: 'Beau' },
    };

    const msgText = (mod, ctx) => {
        const out = mod.buildMessages(ctx);
        const list = Array.isArray(out) ? out : (out?.messages || []);
        return list.map(m => m.content).join('\n');
    };
    const bundles = [
        ['opening', msgText(openingModule, baseCtx)],
        ['narration', msgText(narrationModule, baseCtx)],
        ['battle', msgText(battleNarrationModule, baseCtx)],
        ['epilogue', msgText(epilogueModule, baseCtx)],
        ['story-pieces-turn', msgText(narrationReactionModule, baseCtx)],
        ['story-pieces-battle', msgText(battleImpactModule, baseCtx)],
        ['dialogue', msgText(dialogueReplyModule, baseCtx)],
    ];

    for (const [label, text] of bundles) {
        for (const expr of EXPRESSIONS) {
            assert.match(text, new RegExp(`\\b${expr}\\b`), `${label} prompt must include expression "${expr}"`);
        }
        for (const bad of ['(guarded)', '(nervous)', '(determined)', '(soft)']) {
            assert.ok(!text.includes(bad), `${label} prompt must not contain unsupported example ${bad}`);
        }
    }
});

test('parser, renderer, stream and dialogue map common aliases consistently and preserve GM aside expressions', () => {
    const speakers = { 'npc-mira': { alive: true, name: 'Mira' } };
    const cases = [
        ['furious', 'grim'],
        ['nervous', 'worried'],
        ['determined', 'grim'],
        ['guarded', 'neutral'],
        ['soft', 'pleased'],
        ['surprised', 'shocked'],
        ['curious', 'thinking'],
        ['hurt', 'wince'],
        ['sad', 'mourning'],
        ['happy', 'pleased'],
        ['chuckle', 'laughing'],
        ['confident', 'smug'],
        ['embarrassed', 'flustered'],
        ['smirking', 'smug'],
    ];
    for (const [alias, expected] of cases) {
        assert.equal(normaliseExpression(alias), expected, `alias ${alias}`);
        assert.ok(EXPRESSION_ALIASES[alias], `alias ${alias} listed`);
    }
    assert.equal(normaliseExpression('nonexistent-word'), 'neutral');

    const raw = [
        '@narrate (curious): Rain ticks on the lanterns.',
        '@say npc-mira (furious): Keep back from the lock.',
        '@aside (anxious): Something is moving behind the crates.',
        '@aside npc-mira (surprised): Wait, is that your seal?',
    ].join('\n');

    const parsed = parseNarration(raw, { speakers });
    assert.equal(parsed.ok, true);
    assert.equal(parsed.lines[0].expression, 'thinking');
    assert.equal(parsed.lines[1].expression, 'grim');
    assert.deepEqual(parsed.lines[2], { tag: 'aside', expression: 'worried', text: 'Something is moving behind the crates.' });
    assert.deepEqual(parsed.lines[3], { tag: 'aside', speaker: 'npc-mira', expression: 'shocked', text: 'Wait, is that your seal?' });

    const rendered = renderLines(parsed.lines);
    assert.match(rendered, /@aside \(worried\): Something is moving behind the crates\./);
    const reparsed = parseNarration(rendered, { speakers });
    assert.deepEqual(reparsed.lines, parsed.lines);

    const stream = createStoryStreamParser({
        speakers: { 'npc-mira': { name: 'Mira', role: 'ally' } },
        names: { 'npc-mira': 'Mira' },
        deltaIntervalMs: 0,
    });
    stream.push(raw);
    stream.flush();
    const emitted = stream.getEmitted();
    assert.equal(emitted[0].expression, 'thinking');
    assert.equal(emitted[1].expression, 'grim');
    assert.equal(emitted[2].tag, 'aside');
    assert.equal(emitted[2].speaker, '');
    assert.equal(emitted[2].expression, 'worried');
    assert.equal(emitted[3].tag, 'aside');
    assert.equal(emitted[3].speaker, 'npc-mira');
    assert.equal(emitted[3].expression, 'shocked');

    const dlg = parseDialogueReply('<think>plan</think>(nervous) "Keep your lantern low."');
    assert.equal(dlg.expression, 'worried');
    assert.equal(dlg.text, 'Keep your lantern low.');
    assert.equal(cleanReply('(pleased): Good to see you.'), 'Good to see you.');
});

test('auto-sprites generate missing requested expressions for custom GM, note-specific Persona, party and NPCs, reuse Library, respect House GM, rate-limit independently of background cap, and never queue when off', async t => {
    const root = makeAccount(t);
    const bkRoot = featureRoot(root);
    const png = tinyPngBuffer();

    // 1. Create a custom GM with a portrait reference.
    const gmId = newGmId();
    const customGm = {
        schema: GM_SCHEMA,
        id: gmId,
        displayName: 'Captain Sable',
        kind: 'custom',
        status: 'ready',
        voiceSource: 'fallback',
        bundled: false,
        tagline: 'Crisp nautical harbourmaster',
        portrait: `/api/boxes-and-kitties/gms/${gmId}/portrait.png`,
        expressions: [...EXPRESSIONS],
        sprites: Object.fromEntries(EXPRESSIONS.map(e => [e, `/api/boxes-and-kitties/gms/${gmId}/portrait.png`])),
        voiceSheet: {
            identity: 'Captain Sable, crisp nautical harbourmaster.',
            style: 'Crisp, salt-aired, watchful.',
            quirks: ['Checks the tide clock'],
            rules: ['Keep lines tight'],
        },
        avatarNpc: { role: 'support', health: 14, skills: { notice: 40, persuade: 40, melee: 30 } },
        frame: 'portrait',
        kittylessDisplayName: 'Captain Sable',
    };
    writeGmPack(bkRoot, customGm);
    fs.writeFileSync(path.join(gmDir(bkRoot, gmId), 'portrait.png'), png);

    // 2. Pre-populate one note-specific Persona Library expression ('pleased') to verify Library reuse (0 QIG calls).
    const personaId = 'p-sable-test';
    const noteId = 'note-winter';
    const noteOutfit = personaNoteOutfit(personaId, noteId);
    await putLibraryFace(bkRoot, {
        kind: 'persona',
        owner: personaId,
        outfit: noteOutfit,
        face: 'neutral',
        bytes: png,
        width: 32,
        height: 32,
        name: 'Wren Winter',
    });
    await putLibraryFace(bkRoot, {
        kind: 'persona',
        owner: personaId,
        outfit: noteOutfit,
        face: 'pleased',
        bytes: png,
        width: 32,
        height: 32,
        name: 'Wren Winter',
    });

    const created = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        gm: customGm.id,
        character: { name: 'Wren', archetype: 'scout' },
        accept: true,
        autoArt: { backgrounds: true, sprites: true, limit: 4 },
    });
    await testing.idle();

    const createdId = created.body.campaignId;

    // Attach note-specific persona metadata + party member + NPC lines requesting expressions.
    let loaded = loadCampaign(bkRoot, createdId);
    const existingPersona = readPersona(loaded.dir) || {};
    writePersona(loaded.dir, {
        ...existingPersona,
        personaId,
        name: 'Wren',
        portrait: existingPersona.portrait || null,
        spriteChoice: { mode: 'note', noteId },
        spriteSet: { mode: 'note', noteId, noteTitle: 'Winter cloak', faces: {} },
    });

    // Exhaust the 4-background campaign cap BEFORE testing auto sprites to prove independence.
    for (let i = 0; i < 4; i += 1) {
        saveCampaignAsset(bkRoot, createdId, {
            prefix: 'qig',
            kind: 'background',
            source: 'qig',
            bytes: png,
            width: 32,
            height: 32,
            sha256: `bg-${i}`,
            label: `Auto BG ${i}`,
            auto: true,
        });
    }
    const bgAsset = saveCampaignAsset(bkRoot, createdId, {
        prefix: 'upload',
        kind: 'background',
        source: 'upload',
        bytes: png,
        width: 32,
        height: 32,
        sha256: 'bg-assigned',
        label: 'Assigned',
        auto: false,
    });
    assignCampaignAssetSlot(bkRoot, createdId, { slot: 'scene', assetId: bgAsset.id });

    // Seed a turn with requested expressions across:
    // - Persona ('pleased' -> reused from note Library with 0 QIG calls; 'shocked' -> drawn via QIG using note neutral ref)
    // - Custom GM ('worried' -> drawn via QIG using custom GM portrait ref)
    // - Present NPC ('smug' -> drawn via QIG)
    // - Extra expression ('mourning' -> pushed over per-turn rate limit of 3)
    loaded = loadCampaign(bkRoot, createdId);
    const world = readWorld(loaded.dir);
    const npc = (world?.sealed?.cast || [])[0];
    assert.ok(npc, 'scenario should have an NPC');
    commitEvents(bkRoot, createdId, loaded.state, [{
        type: 'turn.narrated',
        turn: 1,
        data: {
            turn: 1,
            source: 'model',
            lines: [
                { tag: 'aside', expression: 'worried', text: 'The tide turns.' },
                { tag: 'say', speaker: 'pc', expression: 'pleased', text: 'Warm enough in this cloak.' },
                { tag: 'say', speaker: 'pc', expression: 'shocked', text: 'Wait, look at the pier!' },
                { tag: 'say', speaker: 'pc', expression: 'shocked', text: 'Duplicate request should deduplicate.' },
                { tag: 'say', speaker: npc.id, expression: 'smug', text: 'Told you so.' },
                { tag: 'say', speaker: npc.id, expression: 'mourning', text: 'And another over the per-turn cap.' },
            ],
        },
    }], { campaign: loaded.campaign });

    const qigCalls = [];
    const queue = createCampaignArtQueue({
        withCampaignLock: (_r, _id, fn) => fn(),
        getQigSettingsOverride: () => QIG_READY,
        getQigRunner: () => async (req) => {
            qigCalls.push(req);
            return { bytes: png };
        },
        onCommitted: async (_r, _cid, { encoded, expression, library }) => {
            if (!library || !encoded?.bytes) return;
            await putLibraryFace(bkRoot, {
                kind: library.kind,
                owner: library.owner,
                outfit: library.outfit || '',
                face: expression || 'neutral',
                bytes: encoded.bytes,
                width: encoded.width,
                height: encoded.height,
                name: library.name || '',
            });
        },
    });

    const firstPass = await queue.maybeQueueMissingAutoArt({
        root: bkRoot,
        campaignId: createdId,
        dataRoot: null,
    });
    await queue.idle();

    // Library reuse for note-specific pc:pleased should have succeeded with 0 QIG calls.
    const reused = firstPass.find(item => item.reusedLibrary && item.slot === 'pc:pleased');
    assert.ok(reused, 'should reuse matching note-specific Persona expression from Library');

    // Rate-limited per turn to BK_AUTO_SPRITE_PER_TURN_MAX (3) NEW QIG jobs, even though 4 auto backgrounds are already used!
    const queuedSprites = firstPass.filter(item => item.queued);
    assert.equal(queuedSprites.length, BK_AUTO_SPRITE_PER_TURN_MAX);
    assert.equal(qigCalls.length, BK_AUTO_SPRITE_PER_TURN_MAX);

    // Every drawn call on Turn 1 (gm:neutral -> portrait, gm:worried -> gm:neutral, pc:shocked -> note neutral) must have a reference image.
    assert.deepEqual(
        qigCalls.map(c => c.slot).sort(),
        ['gm:neutral', 'gm:worried', 'pc:shocked'],
        `expected custom GM neutral+worried and note-specific Persona shocked, got: ${qigCalls.map(c => c.slot).join(', ')}`,
    );
    for (const call of qigCalls) {
        assert.ok(call.editReference?.base64?.length > 0, `expected reference image for ${call.slot}`);
    }

    // Drawn Persona 'shocked' face should have been persisted back into the note-specific Library set.
    const noteLib = findLibrarySet(bkRoot, 'persona', personaId, noteOutfit).set;
    assert.ok(noteLib?.faces?.shocked, 'note-specific Persona shocked face should be saved to Library');

    // Drawn Custom GM 'worried' face should be assigned to gm:worried and saved to GM Library.
    const gmLib = findLibrarySet(bkRoot, 'gm', customGm.id, '').set;
    assert.ok(gmLib?.faces?.worried, 'custom GM worried face should be saved to GM Library');
    const viewAfter = await getCampaign(root, createdId);
    assert.ok(
        viewAfter.frozen?.gm?.sprites?.worried && !viewAfter.frozen.gm.sprites.worried.endsWith('/portrait.png'),
        `custom GM worried face should override fallback portrait, got: ${JSON.stringify({ gmSprites: viewAfter.frozen?.gm?.sprites, actorSprites: viewAfter.art?.actorSprites })}`,
    );
    assert.ok(viewAfter.art?.actorSprites?.['gm:worried'], 'custom GM worried face should be exposed in actorSprites');
    assert.ok(viewAfter.art?.actorSprites?.['pc:shocked'], 'note-specific Persona shocked face should be exposed in actorSprites');
    assert.ok(viewAfter.art?.actorSprites?.['pc:pleased'], 'reused Library Persona pleased face should be exposed in actorSprites');
    assert.ok(viewAfter.art?.actorSprites?.['pc:pleased'], 'reused pc:pleased should appear in actorSprites');
    assert.ok(viewAfter.art?.actorSprites?.['pc:shocked'], 'drawn pc:shocked should appear in actorSprites');

    // Calling maybeQueueMissingAutoArt again in the same turn respects per-turn cap (0 extra QIG calls).
    const secondPass = await queue.maybeQueueMissingAutoArt({
        root: bkRoot,
        campaignId: createdId,
        dataRoot: null,
    });
    await queue.idle();
    assert.equal(secondPass.filter(item => item.queued).length, 0);

    // 3. Bundled House GM (Beau) must NEVER have auto-sprites generated for shipped expressions.
    const houseCampaign = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        gm: 'beau',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
        autoArt: { backgrounds: false, sprites: true, limit: 4 },
    });
    await testing.idle();
    const houseId = houseCampaign.body.campaignId;
    const houseLoaded = loadCampaign(bkRoot, houseId);
    commitEvents(bkRoot, houseId, houseLoaded.state, [{
        type: 'turn.narrated',
        turn: 1,
        data: {
            turn: 1,
            source: 'model',
            lines: [
                { tag: 'aside', expression: 'shocked', text: 'Oh no!' },
            ],
        },
    }], { campaign: houseLoaded.campaign });

    const houseSlots = [];
    const houseQueue = createCampaignArtQueue({
        withCampaignLock: (_r, _id, fn) => fn(),
        getQigSettingsOverride: () => QIG_READY,
        getQigRunner: () => async () => ({ bytes: png }),
    });
    const houseRes = await houseQueue.maybeQueueMissingAutoArt({
        root: bkRoot,
        campaignId: houseId,
        dataRoot: null,
    });
    await houseQueue.idle();
    for (const item of houseRes) if (item.slot) houseSlots.push(item.slot);
    assert.ok(!houseSlots.some(s => s.startsWith('gm:')), `House GM must never auto-draw sprites, got: ${houseSlots.join(', ')}`);

    // 4. With autoArt.sprites OFF, ZERO sprites are queued or copied.
    const offCampaign = await begin(root, {
        scenarioId: 'crown-of-thistles',
        tier: 'alley-cat',
        length: 'short',
        gm: customGm.id,
        character: { name: 'Kestrel', archetype: 'scout' },
        accept: true,
        autoArt: { backgrounds: false, sprites: false, limit: 4 },
    });
    await testing.idle();
    const offId = offCampaign.body.campaignId;
    const offLoaded = loadCampaign(bkRoot, offId);
    commitEvents(bkRoot, offId, offLoaded.state, [{
        type: 'turn.narrated',
        turn: 1,
        data: {
            turn: 1,
            source: 'model',
            lines: [
                { tag: 'aside', expression: 'shocked', text: 'Stay quiet.' },
                { tag: 'say', speaker: 'pc', expression: 'worried', text: 'Here we go.' },
            ],
        },
    }], { campaign: offLoaded.campaign });

    let offCalls = 0;
    const offQueue = createCampaignArtQueue({
        withCampaignLock: (_r, _id, fn) => fn(),
        getQigSettingsOverride: () => QIG_READY,
        getQigRunner: () => async () => {
            offCalls += 1;
            return { bytes: png };
        },
    });
    const offRes = await offQueue.maybeQueueMissingAutoArt({
        root: bkRoot,
        campaignId: offId,
        dataRoot: null,
    });
    await offQueue.idle();
    assert.equal(offRes.length, 0);
    assert.equal(offCalls, 0);
});
