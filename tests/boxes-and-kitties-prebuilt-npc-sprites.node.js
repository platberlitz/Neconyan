/* global globalThis */
/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-prebuilt-npc-'));
globalThis.DATA_ROOT = dataRoot;
process.on('exit', () => fs.rmSync(dataRoot, { recursive: true, force: true }));

const { matchScenarioSprite } = await import('../src/boxes-and-kitties/art/match.js');
const { ART_MANIFEST } = await import('../src/boxes-and-kitties/art/manifest.js');
const { artPacksRoot, resolveArtDataRoot } = await import('../src/boxes-and-kitties/art/packs.js');
const { createCampaign } = await import('../src/boxes-and-kitties/store/campaign-store.js');
const { workshopRoster, workshopGenerate, testing } = await import('../src/boxes-and-kitties/service.js');

function pngBytes(width, height, color = [40, 120, 200, 255]) {
    const crc32 = bytes => {
        let crc = 0xffffffff;
        for (const byte of bytes) {
            crc ^= byte;
            for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
        }
        return (crc ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const out = Buffer.alloc(12 + data.length);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(crc32(body), 8 + data.length);
        return out;
    };
    const size = Buffer.alloc(13);
    size.writeUInt32BE(width, 0);
    size.writeUInt32BE(height, 4);
    size[8] = 8;
    size[9] = 6;
    const row = Buffer.alloc(width * 4 + 1);
    for (let x = 0; x < width; x += 1) row.set(color, 1 + x * 4);
    const pixels = Buffer.concat(Array.from({ length: height }, () => row));
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', size),
        chunk('IDAT', deflateSync(pixels)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

function installSyntheticChapters(bytes) {
    const chapters = new Set();
    const packsDir = artPacksRoot(resolveArtDataRoot(dataRoot));
    for (const chapter of ART_MANIFEST.chapters || []) {
        chapters.add(chapter.id);
        const dir = path.join(packsDir, chapter.id);
        fs.mkdirSync(dir, { recursive: true });
        for (const file of chapter.files || []) {
            const target = path.join(dir, file.file);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            const out = Buffer.alloc(file.bytes);
            if (bytes?.length) bytes.copy(out, 0, 0, Math.min(bytes.length, out.length));
            fs.writeFileSync(target, out);
        }
    }
    return chapters;
}

const PURSUIT_CASES = [
    ['the-glass-vault', 'Rival Crew', 'sc-the-glass-vault-rival-crew-thief'],
    ['murder-at-wren-cottage', 'Sharp-Tongued Heiress', 'sc-murder-at-wren-cottage-pemberton-sister'],
    ['the-quiet-between-stars', 'Bounty Hunter', 'sc-the-quiet-between-stars-hired-hunter'],
    ['blackwater-manor', 'Wailing Shade', 'sc-blackwater-manor-drowned-heir'],
];

test('all 94 scenario characters across 12 scenarios + 4 explicit pursuit mappings resolve cleanly with negative isolation', () => {
    const installed = installSyntheticChapters(pngBytes(8, 8));
    let totalCharacters = 0;
    const missed = [];

    const map = JSON.parse(fs.readFileSync(new URL('./fixtures/boxes-and-kitties/prebuilt-scenario-cast-94.json', import.meta.url), 'utf8'));
    const all94 = [...(map.preservedCrownOfThistles8 || []), ...(map.newScenario86 || [])];
    assert.equal(all94.length, 94, `expected 94 authored scenario identities, got ${all94.length}`);
    for (const item of all94) {
        totalCharacters += 1;
        const hit = matchScenarioSprite({
            actor: { id: item.id, name: item.name },
            scenarioId: item.scenarioId,
            installedChapters: installed,
            useArtPacks: true,
        });
        if (!hit) missed.push(`${item.scenarioId}: ${item.name}`);
    }

    assert.equal(totalCharacters, 94);
    assert.deepEqual(missed, [], `unmatched scenario actors: ${missed.join(', ')}`);

    // Explicitly verify Otis Tolliver and Tam Wren.
    const otis = matchScenarioSprite({
        actor: { id: 'ally-otis-tolliver', name: 'Otis Tolliver' },
        scenarioId: 'last-train-to-perdition',
        installedChapters: installed,
        useArtPacks: true,
    });
    assert.equal(otis?.assetId, 'sc-last-train-to-perdition-ally-otis-tolliver');
    assert.equal(otis?.source, 'pack');

    // Verify all 4 explicit pursuit mappings for base name, ' 1', and ' 2' ONLY.
    for (const [scenarioId, baseName, expectedAssetId] of PURSUIT_CASES) {
        for (const variant of [baseName, `${baseName} 1`, `${baseName} 2`]) {
            const hit = matchScenarioSprite({
                actor: { id: `foe-${variant.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name: variant },
                scenarioId,
                installedChapters: installed,
                useArtPacks: true,
            });
            assert.equal(hit?.assetId, expectedAssetId, `${scenarioId} / ${variant}`);
        }
        // Negative: ordinal 3 or extra words must not match.
        assert.equal(matchScenarioSprite({
            actor: { id: 'foe-3', name: `${baseName} 3` },
            scenarioId,
            installedChapters: installed,
            useArtPacks: true,
        }), null, `${scenarioId} / ${baseName} 3 must not alias`);
        assert.equal(matchScenarioSprite({
            actor: { id: 'foe-leader', name: `${baseName} Leader` },
            scenarioId,
            installedChapters: installed,
            useArtPacks: true,
        }), null, `${scenarioId} / ${baseName} Leader must not alias`);
        // Negative: disabled art packs returns null.
        assert.equal(matchScenarioSprite({
            actor: { id: 'foe-off', name: baseName },
            scenarioId,
            installedChapters: installed,
            useArtPacks: false,
        }), null);
    }

    // Cross-scenario negative collision checks.
    assert.equal(matchScenarioSprite({ actor: { name: 'Rival Crew' }, scenarioId: 'murder-at-wren-cottage', installedChapters: installed, useArtPacks: true }), null);
    assert.equal(matchScenarioSprite({ actor: { name: 'Sharp-Tongued Heiress' }, scenarioId: 'blackwater-manor', installedChapters: installed, useArtPacks: true }), null);
    assert.equal(matchScenarioSprite({ actor: { name: 'Bounty Hunter' }, scenarioId: 'the-glass-vault', installedChapters: installed, useArtPacks: true }), null);
    assert.equal(matchScenarioSprite({ actor: { name: 'Wailing Shade' }, scenarioId: 'the-quiet-between-stars', installedChapters: installed, useArtPacks: true }), null);
});

test('Workshop exposes Otis Tolliver pack neutral base, hides unmet sealed NPCs, and sends pack reference on expression-only draw', async () => {
    const samplePng = pngBytes(12, 16, [210, 90, 60, 255]);
    installSyntheticChapters(samplePng);
    const acctRoot = path.join(dataRoot, 'acct-otis');
    const root = path.join(acctRoot, 'boxes-and-kitties');
    fs.mkdirSync(root, { recursive: true });

    const initState = {
        turn: 1,
        act: 1,
        mode: 'story',
        status: 'active',
        clocks: { extra: {} },
        met: [],
        assets: {},
        table: { useArtPacks: true },
        party: {
            active: ['pc', 'ally-otis-tolliver'],
            reserve: [],
            members: {
                pc: { id: 'pc', name: 'Hero', role: 'drifter' },
                'ally-otis-tolliver': { id: 'ally-otis-tolliver', castId: 'ally-otis-tolliver', name: 'Otis Tolliver', role: 'conductor' },
            },
        },
        battle: {
            actors: {
                'foe-1': { id: 'foe-1', side: 'enemy', name: 'Rival Crew 1' },
            },
        },
    };
    const campaign = createCampaign(root, {
        title: 'Last Train to Perdition',
        frozen: {
            gm: { id: 'beau', displayName: 'Beau' },
            scenario: { id: 'last-train-to-perdition', title: 'Last Train to Perdition' },
        },
        world: {
            cast: [{ id: 'ally-otis-tolliver', name: 'Otis Tolliver', role: 'conductor' }],
            sealed: {
                cast: [{ id: 'secret-villain', name: 'Hidden Villain', role: 'mastermind' }],
            },
        },
        initialState: initState,
    });

    const roster = await workshopRoster(acctRoot, { campaignId: campaign.id });
    const party = roster.groups.find(g => g.id === 'party')?.people || [];
    const cast = roster.groups.find(g => g.id === 'cast')?.people || [];
    const otis = party.find(p => p.name === 'Otis Tolliver');
    assert.ok(otis, 'Otis should appear in Workshop party');
    assert.equal(otis.have, 0, 'pack sprite is not counted as saved campaign asset');
    assert.equal(otis.pack?.neutral?.source, 'pack');
    assert.equal(otis.pack?.neutral?.assetId, 'sc-last-train-to-perdition-ally-otis-tolliver');
    assert.equal(cast.some(p => p.name === 'Hidden Villain'), false, 'unmet sealed cast must stay hidden');

    // Mock an editing-capable QIG runner and request ONLY 'pleased' (no neutral).
    const calls = [];
    const prevQig = testing.getQig?.();
    testing.setQig({
        settings: { provider: 'gptimage', gptImageKey: 'synthetic-not-a-key' },
        runner: async input => {
            calls.push(input);
            return { bytes: samplePng };
        },
    });
    try {
        await workshopGenerate(acctRoot, {
            campaignId: campaign.id,
            target: { base: 'party:ally-otis-tolliver', name: 'Otis Tolliver', autoSave: false },
            expressions: ['pleased'],
        });
        await testing.idle();
    } finally {
        testing.setQig(prevQig || null);
    }

    assert.equal(calls.length, 1, 'must draw only pleased, never an extra neutral base');
    assert.equal(calls[0].editReference?.source, 'pack', 'must pass installed pack neutral bytes as editReference');
    assert.ok(Buffer.from(calls[0].editReference?.base64 || '', 'base64').subarray(0, samplePng.length).equals(samplePng));
});
