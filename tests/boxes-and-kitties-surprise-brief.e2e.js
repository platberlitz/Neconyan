/* global document */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToSetupStep, layoutProblems, openAccount, openMode, press, screenshot, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// Surprise Me with a typed brief: the player describes the world they want, attaches a lorebook
// and picks up to three main characters on the Surprise tab. The current connection writes the
// premise from the brief; a provider error keeps the brief, shows the real error and offers
// Retry or an offline adventure, and the chosen main characters join the party from turn 1.

test.describe.configure({ mode: 'serial' });

const GALLERY = `${ROOT} .bk-scn-gallery`;
const PANEL = `${GALLERY} .bk-srp`;
const DENIED = 'Incorrect API key provided (fixture-401)';
// The key a provider quotes back is hidden before anybody reads the message.
const SHOWN = 'Incorrect API key provided [redacted]';
const BRIEF = 'A harbour mystery set in Liyue during Lantern Rite, with smugglers under the pier.';
const BOOK = 'Liyue Lantern Notes';
const LORE = 'Lantern Rite fills Liyue Harbour with floating lanterns for three nights.';
const LEADS = ['Ayla Brook', 'Corin Vale', 'Mira Quill'];
const EXTRA = 'Tobin Reed';
const WORDS = {
    genre: 'cosy-mystery',
    title: 'Lanterns Over the Pier',
    pitch: 'Someone is smuggling under the pier while the harbour celebrates. Find them before the last lantern rises.',
    setting: 'Liyue Harbour during Lantern Rite, crowded piers and lantern stalls.',
    playerRole: 'A harbour clerk with a good memory for faces.',
    objective: 'Expose the smugglers before the final night of Lantern Rite.',
    threat: 'A smuggling ring that hides cargo inside lantern crates.',
    places: ['Lantern Pier', 'Customs House', 'Chiwang Terrace', 'Feiyun Slope'],
    locals: [{ name: 'Old Shen', role: 'lantern maker' }, { name: 'Lady Wen', role: 'harbour official' }],
};

const WORLDGEN_REPLIES = {
    'Write the world core': {
        digest: 'Smugglers move contraband under Lantern Pier while the lantern bells draw the watch away.',
        places: ['Lantern Pier', 'Customs House', 'Chiwang Terrace', 'Feiyun Slope', 'Yujing Dock', 'Jade Store'],
        acts: [1, 2, 3].map(n => ({ title: `Night ${n}`, goal: `Trace the lantern crates ${n}`, beats: ['A crate leaks oil', 'A tally goes missing', 'A signal flares'] })),
    },
    'Name and describe the six people': {
        people: ['Old Shen', 'Lady Wen', 'Clerk Bao', 'Ferryman Lin', 'Guard Hui', 'Tallyman Zhou'].map(name => ({ name, role: 'harbour local', secret: 'Saw the false seal.' })),
    },
    'Name the things': { items: Array.from({ length: 14 }, (_, i) => `Harbour seal ${i + 1}`) },
    'five ways': { actions: ['Cut the crane rope', 'Sound the customs bell', 'Expose the forged manifest', 'Block the lower sluice', 'Call the Millelith watch'] },
    'how each ending reads': { endings: [1, 2, 3, 4].map(n => ({ title: `Lantern Dawn ${n}`, epilogue: 'The harbour lights settle over quiet water.' })) },
    'complication card': { cards: Array.from({ length: 10 }, (_, i) => ({ title: `Harbour Snag ${i + 1}`, mustDepict: 'Lantern smoke drifts across the pier.' })) },
    'what the player can try at each place': { places: Array.from({ length: 6 }, () => ({ actions: Array.from({ length: 5 }, (_, i) => `Check the manifest ${i + 1}`) })) },
    'Name and set each battle': [
        ' title=Ambush Under Lantern Pier | prompt=Smugglers step out between the wet pilings. | foes=Crate Boss, Pier Runner',
        '2 | title=Customs Yard Scuffle | prompt=Lantern thieves bar the warehouse gate. | foes=Crate Bruiser, Pier Runner',
        '3. | **title**=Barge Showdown | prompt=The smuggling skiff casts off in the mist. | foes=Dock Lookout',
    ].join('\n'),
    'Describe each kind of foe': Array.from({ length: 6 }, (_, i) => `${i ? `${i + 1} |` : ''} look=Oiled cloak and brass hook, smuggler ${i + 1}. | weak=ranged, divine, melee | resist=ranged, intimidate`).join('\n'),
};

