import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
    GM_EXPRESSION_SLOTS,
    HOUSE_GM_GENRE_WARDROBE,
    HOUSE_GM_IDS,
    HOUSE_GMS,
    housePackFor,
    packHash,
    isClassicAliasOutfit,
    resolveWardrobeGenre,
    wardrobeEntryFor,
} from '../src/boxes-and-kitties/content/gm-packs.js';
import { GENRES } from '../src/boxes-and-kitties/content/genres.js';
import {
    ART_MANIFEST,
    ART_MANIFEST_ACTUAL_SHA256,
    ART_MANIFEST_SHA256,
    GM_OUTFIT_INDEX,
    lookupGmOutfitAssets,
} from '../src/boxes-and-kitties/art/manifest.js';
import {
    buildWardrobeSnapshot,
    resolveGmAppearance,
} from '../src/boxes-and-kitties/art/gm-appearance.js';
import {
    getArtSearchIndex,
    matchCampaignArt,
} from '../src/boxes-and-kitties/art/match.js';
import {
    PACK_RECEIPT_FILE,
    PACK_RECEIPT_SCHEMA,
    artPacksRoot,
    chapterSpecFor,
    invalidateChapterCache,
    isChapterInstalled,
    resolveArtAsset,
} from '../src/boxes-and-kitties/art/packs.js';
import { applyCampaignAssetOverrides } from '../src/boxes-and-kitties/art/store.js';
import { gmAppearanceDirective } from '../src/boxes-and-kitties/prompts/house-voice.js';
import { compilePrompt } from '../src/boxes-and-kitties/prompts/compiler.js';
import { buildPolishUserMessage } from '../src/boxes-and-kitties/modules/prose-polish.js';
import { gmVoiceFor } from '../src/boxes-and-kitties/turn-job.js';

const GENRE_IDS = Object.keys(GENRES);

