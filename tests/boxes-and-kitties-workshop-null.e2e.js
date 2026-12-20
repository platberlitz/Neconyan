/* global Node */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openAccount, openMode, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const STAGE = process.env.NECONYAN_BK_NULL_STAGE || 'after';
const DRAFTER = 'openrouter · mock-drafter';
const PIXEL_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

async function directTextNodes(locator) {
    return locator.evaluate(el => [...el.childNodes]
        .filter(node => node.nodeType === Node.TEXT_NODE)
        .map(node => node.textContent));
}

for (const device of ['phone', 'desktop']) {
    test(`Workshop person view never renders literal null (${device}, ${STAGE})`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone, contextOptions: phone ? { deviceScaleFactor: 3 } : {} });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));

        let workshopCalls = 0;
        let failNextGenerate = false;
        let jobs = [];
        let holdGenerate = null;
        let releaseGenerate = null;

        await page.route(/\/api\/boxes-and-kitties\/workshop(\?.*)?$/, async route => {
            workshopCalls += 1;
            const response = await route.fetch();
            const json = await response.json();
            json.qig = { ...json.qig, available: true, edit: false, reason: '', provider: 'pixai', draft: DRAFTER };
            // Synthetic neutral face on the first character row so the stand card mirrors Library · 1/14.
            const target = (json.groups || []).flatMap(g => g.rows || []).find(r => r.name === 'Beau')
                || (json.groups || []).flatMap(g => g.rows || [])[0];
            if (target) {
                target.have = Math.max(1, target.have || 0);
                target.faces = {
                    ...(target.faces || {}),
                    neutral: { url: `data:image/png;base64,${PIXEL_PNG.toString('base64')}`, assetId: 'mock-neutral-1', x: 50, y: 50 },
                };
            }
            await route.fulfill({ response, json });
        });
        await page.route('**/api/boxes-and-kitties/workshop/jobs*', async route => {
            await route.fulfill({ status: 200, json: { jobs } });
        });
        await page.route('**/api/boxes-and-kitties/workshop/generate', async route => {
            if (holdGenerate) await holdGenerate;
            if (failNextGenerate) {
                await route.fulfill({ status: 502, json: { error: 'provider_down', message: 'Image provider timed out.' } });
                return;
            }
            await route.fulfill({ status: 202, json: { background: true, accepted: true, groupId: 'bklib_mock', jobs: [] } });
        });

        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
        const workshop = page.locator(`${ROOT} .bk-workshop`);
        await expect(workshop).toBeVisible({ timeout: 30000 });
        await press(page, workshop.locator('.bk-ws-row', { hasText: 'Beau' }).first(), phone);

        const person = page.locator(`${ROOT} .bk-ws-person`);
        await expect(person).toBeVisible();
        await expect(person.locator('.bk-ws-stand figcaption')).toContainText('Neutral');
        await screenshot(page, info, `${STAGE}-${device}-workshop-null`);

        // Initial loaded state: no bare "null" text node directly under .bk-ws-person.
        const initialTexts = await directTextNodes(person);
        expect(initialTexts.filter(t => t.trim() === 'null')).toEqual([]);
        expect(await layoutProblems(page)).toEqual([]);

        // Drawing state: real progress notice renders while request is in flight.
        holdGenerate = new Promise(resolve => { releaseGenerate = resolve; });
        await press(page, person.locator('.bk-ws-face-gen'), phone);
        await expect(person.locator('.bk-ws-action-note')).toHaveText('Queuing sprites...');
        jobs = [{ jobId: 'job-1', person: await person.getAttribute('data-bk-key'), expression: 'neutral', status: 'running' }];
        releaseGenerate();
        holdGenerate = null;

        // After success finishes, notice clears without rendering literal "null".
        await expect(person.locator('.bk-ws-action-note')).toHaveCount(0);
        expect((await directTextNodes(person)).filter(t => t.trim() === 'null')).toEqual([]);
        await expect(person.locator('.bk-ws-queue')).toContainText('Drawing: 0 of 1 ready.');

        // Error state: real error notice is preserved.
        jobs = [];
        failNextGenerate = true;
        await press(page, person.locator('.bk-ws-face-gen'), phone);
        await expect(person.locator('.bk-ws-action-error')).toHaveText('Image provider timed out.');
        failNextGenerate = false;

        // Re-open after going back to list (refresh path): still no literal "null".
        await press(page, person.locator('.bk-ws-back'), phone);
        await expect(workshop.locator('.bk-ws-group').first()).toBeVisible();
        await press(page, workshop.locator('.bk-ws-row', { hasText: 'Beau' }).first(), phone);
        await expect(person).toBeVisible();
        expect(workshopCalls).toBeGreaterThanOrEqual(2);
        expect((await directTextNodes(person)).filter(t => t.trim() === 'null')).toEqual([]);
        expect(errors).toEqual([]);
    });
}
