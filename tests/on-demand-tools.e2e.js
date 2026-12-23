/* global window */
import { readFile } from 'node:fs/promises';
import { chromium, expect, firefox, test, webkit } from '@playwright/test';

const root = new URL('../public/', import.meta.url);
const TOOLS = [
    { name: 'Chat Archive', folder: '/scripts/extensions/neconyan-chats-archive', button: '#sbca_drawer_button', open: 'openArchive', close: 'closeArchive', files: ['core', 'api', 'saved-work', 'ui'] },
    { name: 'Lorebook Distiller', folder: '/scripts/extensions/third-party/Neconyan-Lorebook-Distiller', button: '#sbld-menu-item', open: 'openDistiller', close: 'closeDistiller', files: ['api', 'ui'] },
];

// The real entry file runs here; the page behind it is a stand-in that notes when it opens and closes.
async function start(browser, tool) {
    const page = await browser.newPage();
    const state = { failing: '', hold: null, asked: [] };
    await page.route('http://tools.test/**', async route => {
        const { pathname } = new URL(route.request().url());
        if (pathname === '/') {
            return route.fulfill({ contentType: 'text/html', body: `<!doctype html><div id="rm_buttons_container"></div><div id="extensionsMenu"></div><script>
                window.notes = [];
                window.chat = 'first';
                window.toastr = { error: text => notes.push('error: ' + text), info: text => notes.push('info: ' + text) };
                window.SillyTavern = { getContext: () => ({ chatId: window.chat, translate: text => text, eventTypes: {}, eventSource: { on() {}, removeListener() {} } }) };
            </script>` });
        }
        if (pathname.endsWith('/index.js')) {
            return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(pathname.slice(1), root), 'utf8') });
        }
        const file = pathname.split('/').pop().replace('.js', '');
        state.asked.push(file);
        if (state.hold) await state.hold;
        if (state.failing === file) return route.abort();
        const imports = file === 'ui' ? tool.files.filter(name => name !== 'ui').map(name => `import './${name}.js';`).join('') : '';
        return route.fulfill({ contentType: 'text/javascript', body: `${imports}
            export const ${tool.open} = async (ctx, opener) => {
                if (document.querySelector('.sbca-root')) return;
                const page = document.createElement('div');
                page.className = 'sbca-root';
                document.body.append(page);
                window.notes.push('open: ' + ctx.chatId + ' from ' + opener.id);
            };
            export const ${tool.close} = async () => { document.querySelector('.sbca-root')?.remove(); window.notes.push('closed'); };` });
    });
    await page.goto('http://tools.test/');
    await page.evaluate(async folder => {
        window.tool = await import(`${folder}/index.js`);
        await window.tool.activate();
    }, tool.folder);
    return { page, state, notes: () => page.evaluate(() => window.notes) };
}

for (const browserType of [chromium, firefox, webkit]) {
    for (const tool of TOOLS) {
        test(`${browserType.name()} loads ${tool.name} when it is opened, and a press after any failed file tries again`, async () => {
            const browser = await browserType.launch();
            try {
                for (const file of tool.files) {
                    const { page, state, notes } = await start(browser, tool);
                    expect(state.asked).toEqual([]);
                    state.failing = file;
                    await page.locator(tool.button).dispatchEvent('click');
                    await expect.poll(notes, file).toEqual([`error: Could not open ${tool.name}.`]);
                    state.failing = '';
                    await page.locator(tool.button).dispatchEvent('click');
                    await expect.poll(notes, file).toEqual([`error: Could not open ${tool.name}.`, `open: first from ${tool.button.slice(1)}`]);
                    await page.close();
                }
            } finally {
                await browser.close();
            }
        });
    }
}

for (const tool of TOOLS) {
    test(`${tool.name} opens once for two presses, says when it is slow, and stays shut if it is turned off meanwhile`, async ({ browser }) => {
        const { page, state, notes } = await start(browser, tool);
        let release;
        state.hold = new Promise(resolve => { release = resolve; });
        await page.locator(tool.button).dispatchEvent('click');
        await page.locator(tool.button).dispatchEvent('click');
        await expect.poll(notes).toContain(`info: ${tool.name} is still loading.`);
        await page.evaluate(() => { window.chat = 'second'; });
        release();
        state.hold = null;
        await expect(page.locator('.sbca-root')).toHaveCount(1);
        expect((await notes()).filter(note => note.startsWith('open'))).toEqual([`open: second from ${tool.button.slice(1)}`]);
        expect(state.asked.sort()).toEqual([...tool.files].sort());
        await page.evaluate(() => window.tool.disable());
        await expect(page.locator('.sbca-root')).toHaveCount(0);

        const late = await start(browser, tool);
        late.state.hold = new Promise(resolve => { release = resolve; });
        await late.page.locator(tool.button).dispatchEvent('click');
        await expect.poll(() => late.state.asked.length).toBeGreaterThan(0);
        const off = late.page.evaluate(() => window.tool.disable());
        release();
        late.state.hold = null;
        await off;
        await late.page.evaluate(() => new Promise(resolve => { window.setTimeout(resolve, 300); }));
        await expect(late.page.locator('.sbca-root')).toHaveCount(0);
        expect((await late.notes()).filter(note => /^(open|error)/.test(note))).toEqual([]);
        await page.close();
        await late.page.close();
    });
}
