/* global document, window, getComputedStyle */
import { test, expect } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { acknowledgeSettingsSave, isScopedSettingsRead } from './chat-scroll-regression-helpers.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { contrastRatio } from '../public/scripts/theme-contrast.js';
import { buildAgentScripts } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/build.js';
import { THEMES } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/themes/index.js';

async function configureThemePage(page, { disabled = false, applied } = {}) {
    await page.route('**/api/characters/all', route => route.fulfill({ json: [] }));
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        const response = await route.fetch();
        const data = await response.json();
        const settings = JSON.parse(data.settings || await readFile(new URL('../default/content/settings.json', import.meta.url), 'utf8'));
        settings.firstRun = false;
        settings.extension_settings ||= {};
        const disabledExtensions = new Set(settings.extension_settings.disabledExtensions || []);
        disabledExtensions.add('third-party/Neconyan-Time-Machine');
        if (disabled) disabledExtensions.add('third-party/Neconyan-Regex-Agent-Themes');
        else disabledExtensions.delete('third-party/Neconyan-Regex-Agent-Themes');
        settings.extension_settings.disabledExtensions = [...disabledExtensions];
        if (applied) settings.extension_settings['Neconyan-Regex-Agent-Themes'] = { applied };
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', WelcomePage_PanelMode: 'full' };
        await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
    });
    await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
}

async function navigationColours(page) {
    return page.evaluate(() => [...document.querySelectorAll('#rat_drawer .rat-stage-nav button')].map(button => {
        const context = document.createElement('canvas').getContext('2d');
        const rgb = value => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = value;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data];
        };
        const ancestors = [];
        for (let parent = button; parent; parent = parent.parentElement) ancestors.unshift(parent);
        let background = [255, 255, 255];
        for (const parent of ancestors) {
            const over = rgb(getComputedStyle(parent).backgroundColor);
            background = over.slice(0, 3).map((value, i) => value * over[3] / 255 + background[i] * (1 - over[3] / 255));
        }
        return { colour: rgb(getComputedStyle(button).color).slice(0, 3), background, height: button.getBoundingClientRect().height };
    }));
}

async function navigationGeometry(page) {
    return page.evaluate(() => {
        const nav = document.querySelector('#rat_drawer .rat-stage-nav');
        const bounds = nav.getBoundingClientRect();
        const boxes = [...nav.children].map(element => {
            const box = element.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(element);
            const content = range.getBoundingClientRect();
            return {
                left: box.left, right: box.right, top: box.top, bottom: box.bottom,
                contained: content.left >= box.left - 1 && content.right <= box.right + 1,
                withinNav: box.left >= bounds.left - 1 && box.right <= bounds.right + 1,
            };
        });
        return {
            contained: boxes.every(box => box.contained && box.withinNav),
            overlaps: boxes.some((a, i) => boxes.slice(i + 1).some(b =>
                a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)),
        };
    });
}

