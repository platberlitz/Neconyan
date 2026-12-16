/* global window */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, openReadyChat } from './chat-scroll-regression-helpers.js';
import { detailedModel, nanoControls, samplerEvidence, secretId } from './fixtures/nanogpt-sampler.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });

test('default-tier Roleplay and Conversation submit the accepted NanoGPT sampler declaration', async ({ page }) => {
    const roleplay = [], conversation = [], generations = [];
    let statuses = 0;
    await isolateSettingsSaves(page, settings => {
        settings.main_api = 'openai';
        Object.assign(settings.oai_settings, nanoControls(), { reverse_proxy: '' });
        delete settings.oai_settings.model_sampler_metadata;
    });
    await page.route('**/api/secrets/read', route => route.fulfill({ json: { api_key_nanogpt: [{ id: secretId, active: true }] } }));
    await page.route('**/api/nanogpt/providers', route => route.fulfill({ json: [{ id: 'chutes', label: 'Chutes' }] }));
    await page.route('**/api/nanogpt/models/providers', route => route.fulfill({ json: { supportsProviderSelection: true, providers: ['chutes'] } }));
    await page.route('**/api/nanogpt/credits', route => route.fulfill({ json: { balance: 0, credits: 0 } }));
    await page.route('**/api/backends/chat-completions/status', route => {
        statuses++;
        return route.fulfill({ json: { data: [detailedModel()] } });
    });
    await page.route('**/api/backends/chat-completions/generate', route => {
        generations.push(route.request().url());
        return route.abort();
    });
    await page.route('**/api/roleplay/workflow/submit', route => {
        roleplay.push(route.request().postDataJSON());
        return route.fulfill({ status: 400, json: { error: 'Test stopped before dispatch' } });
    });
    await page.route('**/api/neconyan-conversation/binding/preflight', route => {
        const body = route.request().postDataJSON();
        if (!body.acknowledgement) return route.fulfill({ status: 409, json: { error: 'active_settings_ack_required' } });
        conversation.push(body);
        return route.fulfill({ status: 400, json: { error: 'Test stopped before dispatch' } });
    });
    await openReadyChat(page);
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
    await page.locator('#api_button_openai').click();
    await expect.poll(() => statuses).toBeGreaterThan(0);
    await expect(page.locator('#model_nanogpt_select option[value="fixture/sampling"]')).toBeAttached();
    const before = statuses;
    for (const pinned of [true, false]) {
        const results = await page.evaluate(async controls => {
            const { oai_settings } = await import('/scripts/openai.js');
            const { submitRoleplayWorkflow } = await import('/scripts/neconyan-conversation/roleplay-workflows.js');
            const { preflightConversationBinding } = await import('/scripts/neconyan-conversation/bindings.js');
            Object.assign(oai_settings, controls);
            const target = { avatar: 'Nova.png', groupId: '', personaId: '', branchId: 'main' };
            const workflow = await submitRoleplayWorkflow({ name: 'roleplay.reply' }).catch(error => error.message);
            const preflight = await preflightConversationBinding({ mode: 'reply', target, force: true }).catch(error => error.message);
            return [workflow, preflight];
        }, nanoControls(pinned));
        expect(results).toEqual(['Test stopped before dispatch', 'Test stopped before dispatch']);
        expect(roleplay.at(-1).acknowledgement.samplerEvidence).toEqual(samplerEvidence(pinned));
        expect(conversation.at(-1).acknowledgement.samplerEvidence).toEqual(samplerEvidence(pinned));
    }
    expect(statuses).toBe(before);
    expect(generations).toEqual([]);
});
