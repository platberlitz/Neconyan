/* global document, window */
import { readFile } from 'node:fs/promises';
import { chromium, expect, firefox, test, webkit } from '@playwright/test';

const STUBS = {
    '/scripts/i18n.js': 'export const t = (parts, ...values) => String.raw({ raw: parts }, ...values); export const translate = value => value; export const localizeMessage = value => value;',
    '/scripts/power-user.js': 'export const power_user = { stscript: { matching: \'fuzzy\', autocomplete: { autoHide: false, width: {} } } };',
    '/scripts/utils.js': 'export const debounce = (fn, ms) => { let timer; return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); }; }; export const escapeRegex = value => value;',
    '/scripts/localization-format.js': 'export const formatInterfaceCount = value => String(value);',
    '/scripts/slash-commands/SlashCommandHelp.js': 'export const renderArgumentValues = () => \'\';',
    // The page counts what the suggestion list has attached to it (Playwright adds listeners of its own).
    '/start.js': `
        const live = new Set();
        window.live = live;
        const fromList = () => new Error().stack.includes('/AutoComplete.js');
        const followed = type => ['resize', 'scroll'].includes(type) && fromList();
        for (const [name, target] of [['window', window], ['viewport', window.visualViewport]]) {
            const add = target.addEventListener.bind(target);
            const remove = target.removeEventListener.bind(target);
            target.addEventListener = (type, ...rest) => { if (followed(type)) live.add(name + ' ' + type); add(type, ...rest); };
            target.removeEventListener = (type, ...rest) => { if (followed(type)) live.delete(name + ' ' + type); remove(type, ...rest); };
        }
        window.MutationObserver = class extends MutationObserver {
            observe(...args) { if (args[0] === document && fromList()) live.add(this); super.observe(...args); }
            disconnect() { live.delete(this); super.disconnect(); }
        };
        window.viewportEvents = 0;
        for (const target of [window, window.visualViewport]) {
            for (const type of ['resize', 'scroll']) EventTarget.prototype.addEventListener.call(target, type, () => { window.viewportEvents += 1; });
        }
        const { AutoComplete } = await import('/scripts/autocomplete/AutoComplete.js');
        const { AutoCompleteNameResult } = await import('/scripts/autocomplete/AutoCompleteNameResult.js');
        const { AutoCompleteOption } = await import('/scripts/autocomplete/AutoCompleteOption.js');
        class Option extends AutoCompleteOption {
            renderItem() { return this.makeItem(this.name, ' ', true); }
            renderDetails() { return document.createDocumentFragment(); }
        }
        window.addInput = () => {
            const input = document.createElement('textarea');
            document.getElementById('host').append(input);
            window.list = new AutoComplete(input, () => input.value.startsWith('/'),
                async text => new AutoCompleteNameResult(text.slice(1), 1, [new Option('echo'), new Option('edit')]), true);
        };
        window.ready = true;`,
};

const FOLLOWED = ['removal', 'viewport resize', 'viewport scroll', 'window resize'];

async function start(browser) {
    const page = await browser.newPage();
    await page.route('http://suggestions.test/**', async route => {
        const { pathname } = new URL(route.request().url());
        if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body><div id="host"></div><button>Other</button><script type="module" src="/start.js"></script></body>' });
        const body = STUBS[pathname] ?? await readFile(new URL(`../public${pathname}`, import.meta.url), 'utf8');
        return route.fulfill({ contentType: 'text/javascript', body });
    });
    await page.goto('http://suggestions.test/');
    await page.waitForFunction(() => window.ready);
    await page.evaluate(() => window.addInput());
    const open = async () => {
        await page.locator('textarea').fill('');
        await page.locator('textarea').pressSequentially('/e');
        await expect(page.locator('.autoComplete-wrap li')).toHaveCount(2);
    };
    const attached = () => page.evaluate(() => [...window.live].map(item => typeof item === 'string' ? item : 'removal').sort());
    return { page, open, attached };
}

for (const browserType of [chromium, firefox, webkit]) {
    test.describe(`${browserType.name()} suggestions`, () => {
        let browser;
        test.beforeAll(async () => { browser = await browserType.launch(); });
        test.afterAll(async () => { await browser?.close(); });

        test('watch the page only while the list is open', async () => {
            const { page, open, attached } = await start(browser);
            expect(await attached()).toEqual([]);
            for (let round = 0; round < 2; round++) {
                await open();
                expect(await attached()).toEqual(FOLLOWED);
                await page.keyboard.press('Escape');
                await expect(page.locator('.autoComplete-wrap')).toHaveCount(0);
                expect(await attached()).toEqual([]);
            }
            await page.close();
        });

        for (const blurs of [true, false]) {
            test(`close when an open input is removed ${blurs ? 'as the browser does it' : 'without a blur'}`, async () => {
                const { page, open, attached } = await start(browser);
                await open();
                await page.evaluate(silent => {
                    window.viewportEvents = 0;
                    if (silent) document.addEventListener('blur', event => event.stopImmediatePropagation(), true);
                    document.getElementById('host').replaceChildren();
                }, !blurs);
                await expect.poll(attached).toEqual([]);
                await expect(page.locator('.autoComplete-wrap, .autoComplete-detailsWrap')).toHaveCount(0);
                expect(await page.evaluate(() => [window.list.isActive, window.viewportEvents])).toEqual([false, 0]);

                await page.evaluate(() => window.addInput());
                await open();
                expect(await attached()).toEqual(FOLLOWED);
                await page.close();
            });
        }

        test('leave nothing behind when the dialog around the input goes', async () => {
            const { page, open, attached } = await start(browser);
            const children = await page.evaluate(() => document.body.childElementCount);
            await open();
            await page.keyboard.press('Escape');
            await page.evaluate(() => {
                document.getElementById('host').remove();
                window.list.updateFloatingPositionDebounced();
            });
            await page.waitForTimeout(100);
            expect(await page.evaluate(() => document.body.childElementCount)).toBe(children - 1);
            expect(await attached()).toEqual([]);
            await page.close();
        });

        test('stay open when something else leaves the page', async () => {
            const { page, open, attached } = await start(browser);
            await open();
            await page.evaluate(() => document.querySelector('button').remove());
            await page.waitForTimeout(100);
            await expect(page.locator('.autoComplete-wrap li')).toHaveCount(2);
            expect(await attached()).toEqual(FOLLOWED);
            await page.close();
        });
    });
}
