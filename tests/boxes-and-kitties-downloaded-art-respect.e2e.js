import '../src/fetch-patch.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect } from '@playwright/test';
import { Jimp } from '../src/jimp.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot,
} from './boxes-and-kitties-e2e-helpers.js';

import {
    ART_MANIFEST,
    PACK_RECEIPT_FILE,
    PACK_RECEIPT_SCHEMA,
    chapterDir,
} from '../src/boxes-and-kitties/art/packs.js';

// Verifies that starting the first prebuilt scenario (The Lantern Below) with
// 'Use downloaded art' on and a mock Quick Image Gen provider sends zero
// automatic image requests for covered slots (opening background, pack-matched
// speaking cast and bundled House GM), and keeps downloaded pack art visible
// on stage on both phone (393x852 touch) and desktop (1280x900).

test.describe.configure({ mode: 'serial' });

// Minimal valid lossless WebP payloads (padded to each manifest file's exact byte size).
const TEAL_WEBP = Buffer.from('UklGRigAAABXRUJQVlA4IBwAAAAwAQCdASoBAAEAAQAcJaQAA3AA/v3AgAA=', 'base64');
const CORE_SPRITE_WEBP = path.resolve(process.cwd(), '..', 'public/img/boxes-and-kitties/core/gm-beau-neutral.webp');

function padToBytes(base, targetBytes) {
    if (base.length === targetBytes) return base;
    if (base.length < targetBytes) {
        return Buffer.concat([base, Buffer.alloc(targetBytes - base.length)]);
    }
    return Buffer.concat([TEAL_WEBP, Buffer.alloc(Math.max(0, targetBytes - TEAL_WEBP.length))]);
}

function installTestPacks(dataRoot, chapterIds = ['genre-cosmic-horror', 'covers', 'gm']) {
    const spriteBytes = fs.readFileSync(CORE_SPRITE_WEBP);
    const byId = new Map(ART_MANIFEST.chapters.map(c => [c.id, c]));
    for (const chapterId of chapterIds) {
        const chapter = byId.get(chapterId);
        if (!chapter) continue;
        const dir = chapterDir(chapterId, dataRoot);
        fs.mkdirSync(dir, { recursive: true });
        for (const file of chapter.files || []) {
            const base = file.file.startsWith('bg-') || file.file.startsWith('cover-') ? TEAL_WEBP : spriteBytes;
            fs.writeFileSync(path.join(dir, file.file), padToBytes(base, file.bytes));
        }
        fs.writeFileSync(path.join(dir, PACK_RECEIPT_FILE), JSON.stringify({
            schema: PACK_RECEIPT_SCHEMA,
            chapter: chapterId,
            version: ART_MANIFEST.artVersion,
            installedAt: '2026-12-19T00:00:00.000Z',
            assetCount: (chapter.files || []).length,
        }, null, 2));
    }
}

async function magentaPng() {
    const img = new Jimp({ width: 256, height: 144, color: 0xff00ffff });
    return img.getBuffer('image/png');
}

async function startMockPainter(bytes) {
    const requests = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            let body = {};
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
            requests.push({
                prompt: String(body.prompt || ''),
                size: String(body.size || ''),
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                created: Math.floor(Date.now() / 1000),
                data: [{ b64_json: bytes.toString('base64') }],
            }));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise(resolve => server.close(resolve)),
    };
}

function writeQigConfig(dataRoot, url) {
    const file = path.join(dataRoot, 'default-user', 'settings.json');
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* fresh */ }
    saved.extension_settings = {
        ...(saved.extension_settings || {}),
        'quick-image-gen': {
            enabled: true,
            provider: 'proxy',
            proxyUrl: `${url}/v1/images/generations`,
            proxyKey: 'bk-e2e-key',
            proxyModel: 'bk-mock-painter',
            proxyEndpointMode: 'images_generations',
            proxySse: 'off',
            size: '1024x1024',
        },
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(saved, null, 2), 'utf8');
}

function openingReplyWithCoveredSpeakers() {
    return body => {
        const prompt = (body.messages || []).map(m => String(m?.content || '')).join('\n');
        let visible = '{}';
        if (/Open the story\./.test(prompt)) {
            visible = [
                '@narrate (thinking): Salt fog curls over the harbour pilings as the green beam sweeps the jetty.',
                '@say npc-martin (worried): Stay close to the customs wall and keep your lantern hooded.',
            ].join('\n');
        } else if (/scene plan|beat/i.test(prompt) && /bullet/i.test(prompt)) {
            visible = '- Rain hangs over the harbour.\n- Martin warns Pip by the customs wall.';
        }
        return {
            id: 'bk-downloaded-art-e2e',
            object: 'chat.completion',
            model: body.model || 'mewmory-writer',
            choices: [{
                index: 0,
                message: { role: 'assistant', content: visible },
                finish_reason: 'stop',
            }],
        };
    };
}

