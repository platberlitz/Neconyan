/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(300000);

const usageFolder = app => path.join(app.dataRoot, 'default-user', 'usage');

function seedTotals(app, extra = []) {
    const now = new Date();
    const pad = value => String(value).padStart(2, '0');
    const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
    const entry = { feature: 'Roleplay', provider: 'nanogpt', model: 'miso-large', preset: 'Cosy preset', replies: 2, counted: 2, input: 2000, output: 500, time: 6000, timed: 2 };
    fs.mkdirSync(usageFolder(app), { recursive: true });
    fs.writeFileSync(path.join(usageFolder(app), `${month}.json`), JSON.stringify({ days: { [`${month}-${pad(now.getDate())}`]: [
        entry,
        { ...entry, feature: 'Mewmory', provider: 'custom', model: 'miso-small', preset: '', replies: 1, counted: 0, input: 0, output: 0 },
        ...extra.map(values => ({ ...entry, ...values })),
    ] } }));
    fs.writeFileSync(path.join(usageFolder(app), 'prices.json'), JSON.stringify({ providers: { nanogpt: { 'miso-large': { input: 1, output: 4 } } } }));
}

const contrast = button => button.evaluate(element => {
    const paint = layers => {
        const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
        for (const layer of layers) {
            context.fillStyle = layer;
            context.fillRect(0, 0, 1, 1);
        }
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => value / 255)
            .map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
            .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    };
    const style = window.getComputedStyle(element);
    const under = window.getComputedStyle(element.closest('dialog')).backgroundColor;
    const [light, dark] = [paint([under, style.backgroundColor]), paint([under, style.backgroundColor, style.color])].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
});

test('phone: a reply sent in a chat is counted, and the sidebar opens the page', async ({ app }) => {
    app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'The harbour is quiet.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1234, completion_tokens: 56 } };
    const account = await app.account({ phone: true, seedConversation: false, activeConnection: true });
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        const app = await import('/script.js');
        await app.getCharacters();
        await app.selectCharacterById(app.characters.findIndex(character => character.avatar === avatar));
        document.querySelector('#send_textarea').value = 'Hello there';
        await app.Generate('normal');
    }, account.avatar);
    await expect(page.locator('#chat .mes[is_user="false"] .mes_text').last()).toContainText('The harbour is quiet.');

    await page.evaluate(() => document.querySelector('[data-neconyan-route="usage"]').click());
    const screen = page.locator('.nn-usage-dialog');
    await expect(screen.getByRole('heading', { name: 'Total', exact: true })).toBeVisible();
    await screen.getByRole('button', { name: 'Feature', exact: true }).click();
    const roleplay = screen.locator('.nn-usage-row', { has: page.getByRole('heading', { name: 'Roleplay', exact: true }) });
    await expect(roleplay).toContainText('1,234');
    await expect(roleplay).toContainText('56');
    const layout = await screen.evaluate(element => ({
        page: document.documentElement.scrollWidth - window.innerWidth,
        width: Math.round(element.getBoundingClientRect().width) - window.innerWidth,
        low: [...element.querySelectorAll('.nn-usage .menu_button')].filter(button => button.getClientRects().length && button.getBoundingClientRect().height < 44).length,
    }));
    expect(layout).toEqual({ page: 0, width: 0, low: 0 });
});

test('desktop: totals group, stay readable under the pointer and clear', async ({ app }) => {
    const account = await app.account({ seedConversation: false });
    seedTotals(app);
    const page = await account.open({ workspace: false });
    await page.locator('[data-neconyan-route="usage"]').click();
    const screen = page.locator('.nn-usage-dialog');
    const total = screen.locator('.nn-usage-total');
    await expect(total).toContainText('at least 2,000');
    await expect(total).toContainText('at least about $0.004');

    await page.evaluate(() => document.querySelector('#sb-accent-primary-picker').dispatchEvent(new window.CustomEvent('change', { detail: { rgba: 'rgba(110,231,183,1)' } })));
    const model = screen.getByRole('button', { name: 'Model', exact: true });
    await model.click();
    await expect(model).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(600);
    expect(await contrast(model)).toBeGreaterThan(4.5);
    await expect(screen.locator('.nn-usage-row').first()).toContainText('miso-large');
    await expect(screen.locator('.nn-usage-row').last()).toContainText('Unknown');

    await screen.getByRole('button', { name: 'Clear totals' }).click();
    await page.locator('dialog.popup[open]', { hasText: 'Clear the usage totals?' }).locator('.popup-button-ok').click();
    await expect(screen).toContainText('Nothing to count yet.');
    expect(fs.readdirSync(usageFolder(app))).toEqual(['prices.json']);
    await screen.getByRole('button', { name: 'Close and start chatting' }).click();
    await expect(screen).toHaveCount(0);
});

test('phone: a proxied model shows the public price it was given', async ({ app }) => {
    const account = await app.account({ phone: true, seedConversation: false });
    seedTotals(app, [{ provider: 'custom', model: 'proxy/miso-medium-house' }]);
    fs.writeFileSync(path.join(usageFolder(app), 'reference-prices.json'), JSON.stringify({ at: Date.now(), prices: { 'cats/miso-medium': { input: 2, output: 10 } } }));
    const page = await account.open({ workspace: false });
    await page.evaluate(() => document.querySelector('[data-neconyan-route="usage"]').click());
    const screen = page.locator('.nn-usage-dialog');
    await screen.getByRole('button', { name: 'Model', exact: true }).click();
    const row = screen.locator('.nn-usage-row', { hasText: 'proxy/miso-medium-house' });
    await expect(row).toContainText('Priced as cats/miso-medium');
    await expect(row).toContainText('about $0.009');
    await expect(screen.locator('.nn-usage-row', { hasText: 'miso-large' })).not.toContainText('Priced as');
    expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test('a failed load says so and can be tried again', async ({ app }) => {
    const account = await app.account({ seedConversation: false });
    seedTotals(app);
    const page = await account.open({ workspace: false });
    await page.route('**/api/usage/read', route => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }), { times: 1 });
    await page.locator('[data-neconyan-route="usage"]').click();
    const screen = page.locator('.nn-usage-dialog');
    await expect(screen).toContainText('Could not load your usage.');
    await screen.getByRole('button', { name: 'Try again' }).click();
    await expect(screen.locator('.nn-usage-total')).toBeVisible();
});
