/* global document */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, chooseBest, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, openMode, openWebKitAccount, press, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// Real-time roleplay in the player's own world: a custom world plays on a neutral stage
// where every bubble name and highlighted sprite belong to the same person (people without
// art get their own named crest, never someone else's picture), a turn the model cannot
// tell waits with an honest error and Retry, every Scenario Note is used whole, and a saved
// pack campaign can switch to its world's own look without losing anything.

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.NECONYAN_BK_SCREENS_DIR || '/tmp/opencode/bk-realtime-roleplay-screens';
const CAMPAIGN_GET = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+(?:\?.*)?$/;
const STREAM = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+\/stream/;
const GM_ALIASES = new Set(['gm', 'npc-gm-avatar', 'gm-avatar']);

const SUMERU_LINES = [
    { tag: 'narrate', text: 'Sumeru City wakes under the great tree, and the Grand Bazaar fills with the smell of saffron and rain.' },
    { tag: 'say', speaker: 'c-nahida', expression: 'neutral', text: 'You came all the way from the Akademiya just to find me? How kind.' },
    { tag: 'say', speaker: 'gm', expression: 'neutral', text: 'Your host steps in beside you and tips an imaginary hat to the Archon.' },
    { tag: 'say', speaker: 'alhaitham', expression: 'neutral', text: 'If you are finished with pleasantries, the House of Daena closes at dusk.' },
    { tag: 'say', speaker: 'npc-gm-avatar', expression: 'neutral', text: 'Your host leans close: the scribe is right, we should hurry.' },
    { tag: 'say', speaker: 'c-dehya', expression: 'neutral', text: 'I will watch the gate. Nobody follows you in without me knowing.' },
    { tag: 'narrate', text: 'Lanterns flicker on along the bazaar stalls as the four of you set off.' },
];

const SUMERU_CAST = [
    { id: 'c-nahida', name: 'Nahida', role: 'starter' },
    { id: 'c-dehya', name: 'Dehya', role: 'guest' },
];

async function shot(page, name) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await settleCssTransitions(page);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

// Turns a freshly begun campaign into a custom Sumeru world with no art drawn: the server
// view is patched, so the client must stage it as a neutral stage with named crests.
async function sumeruFixture(page) {
    await page.route(STREAM, route => route.abort());
    await page.route(CAMPAIGN_GET, async route => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        if (!body?.state) return route.fulfill({ response, json: body });
        body.frozen = { ...(body.frozen || {}), worldMode: 'custom', stylePack: null };
        body.art = { ...(body.art || {}), sceneBg: null, sceneBgSource: 'none', cover: null };
        body.cast = { ...(body.cast || {}), members: SUMERU_CAST };
        body.state.scene = { ...(body.state.scene || {}), title: 'The Grand Bazaar', locationName: 'Sumeru City' };
        body.state.turns = [{ n: 1, outcome: 'SUCCESS', narration: SUMERU_LINES.map(line => line.text).join('\n\n'), lines: SUMERU_LINES }];
        return route.fulfill({ response, json: body });
    });
}

// What the stage shows for the open page: the bubble's speaker, every visible sprite slot
// and the named crest.
function stageReport(page) {
    return page.evaluate(() => {
        const root = document.querySelector('#bk-root');
        const bubble = root.querySelector('.bk-manuscript .bk-page[data-bk-active=\'true\'] article.bk-bubble');
        const slots = [...root.querySelectorAll('.bk-stage-actors .bk-actor-slot')]
            .filter(slot => !slot.hidden && slot.getClientRects().length)
            .map(slot => ({
                actorId: slot.dataset.bkActorId || '',
                speaking: slot.dataset.bkSpeaking === 'true',
                src: slot.querySelector('img')?.getAttribute('src') || '',
            }));
        const crest = root.querySelector('.bk-stage-crest');
        return {
            text: bubble?.textContent || '',
            speakerId: bubble?.dataset.bkSpeakerId || null,
            name: bubble?.querySelector('.bk-bubble-name')?.textContent?.trim() || '',
            slots,
            crest: crest && !crest.hidden ? { actorId: crest.dataset.bkActorId || '', text: crest.textContent || '' } : null,
            images: [...root.querySelectorAll('img')].map(image => image.getAttribute('src') || '').filter(Boolean),
        };
    });
}

async function goToFirstPage(page, phone) {
    const previous = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    for (let i = 0; i < 20 && await previous.isEnabled().catch(() => false); i++) await press(page, previous, phone);
}

async function walkPages(page, phone, onPage) {
    await goToFirstPage(page, phone);
    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
    const reports = [];
    for (let i = 0; i < 24; i++) {
        await settleCssTransitions(page);
        const report = await stageReport(page);
        reports.push(report);
        await onPage?.(report);
        if (!await next.isEnabled().catch(() => false)) break;
        await press(page, next, phone);
    }
    return reports;
}

