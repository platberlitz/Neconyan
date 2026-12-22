/* global window, document */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, openPersonaEditor, openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';

test.setTimeout(180000);

// Each document starts without a live copy of the previous row's image. Keep it
// free of the settings routes below, since Playwright routing disables HTTP caching.
async function portraitTransferSize(page, src) {
    const tab = await page.context().newPage();
    try {
        await tab.goto('/img/user-default.png');
        return await tab.evaluate(async src => {
            const image = document.createElement('img');
            image.src = src;
            await image.decode();
            return performance.getEntriesByName(image.src, 'resource')[0].transferSize;
        }, src);
    } finally {
        await tab.close();
    }
}

for (const phone of [true, false]) {
    test.describe(`Scenario Note avatars on ${phone ? 'phone' : 'desktop'}`, () => {
        test.use({ viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 }, isMobile: phone, hasTouch: phone });

        test('reuses portraits, preserves sent ones after edits and falls back after removal', async ({ page }) => {
            page.setDefaultNavigationTimeout(90000);
            await isolateSettingsSaves(page, settings => {
                settings.firstRun = false;
                settings.accountStorage ??= {};
                settings.accountStorage['NeconyanTutorialStatus.v1'] = 'skipped';
                settings.accountStorage['neconyanToolTourInvite.persona'] = 'seen';
            });
            await openQuietChatForSmoke(page);
            await page.evaluate(async () => {
                // The Persona drawer hides the chat. Start the isolated chat empty
                // so its first portrait loads even on a preview with a long history.
                await (await import('/script.js')).clearChat({ clearData: true });
                const { power_user } = await import('/scripts/power-user.js');
                const { user_avatar, setPersonaDescription } = await import('/scripts/personas.js');
                // Keep both messages on screen when comparing their portraits.
                power_user.aggressive_dom_unload = false;
                power_user.personas[user_avatar] = 'Rin';
                power_user.persona_descriptions[user_avatar] = {
                    description: 'A traveller who always finds a reason to stay.',
                    appendices: [{ id: 'winter', name: 'Winter in Mondstadt', description: 'A familiar face at the tavern. Snow has closed the mountain road.' }],
                    activeAppendices: {},
                };
                setPersonaDescription();
                window.NeconyanShell.openTab('characters', 'persona');
            });
            await openPersonaEditor(page);
            await page.locator('#persona_appendices_heading').click();
            const card = page.locator('.persona-appendix-card[data-appendix-id="winter"]');
            const edit = card.locator('.persona_appendix_edit');
            const save = page.locator('dialog[open] .popup-button-ok');
            const cancel = page.locator('dialog[open] .popup-button-cancel');
            const upload = page.locator('#persona_appendix_avatar_input');
            const preview = page.locator('.persona-appendix-avatar-preview');
            await edit.click();
            await expect(page.getByRole('button', { name: 'Remove avatar', exact: true })).toHaveCount(0);
            await upload.setInputFiles('../public/img/user-default.png');
            await expect(preview).toHaveAttribute('src', /^\/user\/images\/persona-notes\/persona-note-[a-z0-9-]+\.png$/);
            await cancel.click();
            await expect(card.locator('img')).toHaveCount(0);

            await edit.click();
            const imageData = await page.evaluate(() => {
                const canvas = document.createElement('canvas');
                canvas.width = 1200;
                canvas.height = 1600;
                const context = canvas.getContext('2d');
                context.fillStyle = '#7799aa';
                context.fillRect(0, 0, canvas.width, canvas.height);
                return canvas.toDataURL('image/png').split(',')[1];
            });
            const buffer = Buffer.from(imageData, 'base64');
            await upload.setInputFiles({ name: 'large-portrait.png', mimeType: 'image/png', buffer });
            await expect(preview).toHaveAttribute('src', /^\/user\/images\/persona-notes\/persona-note-[a-z0-9-]+\.png$/);
            await expect.poll(() => preview.evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([1200, 1600]);
            const portrait = await preview.getAttribute('src');
            expect(Buffer.from(await (await page.request.get(portrait)).body()).equals(buffer)).toBe(true);
            // A refresh normalises the model while the editor is still open.
            await page.evaluate(async () => (await import('/scripts/personas.js')).getOrCreatePersonaDescriptor());
            await save.click();
            await expect(card.locator('img')).toHaveAttribute('src', portrait);
            await card.getByRole('checkbox').check();

            const snapshot = await page.evaluate(async () => {
                const core = await import('/script.js');
                const personas = await import('/scripts/personas.js');
                const conversationPersonas = await import('/scripts/neconyan-conversation/personas.js');
                const { buildConversationUserMessageExtra } = await import('/scripts/neconyan-conversation/attachments.js');
                const avatar = core.characters[Number(core.this_chid)].avatar;
                conversationPersonas.setActiveConversationPersonaAppendixIds(personas.user_avatar, ['winter'], { avatar, groupId: '' });
                const roleplay = await core.sendMessageAsUser('Portrait snapshot test', '');
                const conversation = {
                    extra: buildConversationUserMessageExtra(null, { personaId: personas.user_avatar, avatar, groupId: '' }),
                };
                window.scenarioAvatarMessages = { roleplay, conversation };
                return { roleplay: roleplay.force_avatar, conversation: conversation.extra.scenario_avatar, persona: roleplay.extra.persona_avatar };
            });
            expect(snapshot).toEqual({ roleplay: portrait, conversation: portrait, persona: await page.evaluate(async () => (await import('/scripts/personas.js')).user_avatar) });
            const sentRows = page.locator('#chat .mes[is_user="true"]');
            const sentPortrait = sentRows.first().locator('.avatar img');
            await expect(sentPortrait).toHaveAttribute('src', portrait);
            await expect.poll(() => sentPortrait.evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([1200, 1600]);
            await portraitTransferSize(page, snapshot.roleplay);
            expect(await portraitTransferSize(page, snapshot.conversation), 'no network check for the same portrait').toBe(0);

            await edit.click();
            await page.getByRole('button', { name: 'Remove avatar', exact: true }).click();
            await cancel.click();
            await expect(card.locator('img')).toHaveAttribute('src', portrait);

            await edit.click();
            await preview.evaluate(async image => {
                await image.decode();
                window.scenarioPreviewLoads = [];
                image.addEventListener('load', () => window.scenarioPreviewLoads.push(image.getAttribute('src')));
            });
            await upload.setInputFiles('../public/img/user-default.png');
            await expect(preview).not.toHaveAttribute('src', portrait);
            const replacement = await preview.getAttribute('src');
            await expect.poll(() => page.evaluate(() => window.scenarioPreviewLoads)).toEqual([replacement]);
            await save.click();
            await expect(card.locator('img')).toHaveAttribute('src', replacement);
            const nextPortrait = await page.evaluate(async () => {
                const core = await import('/script.js');
                const conversation = await import('/scripts/neconyan-conversation/personas.js');
                await core.sendMessageAsUser('Replacement portrait', '');
                return conversation.getConversationScenarioAvatar();
            });
            expect(nextPortrait).toBe(replacement);
            await expect(sentRows).toHaveCount(2);
            await expect(sentRows.last().locator('.avatar img')).toHaveAttribute('src', replacement);
            await expect(sentPortrait).toHaveAttribute('src', portrait);

            await edit.click();
            await page.getByRole('button', { name: 'Remove avatar', exact: true }).click();
            await save.click();
            await expect(card.locator('img')).toHaveCount(0);
            const result = await page.evaluate(async () => {
                const personas = await import('/scripts/personas.js');
                const conversation = await import('/scripts/neconyan-conversation/personas.js');
                return {
                    current: personas.getPersonaScenarioAvatar(),
                    conversation: conversation.getConversationScenarioAvatar(),
                    oldRoleplay: window.scenarioAvatarMessages.roleplay.force_avatar,
                    oldConversation: window.scenarioAvatarMessages.conversation.extra.scenario_avatar,
                };
            });
            expect(result).toEqual({ current: '', conversation: '', oldRoleplay: portrait, oldConversation: portrait });
            await expect(sentPortrait).toHaveAttribute('src', portrait);
        });
    });
}
