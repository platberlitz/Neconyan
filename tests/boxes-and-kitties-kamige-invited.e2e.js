/* global document */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { UI_PRESETS } from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { LIVE_SETTINGS } from './boxes-and-kitties-builder-e2e-fixture.js';
import { ROOT, STORY_SCREENSHOTS, goToChoice, goToChoicesPage, goToSetupStep, installStoryScreenshotArt, layoutProblems, openAccount, press, screenshot, settle, storyScreenshot } from './boxes-and-kitties-e2e-helpers.js';
import { checkTravellingInvite, closeStageCard, follow, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { script } from './boxes-and-kitties-kamige-maker-model.js';
import { next } from './boxes-and-kitties-kamige-server.js';

// A library character invited into a story written ahead: they come along and can be talked to, with no model connected.

/** Records how much room the question leaves for a face. It never fails the test. */
async function recordFaceRoom(page, info, choice) {
    for (const zoom of ['100%', '125%']) {
        let found;
        try {
            await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
            await settle(page);
            await goToChoice(page, choice, false);
            await settleCssTransitions(page);
            found = await page.locator(`${ROOT} .bk-left`).evaluate(left => {
                const stage = left.querySelector('.bk-stage').getBoundingClientRect();
                const box = left.querySelector('.bk-manuscript').getBoundingClientRect();
                const heads = [...left.querySelectorAll('.bk-actor-slot[data-bk-fit="head"]')].filter(slot => slot.getClientRects().length).map(slot => {
                    const px = name => Number.parseFloat(slot.style.getPropertyValue(name));
                    return { name: slot.dataset.bkSpeaker, top: slot.getBoundingClientRect().top - stage.top + px('--bk-head-y'), height: px('--bk-head-s') };
                });
                return { layout: left.closest('#bk-root').dataset.bkLayout, stageHeight: stage.height, roomAboveBox: box.top - stage.top, boxHeight: box.height, heads };
            });
        } catch (error) {
            found = { error: String(error?.message || error) };
        }
        const record = JSON.stringify({ zoom, ...found });
        console.log(`Noon choices page: ${record}`);
        await info.attach(`noon-choice-room-${zoom}`, { contentType: 'application/json', body: record });
        await screenshot(page, info, `noon-choice-room-desktop-${zoom.slice(0, -1)}`).catch(error => console.log(`No picture at ${zoom}: ${error.message}`));
    }
}

async function pick(page, control, phone) {
    await goToChoice(page, control, phone);
    await press(page, control, phone);
}

async function chooseAndWait(page, phone, campaignId, control) {
    await follow(page, () => pick(page, control, phone), campaignId);
    await settled(page);
    await closeStageCard(page, phone);
}

async function hearClue(page, phone, campaignId, state, person, prompt) {
    const choices = page.locator(`${ROOT} .bk-page--choices`);
    const talk = choices.getByRole('button', { name: new RegExp(`^Talk to ${person}\\b`), includeHidden: true });
    await chooseAndWait(page, phone, campaignId, talk);
    await chooseAndWait(page, phone, campaignId, choices.locator('.bk-talk-line').filter({ hasText: prompt }));
    // A talk with nothing more to ask closes itself.
    if ((await state()).mode === 'dialogue') await chooseAndWait(page, phone, campaignId, choices.locator('.bk-talk-leave'));
}

async function takeOfferedChoice(page, phone, campaignId, state) {
    const choice = next(await state());
    expect(choice, 'the story offers a way to continue').toBeDefined();
    const selector = choice.kind === 'leave' || choice.line?.topic === 'leave'
        ? '.bk-talk-leave'
        : `[data-choice-id="${choice.id}"]`;
    await chooseAndWait(page, phone, campaignId, page.locator(`${ROOT} .bk-page--choices ${selector}`).first());
}

for (const [size, phone] of [['phone', true], ['desktop', false]]) {
    test(`a character invited into Kneading You comes along on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone });
        fs.writeFileSync(path.join(app.dataRoot, 'default-user', 'characters', 'mira.png'), makeCharacterPng({ name: 'Mira', description: 'Mira keeps the harbour lantern lit.', personality: 'Steady and watchful.' }));

        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${ROOT} .bk-scn-gallery button`).filter({ hasText: 'Kneading You' }).first(), phone);
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        const cast = page.locator(`${ROOT} details[data-bk-setup-extra="cast"]`);
        await press(page, cast.locator('summary'), phone);
        const row = cast.locator('[data-cast-key="mira.png"]');
        await press(page, row.locator('.bk-cast-picker-option'), phone);
        await expect(row.locator('.bk-cast-role-toggle')).toBeVisible();
        await cast.locator('.bk-cast-picker-hint').scrollIntoViewIfNeeded();
        await settle(page);
        await screenshot(page, info, `v12-invite-${size}`);
        expect(await layoutProblems(page)).toEqual([]);
        await expect(row.locator('.bk-cast-role-toggle')).toHaveText('Main character');
        await expect(cast.locator('.bk-cast-picker-hint')).toContainText('no scenes of their own');

        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        const [begun] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/boxes-and-kitties/begin'),
            press(page, page.locator(`${ROOT} .bk-begin`), phone),
        ]);
        const { campaignId } = await begun.json();
        const route = `/api/boxes-and-kitties/campaigns/${campaignId}`;
        const state = async () => (await (await page.request.get(route)).json()).state;
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await settled(page);
        await closeStageCard(page, phone);
        const choices = page.locator(`${ROOT} .bk-page--choices`);
        const party = choices.locator('.bk-my-party');
        const choose = control => chooseAndWait(page, phone, campaignId, control);
        await expect(party).toHaveCount(0);
        await hearClue(page, phone, campaignId, state, 'Toby', 'Ask Toby about the letter Philippa left him');
        await expect(party).toHaveCount(1);
        const scene = await state();
        const take = name => screenshot(page, info, `kamige-my-party-${name}-${size}`);
        await goToChoice(page, party, phone);
        await take('choices');
        await press(page, party, phone);
        const chat = page.getByRole('dialog', { name: 'My party' });
        await expect(chat.getByText('This chat takes no turn and changes no answers.')).toBeVisible();
        await take('picker');
        await press(page, chat.getByRole('button', { name: /Mira.*Travelling/ }), phone);
        await expect(chat.getByText('Patience', { exact: true })).toBeVisible();
        const line = 'I used to count the lanterns on the way home.';
        await chat.getByRole('textbox', { name: 'Your words' }).fill(line);
        await press(page, chat.getByRole('button', { name: 'Send', exact: true }), phone);
        await expect(chat.locator('.bk-party-chat-pages')).toContainText(line);
        const next = chat.getByRole('button', { name: 'Next', exact: true });
        await press(page, next, phone);
        if (await chat.locator('.bk-party-chat-pages').getByText(line).count()) await press(page, next, phone);
        await expect(chat.locator('.bk-party-chat-pages')).toContainText('I hear you.');
        await expect(chat.locator('.bk-party-chat-pages')).toContainText('Mira');
        await take('reply');
        await press(page, chat.getByRole('button', { name: 'Leave', exact: true }), phone);
        await expect(chat).toHaveCount(0);
        const after = await state();
        expect(after).toMatchObject({ turn: scene.turn, clocks: scene.clocks, choices: scene.choices });
        expect(after.kamige.myParty.log.at(-1)).toMatchObject({ player: line, name: 'Mira' });
        await choose(choices.getByRole('button', { name: /^Talk to Mira\b/, includeHidden: true }));
        const active = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`);
        await choose(choices.locator('.bk-talk-lines .bk-plaque').first());
        if (phone) {
            await expect(active).toHaveAttribute('data-bk-page-kind', 'talk');
            await expect.poll(() => active.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
            await expect(page.locator(`${ROOT} .bk-more-below:visible`)).toHaveCount(0);
        }
        await settle(page);
        await take('table-talk');
        await choose(choices.locator('.bk-talk-leave'));
        for (let step = 0; step < 4 && (await state()).kamige.scene?.title === scene.kamige.scene.title; step++) {
            await takeOfferedChoice(page, phone, campaignId, state);
        }
        expect((await state()).kamige.scene?.title).not.toBe(scene.kamige.scene.title);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        await expect(phone ? active.and(choices) : choices.first()).toBeVisible();
        await take('next-scene');
    });

    test(`a frozen Persona and an invited sprite in an owned Written story on ${size}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const user = path.join(app.dataRoot, 'default-user');
        const root = featureRoot(user);
        const sprite = fs.readFileSync(new URL('../public/img/default-expressions/neutral.png', import.meta.url));
        const title = 'The Last Ferry Home';
        const persona = 'wren-party-test.png';
        const description = 'Wren repairs harbour clocks and keeps a folded tide chart inside one boot.';
        const response = [
            'The lights stayed on even in that sideways rain, though the green lantern always made the lane look farther away than it was',
            'I remember the reflection under the bridge, steady in the water while everything else shook',
        ].join('. ') + (phone ? '. ' + [
            'What I liked most was the sound of the rain as it caught the cold tin roof, each little drop coming down loud enough to hear on its own',
            'with the louder drops breaking over the brim of my hat, the way they used to gather at the corner of the shed where we waited and stared across the slow dark water',
            'with no sound of a motor to tell how far along the boat had got and hardly a stripe of light between the wharf and the other side, just the little green shape moving whenever our eyes moved',
            'and the little pools of water on the boards, almost warm where the lamp reached them, with the splashes under the steps making them shiver like the water in a shallow bowl',
            'and the shadows up in the roof among the beams, those deep pockets of dark where the old wood took on the colour of the river and everything seemed much softer than it looked by daylight',
            'and the cold smell of leaves gone flat in the gutters, with the rain rising and falling so gently you could almost follow it across the roof from one end to the other if you kept very still',
            'and the dim blue air beyond the steps, where I could never quite pick out whether I was looking at the sky or the water because both had turned the same grey by then',
            'and the knots in the railing changing colour in the wet, so much darker than the rest of the wood that I could count them without lifting my chin into the wind',
            'and the pale edge of a strap hanging from the post, heavy with water and only just long enough to brush the boards each time it swung over the gap',
            'and a thin row of drops along the gutter, each holding the same little spot of light until it fell into the shadow under the far edge',
            'until finally I stopped trying to make things out and just watched those tiny lights shake across the surface while we stood there listening to the last of the rain',
        ].join(', ') : '') + '.';
        const story = script();
        let partyPrompt;
        let partyAttempts = 0;
        let finishRetry;
        const retryAnswer = new Promise(resolve => { finishRetry = resolve; });
        app.provider.mode.reply = async body => {
            const prompt = body.messages.map(message => message.content).join('\n');
            if (prompt.includes('Write a short, casual reply spoken by exactly one party member')) {
                partyPrompt = prompt;
                partyAttempts += 1;
                const content = partyAttempts === 1 ? '@say Somebody Else (neutral): That was my lantern.'
                    : await retryAnswer;
                return { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] };
            }
            const reply = await story.reply(body);
            const message = reply.choices[0].message;
            if (message.content.startsWith('@narrate:')) {
                message.content += '\n@narrate: Rain runs from the lower panes in dark rivulets, and the draught smells of rope and old varnish. Someone has put every wet coat on the same hook. The soaked sleeves whisper against the wall whenever the door shifts.';
            }
            return reply;
        };
        const { body: { build } } = await createBuild(root, { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false, title });
        await updateBuild(root, build.id, {}, stored => {
            stored.parts.premise.value = { ...stored.parts.premise.value, title, script: 'live' };
            stored.parts.opening.value = {
                ...stored.parts.opening.value,
                direction: 'Open on the sheltered landing as Wren and Mira listen to the rain over the ferry steps.',
            };
            return stored;
        });
        fs.mkdirSync(path.join(user, 'User Avatars'), { recursive: true });
        fs.mkdirSync(path.join(user, 'characters'), { recursive: true });
        fs.writeFileSync(path.join(user, 'User Avatars', persona), sprite);
        fs.writeFileSync(path.join(user, 'characters', 'mira.png'), makeCharacterPng({
            name: 'Mira', description: 'Mira keeps the green lantern lit.', personality: 'Quiet and watchful.',
        }));
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: saved => {
            LIVE_SETTINGS(saved);
            saved.power_user.personas = { ...saved.power_user.personas, [persona]: 'Wren Ashdown' };
            saved.power_user.persona_descriptions = { ...saved.power_user.persona_descriptions, [persona]: { description, position: 0 } };
        } });
        const tap = target => press(page, target, phone);
        await openKamige(page);
        await tap(page.locator(`${ROOT} .bk-new-game`));
        await tap(page.locator(`${ROOT} .bk-scn-gallery [data-bk-scn-tab="mine"]`));
        await tap(page.locator(`${ROOT} [data-build-id="${build.id}"] [data-bk-build-play]`));
        await expect(page.locator(`${ROOT} .bk-wizard-step[data-bk-setup-step="gm"]`)).toHaveAttribute('aria-current', 'step');
        await goToSetupStep(page, 'character', phone);
        await tap(page.locator(`${ROOT} [data-bk-persona="${persona}"]`));
        const cast = page.locator(`${ROOT} details[data-bk-setup-extra="cast"]`);
        await tap(cast.locator('summary'));
        await tap(cast.locator('[data-cast-key="mira.png"] .bk-cast-picker-option'));
        // In a story of your own an invitation starts as a guest; only main characters travel.
        const role = cast.locator('[data-cast-key="mira.png"] .bk-cast-role-toggle');
        await expect(role).toHaveText('Guest');
        await tap(role);
        await expect(role).toHaveText('Main character');
        await goToSetupStep(page, 'terms', phone);
        await tap(page.locator('#bk-setup-accept'));
        const [begun] = await Promise.all([
            page.waitForResponse(reply => reply.request().method() === 'POST' && /\/drafts\/[^/]+\/begin$/.test(new URL(reply.url()).pathname)),
            tap(page.locator(`${ROOT} .bk-begin`)),
        ]);
        const { campaignId } = await begun.json();
        const route = `/api/boxes-and-kitties/campaigns/${campaignId}`;
        const state = async () => (await (await page.request.get(route)).json()).state;
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible();
        await settled(page);
        await closeStageCard(page, phone);
        const choices = page.locator(`${ROOT} .bk-page--choices`);
        const trigger = choices.locator('.bk-my-party');
        await expect(trigger).toHaveCount(0);
        await hearClue(page, phone, campaignId, state, 'Kit', 'Ask Kit whether he has seen Rumia');
        await hearClue(page, phone, campaignId, state, 'Bryony', 'Ask Bryony about the scratches on her arms');
        await expect(trigger).toHaveCount(1);
        const { token } = await (await page.request.get('/csrf-token')).json();
        const mira = (await state()).kamige.myParty.roster.find(member => member.name === 'Mira');
        expect(mira).toBeDefined();
        // The neutral picture is the character's base slot, with no expression after it.
        const slot = `party:${mira.member}`;
        const artwork = await page.request.post(`${route}/assets/upload`, {
            headers: { 'X-CSRF-Token': token },
            data: { kind: 'sprite', slot, label: 'Mira (neutral)', data: `data:image/png;base64,${sprite.toString('base64')}` },
        });
        expect(artwork.ok(), await artwork.text()).toBe(true);
        const portraitUrl = (await artwork.json()).campaign.art.actorSprites[slot];
        expect(portraitUrl).toBeTruthy();
        const settings = await page.request.put(`${route}/table`, {
            headers: { 'X-CSRF-Token': token }, data: { seq: (await state()).seq, story: { dialogueReplies: 'written' } },
        });
        expect(settings.ok(), await settings.text()).toBe(true);
        await pick(page, trigger, phone);
        const chat = page.getByRole('dialog', { name: 'My party' });
        await tap(chat.getByRole('button', { name: /Mira.*Travelling/ }));
        const line = 'I remember the rain on the way home.';
        await chat.getByRole('textbox', { name: 'Your words' }).fill(line);
        await tap(chat.getByRole('button', { name: 'Send' }));
        await expect.poll(async () => (await state()).kamige.myParty.log.at(-1)?.status).toBe('failed');
        const nextLine = chat.getByRole('button', { name: 'Next', exact: true });
        const pages = chat.locator('.bk-party-chat-pages');
        try {
            await tap(chat.getByRole('button', { name: 'Retry reply' }));
            await expect.poll(() => partyAttempts).toBe(2);
            await expect(nextLine).toBeVisible();
            await expect(nextLine).toBeDisabled();
            await expect(pages).toContainText(line);
        } finally {
            finishRetry(`@say Mira (neutral): ${response} What do you do, Wren?`);
        }
        await expect.poll(async () => (await state()).kamige.myParty.log.at(-1)?.status).toBe('written');
        expect(partyPrompt).toContain(description);
        expect(partyPrompt).toContain('Mira keeps the green lantern lit.');
        await expect(pages).toContainText(line);
        await expect(nextLine).toBeEnabled();
        await tap(nextLine);
        if (await pages.getByText(line).count()) await tap(nextLine);
        await expect(pages).not.toContainText('What do you do, Wren?');
        const photo = pages.locator('.bk-bubble-portrait');
        await expect(photo).toBeVisible();
        // The page asks for the picture from the site root.
        await expect(photo).toHaveAttribute('src', `/${portraitUrl}`);
        await expect.poll(() => photo.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
        // The window covers the stage, so the picture stays beside the words in every table layout.
        const misplaced = await photo.evaluate((img, presets) => {
            const root = document.querySelector('#bk-root');
            const before = root.dataset.bkLayout;
            const wrong = presets.filter(preset => {
                root.dataset.bkLayout = preset;
                const picture = img.getBoundingClientRect();
                const words = img.closest('.bk-bubble').querySelector('.bk-say').getBoundingClientRect();
                return picture.width < 32 || picture.height < 32 || words.width < 150 || words.left < picture.right;
            });
            root.dataset.bkLayout = before;
            return wrong;
        }, UI_PRESETS);
        expect(misplaced).toEqual([]);
        await screenshot(page, info, `kamige-my-party-owned-reply-${size}`);
        if (phone) {
            const parts = [];
            const content = pages.locator('.bk-say');
            while (await content.isVisible() && parts.length < 10) {
                await expect.poll(() => chat.locator('.bk-relog-body').evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
                const spoken = (await content.textContent()).replace(/^‘|’$/g, '');
                parts.push(spoken);
                await tap(nextLine);
                if (await content.isVisible() && (await content.textContent()).replace(/^‘|’$/g, '') === spoken) await tap(nextLine);
            }
            expect(parts.length).toBeGreaterThan(1);
            expect(parts.join(' ')).toBe(response);
            await expect(chat.getByRole('textbox', { name: 'Your words' })).toBeVisible();
        } else {
            await expect(pages).toContainText(response);
        }
        await tap(chat.getByRole('button', { name: 'Leave', exact: true }));
        await expect(trigger).toBeFocused();
        const atScene = (await state()).kamige.scene.title;
        for (let step = 0; step < 8 && (await state()).kamige.scene?.title === atScene; step++) {
            await takeOfferedChoice(page, phone, campaignId, state);
        }
        expect((await state()).kamige.scene?.title).not.toBe(atScene);
        await screenshot(page, info, `kamige-my-party-owned-next-scene-${size}`);
    });

    test(`an invited character travels and has a written part in Noon at Midnight on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const scenario = 'noon-at-midnight';
        await installStoryScreenshotArt(app, scenario);
        const { page } = await openAccount(app, { phone });
        fs.writeFileSync(path.join(app.dataRoot, 'default-user', 'characters', 'rowan-kite.png'), makeCharacterPng({
            name: 'Rowan Kite',
            description: 'A bicycle courier who carries a folding lamp on their belt.',
            personality: 'Makes room for people and remembers the names of their cats.',
        }));

        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await goToSetupStep(page, 'story', phone);
        await press(page, page.locator(`${ROOT} .bk-scn-pick[data-bk-scenario='noon-at-midnight']`), phone);
        await storyScreenshot(page, info, scenario, phone, 'gallery');
        await goToSetupStep(page, 'gm', phone);
        await press(page, page.locator(`${ROOT} .bk-gm-card[data-bk-gm='mecha-kris']`), phone);
        await expect(page.locator('#bk-setup-gm-story')).toBeChecked();
        await expect(page.locator('#bk-setup-gm-story')).toBeDisabled();

        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        const cast = page.locator(`${ROOT} details[data-bk-setup-extra="cast"]`);
        await press(page, cast.locator('summary'), phone);
        const row = cast.locator('[data-cast-key="rowan-kite.png"]');
        const castSave = request => request.method() === 'PUT' && /\/cast-selections\/[^/]+$/.test(new URL(request.url()).pathname);
        const saveAllowed = Promise.withResolvers();
        await page.route(/\/cast-selections\/[^/]+$/, async route => {
            if (castSave(route.request())) await saveAllowed.promise;
            await route.continue();
        });
        const begin = page.locator(`${ROOT} .bk-begin`);
        // A quick Begin must still freeze the invitation while its save is in flight.
        const [begun] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/boxes-and-kitties/begin'),
            (async () => {
                try {
                    await Promise.all([page.waitForRequest(castSave), press(page, row.locator('.bk-cast-picker-option'), phone)]);
                    await goToSetupStep(page, 'terms', phone);
                    await press(page, page.locator('#bk-setup-accept'), phone);
                    await press(page, begin, phone);
                    await expect(begin).toBeDisabled();
                } finally {
                    saveAllowed.resolve();
                }
            })(),
        ]);
        expect(begun.ok()).toBe(true);
        const { campaignId, campaign } = await begun.json();
        expect(campaign.invitedCast).toMatchObject({ count: 1, starters: 1, members: [{ name: 'Rowan Kite' }] });
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await settled(page);
        await closeStageCard(page, phone);
        await expect(page.locator(`${ROOT} .bk-story-pager`)).toContainText('Rowan Kite has the next stool along and is already on a second boat of shrimp.');
        await storyScreenshot(page, info, scenario, phone, 'opening', { moment: 'cg-9eaf8b6cea' });
        await screenshot(page, info, `noon-first-scene-${size}`);
        if (STORY_SCREENSHOTS) await press(page, page.getByRole('button', { name: 'Back to the scene', exact: true }), phone);

        await goToChoicesPage(page, phone);
        const choices = page.locator(`${ROOT} .bk-page--choices`);
        const choose = async name => {
            const button = choices.getByRole('button', { name, includeHidden: true });
            await goToChoice(page, button, phone);
            await follow(page, () => press(page, button, phone), campaignId);
        };
        await expect(choices.locator('.bk-my-party')).toHaveCount(0);
        await choose(/^Talk to Auntie\b/);
        await choose('Ask Berta who she is watching the stairs for');
        await expect(page.locator(`${ROOT} .bk-story-pager`)).toContainText('Somebody has walked off with a canister of bearings');
        await checkTravellingInvite(page, phone, 'Rowan Kite');
        const answer = choices.getByRole('button', { name: /Tell Mecha-Kris exactly how stupid the hat looks/, includeHidden: true });
        await goToChoice(page, answer, phone);
        await storyScreenshot(page, info, scenario, phone, 'choice');
        await follow(page, () => press(page, answer, phone), campaignId);
        await settled(page);
        const stool = choices.getByRole('button', { name: /Pull your stool in against Mecha-Kris/, includeHidden: true });
        await goToChoice(page, stool, phone);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `noon-first-choice-${size}`);
        if (STORY_SCREENSHOTS && !phone) await recordFaceRoom(page, info, stool);
    });
}