for (const phone of [true, false]) {
    test(`theme search navigation keeps labels readable on ${phone ? 'phone' : 'desktop'}`, async ({ browser }, info) => {
        test.setTimeout(90000);
        const context = await browser.newContext({
            baseURL: info.project.use.baseURL,
            ...(phone ? IPHONE_SAFARI_CONTEXT : { viewport: { width: 1280, height: 900 } }),
            serviceWorkers: 'block', reducedMotion: 'reduce',
        });
        try {
            if (phone) await installIPhoneSafari(context, { standalone: true });
            const page = await context.newPage();
            await configureThemePage(page);
            await page.goto('/');
            await page.waitForFunction(() => window.NeconyanShell && document.querySelector('#rat_drawer') && !document.querySelector('#preloader'));
            await page.evaluate(() => window.NeconyanShell.openIncludedTool('third-party/Neconyan-Regex-Agent-Themes'));
            await page.locator('#rat_toggle_browse').click();
            if (phone) await applyIOSOnlyCss(page);
            const search = page.locator('#rat_theme_search');
            const position = page.locator('#rat_drawer .rat-stage-position');
            const next = page.locator('#rat_drawer [data-focus-key="stage-next"]');
            const previous = page.locator('#rat_drawer [data-focus-key="stage-previous"]');
            await search.fill('rain');
            await expect(position).toHaveText(/Not in this filter, \d+ shown/);
            await page.evaluate(() => {
                document.activeElement.blur();
                document.querySelector('#rat_drawer .rat-stage-position').scrollIntoView({ block: 'center', behavior: 'instant' });
            });
            await page.evaluate(() => window.toastr.clear());
            await expect(page.locator('#toast-container .toast')).toHaveCount(0);
            await expect(position).toBeInViewport({ ratio: 1 });
            const directory = new URL('../screenshots/', import.meta.url);
            await mkdir(directory, { recursive: true });
            const screenshot = new URL(`regex-search-${phone ? 'phone' : 'desktop'}.png`, directory).pathname;
            await page.screenshot({ path: screenshot });
            await info.attach('filtered theme navigation', { path: screenshot, contentType: 'image/png' });
            expect(await navigationGeometry(page)).toEqual({ contained: true, overlaps: false });
            await next.click();
            await expect(position).toHaveText(/1 of \d+/);
            expect(await navigationGeometry(page)).toEqual({ contained: true, overlaps: false });
            await search.fill('no-such-theme-12345');
            await expect(position).toHaveText('Not in this filter, 0 shown');
            await expect(next).toBeDisabled();
            await expect(previous).toBeDisabled();
            expect(await navigationGeometry(page)).toEqual({ contained: true, overlaps: false });
            await search.fill('');
            await expect(next).toBeEnabled();
            await expect(position).toHaveText(/\d+ of \d+/);
            expect(await navigationGeometry(page)).toEqual({ contained: true, overlaps: false });
            // A narrow desktop panel needs the same protection as a phone.
            await page.locator('#rat_drawer').evaluate(drawer => { drawer.style.maxWidth = '450px'; });
            await search.fill('rain');
            await expect(position).toHaveText(/1 of \d+/);
            expect(await navigationGeometry(page)).toEqual({ contained: true, overlaps: false });
            const contrast = [];
            for (const theme of ['Neconyan Calico Dark', 'Neconyan Calico']) {
                await page.locator('#themes').selectOption({ label: theme }, { force: true });
                for (const accent of [null, 'Pearl', 'Midnight Ink']) {
                    if (accent) await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${accent} accent profile"]`).evaluate(element => element.click());
                    await page.evaluate(async () => Promise.all(document.getAnimations().filter(animation => animation instanceof window.CSSTransition).map(animation => animation.finished.catch(() => {}))));
                    const colours = await navigationColours(page);
                    expect(colours).toHaveLength(2);
                    for (const measured of colours) {
                        const ratio = contrastRatio(measured.colour, measured.background);
                        expect(ratio, JSON.stringify({ theme, accent, ...measured })).toBeGreaterThanOrEqual(4.5);
                        expect(measured.height).toBeGreaterThanOrEqual(phone ? 44 : 32);
                        contrast.push({ theme, accent, ratio, ...measured });
                    }
                    expect(await navigationGeometry(page)).toEqual({ contained: true, overlaps: false });
                }
            }
            await info.attach('navigation contrast and tap sizes', { body: JSON.stringify(contrast, null, 2), contentType: 'application/json' });

            const stockLabel = 'Fixture stock choice';
            const themedLabel = 'Fixture theme $1 {{user}} <b>literal</b>';
            await page.evaluate(async ({ stockLabel, themedLabel }) => {
                const { addLocaleData, getCurrentLocale } = await import('/scripts/i18n.js');
                addLocaleData(getCurrentLocale(), {
                    'scoped.regex_display.what-will-you-do': stockLabel,
                    'scoped.regex_display.choose-your-next-action': themedLabel,
                    'scoped.regex_themes.apply': 'Fixture apply theme [${0}]',
                });
            }, { stockLabel, themedLabel });
            await search.fill('');
            const stock = page.locator('#rat_drawer [data-focus-key="preview-stock"]');
            if (await stock.isEnabled()) await stock.click();
            await page.locator('#rat_preview_archetype').selectOption('slots');
            const selected = page.locator('#rat_drawer .rat-selected-preview');
            await expect(selected.getByText(stockLabel)).toBeVisible();
            await next.click();
            await expect(selected.getByText(themedLabel)).toBeVisible();
            await expect(selected.locator('b').filter({ hasText: 'literal' })).toHaveCount(0);
            const selectedTheme = await page.locator('#rat_selected_theme_name').innerText();
            await expect(page.locator('#rat_drawer [data-focus-key="stage-apply"]')).toHaveAttribute('aria-label', `Fixture apply theme [${selectedTheme}]`);

            const roleplay = await page.evaluate(async () => {
                const ctx = window.SillyTavern.getContext();
                const [{ buildAgentScripts }, { THEMES }, snapshots, bundles] = await Promise.all([
                    import('/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/build.js'),
                    import('/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/themes/index.js'),
                    import('/scripts/extensions/in-chat-agents/regex-snapshot-store.js'),
                    fetch('/scripts/extensions/in-chat-agents/templates/regex-bundles.json').then(response => response.json()),
                ]);
                const templateId = 'tpl-cyoa-choices';
                const agentId = 'l10n-e2e-choice-menu';
                const scripts = buildAgentScripts(templateId, bundles[templateId], THEMES[0], {}, agentId).scripts;
                const refs = snapshots.buildRegexScriptRefsForAgent(agentId, scripts);
                snapshots.cacheAgentRegexScripts(agentId, scripts);
                const copy = '[CHOICES]\n1. Choose your next action\n2. What will you do? $1\n[/CHOICES]';
                const variants = [
                    { regexScriptRefs: refs },
                    { regexScripts: scripts },
                    { regexScriptRefs: refs, nativeRegexScripts: scripts.map(script => ({ agentId, script })) },
                ];
                const messages = variants.map(variant => ({
                    name: 'Fixture', is_user: false, is_system: false, mes: copy,
                    send_date: Date.now(), extra: { inChatAgents: variant },
                }));
                const unchanged = JSON.stringify(messages.map(message => [message.mes, message.extra]));
                const indices = [];
                for (const message of messages) {
                    indices.push(ctx.chat.length);
                    ctx.chat.push(message);
                    ctx.addOneMessage(message, { scroll: false });
                }
                return { indices, storedBytesMatch: JSON.stringify(messages.map(message => [message.mes, message.extra])) === unchanged };
            });
            for (const index of roleplay.indices) {
                const output = page.locator(`#chat .mes[mesid="${index}"] .mes_text`);
                await expect(output).toContainText(themedLabel);
                await expect(output.locator('[data-rat-part="slot"]')).toHaveCount(2);
                await expect(output.locator('[data-rat-part="slot"]').nth(0)).toContainText('Choose your next action');
                await expect(output.locator('[data-rat-part="slot"]').nth(1)).toContainText('What will you do? $1');
            }
            expect(roleplay.storedBytesMatch).toBe(true);
        } finally {
            await context.close();
        }
    });
}

