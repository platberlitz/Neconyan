/* global document, window */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(300000);

const CARD_TEXT = 'Keeps the harbour lamps lit.';
const HIDDEN_TEXT = 'Nobody else should read this line.';

async function openShareScreen(account, picture) {
    await account.context.route('https://outside.example/**', route => route.abort());
    const page = await account.open({ workspace: false });
    await page.evaluate(async ({ avatar, card, hidden }) => {
        const app = await import('/script.js');
        await app.getCharacters();
        const index = app.characters.findIndex(character => character.avatar === avatar);
        await app.selectCharacterById(index);
        await app.unshallowCharacter(index);
        app.characters[index].description = card;
        const message = (mes, values = {}) => ({ name: app.name2, is_user: false, is_system: false, mes, send_date: new Date().toISOString(), extra: {}, ...values });
        app.chat.push(
            message('Is the **harbour** open?', { name: app.name1, is_user: true }),
            message([
                'The harbour is quiet tonight.',
                '<img src="https://outside.example/map.png" alt="Harbour map" onerror="window.shareRan = true">',
                '<style>.lamp { color: rgb(1, 2, 3); background: url(https://outside.example/lamp.png); }</style><span class="lamp">A lamp</span>',
                '<script>window.shareRan = true</script>',
                '[Tide tables](https://elsewhere.example/tides)',
            ].join('\n\n')),
            message(hidden, { is_system: true }),
        );
        await app.printMessages();
        await (await import('/scripts/welcome-screen.js')).hideWelcomeHome();
        document.getElementById('option_select_chat').click();
    }, { avatar: account.avatar, card: CARD_TEXT, hidden: HIDDEN_TEXT });
    const share = page.locator('#select_chat_div .select_chat_block[highlight="true"] .shareChatButton');
    await expect(share).toBeVisible();
    // The outside picture and the script in this chat each raise a notice.
    await page.evaluate(() => window.toastr?.remove());
    if (picture) await page.screenshot({ path: picture });
    await share.click();
    const screen = page.locator('.nn-share-dialog');
    await expect(screen.getByRole('heading', { name: 'Share this chat' })).toBeVisible();
    await expect(screen).toContainText('No links yet.');
    await screen.getByLabel('Page title').fill('Harbour night');
    return { page, screen };
}

const newestShare = page => page.evaluate(async () => (await (await import('/scripts/chat-share/api.js')).listShares())[0]);

function expectCleanPage(html) {
    expect(html).toContain('The harbour is quiet tonight.');
    expect(html).toContain('https://elsewhere.example/tides');
    expect(html).not.toContain(HIDDEN_TEXT);
    expect(html).not.toContain('outside.example');
    expect(html).not.toMatch(/<script|onerror|default-user/i);
    const pictures = [...html.matchAll(/data:image\/([a-z]+);base64,([A-Za-z0-9+/=]+)/g)];
    expect(pictures.length).toBeGreaterThan(0);
    for (const [, , data] of pictures) {
        // A character picture normally carries its whole card in a text part of the file.
        expect(Buffer.from(data, 'base64').toString('latin1')).not.toMatch(/tEXt|iTXt|chara|ccv3/);
    }
}

