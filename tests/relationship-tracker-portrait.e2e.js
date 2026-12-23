/* global window, getComputedStyle, Image */
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { SAMPLES } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/samples.js';

const bundles = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/regex-bundles.json', import.meta.url), 'utf8'));

for (const phone of [false, true]) {
    test(`relationship portraits follow the selected duplicate card on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(120000);
        const account = await app.account({ phone, configureSettings(saved) {
            saved.extension_settings.regex = bundles['tpl-relationship-tracker'];
        } });
        const avatars = [];
        for (let i = 0; i < 2; i++) {
            const response = await account.context.request.post('/api/characters/create', { headers: account.headers, data: {
                ch_name: 'Miruku', description: `Duplicate card ${i}`, first_mes: SAMPLES['relationship-bond'].full,
            } });
            expect(response.ok()).toBe(true);
            avatars.push(await response.text());
        }
        expect(avatars[0]).not.toBe(avatars[1]);
        const page = await account.open({ workspace: false });
        await page.evaluate(() => window.SillyTavern.getContext().getCharacters());

        for (const avatar of [avatars[1], avatars[0], avatars[1]]) {
            await page.evaluate(async avatar => {
                const core = await import('/script.js');
                const id = core.characters.findIndex(character => character.avatar === avatar);
                if (!await core.selectCharacterById(id, { switchMenu: false })) throw new Error('Could not select duplicate card');
            }, avatar);
            const portrait = page.locator('#chat .mes_text [style*="/thumbnail/portrait?"]').first();
            await expect(portrait).toBeVisible();
            const rendered = await portrait.evaluate(element => {
                const style = getComputedStyle(element);
                const rect = element.getBoundingClientRect();
                return { background: style.backgroundImage, width: rect.width, height: rect.height };
            });
            expect(rendered.width).toBeGreaterThan(0);
            expect(rendered.height).toBeGreaterThan(0);
            const portraitUrl = rendered.background.match(/url\("?([^")]+)"?\)/)[1];
            expect(new URL(portraitUrl).searchParams.get('avatar')).toBe(avatar);
            const resolved = await account.context.request.get(portraitUrl, { maxRedirects: 0 });
            expect(resolved.status()).toBe(302);
            expect(new URL(resolved.headers().location, app.url).searchParams.get('file')).toBe(avatar);
            const dimensions = await page.evaluate(url => new Promise((resolve, reject) => {
                const image = new Image();
                image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
                image.onerror = () => reject(new Error('Portrait failed to load'));
                image.src = url;
            }), portraitUrl);
            expect(dimensions.width).toBeGreaterThan(0);
            expect(dimensions.height).toBeGreaterThan(0);
        }
    });

    async function createCard(account, data) {
        const response = await account.context.request.post('/api/characters/create', { headers: account.headers, data });
        expect(response.ok(), await response.text()).toBe(true);
        return response.text();
    }

    async function selectCard(page, avatar) {
        await page.evaluate(async avatar => {
            const core = await import('/script.js');
            await core.getCharacters();
            const id = core.characters.findIndex(character => character.avatar === avatar);
            if (!await core.selectCharacterById(id, { switchMenu: false })) throw new Error('Could not select card ' + avatar);
        }, avatar);
    }

    // Reads the first tracker portrait and follows it the way the browser does.
    async function portraitOf(page, account, baseUrl, scope) {
        const portrait = page.locator(`${scope} [style*="/thumbnail/portrait?"]`).first();
        await expect(portrait).toBeVisible();
        const background = await portrait.evaluate(element => getComputedStyle(element).backgroundImage);
        const portraitUrl = background.match(/url\("?([^")]+)"?\)/)[1];
        const params = Object.fromEntries(new URL(portraitUrl).searchParams);
        const resolved = await account.context.request.get(portraitUrl, { maxRedirects: 0 });
        expect(resolved.status()).toBe(302);
        const file = new URL(resolved.headers().location, baseUrl).searchParams.get('file');
        const dimensions = await page.evaluate(url => new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
            image.onerror = () => reject(new Error('Portrait failed to load'));
            image.src = url;
        }), portraitUrl);
        expect(dimensions.width).toBeGreaterThan(0);
        expect(dimensions.height).toBeGreaterThan(0);
        return { params, file };
    }

    async function trackerAccount(app, phone, cards) {
        const account = await app.account({ phone, configureSettings(saved) {
            saved.extension_settings.regex = bundles['tpl-relationship-tracker'];
        } });
        const avatars = {};
        for (const [key, data] of Object.entries(cards)) avatars[key] = await createCard(account, data);
        const page = await account.open({ workspace: false });
        return { account, page, avatars };
    }

    test(`relationship portraits follow the {{char}} name of the open card on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(120000);
        // The tracker names the character by its {{char}} name, and another card is called exactly that,
        // so a lookup by the written name alone would show the wrong portrait.
        const { account, page, avatars } = await trackerAccount(app, phone, {
            songbird: { ch_name: 'The Songbird', ch_nickname: 'Miruku', description: 'A card with a {{char}} name.', first_mes: SAMPLES['relationship-bond'].full },
            namesake: { ch_name: 'Miruku', description: 'A different card named after the written name.', first_mes: 'Hello.' },
        });
        await selectCard(page, avatars.songbird);
        const open = await portraitOf(page, account, app.url, '#chat .mes_text');
        expect(open.params).toMatchObject({ name: 'Miruku', char: 'The Songbird', nickname: 'Miruku', avatar: avatars.songbird });
        expect(open.file).toBe(avatars.songbird);
    });

    test(`relationship portraits bind an entry about another card on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(120000);
        // A friend's tracker names her although the chat is open on him.
        const { account, page, avatars } = await trackerAccount(app, phone, {
            songbird: { ch_name: 'The Songbird', ch_nickname: 'Miruku', description: 'A card with a {{char}} name.', first_mes: 'Hello.' },
            kris: { ch_name: 'Kris', description: 'A friend who keeps a tracker on her.', first_mes: SAMPLES['relationship-bond'].full },
        });
        await selectCard(page, avatars.kris);
        const library = await portraitOf(page, account, app.url, '#chat .mes_text');
        expect(library.params).toMatchObject({ name: 'Miruku', char: 'The Songbird', nickname: 'Miruku', avatar: avatars.songbird });
        expect(library.file).toBe(avatars.songbird);
    });

    test(`relationship portraits show each cast member's own card on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(120000);
        // One card plays Kaveh and Alhaitham, and each has a solo card of his own.
        const { account, page, avatars } = await trackerAccount(app, phone, {
            kaveh: { ch_name: 'Kaveh', description: 'Solo card.', first_mes: 'Hello.' },
            alhaitham: { ch_name: 'Alhaitham', description: 'Solo card.', first_mes: 'Hello.' },
            tighnari: { ch_name: 'Tighnari', description: 'A friend outside the cast.', first_mes: 'Hello.' },
            cyno: { ch_name: 'Cyno', description: 'A solo card that is deleted later.', first_mes: 'Hello.' },
        });
        const written = ['Kaveh', 'Haitham', 'Tighnari', 'Cyno', 'Nahida', 'Dehya'];
        avatars.dual = await createCard(account, {
            ch_name: 'Kaveh & Alhaitham',
            description: 'A card with two characters.',
            first_mes: written.map(name => SAMPLES['relationship-bond'].full.replace('METER|Miruku|', `METER|${name}|`)).join('\n\n'),
            extensions: JSON.stringify({ neconyan_cast: { version: 1, members: [
                { name: 'Kaveh', avatar: avatars.kaveh },
                { name: 'Alhaitham', avatar: avatars.alhaitham, aliases: ['Haitham'] },
                { name: 'Cyno', avatar: avatars.cyno },
                { name: 'Nahida' },
            ] } }),
        });
        const deleted = await account.context.request.post('/api/characters/delete', { headers: account.headers, data: { avatar_url: avatars.cyno } });
        expect(deleted.ok()).toBe(true);
        await selectCard(page, avatars.dual);

        const portraits = page.locator('#chat .mes_text summary [style*="/thumbnail/portrait?"]');
        await expect(portraits).toHaveCount(written.length);
        const rendered = await portraits.evaluateAll(elements => elements.map(element => ({
            url: getComputedStyle(element).backgroundImage.match(/url\("?([^")]+)"?\)/)[1],
            initial: element.parentElement.firstChild.textContent,
        })));
        const results = {};
        for (const { url, initial } of rendered) {
            const params = Object.fromEntries(new URL(url).searchParams);
            const resolved = await account.context.request.get(url, { maxRedirects: 0 });
            const file = new URL(String(resolved.headers().location), app.url).searchParams.get('file');
            const loads = await page.evaluate(src => new Promise(resolve => {
                const image = new Image();
                image.onload = () => resolve(image.naturalWidth > 0);
                image.onerror = () => resolve(false);
                image.src = src;
            }), url);
            results[params.name] = { params, status: resolved.status(), file, loads, initial };
        }

        expect(results.Kaveh).toMatchObject({ params: { char: 'Kaveh', avatar: avatars.kaveh, cast: '1' }, status: 302, file: avatars.kaveh, loads: true });
        expect(results.Haitham).toMatchObject({ params: { char: 'Alhaitham', avatar: avatars.alhaitham, cast: '1' }, status: 302, file: avatars.alhaitham, loads: true });
        expect(results.Tighnari).toMatchObject({ params: { char: 'Tighnari', avatar: avatars.tighnari }, status: 302, file: avatars.tighnari, loads: true });
        expect(results.Tighnari.params.cast).toBeUndefined();
        // A deleted link, an unlinked member and a stranger keep the initial badge rather than the shared card's portrait.
        expect(results.Cyno).toMatchObject({ params: { char: 'Cyno', cast: '1' }, status: 404, file: null, loads: false, initial: 'C' });
        expect(results.Cyno.params.avatar).toBeUndefined();
        expect(results.Nahida).toMatchObject({ params: { char: 'Nahida', cast: '1' }, status: 404, file: null, loads: false, initial: 'N' });
        expect(results.Nahida.params.avatar).toBeUndefined();
        expect(results.Dehya).toMatchObject({ status: 404, file: null, loads: false, initial: 'D' });
        for (const result of Object.values(results)) expect(result.file).not.toBe(avatars.dual);
        await expect(page.locator('#chat .mes_text b', { hasText: 'Cyno' })).toBeVisible();
    });
}
