import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { updateBuild } from '../src/boxes-and-kitties/store/builds.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { LIVE_SETTINGS } from './boxes-and-kitties-builder-e2e-fixture.js';
import { ROOT, goToChoicesPage, goToSetupStep, layoutProblems, openAccount, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { closeStageCard, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { script } from './boxes-and-kitties-kamige-maker-model.js';
import { next } from './boxes-and-kitties-kamige-server.js';

// A library character invited into a story written ahead: they come along and can be talked to, with no model connected.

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
            page.waitForResponse(response => response.request().method() === 'POST' && /\/drafts\/[^/]+\/begin$/.test(new URL(response.url()).pathname)),
            press(page, page.locator(`${ROOT} .bk-begin`), phone),
        ]);
        const { campaignId } = await begun.json();
        const route = `/api/boxes-and-kitties/campaigns/${campaignId}`;
        const state = async () => (await (await page.request.get(route)).json()).state;
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await settled(page);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        const choices = page.locator(`${ROOT} .bk-page--choices`);
        const party = choices.getByRole('button', { name: 'My party', exact: true });
        const before = await state();
        while (!await party.count()) {
            const move = choices.getByRole('group', { name: 'Move on', exact: true }).getByRole('button').first();
            await press(page, move, phone);
            await settled(page);
            await goToChoicesPage(page, phone);
            expect((await state()).turn).toBeLessThan(before.turn + 5);
        }
        const scene = await state();
        const take = name => screenshot(page, info, `kamige-my-party-${name}-${size}`);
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
        await press(page, page.locator(`${ROOT} .bk-page--choices`).getByRole('button', { name: 'Talk to Mira' }), phone);
        await settled(page);
        await goToChoicesPage(page, phone);
        await expect(page.locator(`${ROOT} .bk-page--choices .bk-talk-lines .bk-plaque`).first()).toBeVisible();
        await settle(page);
        await screenshot(page, info, `v12-invite-talk-${size}`);
        await press(page, choices.getByRole('button', { name: 'Leave', exact: true }), phone);
        await settled(page);
        await goToChoicesPage(page, phone);
        const move = choices.getByRole('group', { name: 'Move on', exact: true }).getByRole('button').first();
        await press(page, move, phone);
        await settled(page);
        await expect.poll(async () => (await state()).kamige.scene?.title).not.toBe(scene.kamige.scene.title);
        await closeStageCard(page, phone);
        await goToChoicesPage(page, phone);
        await expect(choices).toBeVisible();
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
        const response = 'The lights stayed on even in that sideways rain, though the green lantern always made the lane look farther away than it was. I remember the reflection under the bridge, steady in the water while everything else shook.';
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
        await goToChoicesPage(page, phone);
        const choices = page.locator(`${ROOT} .bk-page--choices`);
        const trigger = choices.getByRole('button', { name: 'My party', exact: true });
        for (let step = 0; step < 10 && !await trigger.count(); step++) {
            const choice = next(await state());
            await tap(choices.locator(`[data-choice-id="${choice.id}"]`).first());
            await settled(page);
            await closeStageCard(page, phone);
            await goToChoicesPage(page, phone);
        }
        const { token } = await (await page.request.get('/csrf-token')).json();
        const mira = (await state()).kamige.myParty.roster.find(member => member.name === 'Mira');
        expect(mira).toBeDefined();
        const slot = `party:${mira.member}:neutral`;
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
        await tap(trigger);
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
        await expect(pages).toContainText(response);
        await expect(pages).not.toContainText('What do you do, Wren?');
        const photo = pages.locator('.bk-bubble-portrait');
        await expect(photo).toBeVisible();
        await expect(photo).toHaveAttribute('src', portraitUrl);
        await expect.poll(() => photo.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
        await screenshot(page, info, `kamige-my-party-owned-reply-${size}`);
        await tap(chat.getByRole('button', { name: 'Leave', exact: true }));
        await expect(trigger).toBeFocused();
        const atScene = (await state()).kamige.scene.title;
        for (let step = 0; step < 8 && (await state()).kamige.scene?.title === atScene; step++) {
            const choice = next(await state());
            await tap(choices.locator(`[data-choice-id="${choice.id}"]`).first());
            await settled(page);
            await closeStageCard(page, phone);
            await goToChoicesPage(page, phone);
        }
        expect((await state()).kamige.scene?.title).not.toBe(atScene);
        await screenshot(page, info, `kamige-my-party-owned-next-scene-${size}`);
    });
}