function worldgenReply(body, prompt) {
    const prefill = body.messages?.at(-1)?.role === 'assistant' ? String(body.messages.at(-1)?.content || '') : '';
    for (const [marker, value] of Object.entries(WORLDGEN_REPLIES)) {
        if (!prompt.includes(marker)) continue;
        if (typeof value === 'string') return reply(body, value);
        const json = JSON.stringify(value);
        return reply(body, prefill.trim().startsWith('{') ? json.slice(1) : json);
    }
    return null;
}

function promptOf(body) {
    return (body.messages || []).map(message => String(message?.content || '')).join('\n');
}

function reply(body, content) {
    return { id: `srp-${Date.now()}`, object: 'chat.completion', model: body.model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] };
}

function collectParty(page) {
    const seen = [];
    page.on('response', async response => {
        if (!new URL(response.url()).pathname.startsWith('/api/boxes-and-kitties/campaigns')) return;
        try {
            const found = [];
            const walk = value => {
                if (Array.isArray(value)) value.forEach(walk);
                else if (value && typeof value === 'object') {
                    if (Array.isArray(value.party?.active)) found.push(value.party.active.map(member => member?.name));
                    Object.values(value).forEach(walk);
                }
            };
            walk(await response.json());
            seen.push(...found);
        } catch {
            // Not JSON; nothing to read.
        }
    });
    return seen;
}

