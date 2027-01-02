/* eslint-env node */
import http from 'node:http';
import zlib from 'node:zlib';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, chooseBest, currentTurnNumber, layoutProblems, openAccount, openMode, press, screenshot, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, follow, openKamige, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { liveChoiceHttpReply } from './boxes-and-kitties-live-choices-e2e-adapter.js';

// Plays the real screens against real routes with local fake Text AI (/v1/chat/completions) and
// A1111 (/sdapi/v1/txt2img) services: choose the Picture prompts model and its backups in Models &
// profiles, then draw in Automatic and in Review first.

const CUE = 'completely sfw, wearing {{user}} scarf, long wool coat';
const WRITTEN = 'WRITTEN-WORDS heavy wool coat buttoned to the throat, scarf, high-collared shirt and dark trousers';
const WRITER = 'Write the prompt for an image model';
const PROFILES = [
    ['image-text-ai', 'Picture Writer', 'mock-writer'],
    ['image-text-spare', 'Spare Writer', 'mock-spare'],
];

function png(width, height, pixel) {
    const rows = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0, at = 0; y < height; y += 1) {
        at += 1;
        for (let x = 0; x < width; x += 1) {
            for (const value of pixel(x / width, y / height)) rows[at++] = value;
        }
    }
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(zlib.crc32(body), body.length + 4);
        return out;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0);
    head.writeUInt32BE(height, 4);
    head.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

// A plain figure on the key colour the prompt asks for, and a plain hillside for scenes.
const inside = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1;
const figure = key => png(256, 384, (x, y) => {
    if (inside(x, y, 0.5, 0.2, 0.13, 0.1)) return [236, 190, 160];
    return inside(x, y, 0.5, 0.62, 0.24, 0.33) ? [60, 84, 140] : key;
});
const MAGENTA = figure([255, 0, 255]);
const GREEN = figure([0, 255, 0]);
const HILLSIDE = png(672, 384, (x, y) => (y > 0.62 + 0.08 * Math.sin(x * 7) ? [58, 92, 70] : [120 + 90 * y, 150 + 50 * y, 190]));

// Story replies the table accepts, so a turn can really finish; everything else falls back.
function storyText(messages) {
    const prompt = messages.map(message => String(message?.content || '')).join('\n');
    if (/Open the story\./.test(prompt)) return 'Harbour lamps sway above the slick stone pier while the fog rolls in, and Wren Ashdown hears a bell ring twice under the water.';
    if (/Narrate this turn:/.test(prompt)) return 'The harbour lanterns dip toward the wet stones as the quay weighs the move. A bell rings twice somewhere under the fog, and the tide answers.';
    if (/scene plan|beat/i.test(prompt) && /bullet/i.test(prompt)) return '- The fog lifts a little.\n- The bell rings under the pier.\n- The next move opens.';
    return '{}';
}

async function startFakeProviders() {
    const writerCalls = [];
    const imageCalls = [];
    const failing = new Set();
    let hold = null;
    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        const json = (status, value) => {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(value));
        };
        if (req.url === '/v1/models') return json(200, { data: [{ id: 'mock-story' }] });
        if (req.url === '/v1/chat/completions') {
            const liveReply = liveChoiceHttpReply(body);
            if (liveReply) return json(200, liveReply);
            const writes = JSON.stringify(body.messages).includes(WRITER);
            if (writes) {
                writerCalls.push(body);
                if (hold) await hold;
                if (failing.has(body.model)) return json(500, { error: { message: `Synthetic outage of ${body.model}` } });
            }
            const content = writes ? JSON.stringify({ prompt: `${WRITTEN}, by ${body.model}`, negative: 'cleavage, bare midriff' }) : storyText(body.messages);
            if (!body.stream) return json(200, { choices: [{ message: { content }, finish_reason: 'stop' }] });
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
            return undefined;
        }
        if (req.url === '/sdapi/v1/txt2img' || req.url === '/sdapi/v1/img2img') {
            imageCalls.push({ url: req.url, ...body });
            const picture = body.width > body.height ? HILLSIDE : /00FF00/i.test(body.prompt) ? GREEN : MAGENTA;
            return json(200, { images: [picture] });
        }
        return json(404, {});
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        writerCalls,
        imageCalls,
        fail(...models) { failing.clear(); models.forEach(model => failing.add(model)); },
        holdWriter() {
            let release;
            hold = new Promise(resolve => { release = resolve; });
            return () => { hold = null; release(); };
        },
        close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
    };
}

