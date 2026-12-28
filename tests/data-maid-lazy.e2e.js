/* global document, window */
import { readFile } from 'node:fs/promises';
import { chromium, expect, firefox, test, webkit } from '@playwright/test';

const script = await readFile(new URL('../public/script.js', import.meta.url), 'utf8');
const handler = script.match(/\nfunction initDataMaid\(\) \{[\s\S]*?\n\}/)?.[0];

// The real button handler runs here; the dialog file is a stand-in that stays open until the test closes it.
async function start(browser) {
    const page = await browser.newPage();
    const state = { failing: false, requests: 0 };
    await page.route('http://clean-up.test/**', async route => {
        const { pathname } = new URL(route.request().url());
        if (pathname === '/') {
            return route.fulfill({ contentType: 'text/html', body: `<!doctype html><button id="data_maid_button">Clean-Up</button><script>
                window.notes = [];
                window.failOpen = false;
                window.toastr = { error: text => notes.push('error: ' + text) };
                window.addEventListener('unhandledrejection', event => notes.push('uncaught: ' + event.reason.message));
            </script>` });
        }
        if (pathname === '/script.js') {
            return route.fulfill({ contentType: 'text/javascript', body: `const t = strings => strings[0];${handler}\ninitDataMaid();window.ready = true;` });
        }
        state.requests += 1;
        if (state.failing) return route.abort();
        return route.fulfill({ contentType: 'text/javascript', body: `export async function openDataMaid() {
            await null;
            if (window.failOpen) throw new Error('no dialog');
            window.notes.push('open');
            await new Promise(resolve => { window.closeDialog = resolve; });
        }` });
    });
    await page.goto('http://clean-up.test/');
    await page.evaluate(() => import('/script.js'));
    const press = (times = 1) => page.evaluate(count => {
        for (let index = 0; index < count; index++) document.getElementById('data_maid_button').click();
    }, times);
    return { page, state, press, notes: () => page.evaluate(() => window.notes) };
}

for (const browserType of [chromium, firefox, webkit]) {
    test.describe(`${browserType.name()} Clean-Up`, () => {
        let browser;
        test.beforeAll(async () => { browser = await browserType.launch(); });
        test.afterAll(async () => { await browser?.close(); });

        test('loads on the first press and opens one dialog at a time', async () => {
            const { page, state, press, notes } = await start(browser);
            expect(state.requests).toBe(0);
            await press(2);
            await expect.poll(notes).toEqual(['open']);
            expect(state.requests).toBe(1);
            await press();
            await page.waitForTimeout(200);
            expect(await notes()).toEqual(['open']);
            await page.evaluate(() => window.closeDialog());
            await press();
            await expect.poll(notes).toEqual(['open', 'open']);
            await page.close();
        });

        test('says so when its file cannot load, and the next press tries again', async () => {
            const { page, state, press, notes } = await start(browser);
            state.failing = true;
            await press();
            await expect.poll(notes).toEqual(['error: Could not open Clean-Up. Try again.']);
            state.failing = false;
            await press();
            await expect.poll(notes).toEqual(['error: Could not open Clean-Up. Try again.', 'open']);
            await page.close();
        });

        test('says so when the dialog cannot open, and the next press tries again', async () => {
            const { page, press, notes } = await start(browser);
            await page.evaluate(() => { window.failOpen = true; });
            await press();
            await expect.poll(notes).toEqual(['error: Could not open Clean-Up. Try again.']);
            await page.evaluate(() => { window.failOpen = false; });
            await press();
            await expect.poll(notes).toEqual(['error: Could not open Clean-Up. Try again.', 'open']);
            await page.close();
        });
    });
}