for (const device of ['phone', 'desktop']) {
    test(`Surprise Me brief with lorebooks and main characters on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const worlds = path.join(app.dataRoot, 'default-user', 'worlds');
        fs.mkdirSync(worlds, { recursive: true });
        fs.writeFileSync(path.join(worlds, `${BOOK}.json`), JSON.stringify({
            entries: { 0: { uid: 0, key: [], comment: 'Lantern Rite', content: LORE, constant: true, disable: false, order: 100 } },
        }));
        const { account, page } = await openAccount(app, {
            phone,
            activeConnection: true,
            configureSettings: saved => {
                saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
                saved.oai_settings.openai_max_tokens = 300;
            },
        });
        for (const name of [...LEADS, EXTRA]) {
            const created = await account.context.request.post('/api/characters/create', {
                headers: account.headers,
                data: { ch_name: name, description: `${name} knows every alley of the harbour.` },
            });
            expect(created.ok(), await created.text()).toBe(true);
        }
        const errors = [];
        page.on('pageerror', error => errors.push(String(error?.message || error)));
        const parties = collectParty(page);
        const briefs = [];
        app.provider.mode.reply = body => {
            const prompt = promptOf(body);
            if (prompt.includes('from the player\'s brief')) {
                briefs.push(body);
                return reply(body, JSON.stringify(WORDS));
            }
            const worldPart = worldgenReply(body, prompt);
            if (worldPart) return worldPart;
            return reply(body, '@narrate: Paper lanterns float above Lantern Pier while harbour bells ring out over the water.');
        };

        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await press(page, page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='surprise']`), phone);
        await expect(page.locator(PANEL)).toBeVisible();

        // The brief box comes first; the genre choice appears once there is a brief.
        const brief = page.locator(`${PANEL} [data-bk-surprise-instructions]`);
        await expect(page.locator(`${PANEL} label[for='bk-srp-brief']`)).toHaveText('What kind of world, fandom or premise do you want?');
        await expect(brief).toHaveAttribute('maxlength', '2000');
        await expect(brief).toHaveAttribute('placeholder', 'A harbour mystery set in Genshin Impact\'s Liyue during Lantern Rite…');
        const mode = page.locator(`${PANEL} [data-bk-surprise-genre]`);
        await expect(mode).toBeHidden();
        await brief.fill(BRIEF);
        await expect(mode).toBeVisible();
        await expect(mode).toHaveValue('custom');
        expect(await mode.locator('option').allTextContents()).toEqual(['Any / Custom world', 'Random genre']);

        // Lorebooks and main characters sit on the Surprise tab itself.
        const extras = page.locator(`${PANEL} .bk-srp-extras`);
        const lore = extras.locator('details[data-bk-setup-extra=\'lore\']');
        const cast = extras.locator('details[data-bk-setup-extra=\'cast\']');
        await expect(lore).toBeVisible();
        await expect(cast).toBeVisible();
        await press(page, lore.locator('summary'), phone);
        await press(page, lore.locator(`input[data-bk-lore-book="${BOOK}"]`), phone);
        await expect(lore.locator(`input[data-bk-lore-book="${BOOK}"]`)).toBeChecked();
        await press(page, cast.locator('summary'), phone);
        const rowOf = name => cast.locator('.bk-cast-picker-row').filter({ hasText: name });
        for (const name of [...LEADS, EXTRA]) {
            await expect(rowOf(name)).toBeVisible({ timeout: 15000 });
            await press(page, rowOf(name).locator('.bk-cast-picker-option'), phone);
            await expect(rowOf(name).locator('.bk-cast-role-toggle')).toBeEnabled();
        }
        for (const name of LEADS) {
            await press(page, rowOf(name).locator('.bk-cast-role-toggle'), phone);
            await expect(rowOf(name).locator('.bk-cast-role-toggle')).toHaveText('Main character');
        }
        // A fourth main character is allowed and surfaces the large-cast model/cost warning, while Guests stay out of the leads.
        await expect(rowOf(EXTRA).locator('.bk-cast-role-toggle')).toHaveText('Guest');
        await expect(rowOf(EXTRA).locator('.bk-cast-role-toggle')).toBeEnabled();
        await press(page, rowOf(EXTRA).locator('.bk-cast-role-toggle'), phone);
        await expect(rowOf(EXTRA).locator('.bk-cast-role-toggle')).toHaveText('Main character');
        await expect(page.locator(`${PANEL} .bk-cast-large-warn`)).toBeVisible();
        await press(page, rowOf(EXTRA).locator('.bk-cast-role-toggle'), phone);
        await expect(rowOf(EXTRA).locator('.bk-cast-role-toggle')).toHaveText('Guest');
        await expect(page.locator(`${PANEL} .bk-cast-large-warn`)).toBeHidden();
        expect(await layoutProblems(page)).toEqual([]);
        await page.evaluate(() => document.querySelector('#bk-root .bk-srp-extras')?.scrollIntoView({ block: 'start' }));
        await screenshot(page, info, `${device}-surprise-brief-setup`);

        // Draw: one request that carries the brief, the lore and the three main characters.
        await press(page, page.locator(`${PANEL} .bk-srp-draw`), phone);
        const sealed = page.locator(`${PANEL} .bk-srp-card`);
        await expect(sealed).toBeVisible({ timeout: 60000 });
        await expect(sealed.locator('.bk-scn-title')).toHaveText(WORDS.title);
        expect(briefs).toHaveLength(1);
        const sent = promptOf(briefs[0]);
        expect(sent).toContain(BRIEF);
        expect(sent).toContain(LORE);
        for (const name of LEADS) expect(sent).toContain(name);
        expect(sent).not.toContain(EXTRA);
        expect(briefs[0].messages.at(-1).role).toBe('user');
        expect(briefs[0].max_tokens ?? briefs[0].max_completion_tokens).toBeGreaterThanOrEqual(16384);
        await expect(brief).toHaveValue(BRIEF);
        expect(await layoutProblems(page)).toEqual([]);
        await page.evaluate(() => document.querySelector('#bk-root .bk-srp-card')?.scrollIntoView({ block: 'end' }));
        await screenshot(page, info, `${device}-surprise-brief-drawn`);

        // A provider error keeps the brief and says what went wrong, with Retry and an offline adventure.
        app.provider.mode.httpError = { status: 401, body: { error: { message: DENIED, type: 'invalid_request_error' } } };
        try {
            await press(page, page.locator(`${PANEL} .bk-srp-draw`), phone);
            const failed = page.locator(`${PANEL} .bk-srp-failed`);
            await expect(failed.locator('[role=\'alert\']')).toContainText(SHOWN, { timeout: 60000 });
            await expect(failed.locator('[role=\'alert\']')).toContainText('Your brief is kept.');
            await expect(brief).toHaveValue(BRIEF);
            await expect(failed.locator('.bk-srp-retry')).toHaveText('Retry');
            await expect(failed.locator('.bk-srp-stock')).toHaveText('Use an offline adventure');
            expect(await layoutProblems(page)).toEqual([]);
            await page.evaluate(() => document.querySelector('#bk-root .bk-srp-failed')?.scrollIntoView({ block: 'end' }));
            await screenshot(page, info, `${device}-surprise-brief-error`);

            // The offline adventure needs no model.
            await press(page, failed.locator('.bk-srp-stock'), phone);
            await expect(sealed).toBeVisible({ timeout: 60000 });
            await expect(failed).toHaveCount(0);
        } finally {
            app.provider.mode.httpError = null;
        }

        // Retry after another failure writes from the brief again.
        app.provider.mode.httpError = { status: 401, body: { error: { message: DENIED, type: 'invalid_request_error' } } };
        try {
            await press(page, page.locator(`${PANEL} .bk-srp-draw`), phone);
            await expect(page.locator(`${PANEL} .bk-srp-failed [role='alert']`)).toContainText(SHOWN, { timeout: 60000 });
        } finally {
            app.provider.mode.httpError = null;
        }
        await press(page, page.locator(`${PANEL} .bk-srp-retry`), phone);
        await expect(sealed.locator('.bk-scn-title')).toHaveText(WORDS.title, { timeout: 60000 });
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText(`Scenario: ${WORDS.title}`);

        // Begin: the three main characters are the active party from the first turn.
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Lin Qiao');
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 90000 });
        await waitForChoices(page);
        await expect.poll(() => parties.findLast(names => names.length)?.toSorted() ?? [], { timeout: 30000 })
            .toEqual([...LEADS].sort());
        expect(errors).toEqual([]);
    });
}