for (const phone of [true, false]) {
    const name = phone ? 'phone' : 'desktop';
    test(`${name}: a visitor without a login reads a shared chat until its link is cancelled`, async ({ app, browser }, info) => {
        const account = await app.account({ phone, seedConversation: false });
        const { page, screen } = await openShareScreen(account, info.outputPath(`share-${name}-list.png`));
        const layout = await screen.evaluate(element => ({
            page: document.documentElement.scrollWidth - window.innerWidth,
            wide: [...element.querySelectorAll('.nn-share *')].filter(child => child.getClientRects().length && child.getBoundingClientRect().right > element.getBoundingClientRect().right + 1).length,
            low: [...element.querySelectorAll('.nn-share .menu_button')].filter(control => control.getClientRects().length && control.getBoundingClientRect().height < 44).length,
        }));
        expect(layout).toEqual({ page: 0, wide: 0, low: phone ? 0 : expect.any(Number) });
        await page.screenshot({ path: info.outputPath(`share-${name}-screen.png`) });

        await screen.getByRole('button', { name: 'Create link' }).click();
        await expect(screen.locator('.nn-share-row')).toHaveCount(1);
        await expect(screen.locator('.nn-share-row')).toContainText('Character card left out');
        await page.screenshot({ path: info.outputPath(`share-${name}-link.png`) });
        const share = await newestShare(page);

        const visitor = await browser.newContext({ baseURL: app.url, viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 } });
        try {
            const reader = await visitor.newPage();
            const requests = [];
            reader.on('request', request => requests.push(request.url()));
            const answer = await reader.goto(`/share/${share.token}`);
            expect(answer.status()).toBe(200);
            expect(answer.headers()['set-cookie']).toBeUndefined();
            expect(answer.headers()['content-security-policy']).toContain('default-src \'none\'');
            await expect(reader.getByRole('heading', { name: 'Harbour night' })).toBeVisible();
            await expect(reader.locator('.nns-message').filter({ hasText: 'The harbour is quiet tonight.' })).toBeVisible();
            expect(await reader.evaluate(() => [window.shareRan, document.documentElement.scrollWidth > window.innerWidth])).toEqual([undefined, false]);
            const html = await answer.text();
            expectCleanPage(html);
            expect(html).not.toContain(CARD_TEXT);
            expect(requests.filter(url => !url.startsWith(app.url) && !url.startsWith('data:'))).toEqual([]);
            expect(await visitor.cookies()).toEqual([]);
            await reader.screenshot({ path: info.outputPath(`share-${name}-page.png`) });

            for (const [route, data] of [['list', {}], ['create', { title: 'x', html: 'x', days: 7, messages: 1 }], ['cancel', { id: share.id }]]) {
                expect((await visitor.request.post(`/api/shares/${route}`, { data })).status()).toBe(403);
            }

            await screen.getByRole('button', { name: 'Cancel link' }).click();
            await page.locator('dialog.popup[open]').last().locator('.popup-button-ok').click();
            await expect(screen).toContainText('No links yet.');
            const gone = await reader.goto(`/share/${share.token}`);
            expect(gone.status()).toBe(404);
            const goneText = await gone.text();
            const unknown = await reader.goto(`/share/${'A'.repeat(43)}`);
            expect(unknown.status()).toBe(404);
            expect(await unknown.text()).toBe(goneText);
        } finally {
            await visitor.close();
        }
    });
}

test('desktop: a saved file opens by itself, with the character card only when it is ticked', async ({ app, browser }, info) => {
    const account = await app.account({ seedConversation: false });
    const { page, screen } = await openShareScreen(account);
    const save = async file => {
        const waiting = page.waitForEvent('download');
        await screen.getByRole('button', { name: 'Save as web page' }).click();
        const download = await waiting;
        expect(download.suggestedFilename()).toBe('Harbour night.html');
        const target = info.outputPath(file);
        await download.saveAs(target);
        await expect(screen.locator('.nn-share-status')).toContainText('Saved Harbour night.html.');
        return target;
    };
    const plain = fs.readFileSync(await save('plain.html'), 'utf8');
    expectCleanPage(plain);
    expect(plain).not.toContain(CARD_TEXT);

    await screen.getByLabel('Include the character card').check();
    const withCard = await save('card.html');
    expectCleanPage(fs.readFileSync(withCard, 'utf8'));
    const visitor = await browser.newContext();
    try {
        const reader = await visitor.newPage();
        const outside = [];
        reader.on('request', request => { if (/^https?:/.test(request.url())) outside.push(request.url()); });
        await reader.goto(pathToFileURL(withCard).href);
        await reader.locator('.nns-card > summary').click();
        await expect(reader.locator('.nns-card')).toContainText(CARD_TEXT);
        await expect(reader.locator('.nns-message')).not.toHaveCount(0);
        expect(outside).toEqual([]);
        expect(await reader.evaluate(() => window.shareRan)).toBeUndefined();
    } finally {
        await visitor.close();
    }
    expect((await newestShare(page))).toBeUndefined();
});

test('the warning about home addresses knows which addresses only work at home', async ({ app }) => {
    const account = await app.account({ phone: false, seedConversation: false });
    const page = await account.open({ workspace: false });
    const found = await page.evaluate(async () => {
        const { isPrivateHost } = await import('/scripts/chat-share/ui.js');
        const home = ['localhost', '127.0.0.1', '10.0.0.4', '172.16.0.9', '172.31.255.1', '192.168.1.20', '[::1]'];
        const reachable = ['example.com', '8.8.8.8', '172.32.0.1', '192.169.0.1', '10.example.com'];
        return { missed: home.filter(host => !isPrivateHost(host)), wrong: reachable.filter(host => isPrivateHost(host)) };
    });
    expect(found).toEqual({ missed: [], wrong: [] });
});
