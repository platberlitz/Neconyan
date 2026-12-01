/* global document, window, HTMLImageElement */
import { expect } from '@playwright/test';
import { test, send } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);

const JOY = '/img/default-expressions/joy.png';

// A new message used to make the browser load pictures it was already showing: the avatars and Ripple
// portraits beside messages, a saved reply taking over its streamed preview, the Conversation list and the
// persona picture. Each of those loads blanks the picture and decodes it again.

function watchImageLoads() {
    const seen = new Set();
    const wasted = [];
    let watching = false;
    let redraws = 0;
    const placeOf = image => {
        // A streamed preview has no message id yet; it stands for the reply that comes next.
        if (image.closest('#neconyan-roleplay-preview')) return String(document.querySelectorAll('#chat .mes[mesid]').length);
        const row = image.closest('.mes[mesid], .sb-conversation-message[data-message-id], .sb-conversation-pal[data-avatar]');
        if (row) return row.getAttribute('mesid') ?? row.dataset.messageId ?? `${row.dataset.avatar} ${row.dataset.groupId}`;
        const path = [];
        for (let node = image; node && node !== document.body; node = node.parentElement) {
            path.push(node.id ? `#${node.id}` : [node.localName, ...node.classList].join('.'));
            if (node.id) break;
        }
        return path.join(' < ');
    };
    const keyOf = image => `${placeOf(image)} shows ${image.getAttribute('src')}`;
    document.addEventListener('load', ({ target }) => {
        // The typing row comes and goes with every reply; it is a new row, not a redraw.
        if (!watching || !(target instanceof HTMLImageElement) || target.closest('[data-sb-transient-key]')) return;
        const key = keyOf(target);
        if (seen.has(key)) wasted.push(key);
        seen.add(key);
    }, true);
    document.addEventListener('neconyan:chat-rows-committed', () => { if (watching) redraws++; });
    window.__imageLoads = {
        start() {
            for (const image of document.images) {
                if (image.complete && image.naturalWidth > 0 && image.getAttribute('src')) seen.add(keyOf(image));
            }
            watching = true;
        },
        result: () => ({ wasted: [...wasted], redraws }),
    };
}

async function openRoleplay(account) {
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    await expect(page.locator('#chat .mes[mesid]').first()).toBeVisible();
    return page;
}

async function sendRoleplay(page, app, index) {
    // A server reply streams into a preview row that has no message id until the saved reply replaces it.
    const reply = page.locator('#chat .mes').last().locator('.mes_text');
    await page.locator('#send_textarea').fill(`Message ${index}.`);
    await page.locator('#send_textarea').press('Enter');
    const open = () => app.provider.calls.find(call => call.finishStream && call.completedAt === null);
    await expect.poll(() => Boolean(open()), { timeout: 20000 }).toBe(true);
    const call = open();
    await expect(reply).toContainText('Reply');
    app.provider.mode.writeStream('with more ');
    await expect(reply).toContainText('with more');
    call.finishStream();
    await expect(reply).toContainText(`number ${index}.`);
    await expect(page.locator('#neconyan-roleplay-preview')).toHaveCount(0);
    await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toContainText(`number ${index}.`);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).is_send_press)).toBe(false);
}

const settleImages = page => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 1500)));

for (const phone of [false, true]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`${viewport} Roleplay replies keep the avatars and portraits already on screen`, async ({ app }) => {
        let answer = 0;
        // Only replies stream; the chat's other model calls get the fixture's plain answer.
        app.provider.mode.streamReply = () => ({ first: 'Reply ', rest: `number ${++answer}.` });
        const account = await app.account({
            phone,
            activeConnection: true,
            configureSettings: saved => {
                saved.oai_settings.stream_openai = true;
                // Ripple shows tall portraits beside the text, and the server writes the reply.
                saved.power_user.chat_display = 6;
                saved.power_user.reply_generation_location = 'server';
            },
        });
        await account.context.addInitScript(watchImageLoads);
        const page = await openRoleplay(account);
        await expect(page.locator('body')).toHaveClass(/ripplestyle/);
        // Playwright switches the HTTP cache off while a page has routes, which a real browser never does.
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await sendRoleplay(page, app, 1);
        // Ripple shows a character's expression as its tall portrait; the sprite shows the newest one.
        // Without a classifier each new reply keeps the expression before it.
        await page.evaluate(async src => {
            const core = await import('/script.js');
            for (const message of core.chat.filter(message => !message.is_user)) {
                await core.recordMessageExpression(core.captureExpressionTarget(message), src);
            }
            document.dispatchEvent(new CustomEvent('sb:chat-style-updated'));
        }, JOY);
        const sprite = page.locator('#expression-image');
        const portraits = page.locator('#chat .mes[mesid] .avatar.has-expression > img.neconyan-expression-avatar');
        const characterRows = page.locator('#chat .mes[mesid][is_user="false"]');
        const expectPortraits = async () => {
            await expect(sprite).toHaveAttribute('src', JOY);
            await expect(portraits).toHaveCount(await characterRows.count());
        };
        await expectPortraits();
        await settleImages(page);
        await page.evaluate(() => window.__imageLoads.start());

        await sendRoleplay(page, app, 2);
        await sendRoleplay(page, app, 3);
        await settleImages(page);
        const server = await page.evaluate(() => window.__imageLoads.result());
        // Each saved reply redraws its rows over the streamed preview.
        expect(server.redraws).toBeGreaterThan(0);
        expect(server.wasted).toEqual([]);
        await expectPortraits();

        // A saved chat that differs further up redraws every row on screen the same way.
        await page.evaluate(async () => {
            const core = await import('/script.js');
            const first = Number(document.querySelector('#chat .mes[mesid]').getAttribute('mesid'));
            await core.redisplayChat({ startIndex: first, fade: false, atomic: true });
        });
        await settleImages(page);
        expect((await page.evaluate(() => window.__imageLoads.result())).wasted).toEqual([]);
        await expectPortraits();

        await page.evaluate(async () => {
            (await import('/scripts/power-user.js')).power_user.reply_generation_location = 'browser';
        });
        await sendRoleplay(page, app, 4);
        await sendRoleplay(page, app, 5);
        await settleImages(page);
        expect((await page.evaluate(() => window.__imageLoads.result())).wasted).toEqual([]);
        await expectPortraits();
    });

    test(`${viewport} Conversation replies keep the avatars already on screen`, async ({ app }) => {
        let answer = 0;
        app.provider.mode.reply = () => ({ choices: [{ message: { content: `Reply number ${++answer}.` } }] });
        const account = await app.account({ phone });
        await account.context.addInitScript(watchImageLoads);
        const page = await account.open();
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await settleImages(page);
        await page.evaluate(() => window.__imageLoads.start());

        const timeline = page.locator('#sb_conversation_timeline');
        for (let index = 1; index <= 3; index++) {
            await send(page, `Message ${index}.`);
            await expect(timeline.locator('.sb-conversation-message[data-role="character"]').last()).toContainText(`number ${index}.`, { timeout: 30000 });
        }
        await settleImages(page);
        expect((await page.evaluate(() => window.__imageLoads.result())).wasted).toEqual([]);
    });
}
