import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    fnv1a,
    focusToPercent,
    matchActorSprite,
    matchBackdrop,
    matchCampaignArt,
    matchScenarioArt,
    normaliseTokens,
} from '../src/boxes-and-kitties/art/match.js';
import {
    ART_MANIFEST,
    PACK_RECEIPT_FILE,
    artPacksRoot,
    artTesting,
    chapterDir,
    installedChaptersSet,
    invalidateChapterCache,
    resolveArtAsset,
} from '../src/boxes-and-kitties/art/packs.js';
import {
    applyCampaignAssetOverrides,
    CANONICAL_GM_EXPRESSIONS,
    describeAvailableSlots,
    validateSlot,
} from '../src/boxes-and-kitties/art/store.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { buildChronicle } from '../src/boxes-and-kitties/store/seal.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import {
    beginCampaign,
    getSettings,
    overview as getOverview,
    rememberDirectories,
    setTable,
    testing as serviceTesting,
} from '../src/boxes-and-kitties/service.js';

function tmpDir(prefix = 'bk-art-match-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function installFakeChapter(dataRoot, chapterId) {
    const chapter = ART_MANIFEST.chapters.find(c => c.id === chapterId);
    assert.ok(chapter, `Unknown chapter ${chapterId}`);
    const dir = chapterDir(chapterId, dataRoot);
    fs.mkdirSync(dir, { recursive: true });
    for (const file of chapter.files) {
        fs.writeFileSync(path.join(dir, file.file), Buffer.alloc(file.bytes, 0x41));
    }
    fs.writeFileSync(path.join(dir, PACK_RECEIPT_FILE), JSON.stringify({
        version: ART_MANIFEST.artVersion,
        chapterId,
        installedAt: new Date().toISOString(),
    }));
    invalidateChapterCache(dataRoot, chapterId);
    return dir;
}

test('focusToPercent converts manifest fractions and clamps percentages', () => {
    assert.deepEqual(focusToPercent({ x: 0.5, y: 0.25 }), { x: 50, y: 25 });
    assert.deepEqual(focusToPercent({ x: 0.0, y: 1.0 }), { x: 0, y: 100 });
    assert.deepEqual(focusToPercent({ x: 72, y: 34 }), { x: 72, y: 34 });
    assert.deepEqual(focusToPercent(null), { x: 50, y: 50 });
});

test('normaliseTokens applies NFKD normalisation and alias expansion', () => {
    const tokens = normaliseTokens('Café Tearoom & Harbours');
    assert.ok(tokens.has('tea'));
    assert.ok(tokens.has('shop'));
    assert.ok(tokens.has('harbour'));
    assert.ok(tokens.has('dock'));
});

test('matchBackdrop selects semantically matching backdrop deterministically across primary and secondary genres', () => {
    const installed = new Set(['genre-high-fantasy', 'genre-cosy-mystery']);
    const marketMatch = matchBackdrop({
        descriptor: {
            id: 'cmp-1',
            genre: 'high-fantasy',
            locationName: 'Bazaar of Lanterns',
            artCue: 'lively cobbled market stalls with fruit and fountain',
        },
        installedChapters: installed,
        useArtPacks: true,
    });
    assert.ok(marketMatch);
    assert.equal(marketMatch.source, 'pack');
    assert.equal(marketMatch.genre, 'high-fantasy');
    assert.equal(marketMatch.assetId, 'bg-hf-market-square');
    assert.ok(marketMatch.focus.x >= 0 && marketMatch.focus.x <= 100);

    // Secondary genre matches when descriptor explicitly matches a secondary-genre location
    const teaMatch = matchBackdrop({
        descriptor: {
            id: 'cmp-2',
            genre: 'high-fantasy',
            secondaryGenre: 'cosy-mystery',
            locationName: 'Willow Tearoom & Bakery',
            artCue: 'Cosy village teahouse parlour',
        },
        installedChapters: installed,
        useArtPacks: true,
    });
    assert.ok(teaMatch);
    assert.equal(teaMatch.source, 'pack');
    assert.equal(teaMatch.genre, 'cosy-mystery');
    assert.equal(teaMatch.assetId, 'bg-cm-tea-shop');

    // Deterministic across repeated invocations
    const repeat = matchBackdrop({
        descriptor: {
            id: 'cmp-2',
            genre: 'high-fantasy',
            secondaryGenre: 'cosy-mystery',
            locationName: 'Willow Tearoom & Bakery',
            artCue: 'Cosy village teahouse parlour',
        },
        installedChapters: installed,
        useArtPacks: true,
    });
    assert.equal(repeat.assetId, teaMatch.assetId);
    assert.equal(fnv1a('same'), fnv1a('same'));
});