test('disabled Regex Agent Themes renders pristine stock, recorded captions and an unrecorded default field without loading the renderer', async ({ page }) => {
    const templateId = 'tpl-cyoa-choices';
    const agentId = 'l10n-e2e-disabled-choice-menu';
    const bundles = JSON.parse(await readFile(new URL('../public/scripts/extensions/in-chat-agents/templates/regex-bundles.json', import.meta.url), 'utf8'));
    const stock = bundles[templateId];
    const { scripts: themed } = buildAgentScripts(templateId, stock, THEMES[0], {}, agentId);
    const applied = { [agentId]: { templateId, scripts: Object.fromEntries(themed.map(script =>
        [script.id, { applied: script.replaceString, findRegex: script.findRegex }])) } };
    const handEdited = themed.map(script => script.replaceString.includes('Choose your next action')
        ? { ...script, replaceString: script.replaceString.replace('color:', 'outline:0;color:') } : script);
    const memory = JSON.parse(await readFile(new URL('../public/scripts/extensions/in-chat-agents/templates/memory-shard-companion.json', import.meta.url), 'utf8'));
    const themedMemory = buildAgentScripts(memory.id, memory.regexScripts, THEMES[0]).scripts;
    await configureThemePage(page, { disabled: true, applied });
    await page.goto('/');
    await page.waitForFunction(() => window.NeconyanShell && !document.querySelector('#preloader'));
    const result = await page.evaluate(async ({ agentId, stock, themed, handEdited, themedMemory }) => {
        const { addLocaleData, getCurrentLocale } = await import('/scripts/i18n.js');
        const { buildRegexScriptRefsForAgent } = await import('/scripts/extensions/in-chat-agents/regex-snapshot-store.js');
        addLocaleData(getCurrentLocale(), {
            'scoped.regex_display.what-will-you-do': 'Fixture pristine stock',
            'scoped.regex_display.choose-your-next-action': 'Fixture recorded theme',
        });
        const ctx = window.SillyTavern.getContext();
        const body = '[CHOICES]\n1. Ask about the dog\n2. Finish\n[/CHOICES]';
        const ids = [];
        for (const [scripts, frozen] of [[stock, false], [themed, true], [themed, false], [handEdited, true]]) {
            const snapshot = frozen
                ? { regexScriptRefs: buildRegexScriptRefsForAgent(agentId, scripts), nativeRegexScripts: scripts.map(script => ({ agentId, script })) }
                : { regexScripts: scripts };
            const message = { name: 'Fixture', mes: body, send_date: Date.now(), is_user: false, is_system: false, extra: { inChatAgents: snapshot } };
            ids.push(ctx.chat.length);
            ctx.chat.push(message);
            ctx.addOneMessage(message, { scroll: false });
        }
        const memoryIndex = ctx.chat.length;
        const memory = {
            name: 'Fixture', mes: '- C\u0327evre: Keep the raw field',
            send_date: Date.now(), is_user: false, is_system: false,
            extra: { inChatAgents: { regexScripts: themedMemory } },
        };
        ctx.chat.push(memory);
        ctx.addOneMessage(memory, { scroll: false });
        return { ids, memoryIndex, heavyRequests: performance.getEntriesByType('resource').map(entry => entry.name).filter(url =>
            /Neconyan-Regex-Agent-Themes\/src\/(?:stock\.js|render\/|themes\/|display-theme-identity\.js)/.test(url)) };
    }, { agentId, stock, themed, handEdited, themedMemory });
    for (const [index, label] of ['Fixture pristine stock', 'Fixture recorded theme', 'Fixture recorded theme', 'Choose your next action'].entries()) {
        await expect(page.locator(`#chat .mes[mesid="${result.ids[index]}"] .mes_text`)).toContainText(label);
    }
    const field = page.locator(`#chat .mes[mesid="${result.memoryIndex}"] [class$="-kv-k"]`);
    await expect(field).toHaveText('C\u0327evre');
    expect(result.heavyRequests).toEqual([]);
});