function configure(saved, url) {
    saved.main_api = 'openai';
    saved.oai_settings = { ...(saved.oai_settings || {}), chat_completion_source: 'custom', custom_url: `${url}/v1`, custom_model: 'mock-story', stream_openai: false };
    saved.power_user = { ...(saved.power_user || {}), custom_stopping_strings: '["{{user}}:"]', custom_stopping_strings_macro: true };
    saved.extension_settings = {
        ...(saved.extension_settings || {}),
        connectionManager: { profiles: PROFILES.map(([id, name, model]) => ({ id, name, mode: 'cc', api: 'custom', 'api-url': `${url}/v1`, model })) },
        // Quick Image Gen's own separate Text AI stays off: Review first must not need it.
        'quick-image-gen': { enabled: true, provider: 'local', localType: 'a1111', localUrl: url, negativePrompt: 'QIG-NEGATIVE-SENTINEL', llmOverrideEnabled: false },
    };
}

async function openPerson(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-workshop-open`).first(), phone);
    const row = page.locator(`${ROOT} .bk-workshop .bk-ws-row`).first();
    await expect(row).toBeVisible({ timeout: 20000 });
    await press(page, row, phone);
    await expect(page.locator(`${ROOT} .bk-workshop .bk-ws-person`)).toBeVisible({ timeout: 20000 });
}

async function chooseModel(page, popup, role, value) {
    const select = popup.locator(`[data-bk-role-select='picturePrompts-${role}']`);
    await expect(select).toBeVisible();
    await select.scrollIntoViewIfNeeded();
    const answer = page.waitForResponse(res => res.url().includes('/api/boxes-and-kitties/settings') && res.request().method() === 'PUT');
    await select.selectOption(value);
    expect((await answer).status()).toBe(200);
    await expect(select).toHaveValue(value);
}

async function askForScene(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu button`, { hasText: 'Create scene art' }), phone);
    const dialog = page.locator('dialog.popup:has(#bk-scene-art-popup)');
    await expect(dialog).toBeVisible({ timeout: 20000 });
    await press(page, dialog.locator('.popup-button-ok'), phone);
}