let painter;

test.beforeAll(async () => {
    painter = await startMockPainter(await magentaPng());
});

test.afterAll(async () => {
    await painter?.close();
});

for (const device of ['phone', 'desktop']) {
    test(`first prebuilt scenario respects downloaded art with zero auto QIG calls for covered slots on ${device}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        painter.requests.length = 0;
        installTestPacks(app.dataRoot);
        app.provider.mode.reply = openingReplyWithCoveredSpeakers();

        try {
            const { page } = await openAccount(app, {
                phone,
                activeConnection: true,
                configureSettings: saved => {
                    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
                    saved.oai_settings = { ...(saved.oai_settings || {}), openai_max_tokens: 300, openai_max_context: 256000 };
                },
            });
            writeQigConfig(app.dataRoot, painter.url);

            await openMode(page);
            await beginCampaign(page, {
                phone,
                name: 'Pip Harbor',
                tier: 'alley-cat',
                length: 'short',
                beforeBegin: async () => {
                    await goToSetupStep(page, 'story', phone);
                    const usePacks = page.locator('#bk-setup-use-art-packs');
                    await expect(usePacks).toBeChecked();
                    const openingArt = page.locator('#bk-setup-opening-art');
                    if (!(await openingArt.isChecked())) await press(page, openingArt, phone);
                    await expect(openingArt).toBeChecked();
                    const autoArt = page.locator('#bk-setup-auto-art');
                    if (!(await autoArt.isChecked())) await press(page, autoArt, phone);
                    await expect(autoArt).toBeChecked();
                },
            });

            // Wait for any background art jobs to settle (e.g. uncovered PC portrait if queued).
            const campaign = await page.evaluate(async () => {
                const listRes = await fetch('/api/boxes-and-kitties/overview');
                const list = await listRes.json();
                const first = (list.active || [])[0];
                return first || null;
            });
            expect(campaign?.id).toBeTruthy();

            await expect.poll(async () => {
                const jobs = await page.evaluate(async id => {
                    const res = await fetch(`/api/boxes-and-kitties/campaigns/${encodeURIComponent(id)}/assets/jobs`);
                    return res.json();
                }, campaign.id);
                return (jobs.jobs || []).filter(job => job.status === 'queued' || job.status === 'running').length;
            }, { timeout: 20000 }).toBe(0);

            const snapshot = await page.evaluate(async id => {
                const [campRes, jobsRes] = await Promise.all([
                    fetch(`/api/boxes-and-kitties/campaigns/${encodeURIComponent(id)}`),
                    fetch(`/api/boxes-and-kitties/campaigns/${encodeURIComponent(id)}/assets/jobs`),
                ]);
                return {
                    campaign: await campRes.json(),
                    jobs: await jobsRes.json(),
                };
            }, campaign.id);

            const view = snapshot.campaign;
            expect(view.art.sceneBgSource).toBe('pack');
            expect(view.art.sceneBg).toMatch(/^\/?api\/boxes-and-kitties\/art\/asset\/bg-ch-harbour(\?|$)/);
            expect(view.frozen?.gm?.sprites?.neutral ?? '').toMatch(/api\/boxes-and-kitties\/art\/asset\/|img\/boxes-and-kitties\/core\//);

            // No automatic QIG job or HTTP image request may target any covered slot
            // (opening background, Martin's pack sprite, or Beau's bundled/pack GM sprite).
            const allJobs = snapshot.jobs.jobs;
            const coveredJobs = allJobs.filter(job => (
                job.kind === 'background'
                || String(job.slot || '').startsWith('location:')
                || String(job.slot || '') === 'scene'
                || String(job.slot || '').startsWith('cast:martin')
                || String(job.slot || '').startsWith('gm:')
            ));
            expect(coveredJobs).toEqual([]);

            const coveredRequests = painter.requests.filter(req => (
                /saltmere|harbour|harbor|wide painterly|landscape|martin|archivist|beau|game master/i.test(req.prompt)
                || req.size === '1344x768'
            ));
            expect(coveredRequests).toEqual([]);

            // Stage DOM shows the pack background and has no layout overflow.
            await settleCssTransitions(page);
            const stageBg = await page.locator(`${ROOT} .bk-stage`).evaluate(el => (
                el.style.getPropertyValue('--bk-stage-bg')
                || el.querySelector('.bk-stage-bg')?.getAttribute('src')
                || el.querySelector('img')?.getAttribute('src')
                || el.innerHTML
            ));
            expect(stageBg).toContain('bg-ch-harbour');
            expect(await layoutProblems(page)).toEqual([]);

            await screenshot(page, info, `bk-outcome1-downloaded-art-${device}`);
        } finally {
            app.provider.mode.reply = null;
        }
    });

    test(`Asset Studio switches a running campaign from automatic drawing to downloaded art the story model picks on ${device}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        painter.requests.length = 0;
        installTestPacks(app.dataRoot);
        const story = openingReplyWithCoveredSpeakers();
        const pickPrompts = [];
        app.provider.mode.reply = body => {
            const prompt = (body.messages || []).map(message => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content))).join('\n');
            if (!/Choose the downloaded picture/.test(prompt)) return story(body);
            pickPrompts.push(prompt);
            const picks = {};
            for (const [, key, kind] of prompt.matchAll(/- ((?:location|ally|foe):[^ ]+|scene) \[(scene|ally|foe)\]/g)) {
                picks[key] = kind === 'scene' ? 'bg-ch-cellar' : null;
            }
            return {
                id: 'chatcmpl-art-pick',
                object: 'chat.completion',
                choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ picks }) }, finish_reason: 'stop' }],
            };
        };

        try {
            const { page } = await openAccount(app, {
                phone,
                activeConnection: true,
                configureSettings: saved => {
                    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
                    saved.oai_settings = { ...(saved.oai_settings || {}), openai_max_tokens: 300, openai_max_context: 256000 };
                },
            });
            writeQigConfig(app.dataRoot, painter.url);

            await openMode(page);
            await beginCampaign(page, {
                phone,
                name: 'Pip Harbor',
                tier: 'alley-cat',
                length: 'short',
                beforeBegin: async () => {
                    await goToSetupStep(page, 'story', phone);
                    const usePacks = page.locator('#bk-setup-use-art-packs');
                    if (await usePacks.isChecked()) await press(page, usePacks, phone);
                    await expect(usePacks).not.toBeChecked();
                    const autoArt = page.locator('#bk-setup-auto-art');
                    if (!(await autoArt.isChecked())) await press(page, autoArt, phone);
                    await expect(autoArt).toBeChecked();
                },
            });
            const id = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active[0].id);
            const campaignView = () => page.evaluate(async key => (await fetch(`/api/boxes-and-kitties/campaigns/${encodeURIComponent(key)}`)).json(), id);

            // The campaign starts on its own drawings, and no picture is asked of the story model.
            await expect.poll(async () => (await campaignView()).art.sceneBgSource, { timeout: 30000 }).toBe('qig');
            expect(pickPrompts).toEqual([]);

            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu-persona-sprite`), phone);
            const studio = page.locator(`${ROOT} .bk-asset-studio`);
            await expect(studio).toBeVisible({ timeout: 15000 });
            await press(page, studio.locator('.bk-ws-tabs').getByRole('tab', { name: 'Backgrounds' }), phone);
            await press(page, studio.locator('.bk-as-tab[data-bk-source="qig"]'), phone);
            const switchButton = studio.locator('.bk-as-use-downloaded');
            await switchButton.scrollIntoViewIfNeeded();
            await expect(switchButton).toHaveText('Switch to downloaded art');
            await settleCssTransitions(page);
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `bk-downloaded-switch-${device}`);

            await press(page, switchButton, phone);
            await expect(switchButton).toHaveCount(0);
            await expect.poll(async () => (await campaignView()).art.sceneBg, { timeout: 20000 }).toContain('bg-ch-cellar');
            const table = (await campaignView()).state.table;
            expect(table.useArtPacks).toBe(true);
            expect(table.autoArt).toMatchObject({ backgrounds: false, sprites: false });
            expect(pickPrompts.length).toBeGreaterThan(0);
            await expect(studio.getByText('The story model chooses scenes and characters from your downloaded art.')).toBeVisible();
            await settleCssTransitions(page);
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `bk-downloaded-switched-${device}`);

            // The open table receives the pick without a reload.
            await press(page, studio.locator('.bk-back'), phone);
            await expect.poll(() => page.locator(`${ROOT} .bk-stage`).evaluate(el => el.outerHTML), { timeout: 15000 }).toContain('bg-ch-cellar');
            const pendingJobs = () => page.evaluate(async key => {
                const res = await (await fetch(`/api/boxes-and-kitties/campaigns/${encodeURIComponent(key)}/assets/jobs`)).json();
                return (res.jobs || []).filter(job => ['queued', 'running', 'saving'].includes(job.status)).map(job => `${job.slot} ${job.status} auto:${job.auto}`);
            }, id);
            await expect.poll(pendingJobs, { timeout: 10000 }).toEqual([]);
            await expect(page.locator(`${ROOT} [data-bk-art-progress]`)).toBeHidden();
            await settleCssTransitions(page);
            await screenshot(page, info, `bk-downloaded-stage-${device}`);
        } finally {
            app.provider.mode.reply = null;
        }
    });
}