test('Invalid custom-world generation shows a recoverable error, stops polling and avoids stock fallback', async ({ app }) => {
    test.setTimeout(180000);
    const { account, page } = await openAccount(app, {
        phone: true,
        activeConnection: true,
        configureSettings: saved => {
            saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
            saved.oai_settings.openai_max_tokens = 300;
        },
    });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error?.message || error)));

    let draftId = '';
    let draftPollCount = 0;
    page.on('request', req => {
        const pathname = new URL(req.url()).pathname;
        const match = pathname.match(/^\/api\/boxes-and-kitties\/drafts\/([^/]+)$/);
        if (match && req.method() === 'GET') {
            draftId = match[1];
            draftPollCount += 1;
        }
    });

    let allowValidWorldgen = false;
    app.provider.mode.reply = body => {
        const prompt = promptOf(body);
        if (prompt.includes('from the player\'s brief')) return reply(body, JSON.stringify(WORDS));
        if (!allowValidWorldgen) return reply(body, 'not json');
        const worldPart = worldgenReply(body, prompt);
        if (worldPart) return worldPart;
        return reply(body, '@narrate: Paper lanterns float above Lantern Pier while harbour bells ring out over the water.');
    };

    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-new-game`), true);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    await press(page, page.locator(`${GALLERY} .bk-gm-tab[data-bk-scn-tab='surprise']`), true);
    await expect(page.locator(PANEL)).toBeVisible();
    await page.locator(`${PANEL} [data-bk-surprise-instructions]`).fill(BRIEF);
    await expect(page.locator(`${PANEL} [data-bk-surprise-genre]`)).toHaveValue('custom');
    await press(page, page.locator(`${PANEL} .bk-srp-draw`), true);
    await expect(page.locator(`${PANEL} .bk-srp-card .bk-scn-title`)).toHaveText(WORDS.title, { timeout: 60000 });

    await goToSetupStep(page, 'character', true);
    await page.locator('#bk-setup-name').fill('Lin Qiao');
    await goToSetupStep(page, 'terms', true);
    await press(page, page.locator('#bk-setup-accept'), true);

    const begin = page.locator(`${ROOT} .bk-begin`);
    await press(page, begin, true);

    // Invalid worldgen must show a visible error alert and re-enable Begin rather than polling forever.
    const alert = page.locator(`${ROOT} .bk-setup-step > .bk-error[role="alert"]`);
    await expect(alert).toBeVisible({ timeout: 30000 });
    await expect(alert).not.toBeEmpty();
    await expect(begin).toBeEnabled({ timeout: 15000 });

    // Confirm draft polling stopped cleanly.
    const countAfterError = draftPollCount;
    await page.waitForTimeout(2500);
    expect(draftPollCount).toBe(countAfterError);

    // Confirm the server draft recorded worldFailed with no stock fallback.
    expect(draftId).not.toBe('');
    const draftRes = await account.context.request.get(`/api/boxes-and-kitties/drafts/${encodeURIComponent(draftId)}`, {
        headers: account.headers,
    });
    expect(draftRes.ok()).toBe(true);
    const draftBody = await draftRes.json();
    expect(draftBody.draft.worldReady).toBe(false);
    expect(draftBody.draft.worldFailed).toBeTruthy();
    expect(draftBody.draft.stockUsed ?? []).toEqual([]);

    // Recover by returning valid world parts and pressing Begin again.
    allowValidWorldgen = true;
    await press(page, begin, true);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 90000 });
    await waitForChoices(page);
    expect(errors).toEqual([]);
});