async function checkSumeruStage(page, phone, label) {
    await sumeruFixture(page);
    await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });
    await expect(page.locator(`${ROOT} .bk-stage-plate`)).toContainText('The Grand Bazaar');
    const shots = new Set();
    const reports = await walkPages(page, phone, async report => {
        const name = report.speakerId === 'c-nahida' ? 'nahida-crest' : report.speakerId === 'gm' ? 'classic-gm' : '';
        if (!name || shots.has(name)) return;
        shots.add(name);
        await shot(page, `${label}-sumeru-${name}`);
    });
    const spoken = reports.filter(report => report.speakerId);
    const ids = spoken.map(report => report.speakerId);
    // Every GM alias is the one Game Master id, and nobody becomes 'Gm'.
    expect(ids).toEqual(expect.arrayContaining(['gm', 'c-nahida', 'alhaitham', 'c-dehya']));
    expect(ids.filter(id => GM_ALIASES.has(id) && id !== 'gm')).toEqual([]);
    expect(spoken.map(report => report.name)).not.toContain('Gm');
    for (const report of spoken) {
        // The highlighted sprite always belongs to the person named on the bubble.
        const borrowed = report.slots.filter(slot => slot.speaking && slot.actorId !== report.speakerId);
        expect(borrowed, `${report.speakerId}: ${report.text}`).toEqual([]);
        // No noir art or stock portrait ever reaches a custom world.
        expect(report.images.filter(src => /noir|fedora/i.test(src))).toEqual([]);
    }
    for (const [id, name] of [['c-nahida', 'Nahida'], ['alhaitham', 'Alhaitham'], ['c-dehya', 'Dehya']]) {
        const report = spoken.find(entry => entry.speakerId === id);
        expect(report.name).toBe(name);
        // No art drawn: the person's own named crest, never another actor's picture.
        expect(report.crest).toEqual({ actorId: id, text: expect.stringContaining(name) });
        expect(report.slots.filter(slot => slot.speaking)).toEqual([]);
        // Nobody else's sprite stands over the crest, on phone or desktop.
        expect(report.slots).toEqual([]);
    }
    const gmPages = spoken.filter(report => report.speakerId === 'gm');
    expect(gmPages.length).toBeGreaterThanOrEqual(2);
    for (const report of gmPages) {
        expect(report.crest).toBeNull();
        const gm = report.slots.find(slot => slot.actorId === 'gm');
        // The House GM keeps the classic official look on a custom world.
        expect(gm?.src || '').toMatch(/core\/gm-[a-z-]+-[a-z]+\.webp/);
    }
    expect(await layoutProblems(page)).toEqual([]);
}

function isStoryRequest(body) {
    return (body.messages || []).some(message => /Boxes & Kitties/.test(String(message?.content || '')));
}

const OPENING = 'Rain beads on the bazaar awnings while the storyteller waits for your first move.';
const TOLD = 'The bazaar lanterns sway as the crowd parts for your choice.';

function storyReply(seen) {
    return body => {
        if (isStoryRequest(body)) seen.push(body);
        const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
        let content = '{}';
        if (/Open the story\./.test(prompt)) content = OPENING;
        else if (/Narrate this turn:/.test(prompt)) content = TOLD;
        return { id: `bk-${seen.length}`, object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] };
    };
}

function modelSettings(saved) {
    saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
    saved.oai_settings.openai_max_tokens = 300;
    saved.oai_settings.openai_max_context = 256000;
}

async function checkHonestRetry(app, page, phone, label) {
    const seen = [];
    app.provider.mode.reply = storyReply(seen);
    try {
        await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });
        // The model goes away mid-campaign: the turn waits, honestly, with the roll kept.
        app.provider.mode.httpError = { status: 503, body: { error: { message: 'Service unavailable (fixture-503)', type: 'server_error' } } };
        await chooseBest(page, phone);
        await expect(page.locator(`${ROOT} .bk-resume`)).toBeVisible({ timeout: 60000 });
        await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-phase', 'paused-error');
        await expect(page.locator(`${ROOT} .bk-resume`)).toHaveText('Retry');
        await expect(page.locator(`${ROOT} .bk-plain-report`)).toHaveText('Use the plain report');
        await expect(page.locator(`${ROOT} .bk-choices`)).toContainText('The storyteller did not answer. Your roll stands. Retry the telling?');
        await expect(page.locator(`${ROOT} .bk-manuscript`)).not.toContainText('house template told');
        // The notice beside the roll offers Retry too, so the player never has to page to find it.
        const noticeRetry = page.locator(`${ROOT} .bk-table-notice .bk-storyteller-retry`);
        await expect(noticeRetry).toBeVisible();
        await expect(noticeRetry).toHaveText('Retry');
        await noticeRetry.scrollIntoViewIfNeeded();
        await shot(page, `${label}-honest-retry-notice`);
        await goToChoicesPage(page, phone);
        await page.locator(`${ROOT} .bk-resume`).scrollIntoViewIfNeeded();
        await shot(page, `${label}-honest-retry`);
        expect(await layoutProblems(page)).toEqual([]);
        // The model is back: Retry tells the same turn with the model, not a template.
        app.provider.mode.httpError = null;
        await press(page, noticeRetry, phone);
        await expect.poll(async () => (await waitForChoices(page)).phase, { timeout: 60000 }).toBe('awaiting-choice');
        await expect(page.locator(`${ROOT} .bk-manuscript`)).toContainText(TOLD, { timeout: 30000 });
        for (const body of seen) {
            expect(body.messages.at(-1)?.role).toBe('user');
        }
    } finally {
        app.provider.mode.httpError = null;
        app.provider.mode.reply = null;
    }
}