/** The screen says Drawing only after its next look at the queue, so wait for the finished picture itself. */
async function spriteDrawn(workshop) {
    const stand = workshop.locator('.bk-ws-stand');
    await expect(stand.locator('figcaption')).toHaveText('Neutral · Custom', { timeout: 30000 });
    await expect.poll(() => stand.locator('img').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
}

async function sceneDrawn(page) {
    await expect(page.locator(ROOT).getByText(/^Drawing art/).first()).toBeHidden({ timeout: 30000 });
    const backdrop = page.locator(`${ROOT} .bk-stage-bg:not(.bk-stage-bg-prev)`).first();
    await expect(backdrop).toBeVisible({ timeout: 30000 });
    await expect.poll(() => backdrop.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
}

/** Where the hero is, the backdrop there and the pictures kept for each place, as the server has them. */
function storyArt(page) {
    return page.evaluate(async () => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        const api = createApi();
        const { state, art } = await api.campaign((await api.overview()).active[0].id);
        return { place: state.scene.location, backdrop: art.sceneBg ?? null, slots: art.assignedSlots };
    });
}

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';
    test(`choosing the Picture prompts model and drawing with it works on ${device}`, async ({ app }, info) => {
        test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Needs NECONYAN_CONVERSATION_TEST_DISPOSABLE=1');
        test.setTimeout(300000);
        const providers = await startFakeProviders();
        const { writerCalls, imageCalls } = providers;
        const models = () => writerCalls.map(call => call.model);
        try {
            const { page } = await openAccount(app, { phone, configureSettings: saved => configure(saved, providers.url) });
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await openMode(page);
            await openPerson(page, phone);
            const workshop = page.locator(`${ROOT} .bk-workshop`);
            const base = workshop.locator('.bk-ws-base');
            const mode = workshop.locator('.bk-ws-prompt-mode');
            const announce = workshop.locator('.bk-announce');
            const review = page.locator('#bk-prompt-review');
            const approve = page.locator('.popup:has(#bk-prompt-review) .popup-button-ok');
            const shot = name => screenshot(page, info, `picture-prompts-${device}-${name}`);

            // 1. Untouched, Automatic asks the main story model once and draws once.
            await workshop.locator('.bk-ws-details').fill(CUE);
            await expect(mode).toHaveValue('auto');
            await expect(mode.locator('option')).toHaveText(['Automatic', 'Review first']);
            await expect(workshop).not.toContainText('Share appearance notes');
            await expect(workshop).toContainText('The Picture prompts model reads the appearance notes and your cues');
            await mode.evaluate(select => select.scrollIntoView({ block: 'center' }));
            await shot('1-workshop-modes');
            expect(await layoutProblems(page, `${ROOT} .bk-workshop`)).toEqual([]);
            await press(page, base, phone);
            await expect.poll(() => imageCalls.length, { timeout: 30000 }).toBe(1);
            expect(models()).toEqual(['mock-story']);
            expect(imageCalls[0].prompt).toContain('WRITTEN-WORDS');
            expect(imageCalls[0].prompt).toContain(CUE);
            expect(imageCalls[0].negative_prompt).toContain('QIG-NEGATIVE-SENTINEL');
            await spriteDrawn(workshop);
            await expect(base).toBeEnabled({ timeout: 30000 });
            await shot('2-automatic-drawn');
            await press(page, workshop.locator('.bk-ws-back'), phone);
            await press(page, workshop.locator('.bk-ws-head .bk-back'), phone);

            // 2. Models & profiles: a model and two backups, chosen by hand.
            await beginCampaign(page, { phone });
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu .bk-menu-models`), phone);
            const popup = page.locator('#bk-models-popup');
            await expect(popup).toBeVisible({ timeout: 30000 });
            const saved = (role, value) => chooseModel(page, popup, role, value);
            await press(page, popup.locator('[data-bk-storyteller="roles"] summary'), phone);
            await expect(popup.locator('[data-bk-role-select="picturePrompts-primary"]')).toHaveValue('story');
            await saved('primary', 'profile:image-text-ai');
            await shot('3-model-chosen');
            expect(await layoutProblems(page)).toEqual([]);
            await press(page, popup.locator('[data-bk-storyteller="specialist-fallbacks"] summary'), phone);
            await saved('fb1', 'profile:image-text-spare');
            await saved('fb2', 'active');
            await shot('4-backups-chosen');
            expect(await layoutProblems(page)).toEqual([]);
            await press(page, page.locator('dialog.popup .popup-button-ok').last(), phone);
            await expect(popup).toHaveCount(0);

            // 3. A turn finishes on screen while the writer is still waiting for its model.
            const { place: ordered } = await storyArt(page);
            const release = providers.holdWriter();
            const drawn = imageCalls.length;
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu button`, { hasText: 'Create scene art' }), phone);
            const scene = page.locator('dialog.popup:has(#bk-scene-art-popup)');
            await expect(scene).toBeVisible({ timeout: 20000 });
            await shot('5-scene-art');
            await press(page, scene.locator('.popup-button-ok'), phone);
            await expect.poll(() => models().at(-1), { timeout: 20000 }).toBe('mock-writer');
            const before = await currentTurnNumber(page);
            await chooseBest(page, phone);
            await expect.poll(() => currentTurnNumber(page), { timeout: 60000 }).toBeGreaterThan(before);
            await waitForChoices(page);
            expect(imageCalls.length).toBe(drawn);
            await shot('6-turn-done-writer-waiting');
            release();
            await expect.poll(() => imageCalls.length, { timeout: 30000 }).toBe(drawn + 1);
            expect(imageCalls.at(-1).prompt).toContain('by mock-writer');
            // The dice decide whether the turn moves the hero. A picture ordered before a move stays with its own place.
            const { place } = await storyArt(page);
            if (place !== ordered) {
                await expect.poll(async () => (await storyArt(page)).slots[`location:${ordered}`]?.url ?? '', { timeout: 30000 }).not.toBe('');
                const { backdrop, slots } = await storyArt(page);
                expect(backdrop).not.toBe(slots[`location:${ordered}`].url);
                await askForScene(page, phone);
                await expect.poll(() => imageCalls.length, { timeout: 30000 }).toBe(drawn + 2);
                expect(imageCalls.at(-1).prompt).toContain('by mock-writer');
            }
            await sceneDrawn(page);
            await shot('7-scene-drawn');

            // 4. Review first: visible progress, the writer's words, Cancel draws nothing, edits are sent as they stand.
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
            await expect(workshop.locator('.bk-ws-row').first()).toBeVisible({ timeout: 20000 });
            await press(page, workshop.locator('.bk-ws-row').first(), phone);
            await workshop.locator('.bk-ws-details').fill(CUE);
            await mode.selectOption('review');
            let texts = writerCalls.length;
            let pictures = imageCalls.length;
            const finish = providers.holdWriter();
            await press(page, base, phone);
            await expect(workshop.locator('.bk-ws-action-note[role="status"]')).toContainText('Writing prompts...', { timeout: 10000 });
            finish();
            await expect(review).toBeVisible({ timeout: 20000 });
            await expect(review).toContainText(/Written by .*Picture Writer/);
            expect(await layoutProblems(page)).toEqual([]);
            await shot('8-review-first');
            await press(page, page.locator('.popup:has(#bk-prompt-review) .popup-button-cancel'), phone);
            await expect(announce).toContainText('Cancelled. Nothing was drawn.');
            expect(writerCalls).toHaveLength(texts + 1);
            expect(imageCalls).toHaveLength(pictures);
            await press(page, base, phone);
            await expect(review).toBeVisible({ timeout: 20000 });
            const edited = `${await review.locator('.bk-prompt-text').first().inputValue()} copper lantern`;
            await review.locator('.bk-prompt-text').first().fill(edited);
            await press(page, approve, phone);
            await expect.poll(() => imageCalls.length, { timeout: 30000 }).toBe(pictures + 1);
            expect(imageCalls.at(-1).prompt).toBe(edited);
            expect(writerCalls).toHaveLength(texts + 2);

            // 5. The chosen model fails: its first backup writes, and nothing is wrong on screen.
            await mode.selectOption('auto');
            await expect(base).toBeEnabled({ timeout: 30000 });
            providers.fail('mock-writer');
            texts = writerCalls.length;
            pictures = imageCalls.length;
            await press(page, base, phone);
            await expect.poll(() => imageCalls.length, { timeout: 60000 }).toBe(pictures + 1);
            expect(models().slice(texts)).toEqual(['mock-writer', 'mock-spare']);
            expect(imageCalls.at(-1).prompt).toContain('by mock-spare');

            // 6. Every model fails: the picture is still drawn from the standard prompt and says why.
            providers.fail('mock-writer', 'mock-spare', 'mock-story');
            await expect(base).toBeEnabled({ timeout: 30000 });
            await press(page, base, phone);
            await expect.poll(() => imageCalls.length, { timeout: 60000 }).toBe(pictures + 2);
            expect(imageCalls.at(-1).prompt).not.toContain('WRITTEN-WORDS');
            const queue = workshop.locator('.bk-ws-queue');
            await expect(queue).toContainText('so the standard prompt was used', { timeout: 20000 });
            await queue.scrollIntoViewIfNeeded();
            await shot('9-all-failed-note');
            await mode.selectOption('review');
            await press(page, base, phone);
            await expect(review).toBeVisible({ timeout: 30000 });
            await expect(review).toContainText('so the standard prompt was used');
            await shot('10-review-standard-prompt');
            await press(page, page.locator('.popup:has(#bk-prompt-review) .popup-button-cancel'), phone);
            expect(imageCalls).toHaveLength(pictures + 2);
            expect(await layoutProblems(page, `${ROOT} .bk-workshop`)).toEqual([]);
            expect(errors).toEqual([]);
        } finally {
            await providers.close();
        }
    });

    test(`a kamige draws with the chosen Picture prompts model on ${device}`, async ({ app }, info) => {
        test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Needs NECONYAN_CONVERSATION_TEST_DISPOSABLE=1');
        test.setTimeout(300000);
        const providers = await startFakeProviders();
        const { writerCalls, imageCalls } = providers;
        const models = () => writerCalls.map(call => call.model);
        const shot = (page, name) => screenshot(page, info, `picture-prompts-kamige-${device}-${name}`);
        // What the writer may read and the image service may not: the names of the story and its bakery.
        const clean = call => {
            expect(call.prompt).not.toMatch(/kneading you|marchpane/i);
            expect(call.prompt).toContain('Paint no lettering of any kind');
            expect(call.negative_prompt).toContain('lettering');
        };
        try {
            const { page } = await openAccount(app, { phone, configureSettings: saved => configure(saved, providers.url) });
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await openKamige(page);
            const campaignId = await beginStory(page, 'Kneading You', phone);
            await follow(page, () => playOne(page, phone, 0), campaignId);
            await settled(page);
            await closeStageCard(page, phone);

            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu .bk-menu-models`), phone);
            const popup = page.locator('#bk-models-popup');
            await expect(popup).toBeVisible({ timeout: 30000 });
            await press(page, popup.locator('[data-bk-storyteller="roles"] summary'), phone);
            await chooseModel(page, popup, 'primary', 'profile:image-text-ai');
            await press(page, popup.locator('[data-bk-storyteller="specialist-fallbacks"] summary'), phone);
            await chooseModel(page, popup, 'fb1', 'profile:image-text-spare');
            await shot(page, '1-models-chosen');
            await press(page, page.locator('dialog.popup .popup-button-ok').last(), phone);
            await expect(popup).toHaveCount(0);

            // The story goes on while the writer waits, and the picture arrives after it.
            const release = providers.holdWriter();
            const drawn = imageCalls.length;
            await askForScene(page, phone);
            await expect.poll(() => models().at(-1), { timeout: 20000 }).toBe('mock-writer');
            await follow(page, () => playOne(page, phone, 1), campaignId);
            await settled(page);
            expect(imageCalls.length).toBe(drawn);
            await shot(page, '2-story-went-on');
            release();
            await expect.poll(() => imageCalls.length, { timeout: 30000 }).toBe(drawn + 1);
            expect(imageCalls.at(-1).prompt).toContain('by mock-writer');
            clean(imageCalls.at(-1));
            await sceneDrawn(page);
            await shot(page, '3-scene-drawn');
            expect(await layoutProblems(page)).toEqual([]);

            // The chosen model fails and its backup writes; then all fail and the standard prompt draws.
            providers.fail('mock-writer');
            await askForScene(page, phone);
            await expect.poll(() => imageCalls.length, { timeout: 60000 }).toBe(drawn + 2);
            expect(models().slice(-2)).toEqual(['mock-writer', 'mock-spare']);
            clean(imageCalls.at(-1));
            await sceneDrawn(page);
            providers.fail('mock-writer', 'mock-spare', 'mock-story');
            await askForScene(page, phone);
            await expect.poll(() => imageCalls.length, { timeout: 60000 }).toBe(drawn + 3);
            expect(imageCalls.at(-1).prompt).not.toContain('WRITTEN-WORDS');
            clean(imageCalls.at(-1));
            await sceneDrawn(page);
            providers.fail();

            // A person of the story, in the Workshop: Automatic, then Review first.
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
            const workshop = page.locator(`${ROOT} .bk-workshop`);
            await expect(workshop.locator('.bk-ws-row').first()).toBeVisible({ timeout: 20000 });
            await press(page, workshop.locator('.bk-ws-row').first(), phone);
            await workshop.locator('.bk-ws-details').fill(CUE);
            const base = workshop.locator('.bk-ws-base');
            const mode = workshop.locator('.bk-ws-prompt-mode');
            await press(page, base, phone);
            await expect.poll(() => imageCalls.length, { timeout: 30000 }).toBe(drawn + 4);
            expect(imageCalls.at(-1).prompt).toContain('by mock-writer');
            expect(imageCalls.at(-1).prompt).toContain(CUE);
            clean(imageCalls.at(-1));
            await spriteDrawn(workshop);
            await expect(base).toBeEnabled({ timeout: 30000 });
            await shot(page, '4-sprite-drawn');
            await mode.selectOption('review');
            await press(page, base, phone);
            const review = page.locator('#bk-prompt-review');
            await expect(review).toBeVisible({ timeout: 20000 });
            await expect(review).toContainText(/Written by .*Picture Writer/);
            await shot(page, '5-review-first');
            const edited = `${await review.locator('.bk-prompt-text').first().inputValue()} copper lantern`;
            await review.locator('.bk-prompt-text').first().fill(edited);
            await press(page, page.locator('.popup:has(#bk-prompt-review) .popup-button-ok'), phone);
            await expect.poll(() => imageCalls.length, { timeout: 30000 }).toBe(drawn + 5);
            expect(imageCalls.at(-1).prompt).toBe(edited);
            expect(await layoutProblems(page, `${ROOT} .bk-workshop`)).toEqual([]);
            expect(errors).toEqual([]);
        } finally {
            await providers.close();
        }
    });
}
