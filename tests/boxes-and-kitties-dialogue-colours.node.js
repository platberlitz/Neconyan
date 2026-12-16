import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';

import { router } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import {
    DIALOGUE_PALETTES,
    DIALOGUE_THEME_NAMES,
    MECHA_KRIS_DEFAULT_COLOUR,
    MECHA_KRIS_SPEAKER_KEY,
    contrastRatio,
    enforceContrast,
    resolveSpeakerColours,
    speakerKeyFor,
} from '../public/scripts/boxes-and-kitties/shared/dialogue-colours.js';

function startServer(baseRoot) {
    const app = express();
    app.use(express.json({ limit: '512kb' }));
    app.use((req, _res, next) => {
        const account = String(req.headers['x-test-account'] || 'alice');
        const dir = path.join(baseRoot, account);
        fs.mkdirSync(dir, { recursive: true });
        req.user = { directories: { root: dir } };
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({ server, url: `http://127.0.0.1:${port}/api/boxes-and-kitties` });
        });
    });
}

async function call(url, method, route, body, account = 'alice') {
    const response = await fetch(`${url}${route}`, {
        method,
        headers: {
            'x-test-account': account,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data };
}

async function createCampaign(url, account = 'alice') {
    const created = await call(url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    }, account);
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await testing.idle();
    return created.data.campaignId;
}

describe('Boxes & Kitties modifiable dialogue colours (pure engine)', () => {
    it('ships all 17 ordered 8-colour palettes plus custom', () => {
        assert.equal(Object.keys(DIALOGUE_PALETTES).length, 17);
        for (const [id, triples] of Object.entries(DIALOGUE_PALETTES)) {
            assert.equal(triples.length, 8, `${id} should have 8 triples`);
        }
        assert.ok(DIALOGUE_THEME_NAMES.includes('pastel'));
        assert.ok(DIALOGUE_THEME_NAMES.includes('custom'));
    });

    it('defaults Mecha-Kris to #4ade80, enforces >= 4.5:1 contrast on light and dark surfaces, and allows overrides', () => {
        const speakers = [
            { key: 'pc', name: 'Pip', role: 'player' },
            { key: 'gm:beau', name: 'Beau', role: 'gm' },
            { key: 'gm:bella', name: 'Bella', role: 'gm' },
            { key: MECHA_KRIS_SPEAKER_KEY, name: 'Mecha-Kris', role: 'gm' },
            { key: 'npc:lantern-keeper', name: 'Lantern Keeper', role: 'npc' },
        ];
        const dark = resolveSpeakerColours({
            speakers,
            dialogue: { mode: 'both', theme: 'pastel', brightness: 0, themeMode: 'auto', highlight: false, narrator: true },
            surfaceHex: '#1e1c24',
            isDarkSurface: true,
        });
        const mkDark = dark.speakers[MECHA_KRIS_SPEAKER_KEY];
        assert.equal(mkDark.baseColour, MECHA_KRIS_DEFAULT_COLOUR);
        assert.ok(mkDark.contrast >= 4.5, `dark contrast ${mkDark.contrast} should be >= 4.5`);
        assert.equal(mkDark.colour, '#4ade80');

        const light = resolveSpeakerColours({
            speakers,
            dialogue: { mode: 'both', theme: 'pastel', brightness: 0, themeMode: 'auto', highlight: false, narrator: true },
            surfaceHex: '#f6efe4',
            isDarkSurface: false,
        });
        const mkLight = light.speakers[MECHA_KRIS_SPEAKER_KEY];
        assert.equal(mkLight.baseColour, MECHA_KRIS_DEFAULT_COLOUR);
        assert.ok(mkLight.contrast >= 4.5, `light contrast ${mkLight.contrast} should be >= 4.5`);
        assert.notEqual(mkLight.colour, '#4ade80');

        const overridden = resolveSpeakerColours({
            speakers,
            storedEntries: {
                [MECHA_KRIS_SPEAKER_KEY]: { baseColour: '#38bdf8', locked: true, keep: true, name: 'Mecha-Kris' },
            },
            dialogue: { mode: 'both', theme: 'pastel', brightness: 0, themeMode: 'auto', highlight: false, narrator: true },
            surfaceHex: '#1e1c24',
            isDarkSurface: true,
        });
        assert.equal(overridden.speakers[MECHA_KRIS_SPEAKER_KEY].baseColour, '#38bdf8');
        assert.equal(overridden.speakers[MECHA_KRIS_SPEAKER_KEY].source, 'manual');
        assert.ok(overridden.speakers[MECHA_KRIS_SPEAKER_KEY].contrast >= 4.5);
    });

    it('enforces >= 4.5:1 WCAG contrast on both dark and light surfaces across all palettes and highlights', () => {
        const speakers = Array.from({ length: 8 }, (_, index) => ({
            key: `npc:cat-${index + 1}`,
            name: `Cat ${index + 1}`,
            role: 'npc',
        }));
        for (const theme of DIALOGUE_THEME_NAMES) {
            for (const [surfaceHex, isDarkSurface] of [['#1c1b22', true], ['#f7f0e6', false]]) {
                const resolved = resolveSpeakerColours({
                    speakers,
                    dialogue: { mode: 'both', theme, brightness: 0, themeMode: 'auto', highlight: true, narrator: true },
                    surfaceHex,
                    isDarkSurface,
                });
                for (const speaker of speakers) {
                    const entry = resolved.speakers[speaker.key];
                    assert.ok(
                        entry.contrast >= 4.5,
                        `${theme} (${surfaceHex}) ${speaker.key}: contrast ${entry.contrast} < 4.5`,
                    );
                }
                assert.ok(resolved.narrator.contrast >= 4.5, `${theme} narrator contrast >= 4.5`);
            }
        }
        const extreme = enforceContrast('#ffff00', '#ffffff');
        assert.ok(contrastRatio(extreme.colour, '#ffffff') >= 4.5);
    });

    it('maps speakers and GM avatar aliases to canonical keys', () => {
        const view = { gm: { id: 'mecha-kris' } };
        assert.equal(speakerKeyFor({ role: 'player', id: 'pc' }, view), 'pc');
        assert.equal(speakerKeyFor({ role: 'gm', id: 'gm' }, view), 'gm:mecha-kris');
        assert.equal(speakerKeyFor({ role: 'npc', id: 'gm-avatar' }, view), 'gm:mecha-kris');
        assert.equal(speakerKeyFor({ role: 'party', id: 'ally-1' }, view), 'party:ally-1');
        assert.equal(speakerKeyFor({ role: 'npc', id: 'Captain Whiskers' }, view), 'npc:captain-whiskers');
    });
});

describe('Boxes & Kitties campaign dialogue colours API and account isolation', () => {
    let baseRoot;
    let running;

    before(async () => {
        baseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-dialogue-colours-'));
        running = await startServer(baseRoot);
    });

    after(async () => {
        await testing.idle();
        running.server.close();
        fs.rmSync(baseRoot, { recursive: true, force: true });
    });

    it('persists per-speaker overrides, respects locks on resetAll, checks revision, and isolates accounts', async () => {
        const aliceCampaign = await createCampaign(running.url, 'alice');
        const bobCampaign = await createCampaign(running.url, 'bob');

        const initial = await call(running.url, 'GET', `/campaigns/${aliceCampaign}/colours`, undefined, 'alice');
        assert.equal(initial.status, 200, JSON.stringify(initial.data));
        assert.equal(initial.data.revision, 0);
        assert.deepEqual(initial.data.entries, {});

        const saved = await call(running.url, 'PUT', `/campaigns/${aliceCampaign}/colours`, {
            revision: 0,
            changes: [
                { key: 'gm:mecha-kris', baseColour: '#22c55e', locked: true, keep: true, name: 'Mecha-Kris' },
                { key: 'pc', baseColour: '#60a5fa', locked: false, keep: true, name: 'Pip' },
                { key: 'npc:dock-master', baseColour: '#f472b6', locked: false, keep: false, name: 'Dock Master' },
            ],
        }, 'alice');
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.equal(saved.data.revision, 1);
        assert.equal(saved.data.entries['gm:mecha-kris'].baseColour, '#22c55e');
        assert.equal(saved.data.entries['gm:mecha-kris'].locked, true);

        const stale = await call(running.url, 'PUT', `/campaigns/${aliceCampaign}/colours`, {
            revision: 0,
            changes: [{ key: 'pc', baseColour: '#a78bfa' }],
        }, 'alice');
        assert.equal(stale.status, 409);

        const resetUnlocked = await call(running.url, 'PUT', `/campaigns/${aliceCampaign}/colours`, {
            revision: 1,
            resetAll: true,
            preserveLocked: true,
        }, 'alice');
        assert.equal(resetUnlocked.status, 200);
        assert.equal(resetUnlocked.data.entries['gm:mecha-kris'].baseColour, '#22c55e');
        assert.equal(resetUnlocked.data.entries.pc, undefined);
        assert.equal(resetUnlocked.data.entries['npc:dock-master'], undefined);

        const bobRead = await call(running.url, 'GET', `/campaigns/${bobCampaign}/colours`, undefined, 'bob');
        assert.equal(bobRead.status, 200);
        assert.deepEqual(bobRead.data.entries, {});

        const bobCross = await call(running.url, 'GET', `/campaigns/${aliceCampaign}/colours`, undefined, 'bob');
        assert.equal(bobCross.status, 404);
    });

    it('accepts the page size the table asks for when a campaign opens', async () => {
        const source = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/index.js', import.meta.url), 'utf8');
        const limits = [...source.matchAll(/campaignColours\([^)]*limit:\s*(\d+)/g)].map(match => Number(match[1]));
        assert.ok(limits.length >= 1, 'the table loads saved colours with an explicit limit');
        const campaignId = await createCampaign(running.url, 'alice');
        for (const limit of new Set(limits)) {
            const reply = await call(running.url, 'GET', `/campaigns/${campaignId}/colours?limit=${limit}`, undefined, 'alice');
            assert.equal(reply.status, 200, `limit=${limit}: ${JSON.stringify(reply.data)}`);
        }
    });
});
