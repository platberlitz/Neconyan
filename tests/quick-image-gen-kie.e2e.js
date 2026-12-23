/* global document, window */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { createKieProvider } from './kie-provider.js';

test.setTimeout(180000);

const SHOTS = process.env.NECONYAN_SANDBOX_SHOTS;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

for (const phone of [false, true]) {
    const name = phone ? 'phone' : 'desktop';

    test(`${name} Kie.ai settings follow the model, and the Sandbox draws, stops and explains charges`, async ({ app }) => {
        const kie = await createKieProvider('several');
        kie.image = await readFile(new URL('../public/img/ai4.png', import.meta.url));
        try {
            const account = await app.account({ phone, configureSettings(saved) {
                saved.extension_settings['quick-image-gen'] = { _syncCacheId: randomUUID(), provider: 'kie', kieKey: 'fixture-kie-key',
                    setupWizardSeen: true, useLastMessage: false, useLLMPrompt: false, appendQuality: false, style: 'none', batchCount: 1 };
            } });
            for (const host of ['api.kie.ai', 'kieai.redpandaai.co', 'tempfile.aiquickdraw.com']) {
                await account.context.route(`https://${host}/**`, async route => {
                    const request = route.request();
                    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
                    const response = await kie.fetch(request.url(), { method: request.method(), headers: await request.allHeaders()
                        .then(({ authorization, 'content-type': type }) => ({ ...(authorization && { authorization }), ...(type && { 'content-type': type }) })),
                    body: request.postData() ?? undefined });
                    return route.fulfill({ status: response.status, headers: { ...CORS, 'content-type': response.headers.get('content-type') || 'text/plain' },
                        body: Buffer.from(await response.arrayBuffer()) }).catch(() => {});
                });
            }
            const page = await account.open({ workspace: false });
            await page.evaluate(() => window.NeconyanShell.openIncludedTool('quick-image-gen'));
            await page.locator('#qig-tab-provider').click();
            const section = page.locator('#qig-kie-settings');
            await expect(section).toBeVisible();
            await expect(section.locator('#qig-kie-key')).toHaveAttribute('type', 'password');
            await expect(section.locator('#qig-kie-resolution-field')).toBeHidden();
            await expect(section.locator('#qig-kie-reference-fields')).toBeHidden();
            await section.locator('#qig-kie-model').selectOption('nano-banana-2');
            await expect(section.locator('#qig-kie-resolution-field')).toBeVisible();
            await expect(section.locator('#qig-kie-reference-hint')).toHaveText('This model takes up to 10 reference images.');
            const box = await section.evaluate(element => ({ width: element.scrollWidth, client: element.clientWidth }));
            expect(box.width).toBeLessThanOrEqual(box.client + 1);
            await section.scrollIntoViewIfNeeded();
            if (SHOTS) {
                await mkdir(SHOTS, { recursive: true });
                await page.screenshot({ path: path.join(SHOTS, `${name}-kie-settings.png`) });
            }

            await page.evaluate(() => window.NeconyanShell.openIncludedTool('image-sandbox'));
            const sandbox = page.locator('.qig-sandbox');
            await sandbox.locator('#qig-sandbox-tab-images').click();
            await sandbox.locator('input[type="file"]').first().setInputFiles({ name: 'cat.png', mimeType: 'image/png', buffer: kie.image });
            await expect(sandbox.locator('.qig-sandbox-tray > li')).toHaveCount(1);
            await sandbox.locator('#qig-sandbox-prompt').fill('a cat');
            await sandbox.locator('[data-action="generate"]').click();
            // One task that returns two pictures gives two pictures.
            await expect(sandbox.locator('.qig-sandbox-filmstrip .qig-sandbox-thumb')).toHaveCount(2, { timeout: 30000 });
            expect(kie.submissions()).toHaveLength(1);
            expect(kie.submissions()[0].body.input.image_input[0]).toMatch(/^https:\/\/tempfile\.redpandaai\.co\//);
            expect(kie.calls.filter(call => call.host === 'tempfile.aiquickdraw.com').every(call => !call.authorization)).toBe(true);

            kie.mode = 'pending';
            await sandbox.locator('[data-action="generate"]').click();
            await expect.poll(() => kie.submissions().length).toBe(2);
            await sandbox.locator('[data-action="stop"]').click();
            await expect(sandbox.locator('[data-key="stopped"]')).toContainText('Kie.ai cannot cancel a task once it has started');
            await expect(sandbox.locator('[data-action="generate"]')).toBeVisible();

            kie.mode = 'noCredit';
            await sandbox.locator('[data-action="generate"]').click();
            await expect(sandbox.locator('[data-key="failed"]')).toContainText('does not have enough credits');
            expect(kie.submissions()).toHaveLength(3);
            if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-kie-failed.png`) });
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        } finally {
            await kie.close();
        }
    });
}