describe('Boxes & Kitties GM genre outfits', () => {
    it('pins Art Pack v1.0.0 manifest (fetching published v1.3.0 release assets) with 644 approved genre outfit sprites across all 16 genres and 14 expressions', () => {
        assert.equal(ART_MANIFEST.artVersion, '1.0.0');
        assert.equal(ART_MANIFEST.releaseTag, 'v1.3.0');
        assert.equal(ART_MANIFEST.catalogue?.revision, 4);
        assert.equal(ART_MANIFEST_ACTUAL_SHA256, ART_MANIFEST_SHA256);
        assert.equal(ART_MANIFEST_SHA256, '5e0acf89d6e5dcbaa02f209eb55a53d37fc230e4e737afa1c26685607b17e3da');

        let outfitCount = 0;
        for (const genreId of GENRE_IDS) {
            for (const gmId of HOUSE_GM_IDS) {
                const map = lookupGmOutfitAssets(gmId, genreId);
                if (isClassicAliasOutfit(gmId, genreId)) {
                    assert.equal(map, null, `${gmId} in ${genreId} aliases classic base`);
                    continue;
                }
                assert.ok(map, `Expected manifest genre outfit map for ${gmId} in ${genreId}`);
                for (const expr of GM_EXPRESSION_SLOTS) {
                    const asset = map[expr];
                    assert.ok(asset, `Missing ${gmId}/${genreId}/${expr} in v1.3.0 manifest`);
                    assert.equal(asset.subkind, 'genre-outfit');
                    assert.equal(asset.gmId, gmId);
                    assert.equal(asset.genre, genreId);
                    assert.equal(asset.expression, expr);
                    assert.equal(asset.chapter, `genre-${genreId}`);
                    outfitCount += 1;
                }
            }
        }
        assert.equal(outfitCount, 644);
        assert.equal(GM_OUTFIT_INDEX.size, 46);
    });

    it('keeps wardrobe catalogue immutable and leaves HOUSE_GMS and packHash intact', () => {
        assert.equal(Object.isFrozen(HOUSE_GM_GENRE_WARDROBE), true);
        assert.equal(GENRE_IDS.length, 16);
        for (const genreId of GENRE_IDS) {
            for (const gmId of HOUSE_GM_IDS) {
                const entry = wardrobeEntryFor(gmId, genreId);
                assert.ok(entry, `Missing wardrobe entry for ${gmId}/${genreId}`);
                assert.equal(typeof entry.wearing, 'string');
                assert.ok(entry.wearing.length > 20);
            }
        }
        // Existing House GM definitions and deterministic hashes remain stable.
        for (const gmId of HOUSE_GM_IDS) {
            const pack = housePackFor(gmId);
            assert.ok(pack);
            assert.equal(pack.id, gmId);
            assert.equal(pack.kind, 'bundled');
            const hash = packHash(pack);
            assert.ok(hash && hash.length >= 16);
            assert.equal(HOUSE_GMS[gmId].id, gmId);
        }
    });

    it('keeps genre outfits out of backdrop/cast/creature search index and never falls back to classic WebP on resolveArtAsset', () => {
        const index = getArtSearchIndex();
        for (const [kind, entries] of index.byKind.entries()) {
            const leaked = entries.filter(a => a.subkind === 'genre-outfit');
            assert.equal(leaked.length, 0, `Genre outfit leaked into search index kind ${kind}`);
        }

        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-outfit-resolve-'));
        try {
            // Uninstalled genre outfit MUST return art_not_installed, NEVER classic butler WebP.
            const beauCyber = resolveArtAsset('gm-beau-cyberpunk-neutral', { dataRoot: tempRoot });
            assert.equal(beauCyber.error, 'art_not_installed');
            assert.equal(beauCyber.chapter, 'genre-cyberpunk');

            const krisCyber = resolveArtAsset('gm-mecha-kris-cyberpunk-combat-ready', { dataRoot: tempRoot });
            assert.equal(krisCyber.error, 'art_not_installed');
            assert.equal(krisCyber.chapter, 'genre-cyberpunk');
        } finally {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    it('resolves outfit family BEFORE expressions, carries battle poses, and never mixes genre and classic families', () => {
        const beau = { id: 'beau', kind: 'bundled', displayName: 'Beau', sprites: housePackFor('beau').sprites };

        // 1. With genre-cyberpunk installed (even without gm chapter!), all 14 slots resolve inside cyberpunk.
        const cyber = resolveGmAppearance({
            gm: beau,
            genreKey: 'cyberpunk',
            table: { matchGmOutfitToGenre: true, useArtPacks: true },
            installedChapters: new Set(['genre-cyberpunk']),
            useArtPacks: true,
        });
        assert.equal(cyber.source, 'pack-genre');
        assert.equal(cyber.familyKey, 'pack:beau:cyberpunk');
        assert.equal(cyber.confirmed, true);
        assert.equal(cyber.needsChapterDownload, false);
        assert.equal(cyber.normalSprites.neutral, 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-neutral');
        assert.equal(cyber.normalSprites.smug, 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-smug');
        assert.equal(cyber.combatSprites.ready, 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-combat-ready');
        assert.equal(cyber.combatSprites.struck, 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-combat-struck');
        assert.equal(Object.keys(cyber.substitutions).length, 0);

        // 2. Partial saved outfit falls back strictly INSIDE the saved outfit family (zero classic fallback).
        const savedManifest = {
            assets: [
                {
                    id: 'asset-saved-neutral',
                    url: '/api/boxes-and-kitties/campaigns/c1/assets/asset-saved-neutral',
                    outfitGroup: {
                        groupId: 'grp-cyber-1',
                        gmId: 'beau',
                        genre: 'cyberpunk',
                        expression: 'neutral',
                        wearing: 'Wearing a custom neon street jacket.',
                    },
                },
                {
                    id: 'asset-saved-grim',
                    url: '/api/boxes-and-kitties/campaigns/c1/assets/asset-saved-grim',
                    outfitGroup: {
                        groupId: 'grp-cyber-1',
                        gmId: 'beau',
                        genre: 'cyberpunk',
                        expression: 'grim',
                        wearing: 'Wearing a custom neon street jacket.',
                    },
                },
            ],
        };
        const saved = resolveGmAppearance({
            gm: beau,
            genreKey: 'cyberpunk',
            table: {
                matchGmOutfitToGenre: true,
                useArtPacks: false, // saved outfit still works even with art packs off!
                gmOutfitChoice: { source: 'saved', groupId: 'grp-cyber-1' },
            },
            assetsManifest: savedManifest,
            campaignId: 'c1',
            installedChapters: new Set(),
            useArtPacks: false,
        });
        assert.equal(saved.source, 'saved');
        assert.equal(saved.confirmed, true);
        assert.equal(saved.normalSprites.neutral, 'api/boxes-and-kitties/campaigns/c1/assets/asset-saved-neutral');
        // Mourning falls back to grim inside the same saved family (never base!)
        assert.equal(saved.normalSprites.mourning, 'api/boxes-and-kitties/campaigns/c1/assets/asset-saved-grim');
        assert.equal(saved.substitutions.mourning, 'grim');
        // Combat-ready falls back to grim inside the saved family (never classic combat pose!)
        assert.equal(saved.combatSprites.ready, 'api/boxes-and-kitties/campaigns/c1/assets/asset-saved-grim');
        assert.equal(saved.substitutions['combat-ready'], 'grim');

        // 3. When genre-cyberpunk is NOT installed, falls back to base cleanly and marks needsChapterDownload.
        const uninstalled = resolveGmAppearance({
            gm: beau,
            genreKey: 'cyberpunk',
            table: { matchGmOutfitToGenre: true, useArtPacks: true },
            installedChapters: new Set(),
            useArtPacks: true,
        });
        assert.equal(uninstalled.source, 'core-base');
        assert.equal(uninstalled.confirmed, false);
        assert.equal(uninstalled.needsChapterDownload, true);
        assert.equal(uninstalled.wearing, null);

        // 4. Cosy Mystery aliases Beau & Bella to confirmed base, while Mecha-Kris gets his village outfit.
        const beauCosy = resolveGmAppearance({
            gm: beau,
            genreKey: 'cosy-mystery',
            table: { matchGmOutfitToGenre: true, useArtPacks: true },
            installedChapters: new Set(),
            useArtPacks: true,
        });
        assert.equal(beauCosy.confirmed, true);
        assert.equal(beauCosy.needsChapterDownload, false);
        assert.match(beauCosy.wearing, /waistcoat/i);

        const kris = { id: 'mecha-kris', kind: 'bundled', displayName: 'Mecha-Kris', sprites: housePackFor('mecha-kris').sprites };
        const krisCosy = resolveGmAppearance({
            gm: kris,
            genreKey: 'cosy-mystery',
            table: { matchGmOutfitToGenre: true, useArtPacks: true },
            installedChapters: new Set(['genre-cosy-mystery']),
            useArtPacks: true,
        });
        assert.equal(krisCosy.source, 'pack-genre');
        assert.equal(krisCosy.normalSprites.neutral, 'api/boxes-and-kitties/art/asset/gm-mecha-kris-cosy-mystery-neutral');
        assert.match(krisCosy.wearing, /cardigan/i);

        // 5. Custom GM named "Beau" is NEVER treated as House GM Beau.
        const customBeau = {
            id: 'custom-123',
            kind: 'custom',
            displayName: 'Beau',
            sprites: { neutral: 'api/boxes-and-kitties/gms/custom-123/portrait.webp' },
        };
        const customResolved = resolveGmAppearance({
            gm: customBeau,
            genreKey: 'cyberpunk',
            table: { matchGmOutfitToGenre: true, useArtPacks: true },
            installedChapters: new Set(['genre-cyberpunk']),
            useArtPacks: true,
        });
        assert.equal(customResolved.isHouseGm, false);
        assert.equal(customResolved.source, 'custom-base');
        assert.equal(customResolved.gmIdentity, 'custom-123');
        assert.equal(customResolved.normalSprites.neutral, 'api/boxes-and-kitties/gms/custom-123/portrait.webp');
    });

    it('reversibly parks manual gm:* overrides when a managed outfit is active', () => {
        const beau = { id: 'beau', kind: 'bundled', displayName: 'Beau', sprites: housePackFor('beau').sprites };
        const stateAssets = {
            'gm:neutral': { url: '/api/boxes-and-kitties/campaigns/c1/assets/manual-1' },
            'gm:smug': { url: '/api/boxes-and-kitties/campaigns/c1/assets/manual-2' },
        };

        // Without explicit managed choice, existing manual assignments stay active.
        const manualMode = resolveGmAppearance({
            gm: beau,
            genreKey: 'cyberpunk',
            table: { matchGmOutfitToGenre: true, useArtPacks: true },
            assets: stateAssets,
            installedChapters: new Set(['genre-cyberpunk']),
            useArtPacks: true,
        });
        assert.equal(manualMode.source, 'manual');
        assert.equal(manualMode.overrideManualGm, false);

        // Selecting managed downloaded outfit overrides manual gm:* overlays without deleting state.assets.
        const packChoice = resolveGmAppearance({
            gm: beau,
            genreKey: 'cyberpunk',
            table: { matchGmOutfitToGenre: true, useArtPacks: true, gmOutfitChoice: { source: 'pack' } },
            assets: stateAssets,
            installedChapters: new Set(['genre-cyberpunk']),
            useArtPacks: true,
        });
        assert.equal(packChoice.source, 'pack-genre');
        assert.equal(packChoice.overrideManualGm, true);

        const applied = applyCampaignAssetOverrides({
            state: { scene: { location: 'loc-1' }, assets: stateAssets },
            art: { actorSprites: { 'gm:combat-ready': packChoice.combatSprites.ready } },
            gmSprites: packChoice.normalSprites,
            gmAppearance: packChoice,
        });
        assert.equal(applied.gmSprites.neutral, 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-neutral');
        assert.equal(applied.gmSprites.smug, 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-smug');
        // Original manual entries remain intact on state.assets!
        assert.equal(stateAssets['gm:neutral'].url, '/api/boxes-and-kitties/campaigns/c1/assets/manual-1');
    });

    it('carries active genre outfit into battle sprites via matchCampaignArt', () => {
        const campaign = {
            id: 'c-cyber',
            frozen: {
                genre: 'cyberpunk',
                gm: { id: 'beau', kind: 'bundled', displayName: 'Beau', sprites: housePackFor('beau').sprites },
            },
        };
        const state = {
            scene: { location: 'loc-1' },
            table: { useArtPacks: true, matchGmOutfitToGenre: true },
            assets: {},
            battle: { actors: {} },
        };
        const art = matchCampaignArt({
            campaign,
            world: { sealed: { locations: [{ id: 'loc-1', name: 'Neon Alley', tags: ['neon'] }] } },
            state,
            installedChapters: new Set(['genre-cyberpunk']),
            useArtPacks: true,
        });
        assert.equal(art.gmAppearance.source, 'pack-genre');
        assert.equal(art.actorSprites['gm:combat-ready'], 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-combat-ready');
        assert.equal(art.actorSprites['gm:combat-struck'], 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-combat-struck');
        assert.match(art.battleSprites.gmCombat.ready, /^\/api\/boxes-and-kitties\/art\/asset\/gm-beau-cyberpunk-combat-ready\?v=1\.0\.0/);
        assert.match(art.battleSprites.gmCombat.struck, /^\/api\/boxes-and-kitties\/art\/asset\/gm-beau-cyberpunk-combat-struck\?v=1\.0\.0/);
    });

    it('locks narration prompts and polish pass to the confirmed on-screen wardrobe and forbids inventing uninstalled clothes', () => {
        const beau = { id: 'beau', kind: 'bundled', displayName: 'Beau', sprites: housePackFor('beau').sprites };
        const cyber = resolveGmAppearance({
            gm: beau,
            genreKey: 'cyberpunk',
            table: { matchGmOutfitToGenre: true, useArtPacks: true },
            installedChapters: new Set(['genre-cyberpunk']),
            useArtPacks: true,
        });
        const cyberSnapshot = buildWardrobeSnapshot(cyber);
        const campaign = {
            id: 'c-1',
            frozen: {
                genre: 'cyberpunk',
                gm: { id: 'beau', kind: 'bundled', displayName: 'Beau', packHash: housePackFor('beau').packHash, voiceSheet: housePackFor('beau').voiceSheet },
            },
        };
        const gm = gmVoiceFor(campaign, null, { wardrobe: cyberSnapshot });
        assert.equal(gm.kind, 'bundled');
        assert.equal(gm.wardrobe.confirmed, true);

        const directive = gmAppearanceDirective(gm);
        assert.ok(directive);
        assert.match(directive, /techwear/i);
        assert.match(directive, /never mention garments from a different outfit/i);

        const compiled = compilePrompt({
            moduleId: 'narration',
            gm,
            campaign: { title: 'Neon Rain', frozen: { genre: 'cyberpunk' } },
            world: { synopsis: 'A rain-slick neon alley.' },
            persona: { name: 'Kira' },
            ruling: { outcome: 'hit', roll: 14, target: 10 },
            task: 'Narrate the beat.',
        });
        const systemText = compiled.messages.map(m => m.content).join('\n');
        assert.match(systemText, /Game Master appearance on screen/);
        assert.match(systemText, /techwear/i);

        const polishMsg = buildPolishUserMessage('Beau adjusts his collar.', { gm });
        assert.match(polishMsg, /Game Master appearance on screen/);
        assert.match(polishMsg, /techwear/i);

        // Uninstalled cyberpunk pack: directive MUST forbid inventing clothes.
        const uninstalled = resolveGmAppearance({
            gm: beau,
            genreKey: 'cyberpunk',
            table: { matchGmOutfitToGenre: true, useArtPacks: true },
            installedChapters: new Set(),
            useArtPacks: true,
        });
        const unconfirmedGm = gmVoiceFor(campaign, null, { wardrobe: buildWardrobeSnapshot(uninstalled) });
        const unnamedDirective = gmAppearanceDirective(unconfirmedGm);
        assert.equal(
            unnamedDirective,
            'Keep clothing unnamed. Express the GM\'s personality through voice and expression. Only describe a person already present in the scene.',
        );
    });

    it('detects effective wardrobe genre from unlocked custom draft title and pitch only with sufficient score and lead', () => {
        assert.equal(
            resolveWardrobeGenre({
                genre: 'high-fantasy',
                locked: true,
                title: 'Neon Cyberpunk Megacorp',
                pitch: 'Hackers in chrome nightclubs.',
            }),
            'high-fantasy',
        );
        assert.equal(
            resolveWardrobeGenre({
                genre: 'high-fantasy',
                locked: false,
                title: 'Neon Megacorp Job',
                pitch: 'Netrunners breaking into a chrome cyberware vault in a rain-slick sprawl.',
            }),
            'cyberpunk',
        );
        // Weak or ambiguous prompt stays on primary genre.
        assert.equal(
            resolveWardrobeGenre({
                genre: 'high-fantasy',
                locked: false,
                title: 'A Quiet Journey',
                pitch: 'Two friends travel down a dusty road.',
            }),
            'high-fantasy',
        );
    });
    it('P1-58: reports whether a downloadable outfit exists, independently of the source shown now', () => {
        const beau = { id: 'beau', kind: 'bundled', displayName: 'Beau', sprites: housePackFor('beau').sprites };
        const resolve = (gm, genreKey, table, installed, assets = null) => resolveGmAppearance({
            gm, genreKey, table: { matchGmOutfitToGenre: true, useArtPacks: true, ...table }, assets, installedChapters: new Set(installed), useArtPacks: true,
        });
        const custom = { id: 'custom-9', kind: 'custom', displayName: 'Nib', sprites: { neutral: 'api/boxes-and-kitties/gms/custom-9/portrait.webp' } };
        assert.equal(resolve(custom, 'cyberpunk', {}, ['genre-cyberpunk']).packOutfit, '', 'a custom GM has no house outfit');
        assert.equal(resolve(beau, 'cyberpunk', { useArtPacks: false }, ['genre-cyberpunk']).packOutfit, '', 'packs off offers neither');
        assert.equal(resolve(beau, 'cosy-mystery', {}, ['genre-cosy-mystery']).packOutfit, '', 'a classic alias has no separate outfit');
        const manual = { 'gm:neutral': { url: '/api/boxes-and-kitties/campaigns/c1/assets/manual-1' } };
        const hidden = resolve(beau, 'cyberpunk', {}, [], manual);
        assert.equal(hidden.source, 'manual');
        assert.equal(hidden.needsChapterDownload, false);
        assert.equal(hidden.packOutfit, 'download', 'manual art no longer hides the missing chapter');
        const installed = resolve(beau, 'cyberpunk', {}, ['genre-cyberpunk'], manual);
        assert.equal(installed.source, 'manual');
        assert.equal(installed.packOutfit, 'ready', 'the installed alternative can be offered');
        assert.equal(resolve(beau, 'cyberpunk', { matchGmOutfitToGenre: false }, ['genre-cyberpunk']).packOutfit, 'ready');
    });

    it('gives every house GM a distinct face for all 14 expressions in classic and every genre outfit', () => {
        const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-outfit-coverage-'));
        const chapterIds = ['gm', ...GENRE_IDS.map(id => `genre-${id}`)];
        const assetsById = new Map(ART_MANIFEST.assets.map(asset => [asset.id, asset]));
        try {
            for (const chapterId of chapterIds) {
                const chapter = chapterSpecFor(chapterId);
                const dir = path.join(artPacksRoot(tempRoot), chapterId);
                fs.mkdirSync(dir, { recursive: true });
                for (const file of chapter.files) {
                    const fd = fs.openSync(path.join(dir, file.file), 'w');
                    fs.ftruncateSync(fd, file.bytes);
                    fs.closeSync(fd);
                }
                fs.writeFileSync(path.join(dir, PACK_RECEIPT_FILE), JSON.stringify({
                    schema: PACK_RECEIPT_SCHEMA,
                    version: ART_MANIFEST.artVersion,
                    chapter: chapterId,
                    bytes: chapter.bytes,
                    fileCount: chapter.fileCount,
                }));
                assert.equal(isChapterInstalled(chapterId, tempRoot), true, chapterId);
            }

            const served = new Map();
            for (const gmId of HOUSE_GM_IDS) {
                for (const genreKey of [null, ...GENRE_IDS]) {
                    const label = `${gmId} in ${genreKey || 'classic'}`;
                    const appearance = resolveGmAppearance({
                        gm: { id: gmId, kind: 'bundled', sprites: housePackFor(gmId).sprites },
                        genreKey,
                        table: { matchGmOutfitToGenre: true, useArtPacks: true },
                        installedChapters: new Set(chapterIds),
                        useArtPacks: true,
                    });
                    assert.deepEqual(appearance.substitutions, {}, label);
                    assert.deepEqual(Object.keys(appearance.slots).sort(), [...GM_EXPRESSION_SLOTS].sort(), label);
                    const files = [];
                    const hashes = [];
                    for (const expr of GM_EXPRESSION_SLOTS) {
                        const assetId = appearance.slots[expr].split('/').pop();
                        const asset = resolveArtAsset(assetId, { dataRoot: tempRoot });
                        assert.equal(asset.error, undefined, `${label} ${expr}`);
                        assert.ok(fs.existsSync(asset.filePath), `${label} ${expr}`);
                        files.push(asset.filePath);
                        hashes.push(assetsById.get(assetId)?.sha256 ?? asset.filePath);
                    }
                    assert.equal(new Set(files).size, GM_EXPRESSION_SLOTS.length, `${label} serves 14 different files`);
                    assert.equal(new Set(hashes).size, GM_EXPRESSION_SLOTS.length, `${label} serves 14 different images`);
                    served.set(label, { appearance, files });
                }
            }

            for (const gmId of ['beau', 'bella']) {
                const classic = served.get(`${gmId} in classic`);
                const cosy = served.get(`${gmId} in cosy-mystery`);
                assert.equal(classic.appearance.source, 'pack-base');
                assert.equal(cosy.appearance.status, 'classic-alias', 'Cosy Mystery deliberately reuses the classic outfit');
                assert.deepEqual(cosy.files, classic.files);
            }
            assert.equal(served.get('mecha-kris in cosy-mystery').appearance.source, 'pack-genre');
            const krisClassic = served.get('mecha-kris in classic');
            assert.equal(krisClassic.appearance.source, 'pack-base');
            assert.ok(krisClassic.appearance.slots['combat-ready'] && krisClassic.appearance.slots['combat-struck']);
            for (const genreKey of GENRE_IDS) {
                if (isClassicAliasOutfit('beau', genreKey)) continue;
                assert.equal(served.get(`beau in ${genreKey}`).appearance.source, 'pack-genre', genreKey);
            }
        } finally {
            invalidateChapterCache(tempRoot);
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });
});