for (const phone of [true, false]) {
    const label = phone ? 'phone' : 'desktop';

    test(`custom world stages names and sprites on the same person on ${label}`, async ({ app }) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await checkSumeruStage(page, phone, label);
    });

    test(`a turn the model cannot tell waits with an honest error and Retry on ${label}`, async ({ app }) => {
        test.setTimeout(300000);
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: modelSettings });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await openMode(page);
        await checkHonestRetry(app, page, phone, label);
    });

    test(`every Scenario Note is offered whole on ${label}`, async ({ app }) => {
        test.setTimeout(180000);
        const personaId = 'bk-sumeru.png';
        const longNote = `${'The Akademiya keeps its archives in six darshans, each with its own wards. '.repeat(56)}The last ward answers only to Nahida.`;
        // The picker lists personas that have a portrait file.
        const avatars = path.join(app.dataRoot, 'default-user', 'User Avatars');
        fs.mkdirSync(avatars, { recursive: true });
        fs.copyFileSync(new URL('../public/img/apple-icon-114x114.png', import.meta.url), path.join(avatars, personaId));
        const { page } = await openAccount(app, {
            phone,
            configureSettings: saved => {
                saved.power_user.personas = { ...saved.power_user.personas, [personaId]: 'Layla' };
                saved.power_user.persona_descriptions = {
                    ...saved.power_user.persona_descriptions,
                    [personaId]: {
                        description: 'A sleepy Akademiya student who studies the stars.',
                        title: 'Rtawahist scholar',
                        position: 0,
                        appendices: [{ id: 'archives', name: 'Akademiya archives', description: longNote }],
                        activeAppendices: [],
                    },
                };
            },
        });
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await goToSetupStep(page, 'character', phone);
        const option = page.locator(`${ROOT} .bk-persona-picker .bk-persona-option[data-bk-persona='${personaId}']`);
        await press(page, option, phone);
        await expect(option).toHaveAttribute('aria-checked', 'true');
        const detail = page.locator(`${ROOT} .bk-persona-detail`);
        const note = detail.locator('label.bk-persona-note:has(#bk-persona-note-archives)');
        await expect(note).toBeVisible();
        expect(longNote.length).toBeGreaterThan(4000);
        await expect(detail.locator('.bk-note-cut')).toHaveCount(0);
        await expect(detail).not.toContainText('Only the first part of this note will be used');
        await press(page, note, phone);
        await expect(page.locator('#bk-persona-note-archives')).toBeChecked();
        await note.scrollIntoViewIfNeeded();
        await shot(page, `${label}-scenario-note-whole`);
    });

    test(`a saved pack campaign switches to its world's own look on ${label}`, async ({ app }) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone });
        await openMode(page);
        await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
        const workshop = page.locator(`${ROOT} .bk-workshop`);
        await expect(workshop).toBeVisible();
        await press(page, workshop.locator('.bk-ws-row[data-bk-key="gm"]'), phone);
        const own = page.locator(`${ROOT} .bk-ws-person .bk-as-own-look`);
        await expect(own).toHaveText('Switch to my world\'s look');
        await press(page, own, phone);
        await expect(workshop.locator('.bk-announce')).toHaveText('Classic Game Master and a neutral stage. Nothing was deleted.');
        await expect(own).toHaveText('Use the style pack look');
        // The panel never prints a stray 'null' where an optional hint is missing.
        await expect(page.locator(`${ROOT} .bk-ws-person .bk-as-gm-outfit`)).not.toContainText('null');
        await own.scrollIntoViewIfNeeded();
        await shot(page, `${label}-look-switch`);
        // And back again: nothing was lost on the way.
        await press(page, own, phone);
        await expect(own).toHaveText('Switch to my world\'s look');
    });
}

test('custom world stages names and sprites on the same person in WebKit on phone', async ({ app }) => {
    test.setTimeout(420000);
    const { browser, page } = await openWebKitAccount(app, { phone: true });
    try {
        await checkSumeruStage(page, true, 'webkit-phone');
    } finally {
        await browser.close();
    }
});

test('a turn the model cannot tell waits with an honest error and Retry in WebKit on phone', async ({ app }) => {
    test.setTimeout(480000);
    const { browser, page } = await openWebKitAccount(app, { phone: true, activeConnection: true, configureSettings: modelSettings });
    try {
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await checkHonestRetry(app, page, true, 'webkit-phone');
    } finally {
        await browser.close();
    }
});