test('matchBackdrop falls back to core when packs are missing or useArtPacks is false, and null for unknown genres', () => {
    const installed = new Set(['genre-high-fantasy', 'genre-cyberpunk']);

    // Opt-out skips downloaded pack even when installed
    const optedOut = matchBackdrop({
        descriptor: { id: 'cmp-optout', genre: 'high-fantasy', locationName: 'Tavern' },
        installedChapters: installed,
        useArtPacks: false,
    });
    assert.ok(optedOut);
    assert.equal(optedOut.source, 'core');
    assert.equal(optedOut.installed, false);
    assert.match(optedOut.url, /^\/img\/boxes-and-kitties\/core\//);

    // Unmatched custom genre never grabs a random unrelated installed genre
    const customGenre = matchBackdrop({
        descriptor: { id: 'cmp-custom', genre: 'clockwork-cheese-opera', locationName: 'Tavern' },
        installedChapters: installed,
        useArtPacks: true,
    });
    assert.equal(customGenre, null);
});

test('matchActorSprite enforces ally/enemy side isolation and boss precedence', () => {
    const installed = new Set(['genre-high-fantasy']);
    const descriptor = { id: 'cmp-actors', genre: 'high-fantasy' };

    const ally = matchActorSprite({
        actor: { id: 'npc-1', name: 'Pip the Scholar', side: 'ally', role: 'scholar' },
        descriptor,
        installedChapters: installed,
        useArtPacks: true,
    });
    assert.ok(ally);
    assert.equal(ally.asset.kind, 'companion-portrait');
    assert.match(ally.url, /^api\/boxes-and-kitties\/art\/asset\/[a-z0-9-]+$/);

    const foe = matchActorSprite({
        actor: { id: 'foe-1', name: 'Ash Necromancer', side: 'enemy', role: 'caster' },
        descriptor,
        installedChapters: installed,
        useArtPacks: true,
    });
    assert.ok(foe);
    assert.equal(foe.asset.kind, 'archetype-sprite');
    assert.equal(foe.role, 'caster');

    const boss = matchActorSprite({
        actor: { id: 'boss-1', name: 'Dread Sovereign', side: 'enemy', role: 'boss' },
        descriptor,
        installedChapters: installed,
        useArtPacks: true,
    });
    assert.ok(boss);
    assert.equal(boss.asset.kind, 'boss-sprite');

    // Opt-out disables actor pack sprites completely
    const disabled = matchActorSprite({
        actor: { id: 'boss-1', name: 'Dread Sovereign', side: 'enemy', role: 'boss' },
        descriptor,
        installedChapters: installed,
        useArtPacks: false,
    });
    assert.equal(disabled, null);
});

test('matchCampaignArt resolves GM combat poses independently of genre installation and respects useArtPacks', () => {
    const campaign = {
        id: 'cmp-gm-only',
        frozen: {
            genre: 'high-fantasy',
            scenario: { id: 'hollow-crown' },
            gm: { kind: 'house', id: 'beau', companion: 'beau' },
        },
    };
    const state = {
        scene: { location: 'loc-1', locationName: 'Sunlit Tavern' },
        party: {
            active: ['ally-1'],
            reserve: [],
            members: { 'ally-1': { id: 'ally-1', name: 'Bran', role: 'ally' } },
        },
        battle: {
            actors: {
                'foe-boss': { id: 'foe-boss', name: 'Iron Warden', side: 'enemy', role: 'boss' },
            },
        },
    };

    // Only GM pack installed (no genre pack, no covers pack)
    const gmOnly = matchCampaignArt({
        campaign,
        state,
        installedChapters: new Set(['gm']),
        useArtPacks: true,
    });
    assert.equal(gmOnly.sceneBgSource, 'core');
    assert.equal(gmOnly.actorSprites['gm:combat-ready'], 'api/boxes-and-kitties/art/asset/gm-beau-combat-ready');
    assert.equal(gmOnly.actorSprites['gm:combat-struck'], 'api/boxes-and-kitties/art/asset/gm-beau-combat-struck');
    assert.ok(gmOnly.battleSprites?.gmCombat?.ready);
    assert.ok(gmOnly.battleSprites?.gmCombat?.struck);

    // Opt-out disables GM combat poses, actorSprites, cover, and battleSprites
    const optedOut = matchCampaignArt({
        campaign,
        state,
        installedChapters: new Set(['gm', 'covers', 'genre-high-fantasy']),
        useArtPacks: false,
    });
    assert.equal(optedOut.useArtPacks, false);
    assert.equal(optedOut.sceneBgSource, 'core');
    assert.equal(optedOut.cover, null);
    assert.equal(optedOut.battleSprites, null);
    assert.deepEqual(optedOut.actorSprites, {});
});

test('matchScenarioArt uses bundled cover only for bundled scenarios and respects useArtPacks', () => {
    const installed = new Set(['covers', 'genre-high-fantasy']);
    const bundled = matchScenarioArt({
        scenario: { id: 'crown-of-thistles', genre: 'high-fantasy', title: 'Crown of Thistles' },
        installedChapters: installed,
        useArtPacks: true,
    });
    assert.match(bundled.coverUrl, /cover-crown-of-thistles/);
    assert.ok(bundled.coverPhoneUrl);

    const custom = matchScenarioArt({
        scenario: { id: 'surprise-xyz', genre: 'high-fantasy', title: 'Market on the Moor', pitch: 'A lively cobbled market square at dawn' },
        installedChapters: installed,
        useArtPacks: true,
    });
    assert.equal(custom.coverAssetId, null);
    assert.match(custom.bgUrl, /\/api\/boxes-and-kitties\/art\/asset\/bg-hf-/);

    const disabled = matchScenarioArt({
        scenario: { id: 'crown-of-thistles', genre: 'high-fantasy', title: 'Crown of Thistles' },
        installedChapters: installed,
        useArtPacks: false,
    });
    assert.equal(disabled.coverAssetId, null);
    assert.match(disabled.bgUrl, /^\/img\/boxes-and-kitties\/core\//);
});

test('art store supports all 12 GM expressions, legacy aliases, combat poses, and preserves manifest focal point', () => {
    for (const expr of CANONICAL_GM_EXPRESSIONS) {
        assert.ok(validateSlot(`gm:${expr}`), `gm:${expr} should be valid`);
    }
    assert.ok(validateSlot('gm:default'));
    assert.ok(validateSlot('gm:combat-ready'));
    assert.ok(validateSlot('gm:combat-struck'));
    assert.ok(validateSlot('gm:dramatic'));
    assert.ok(validateSlot('gm:mischievous'));
    assert.ok(validateSlot('gm:battle'));

    const slots = describeAvailableSlots(
        { frozen: { gm: { displayName: 'Beau' } } },
        { sealed: { locations: [{ id: 'loc-1', name: 'Bridge' }], cast: [] } },
        {
            scene: { location: 'loc-1' },
            battle: { actors: { 'foe-1': { id: 'foe-1', name: 'Goblin', side: 'enemy' } } },
        },
    );
    assert.ok(slots.sprites.some(s => s.slot === 'gm:smug'));
    assert.ok(slots.sprites.some(s => s.slot === 'gm:combat-ready'));
    assert.ok(slots.sprites.some(s => s.slot === 'enemy:foe-1'));

    const baseArt = {
        sceneBg: '/api/boxes-and-kitties/art/asset/bg-hf-royal-road?v=1.0.3',
        sceneBgSource: 'pack',
        sceneBgAssetId: 'bg-hf-royal-road',
        sceneBgFocal: { x: 35, y: 20 },
        actorSprites: { 'party:p1': 'api/boxes-and-kitties/art/asset/comp-hf-knight' },
    };
    const out = applyCampaignAssetOverrides({
        state: { scene: { location: 'loc-1' }, assets: {} },
        art: baseArt,
        gmSprites: { neutral: 'img/boxes-and-kitties/core/gm-beau-neutral.webp' },
    });
    assert.deepEqual(out.art.sceneBgFocal, { x: 35, y: 20 });
    assert.equal(out.art.sceneBgSource, 'pack');
    assert.equal(out.art.sceneBgAssetId, 'bg-hf-royal-road');
    assert.equal(out.art.actorSprites['party:p1'], 'api/boxes-and-kitties/art/asset/comp-hf-knight');

    // Exact gm:smug wins over legacy gm:mischievous, and gm:default fills unspecified expressions
    const overridden = applyCampaignAssetOverrides({
        state: {
            scene: { location: 'loc-1' },
            assets: {
                'gm:default': { url: '/api/boxes-and-kitties/campaigns/c1/assets/a0' },
                'gm:mischievous': { url: '/api/boxes-and-kitties/campaigns/c1/assets/a1' },
                'gm:smug': { url: '/api/boxes-and-kitties/campaigns/c1/assets/a2' },
                'gm:dramatic': { url: '/api/boxes-and-kitties/campaigns/c1/assets/a3' },
                'gm:battle': { url: '/api/boxes-and-kitties/campaigns/c1/assets/a4' },
            },
        },
        art: baseArt,
        gmSprites: { neutral: 'img/boxes-and-kitties/core/gm-beau-neutral.webp' },
    });
    assert.equal(overridden.gmSprites.smug, '/api/boxes-and-kitties/campaigns/c1/assets/a2');
    assert.equal(overridden.gmSprites.shocked, '/api/boxes-and-kitties/campaigns/c1/assets/a3');
    assert.equal(overridden.gmSprites.pleased, '/api/boxes-and-kitties/campaigns/c1/assets/a0');
    assert.equal(overridden.art.actorSprites['gm:combat-ready'], '/api/boxes-and-kitties/campaigns/c1/assets/a4');
});

test('chapter availability cache ignores staging dirs and evicts on missing file in resolveArtAsset', () => {
    const dataRoot = tmpDir('bk-art-cache-');
    try {
        // Staging directory must never register as installed
        const staging = path.join(artPacksRoot(dataRoot), '.tmp-gm-123');
        fs.mkdirSync(staging, { recursive: true });
        assert.equal(installedChaptersSet(dataRoot).has('gm'), false);

        const chapterDirPath = installFakeChapter(dataRoot, 'gm');
        assert.equal(installedChaptersSet(dataRoot).has('gm'), true);

        // Delete one pack file underneath the cache and verify resolveArtAsset evicts cache & falls back cleanly
        const gmAsset = ART_MANIFEST.assets.find(a => a.chapter === 'gm' && a.coreFile);
        assert.ok(gmAsset);
        fs.unlinkSync(path.join(chapterDirPath, gmAsset.file));
        const resolved = resolveArtAsset(gmAsset.id, { dataRoot });
        assert.equal(resolved.source, 'core');
        assert.equal(installedChaptersSet(dataRoot).has('gm'), false);
    } finally {
        artTesting.reset();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    }
});

test('P1-62: a truncated pack file never beats a healthy rendition or fallback, warm or cold', () => {
    const dataRoot = tmpDir('bk-art-truncate-');
    const truncate = file => fs.writeFileSync(file, fs.readFileSync(file).subarray(0, 10));
    try {
        const covers = installFakeChapter(dataRoot, 'covers');
        assert.equal(installedChaptersSet(dataRoot).has('covers'), true, 'warm the availability cache');
        truncate(path.join(covers, 'cover-lantern-below-720x1280.webp'));
        const phone = resolveArtAsset('cover-lantern-below', { variant: 'phone', dataRoot });
        assert.equal(phone.source, 'pack', 'a broken phone file falls back to the healthy full file');
        assert.equal(installedChaptersSet(dataRoot).has('covers'), false, 'the warm availability is dropped');

        truncate(path.join(covers, 'cover-lantern-below.webp'));
        const full = resolveArtAsset('cover-lantern-below', { variant: 'full', dataRoot });
        assert.notEqual(full.source, 'pack');
        assert.notEqual(full.source, 'pack-phone');

        const outfits = installFakeChapter(dataRoot, 'genre-high-fantasy');
        assert.equal(resolveArtAsset('gm-beau-high-fantasy-neutral', { dataRoot }).source, 'pack');
        truncate(path.join(outfits, 'gm-beau-high-fantasy-neutral.webp'));
        const outfit = resolveArtAsset('gm-beau-high-fantasy-neutral', { dataRoot });
        assert.equal(outfit.error, 'art_not_installed', 'a genre outfit keeps its strict family rule');
        artTesting.reset();
        assert.equal(resolveArtAsset('gm-beau-high-fantasy-neutral', { dataRoot }).error, 'art_not_installed', 'cold resolution rejects it too');
    } finally {
        artTesting.reset();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    }
});

test('buildChronicle omits useArtPacks for legacy saves without it and records boolean for new saves', () => {
    const world = { sealed: { locations: [{ id: 'start', name: 'Start' }], cast: [] } };
    const sheet = { name: 'Pip', archetype: 'scout', stats: {} };
    const legacyState = createInitialState({ sheet, world, tierId: 'housecat', lengthId: 'short' });
    delete legacyState.table.useArtPacks;
    const legacyChronicle = buildChronicle({
        campaign: { id: 'legacy', frozen: { title: 'Legacy', genre: 'high-fantasy' } },
        world,
        records: [{ seq: 0, type: 'campaign.begun', data: { state: legacyState } }],
    });
    assert.equal(Object.prototype.hasOwnProperty.call(legacyChronicle, 'useArtPacks'), false);

    const optOutState = createInitialState({
        sheet,
        world,
        tierId: 'housecat',
        lengthId: 'short',
        useArtPacks: false,
    });
    const newChronicle = buildChronicle({
        campaign: { id: 'new-optout', frozen: { title: 'No Packs', genre: 'high-fantasy' } },
        world,
        records: [{ seq: 0, type: 'campaign.begun', data: { state: optOutState } }],
    });
    assert.equal(newChronicle.useArtPacks, false);
});

test('service wires useArtPacks default, explicit begin opt-out, live table toggle, and distinct house coreSprites', async () => {
    const dataRoot = tmpDir('bk-service-art-');
    const accountRoot = path.join(dataRoot, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const prevDataRoot = global.DATA_ROOT;
    global.DATA_ROOT = dataRoot;
    rememberDirectories(accountRoot, { root: accountRoot });
    installFakeChapter(dataRoot, 'gm');
    installFakeChapter(dataRoot, 'covers');
    installFakeChapter(dataRoot, 'genre-high-fantasy');

    try {
        // Overview preserves distinct coreSprites alongside upgraded sprites for house GMs
        const overview = await getOverview(accountRoot);
        const beau = overview.gms.house.find(g => g.id === 'beau');
        assert.ok(beau);
        assert.ok(beau.coreSprites?.neutral);
        assert.match(beau.coreSprites.neutral, /^img\/boxes-and-kitties\//);
        assert.match(beau.sprites.neutral, /^api\/boxes-and-kitties\/art\/asset\/gm-beau-neutral$/);

        // Default account setting is useArtPacks: true
        const settingsRes = await getSettings(accountRoot);
        assert.equal(settingsRes.values.useArtPacks, true);

        // Begin with explicit useArtPacks: false overrides account default true
        const begun = await beginCampaign(accountRoot, {
            scenarioId: 'crown-of-thistles',
            tier: 'housecat',
            length: 'short',
            companion: 'beau',
            character: { name: 'Pip', archetype: 'scout' },
            accept: true,
            useArtPacks: false,
        });
        assert.equal(begun.status, 201, JSON.stringify(begun.body));
        await serviceTesting.idle();
        const cmpId = begun.body.campaign.id;
        assert.equal(begun.body.campaign.state.table.useArtPacks, false);
        assert.equal(begun.body.campaign.art.useArtPacks, false);
        assert.equal(begun.body.campaign.art.sceneBgSource, 'core');
        assert.equal(begun.body.campaign.art.cover, null);
        assert.match(begun.body.campaign.frozen.gm.sprites.neutral, /^img\/boxes-and-kitties\//);

        // Toggle useArtPacks ON via setTable -> returns updated campaign view with pack art active
        // With matchGmOutfitToGenre default true and genre-high-fantasy installed, Beau wears his High Fantasy outfit
        const toggled = await setTable(accountRoot, cmpId, {
            seq: begun.body.campaign.state.seq,
            useArtPacks: true,
        });
        assert.equal(toggled.status, 200, JSON.stringify(toggled.body));
        assert.equal(toggled.body.state.table.useArtPacks, true);
        assert.equal(toggled.body.campaign.art.useArtPacks, true);
        assert.equal(toggled.body.campaign.art.sceneBgSource, 'pack');
        assert.match(toggled.body.campaign.frozen.gm.sprites.neutral, /^api\/boxes-and-kitties\/art\/asset\/gm-beau-high-fantasy-neutral$/);
        // Turning matchGmOutfitToGenre OFF restores the classic GM pack neutral
        const classicToggled = await setTable(accountRoot, cmpId, {
            seq: toggled.body.state.seq,
            matchGmOutfitToGenre: false,
        });
        assert.equal(classicToggled.status, 200, JSON.stringify(classicToggled.body));
        assert.match(classicToggled.body.campaign.frozen.gm.sprites.neutral, /^api\/boxes-and-kitties\/art\/asset\/gm-beau-neutral$/);
    } finally {
        await serviceTesting.idle();
        global.DATA_ROOT = prevDataRoot;
        artTesting.reset();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    }
});

test('Wave 1 portrait attribution: Beau keeps GM combat art, Dez & Lark never share invented faces, side:foe matches by ID, and invited cast portrait links project cleanly', () => {
    const campaign = {
        id: 'cmp-wave1-attr',
        title: 'Neon Precinct',
        frozen: {
            genre: 'cyberpunk',
            scenario: { id: 'neon-precinct' },
            gm: { kind: 'house', id: 'beau', displayName: 'Beau', companion: 'beau' },
        },
    };
    const world = {
        sealed: {
            locations: [{ id: 'loc-alley', name: 'Wet Alley' }],
            cast: [
                { id: 'npc-unmet', name: 'Mysterious Boss', role: 'fixer' },
                { id: 'npc-met-generic', name: 'Dez', role: 'ally' },
            ],
        },
    };
    const state = {
        seq: 4,
        turn: 2,
        act: 1,
        mode: 'battle',
        phase: 'awaiting-choice',
        status: 'active',
        scene: { location: 'loc-alley', locationName: 'Wet Alley', npcsPresent: [] },
        met: ['npc-met-generic'],
        // Nameless state.npcs entries must never be assigned random companion portraits
        npcs: {
            'npc-unmet': { alive: true, disposition: 'wary' },
            'npc-nameless': { alive: true, disposition: 'neutral' },
        },
        party: {
            active: ['companion:beau', 'dez', 'lark', 'guest-mimi'],
            reserve: [],
            members: {
                'companion:beau': { id: 'companion:beau', name: 'Beau', gm: 'beau', role: 'vanguard', hpMax: 14, guardMax: 4, resource: { now: 2, max: 2 }, speed: 5, rating: 7, status: 'active' },
                dez: { id: 'dez', name: 'Dez', role: 'striker', hpMax: 10, guardMax: 2, resource: { now: 2, max: 2 }, speed: 6, rating: 6, status: 'active' },
                lark: { id: 'lark', name: 'Lark', role: 'support', hpMax: 10, guardMax: 2, resource: { now: 2, max: 2 }, speed: 5, rating: 6, status: 'active' },
                'guest-mimi': { id: 'guest-mimi', name: 'Mimi', npcId: 'cast-mimi', role: 'support', hpMax: 10, guardMax: 2, resource: { now: 2, max: 2 }, speed: 5, rating: 6, status: 'active' },
            },
        },
        battle: {
            encounterId: 'enc-alley',
            frame: 'fight',
            round: 1,
            maxRounds: 4,
            actors: [
                { id: 'pc', name: 'Kira', kind: 'pc', side: 'party', health: { now: 12, max: 12 }, alive: true },
                { id: 'companion:beau', name: 'Beau', kind: 'member', side: 'party', health: { now: 14, max: 14 }, alive: true },
                { id: 'dez', name: 'Dez', kind: 'member', side: 'party', health: { now: 10, max: 10 }, alive: true },
                { id: 'lark', name: 'Lark', kind: 'member', side: 'party', health: { now: 10, max: 10 }, alive: true },
                { id: 'guest-mimi', name: 'Mimi', kind: 'member', side: 'party', health: { now: 10, max: 10 }, alive: true },
                { id: 'foe-drone-1', name: 'Security Drone 1', kind: 'foe', side: 'foe', role: 'bruiser', health: { now: 9, max: 9 }, alive: true },
                { id: 'foe-drone-2', name: 'Security Drone 2', kind: 'foe', side: 'foe', role: 'bruiser', health: { now: 9, max: 9 }, alive: true },
            ],
        },
        sheet: { name: 'Kira', archetype: 'scout', health: { now: 12, max: 12 }, stats: {} },
    };

    const installed = new Set(['gm', 'genre-cyberpunk']);
    const art = matchCampaignArt({ campaign, state, world, installedChapters: installed, useArtPacks: true });

    // 1. House companion Beau is skipped from generic party matching (never gets ally-cp-fixer) and keeps GM combat poses
    // With genre-cyberpunk installed and matchGmOutfitToGenre on by default, Beau carries his Cyberpunk combat poses into Battle
    assert.equal(art.actorSprites['party:companion:beau'], undefined);
    assert.equal(art.actorSprites['gm:combat-ready'], 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-combat-ready');
    assert.equal(art.actorSprites['gm:combat-struck'], 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-combat-struck');
    assert.equal(art.actorSprites['gm:beau:combat-ready'], 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-combat-ready');
    assert.ok(art.actorFocus['gm:combat-ready']?.y > 0);

    // 2. Ordinary named party members with no real archetype match do NOT invent companion portraits
    assert.equal(art.actorSprites['party:dez'], undefined);
    assert.equal(art.actorSprites['party:lark'], undefined);

    // 3. Nameless state.npcs entries never invent cast:* portraits
    assert.equal(art.actorSprites['cast:npc-nameless'], undefined);
    assert.equal(art.actorSprites['cast:npc-unmet'], undefined);

    // 4. Foes with side: 'foe' match by exact enemy:<actorId> (fixing side !== 'enemy' bug)
    assert.ok(art.actorSprites['enemy:foe-drone-1'], 'side: foe actor should resolve enemy:<id> sprite');
    assert.ok(art.actorSprites['enemy:foe-drone-2'], 'duplicate ordinal foe should also resolve enemy:<id> sprite');
    assert.ok(art.actorFocus['enemy:foe-drone-1']);

    // 5. describeAvailableSlots also accepts side: 'foe'
    const slots = describeAvailableSlots(campaign, world, state);
    assert.ok(slots.sprites.some(s => s.slot === 'enemy:foe-drone-1'));
    assert.ok(slots.sprites.some(s => s.slot === 'enemy:foe-drone-2'));

    // 6. publicCampaign projects member.gm & invited cast portraitUrl onto battle actors without changing kind:'member'
    const cast = {
        members: [
            { id: 'cast-mimi', name: 'Mimi', portraitFile: 'cast-mimi.png' },
        ],
    };
    const view = publicCampaign(campaign, world, state, null, null, cast);
    const beauActor = view.state.battle.actors.find(a => a.id === 'companion:beau');
    const mimiActor = view.state.battle.actors.find(a => a.id === 'guest-mimi');
    assert.equal(beauActor.kind, 'member');
    assert.equal(beauActor.gm, 'beau');
    assert.equal(mimiActor.kind, 'member');
    assert.equal(mimiActor.npcId, 'cast-mimi');
    assert.equal(mimiActor.portraitUrl, '/api/boxes-and-kitties/campaigns/cmp-wave1-attr/cast/cast-mimi/portrait');

    // 7. applyCampaignAssetOverrides preserves actorFocus and updates override focal coordinates
    const overridden = applyCampaignAssetOverrides({
        state: {
            scene: { location: 'loc-alley' },
            assets: {
                'enemy:foe-drone-1': {
                    url: '/api/boxes-and-kitties/campaigns/cmp-wave1-attr/assets/a9',
                    focalX: 42,
                    focalY: 18,
                },
            },
        },
        art,
        gmSprites: {},
    });
    assert.equal(overridden.art.assignedSlots['enemy:foe-drone-1']?.url, '/api/boxes-and-kitties/campaigns/cmp-wave1-attr/assets/a9');
    assert.deepEqual(overridden.art.actorFocus['enemy:foe-drone-1'], { x: 42, y: 18, framing: 'custom' });
});
