/* global window, document, getComputedStyle, requestAnimationFrame, localStorage */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, trackNavigationErrors } from './chat-scroll-regression-helpers.js';
import { searchAgentList, searchAgentTemplates } from './in-chat-agents-e2e-helpers.js';
import { composeCatalogueRevision } from '../public/scripts/extensions/in-chat-agents/library-startup.js';

test.use({ serviceWorkers: 'block' });
test.setTimeout(180000);

// Earlier tests can leave the account on another Agents section or list tab, so every test opens on Manage agents.
const openOnManage = settings => {
    delete settings.accountStorage?.['ica--workspace-view'];
    delete settings.accountStorage?.['ica--agent-list-tab'];
};

test.beforeEach(async ({ page }) => {
    page.setDefaultTimeout(15000);
    await isolateSettingsSaves(page, openOnManage);
    await page.route('**/api/server-admin/**', route => route.fulfill({ status: 403, json: { error: 'Administration is disabled during agent UI checks.' } }));
    await page.route(/\/api\/.*\/generate-quiet(?:\?|$)/, route => route.fulfill({ status: 503, json: { error: 'Generation is disabled during agent UI checks.' } }));
});

async function openAgents(page, withChat = false, navigate = action => action(), beforeOpen = () => {}) {
    await navigate(() => page.goto('/', { waitUntil: 'domcontentloaded' }));
    await expect(page.locator('[data-neconyan-cat]')).toBeVisible({ timeout: 45000 });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
    await expect(page.locator('#ica--run-status')).not.toHaveText('Loading your agents...', { timeout: 45000 });
    if (withChat) {
        const assistant = page.locator('[data-assistant-personality="miso"]');
        await assistant.locator('input[value="miso-male"]').check();
        await assistant.locator('[data-assistant-open]').click();
        await page.waitForFunction(() => document.querySelector('[data-assistant-picker]')?.dataset.assistantBusy !== 'true');
    }
    const qigPopup = page.locator('dialog.popup:visible', { hasText: 'Quick Image Gen' });
    if (await qigPopup.isVisible()) await qigPopup.locator('.popup-button-cancel').click();
    const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skipTour.isVisible()) await skipTour.click();
    await beforeOpen();
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
    await expect(page.locator('#ica--settings')).toBeVisible({ timeout: 45000 });
}

async function headers(page) {
    return page.evaluate(() => window.SillyTavern.getContext().getRequestHeaders());
}

async function readSavedAgents(api, requestHeaders) {
    const response = await api.post('/api/settings/get', { headers: requestHeaders, data: { sections: ['agents'] } });
    expect(response.ok()).toBe(true);
    return (await response.json()).inChatAgents;
}

async function capture(page, info, name) {
    await page.evaluate(() => window.toastr?.remove());
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
}

async function checkClose(page, root = '#left-nav-panel') {
    const container = page.locator(`${root} .sb-shell-header`);
    await expect(container).toBeVisible();
    // Measure both together so drawer motion cannot advance between the bounds.
    const { parent, close } = await container.evaluate(element => ({
        parent: element.getBoundingClientRect().toJSON(),
        close: element.querySelector('.sb-shell-close').getBoundingClientRect().toJSON(),
    }));
    expect(close.y).toBeGreaterThanOrEqual(parent.y);
    expect(close.y + close.height).toBeLessThanOrEqual(parent.y + parent.height + 1);
    expect(close.x + close.width).toBeLessThanOrEqual(parent.x + parent.width + 1);
}

async function checkSelectText(select) {
    const size = await select.evaluate(element => {
        const style = window.getComputedStyle(element);
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const text = element.selectedOptions[0]?.textContent || '';
        return {
            text: context.measureText(text).width,
            available: element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (style.appearance === 'none' ? 0 : 20),
        };
    });
    expect(size.text).toBeLessThanOrEqual(size.available);
}

async function chooseEditorSection(page, section) {
    // Phones show the labelled editor tab row too, so the section buttons are the
    // one control at every width and the section dropdown stays desktop-hidden.
    await page.locator(`[data-editor-tab="${section}"]`).click();
}

async function openFullEditor(page) {
    const card = page.locator('#ica--agentList .ica--agent-card').first();
    await card.locator('.ica--card-primary-actions .ica--btn-edit').click();
    await expect(page.locator('#ica--editor')).toBeVisible();
}

async function openCardQuickSettings(page) {
    const allTab = page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]');
    if (await allTab.getAttribute('aria-selected') !== 'true') await allTab.click();
    const card = page.locator('#ica--agentList .ica--agent-card').first();
    await card.locator('.ica--card-primary-actions .ica--btn-settings').click();
    const quick = page.getByRole('dialog', { name: 'Quick settings', exact: true });
    await expect(quick).toBeVisible();
    return quick;
}

const WIDTHS = [1280, 1024, 997, 768, 390, 393, 320];

for (const width of [1280, 393]) {
    test.describe(`Reply rewrite settings at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });
        test('switching agents keeps the scrolled card in place', async ({ page }, info) => {
            await openAgents(page);
            const template = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/knowledge-guard.json', import.meta.url)));
            const agents = Array.from({ length: 12 }, (_, index) => ({
                ...template, id: `scroll-check-${width}-${index}`, sourceTemplateId: '',
                name: `Scroll check ${String(index).padStart(2, '0')}`, enabled: false,
            }));
            const requestHeaders = await headers(page);
            try {
                for (const agent of agents) expect((await page.request.post('/api/in-chat-agents/save', { headers: requestHeaders, data: agent })).ok()).toBe(true);
                await openAgents(page);
                const skipTour = page.getByRole('region', { name: 'Neconyan interactive tutorial' }).getByRole('button', { name: 'Skip', exact: true });
                if (await skipTour.isVisible()) await skipTour.click();
                await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
                await page.locator('#ica--agentTabs [data-tab="all"]').click();
                await searchAgentList(page, 'Scroll check', { count: 12 });
                const card = page.locator(`[data-agent-id="${agents[8].id}"]`);
                const toggle = card.locator('.ica--card-toggle');
                await toggle.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
                await page.waitForTimeout(300);
                const before = await toggle.boundingBox();
                await capture(page, info, 'agent-toggle-before');
                for (const enabled of [true, false]) {
                    await toggle.click();
                    await expect(toggle).toHaveAttribute('aria-pressed', String(enabled));
                    await page.waitForTimeout(300);
                    const after = await toggle.boundingBox();
                    await capture(page, info, `agent-toggle-${enabled ? 'on' : 'off'}`);
                    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
                }
            } finally {
                for (const agent of agents) await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: agent.id } });
            }
        });

        test('agent names show installed versions and the template update changes that version', async ({ page }, info) => {
            await openAgents(page);
            const skipTour = page.getByRole('region', { name: 'Neconyan interactive tutorial' }).getByRole('button', { name: 'Skip', exact: true });
            if (await skipTour.isVisible()) await skipTour.click();
            const template = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/knowledge-guard.json', import.meta.url)));
            const agents = [
                { ...template, version: 1, phaseLocked: true, sourceTemplateId: template.id, name: 'Version check: Knowledge Guard' },
                { ...template, sourceTemplateId: template.id, name: 'Version check: current Knowledge Guard' },
                { ...template, sourceTemplateId: '', version: 7, name: 'Version check: a custom agent with a long name for private knowledge' },
                { ...template, sourceTemplateId: '', version: undefined, name: 'Version check: unversioned custom agent' },
            ].map((agent, index) => ({ ...agent, id: `version-check-${width}-${Date.now()}-${index}` }));
            const requestHeaders = await headers(page);
            try {
                for (const agent of agents) expect((await page.request.post('/api/in-chat-agents/save', { headers: requestHeaders, data: agent })).ok()).toBe(true);
                const { revision } = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/revision.json', import.meta.url)));
                await isolateSettingsSaves(page, settings => {
                    openOnManage(settings);
                    (settings.accountStorage ??= {})['ica--catalogue-revision'] = composeCatalogueRevision(revision);
                });
                let catalogueRequests = 0;
                await page.route(/\/in-chat-agents\/templates\/index\.json(?:\?|$)/, route => {
                    catalogueRequests++;
                    return route.continue();
                });
                await openAgents(page, false, undefined, () => {
                    expect(catalogueRequests).toBe(0);
                });
                await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]').click();
                await searchAgentList(page, 'Version check:', { count: 4 });
                for (const agent of agents) {
                    const card = page.locator(`[data-agent-id="${agent.id}"]`);
                    const badge = card.locator('.ica--card-name .ica--card-pill--version');
                    if (agent === agents[0]) {
                        await expect(badge).toHaveText(`v${agent.version ?? 1}`);
                        await badge.scrollIntoViewIfNeeded();
                        const geometry = await badge.evaluate(element => ({
                            badge: element.getBoundingClientRect().toJSON(), parent: element.closest('.ica--card-name').getBoundingClientRect().toJSON(),
                            visibility: window.getComputedStyle(element).visibility,
                        }));
                        expect(geometry.visibility).toBe('visible');
                        expect(geometry.badge.x).toBeGreaterThanOrEqual(geometry.parent.x);
                        expect(geometry.badge.right).toBeLessThanOrEqual(geometry.parent.right + 1);
                        expect(geometry.badge.bottom).toBeLessThanOrEqual(geometry.parent.bottom + 1);
                        await expect(card.locator('.ica--card-pill--version-update')).toHaveCount(1);
                    } else {
                        await expect(badge).toHaveCount(0);
                        await expect(card.locator('.ica--card-pill--version-update')).toHaveCount(0);
                    }
                }
                const outdated = page.locator(`[data-agent-id="${agents[0].id}"]`);
                expect(catalogueRequests).toBe(1);
                await outdated.scrollIntoViewIfNeeded();
                await capture(page, info, 'agent-name-versions');
                await outdated.locator('.ica--card-pill--version-update').click();
                await page.locator('dialog.popup:visible .popup-button-ok').click();
                await expect(page.locator('.toast-success')).toContainText(`Updated "${template.name}" to v${template.version}.`);
                await page.locator('#ica--search').fill('Knowledge Guard');
                await expect(outdated.locator('.ica--card-name .ica--card-pill--version')).toHaveCount(0);
                await expect(outdated.locator('.ica--card-pill--version-update')).toHaveCount(0);
                await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="library"]').click();
                await page.locator('.ica--template-search').fill('Knowledge Guard');
                const templateCard = page.locator(`[data-id="${template.id}"]`);
                await expect(templateCard.locator('.ica--template-card-name .ica--card-pill--version')).toHaveText(`v${template.version}`);
                await expect(templateCard.locator('.ica--card-pill--version')).toHaveCount(1);
                await capture(page, info, 'template-name-version');
            } finally {
                for (const agent of agents) await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: agent.id } });
            }
        });

        for (const mode of ['English', 'shipped Turkish', 'scoped Turkish']) {
            test(`the update banner sits at the top and updates every outdated agent, including edited ones (${mode})`, async ({ page }, info) => {
                await openAgents(page);
                const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
                if (await skipTour.isVisible()) await skipTour.click();
                const template = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/knowledge-guard.json', import.meta.url)));
                const agents = ['first', 'second'].map((label, index) => ({
                    ...template, version: 1, phaseLocked: true, sourceTemplateId: template.id,
                    name: `Update banner: ${label} <mark> $&`, id: `update-banner-${width}-${Date.now()}-${index}`,
                }));
                const requestHeaders = await headers(page);
                try {
                    for (const agent of agents) expect((await page.request.post('/api/in-chat-agents/save', { headers: requestHeaders, data: agent })).ok()).toBe(true);
                    const turkish = mode !== 'English';
                    if (turkish) {
                        await page.addInitScript(() => window.localStorage.setItem('language', 'tr-tr'));
                        await page.route('**/locales/neconyan/tr-tr.json', async route => {
                            const response = await route.fetch();
                            const dictionary = await response.json();
                            // Keep testing the shipped ordinary translations after the scoped packet lands.
                            for (const category of ['zero', 'one', 'two', 'few', 'many', 'other']) {
                                delete dictionary[`scoped.count.ica_update_all_title_${category}`];
                            }
                            delete dictionary['scoped.ica.agents_updated'];
                            dictionary['scoped.count.ica_update_all_confirm_other'] = 'Fixture <strong> $& [${0}]';
                            if (mode === 'scoped Turkish') {
                                dictionary['scoped.count.ica_update_all_title_other'] = 'Scoped title [${0}]';
                                dictionary['scoped.ica.agents_updated'] = 'Scoped success [${0}]';
                            }
                            await route.fulfill({ response, json: dictionary });
                        });
                    }
                    await openAgents(page);
                    await expect(page.locator('html')).toHaveAttribute('lang', turkish ? 'tr-tr' : /^en/);
                    if (await skipTour.isVisible()) await skipTour.click();
                    // Updates are for all installed agents, even when the current search matches none.
                    await searchAgentList(page, 'no matching agent for this search');
                    await expect(page.locator('#ica--agentList .ica--empty-state')).toBeVisible();
                    const banner = page.locator('#ica--updateBanner');
                    await expect(banner).toBeVisible();
                    const heading = banner.locator('.ica--update-banner-title');
                    await expect(heading).toHaveText(turkish ? /^Ajan güncellemeleri hazır \(\d+\)$/u : /^Agent updates ready \(\d+\)$/);
                    const count = Number((await heading.textContent()).match(/\((\d+)\)$/)[1]);
                    expect(count).toBeGreaterThanOrEqual(agents.length);
                    const update = banner.locator('#ica--updateAllAgents');
                    await expect(update).toHaveAccessibleName(turkish ? 'Tümünü güncelle' : 'Update all');
                    await expect(update).toHaveAttribute('title', mode === 'scoped Turkish' ? `Scoped title [${count}]`
                        : turkish ? `Daha yeni sürümü olan ${count} ajanı güncelle` : `Update ${count} agents that have a newer version`);
                    const geometry = await banner.evaluate(element => ({
                        banner: element.getBoundingClientRect().toJSON(),
                        nav: document.querySelector('#ica--workspaceNav').getBoundingClientRect().toJSON(),
                        main: document.querySelector('#ica--settings .ica--workspace-main').getBoundingClientRect().toJSON(),
                        page: document.querySelector('#ica--settings .ica--inner').getBoundingClientRect().toJSON(),
                    }));
                    expect(geometry.banner.bottom).toBeLessThanOrEqual(Math.min(geometry.nav.top, geometry.main.top) + 1);
                    expect(geometry.banner.x).toBeGreaterThanOrEqual(geometry.page.x - 1);
                    expect(geometry.banner.right).toBeLessThanOrEqual(geometry.page.right + 1);
                    await capture(page, info, 'agent-update-banner');
                    await update.click();
                    const popup = page.locator('dialog.popup:visible');
                    await expect(popup).toContainText(turkish ? `Fixture <strong> $& [${count}]` : `Update ${count} agents to their latest templates?`);
                    await expect(popup.locator('.ica--update-all-warning')).toContainText(turkish ? 'kendi düzenlemeleriniz' : 'your own edits');
                    await expect(popup.locator('.ica--update-all-list > li')).toHaveCount(count);
                    await expect(popup.locator('.ica--update-all-list mark')).toHaveCount(0);
                    for (const agent of agents) await expect(popup.locator('.ica--update-all-list')).toContainText(`${agent.name}: v1`);
                    await expect(popup.locator('.ica--update-all-edited')).not.toHaveCount(0);
                    await capture(page, info, 'agent-update-confirmation');
                    await popup.locator('.popup-button-ok').click();
                    await expect(page.locator('.toast-success')).toContainText(mode === 'scoped Turkish' ? `Scoped success [${count}]`
                        : turkish ? `${count} ajan en son şablonlarına güncellendi.` : `Agents updated to their latest templates: ${count}.`);
                    await expect(banner).toBeHidden();
                    const saved = await (await page.request.post('/api/in-chat-agents/list', { headers: requestHeaders, data: {} })).json();
                    for (const agent of agents) {
                        const updated = saved.find(item => item.id === agent.id);
                        expect(updated?.version).toBe(template.version);
                        expect(updated?.phaseLocked).toBe(false);
                    }
                } finally {
                    for (const agent of agents) await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: agent.id } });
                }
            });
        }

        test('dismissing agent updates survives reloads and only new updates restore the banner', async ({ page }, info) => {
            await openAgents(page);
            const template = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/knowledge-guard.json', import.meta.url)));
            const agents = ['first', 'second'].map((label, index) => ({
                ...template, version: 1, phaseLocked: true, sourceTemplateId: template.id,
                name: `Dismiss check: ${label}`, id: `dismiss-updates-${width}-${Date.now()}-${index}`,
            }));
            const requestHeaders = await headers(page);
            const banner = page.locator('#ica--updateBanner');
            const dismiss = async () => {
                const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/save')
                    && Boolean(response.request().postDataJSON()?.accountStorage?.['ica--dismissed-template-updates']));
                await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
                await expect(banner).toBeHidden();
                await expect(page.locator('dialog.popup:visible')).toHaveCount(0);
                await saved;
            };
            try {
                expect((await page.request.post('/api/in-chat-agents/save', { headers: requestHeaders, data: agents[0] })).ok()).toBe(true);
                await openAgents(page);
                await expect(banner).toBeVisible();
                await capture(page, info, 'agent-update-dismiss');
                await dismiss();
                await openAgents(page);
                await expect(banner).toBeHidden();
                await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]').click();
                await page.locator('#ica--search').fill(agents[0].name);
                await expect(page.locator(`[data-agent-id="${agents[0].id}"] .ica--card-pill--version-update`)).toBeVisible();
                const saved = await (await page.request.post('/api/in-chat-agents/list', { headers: requestHeaders, data: {} })).json();
                expect(saved.find(agent => agent.id === agents[0].id)).toMatchObject({ version: 1, phaseLocked: true, name: agents[0].name });

                expect((await page.request.post('/api/in-chat-agents/save', { headers: requestHeaders, data: agents[1] })).ok()).toBe(true);
                await openAgents(page);
                await expect(banner).toBeVisible();
                await dismiss();
                await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: agents[1].id } });
                await openAgents(page);
                await expect(banner).toBeHidden();

                await page.route('**/in-chat-agents/templates/index.json?*', async route => {
                    const response = await route.fetch();
                    const templates = await response.json();
                    await route.fulfill({ response, json: templates.map(item => item.id === template.id ? { ...item, version: item.version + 1 } : item) });
                });
                await openAgents(page);
                await expect(banner).toBeVisible();
            } finally {
                for (const agent of agents) await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: agent.id } });
            }
        });

        test('length and recent context survive quick settings, editor changes and reloads', async ({ page }, info) => {
            await openAgents(page);
            const skipTour = page.getByRole('region', { name: 'Neconyan interactive tutorial' }).getByRole('button', { name: 'Skip', exact: true });
            if (await skipTour.isVisible()) {
                await skipTour.click();
                await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
            }
            const template = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/length-trimmer.json', import.meta.url)));
            const agent = { ...template, id: `rewrite-settings-${width}-${Date.now()}`, sourceTemplateId: template.id,
                name: 'Reply rewrite settings check', settings: { ...template.settings, auditMarker: 'preserve' } };
            const requestHeaders = await headers(page);
            expect((await page.request.post('/api/in-chat-agents/save', { headers: requestHeaders, data: agent })).ok()).toBe(true);
            try {
                await openAgents(page);
                await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]').click();
                await searchAgentList(page, agent.name, { count: 1 });
                await openCardQuickSettings(page);
                const quick = page.locator('.ica--quick-settings');
                const length = quick.getByLabel('Target length', { exact: true });
                const context = quick.getByLabel('Recent messages to read', { exact: true });
                await expect(length).toHaveValue('About 300 to 450 words');
                await expect(context).toHaveValue('0');
                await length.fill('Two short paragraphs');
                await context.fill('6');
                for (const control of [length, context]) {
                    await control.scrollIntoViewIfNeeded();
                    const box = await control.boundingBox();
                    expect(box.x).toBeGreaterThanOrEqual(0);
                    expect(box.x + box.width).toBeLessThanOrEqual(width);
                    expect(await control.evaluate(element => window.getComputedStyle(element).visibility)).toBe('visible');
                }
                await capture(page, info, 'rewrite-quick-settings');
                await page.locator('dialog.popup:visible .popup-button-ok').click();
                await expect(quick).toBeHidden();
                await openAgents(page);
                await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]').click();
                await searchAgentList(page, agent.name, { count: 1 });
                const reopenedQuick = await openCardQuickSettings(page);
                await expect(reopenedQuick.locator('.ica--quick-summary')).toContainText('Order');
                await reopenedQuick.locator('.ica--quick-open-editor').click();
                const editor = page.locator('#ica--editor');
                await chooseEditorSection(page, 'basics');
                await expect(editor.locator('#ica--editor-length-target')).toHaveValue('Two short paragraphs');
                await editor.locator('#ica--editor-length-target').fill('');
                await chooseEditorSection(page, 'reply');
                const editorContext = editor.locator('#ica--editor-pp-promptContextMessages');
                await expect(editorContext).toHaveValue('6');
                await editorContext.fill('0');
                await editorContext.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
                const editorGeometry = await editorContext.evaluate(element => {
                    const box = element.getBoundingClientRect();
                    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom,
                        unobscured: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === element };
                });
                expect(editorGeometry.left).toBeGreaterThanOrEqual(0);
                expect(editorGeometry.right).toBeLessThanOrEqual(width);
                expect(editorGeometry.top).toBeGreaterThanOrEqual(0);
                expect(editorGeometry.bottom).toBeLessThanOrEqual(page.viewportSize().height);
                expect(editorGeometry.unobscured).toBe(true);
                await capture(page, info, 'rewrite-editor');
                await page.locator('dialog.popup:visible .popup-button-ok').click();
                await expect(editor).toBeHidden();
                await openAgents(page);
                await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]').click();
                await searchAgentList(page, agent.name, { count: 1 });
                await openCardQuickSettings(page);
                await expect(length).toHaveValue('About 300 to 450 words');
                await expect(context).toHaveValue('0');
                const saved = (await readSavedAgents(page.request, requestHeaders)).find(item => item.id === agent.id);
                expect(saved.settings.auditMarker).toBe('preserve');
                expect(saved.enabled).toBe(false);
            } finally {
                await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: agent.id } });
            }
        });

        test('the Translator language survives quick settings, editor changes and reloads', async ({ page }, info) => {
            await openAgents(page);
            const skipTour = page.getByRole('region', { name: 'Neconyan interactive tutorial' }).getByRole('button', { name: 'Skip', exact: true });
            if (await skipTour.isVisible()) {
                await skipTour.click();
                await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
            }
            const template = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/translator.json', import.meta.url)));
            const agent = { ...template, id: `translator-settings-${width}-${Date.now()}`, sourceTemplateId: template.id,
                name: 'Translator settings check', settings: { ...template.settings, auditMarker: 'preserve' } };
            const requestHeaders = await headers(page);
            expect((await page.request.post('/api/in-chat-agents/save', { headers: requestHeaders, data: agent })).ok()).toBe(true);
            try {
                await openAgents(page);
                await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]').click();
                await searchAgentList(page, agent.name, { count: 1 });
                const quick = await openCardQuickSettings(page);
                const language = quick.getByLabel('Translate into', { exact: true });
                await expect(language).toHaveValue('English');
                await expect(quick.getByLabel('Target length', { exact: true })).toHaveCount(0);
                await language.fill('Brazilian Portuguese');
                await language.scrollIntoViewIfNeeded();
                const box = await language.boundingBox();
                expect(box.x).toBeGreaterThanOrEqual(0);
                expect(box.x + box.width).toBeLessThanOrEqual(width);
                await capture(page, info, 'translator-quick-settings');
                await page.locator('dialog.popup:visible .popup-button-ok').click();
                await expect(quick).toBeHidden();
                await openAgents(page);
                await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]').click();
                await searchAgentList(page, agent.name, { count: 1 });
                const reopenedQuick = await openCardQuickSettings(page);
                await reopenedQuick.locator('.ica--quick-open-editor').click();
                const editor = page.locator('#ica--editor');
                await chooseEditorSection(page, 'basics');
                const editorLanguage = editor.locator('#ica--editor-target-language');
                await expect(editorLanguage).toBeVisible();
                await expect(editorLanguage).toHaveValue('Brazilian Portuguese');
                await expect(editor.locator('#ica--length-target-row')).toBeHidden();
                await editorLanguage.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
                const editorBox = await editorLanguage.boundingBox();
                expect(editorBox.x).toBeGreaterThanOrEqual(0);
                expect(editorBox.x + editorBox.width).toBeLessThanOrEqual(width);
                await capture(page, info, 'translator-editor');
                await editorLanguage.fill('');
                await page.locator('dialog.popup:visible .popup-button-ok').click();
                await expect(editor).toBeHidden();
                await openAgents(page);
                await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]').click();
                await searchAgentList(page, agent.name, { count: 1 });
                await openCardQuickSettings(page);
                await expect(page.locator('.ica--quick-settings').getByLabel('Translate into', { exact: true })).toHaveValue('English');
                const saved = (await readSavedAgents(page.request, requestHeaders)).find(item => item.id === agent.id);
                expect(saved.settings).toEqual({ targetLanguage: 'English', auditMarker: 'preserve' });
                expect(saved.enabled).toBe(false);
            } finally {
                await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: agent.id } });
            }
        });
    });
}

for (const width of [1280, 393]) {
    test.describe(`Agent prefills at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });
        test('settings drawer arrows load and point up only while open', async ({ page }) => {
            await openAgents(page);
            await page.locator('.ica--workspace-tab[data-workspace-view="connections"]').click();
            const summaries = page.locator('.ica--settings-fold > summary');
            await expect(summaries).toHaveCount(5);
            for (const summary of await summaries.all()) {
                const arrow = summary.locator('.fa-chevron-down');
                await expect(arrow).toBeVisible();
                // A missing mask still occupies space, so check the resolved artwork too.
                const mask = await arrow.evaluate(icon => getComputedStyle(icon, '::before').maskImage);
                const artwork = mask.match(/^url\("([^"]+)#chevron-down"\)$/);
                expect(artwork).toBeTruthy();
                await expect(await page.request.get(artwork[1])).toBeOK();
                await expect(arrow).toHaveCSS('transform', 'none');
                await summary.click();
                await expect(arrow).toHaveCSS('transform', 'matrix(-1, 0, 0, -1, 0, 0)');
                await summary.click();
                await expect(arrow).toHaveCSS('transform', 'none');
            }
        });

        test('One prompt can be selected independently for after-reply and Companion agents', async ({ page }) => {
            await openAgents(page);
            await page.locator('.ica--workspace-tab[data-workspace-view="connections"]').click();
            await page.locator('#ica--execution-group > summary').click();
            const post = page.locator('#ica--appendAgentsExecutionMode');
            const companions = page.locator('#ica--companionExecutionMode');
            const settings = () => page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/agent-store.js')).getGlobalSettings());
            await companions.selectOption('sequential');
            await post.selectOption('single');
            expect(await settings()).toMatchObject({ appendAgentsExecutionMode: 'single', companionExecutionMode: 'sequential' });
            await companions.selectOption('single');
            await post.selectOption('parallel');
            expect(await settings()).toMatchObject({ appendAgentsExecutionMode: 'parallel', companionExecutionMode: 'single' });
        });

        test('labels, examples and partial prefills stay usable and save independently', async ({ page }, info) => {
            await openAgents(page);
            const skip = page.getByRole('region', { name: 'Neconyan interactive tutorial' }).getByRole('button', { name: 'Skip', exact: true });
            if (await skip.isVisible()) {
                await skip.click();
                await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
            }
            await page.locator('.ica--workspace-tab[data-workspace-view="connections"]').click();
            await expect(page.locator('#ica--prefill-group')).not.toHaveAttribute('open', '');
            await page.locator('#ica--prefill-group > summary').click();
            const ordinary = page.getByLabel('Extra messages', { exact: true });
            const partial = page.getByLabel('Kimi K3 / K3.1 partial prefill', { exact: true });
            await ordinary.scrollIntoViewIfNeeded();
            await expect(ordinary).toHaveAttribute('placeholder', '[system]\nExtra instruction\n\n[assistant]\nStart of agent response');
            await ordinary.fill('[system]\nKeep it short.');
            await partial.fill('<think>Check the task.');
            const saved = await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/agent-store.js')).getGlobalSettings());
            expect(saved.helperPrefillMessages).toBe('[system]\nKeep it short.');
            expect(saved.kimiPartialPrefill).toBe('<think>Check the task.');
            for (const field of [ordinary, partial]) {
                const bounds = await field.boundingBox();
                expect(bounds.width).toBeGreaterThan(240);
                expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
                const padding = await field.evaluate(element => parseFloat(window.getComputedStyle(element).paddingRight));
                expect(padding).toBeGreaterThanOrEqual(58);
            }
            await partial.fill('');
            await expect(ordinary).toHaveValue('[system]\nKeep it short.');
            await capture(page, info, 'agent-prefills');
        });
    });
    test.describe(`Companion note clean-up at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });
        test('automatic clean-up is opt-in, configurable and saved without changing agents or notes', async ({ page }, info) => {
            await openAgents(page);
            const skipTour = page.getByRole('region', { name: 'Neconyan interactive tutorial' }).getByRole('button', { name: 'Skip', exact: true });
            if (await skipTour.isVisible()) {
                await skipTour.click();
                await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
                await expect(page.locator('#ica--settings')).toBeVisible();
            }
            await page.locator('.ica--workspace-tab[data-workspace-view="connections"]').click();
            await expect(page.locator('#ica--cleanup-group')).not.toHaveAttribute('open', '');
            await page.locator('#ica--cleanup-group > summary').click();
            const enabled = page.locator('#ica--companionAutoCleanupEnabled');
            const count = page.locator('#ica--companionAutoCleanupOlderNotes');
            await expect(enabled).not.toBeChecked();
            await expect(count).toBeDisabled();
            await expect(count).toHaveValue('4');
            const before = await page.evaluate(async () => {
                const context = window.SillyTavern.getContext();
                const { getAgents } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                return JSON.stringify({ chat: context.chat, agents: getAgents() });
            });
            await enabled.check();
            await expect(count).toBeEnabled();
            const savedSetting = page.waitForResponse(response => response.url().endsWith('/api/settings/save') && response.ok()
                && response.request().postDataJSON()?.extension_settings?.inChatAgents?.globalSettings?.companionAutoCleanupOlderNotes === 0);
            // The field counts the newest note, so 1 saves no older ones.
            await count.fill('1');
            await count.blur();
            await expect(count).toHaveValue('1');
            await expect(page.locator('#ica--cleanup-help')).toContainText('cannot');
            await page.locator('#ica--cleanup-group-title').scrollIntoViewIfNeeded();
            await count.scrollIntoViewIfNeeded();
            await count.click();
            const geometry = await count.evaluate(element => {
                const box = element.getBoundingClientRect(), style = window.getComputedStyle(element);
                return { left: box.left, right: box.right, width: box.width, visibility: style.visibility, viewport: window.innerWidth };
            });
            expect(geometry.left).toBeGreaterThanOrEqual(0);
            expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
            expect(geometry.width).toBeGreaterThan(40);
            expect(geometry.visibility).toBe('visible');
            await capture(page, info, 'companion-note-cleanup');
            await savedSetting;
            await openAgents(page);
            await page.locator('.ica--workspace-tab[data-workspace-view="connections"]').click();
            await page.locator('#ica--cleanup-group > summary').click();
            await expect(enabled).toBeChecked();
            await expect(count).toHaveValue('1');
            await enabled.uncheck();
            await expect(count).toBeDisabled();
            expect(await page.evaluate(async () => {
                const context = window.SillyTavern.getContext();
                const { getAgents } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                return JSON.stringify({ chat: context.chat, agents: getAgents() });
            })).toBe(before);
        });
    });
}

test.describe('Agents navigation with an open chat', () => {
    // Every width opens and saves the same Miso chat, so run them one after another.
    test.describe.configure({ mode: 'default' });
    for (const width of WIDTHS) {
        test.describe(`Agents at ${width}px`, () => {
            test.use({ viewport: { width, height: width === 393 ? 852 : width === 1280 ? 900 : 1000 }, isMobile: width < 769, hasTouch: width < 769 });
            test('navigation, filters, library and recoverable editor save', async ({ page }, info) => {
                const createdIds = new Set();
                const modelRequests = [];
                const pageErrors = [];
                page.on('pageerror', error => pageErrors.push(error.message));
                await page.route(/\/api\/.*\/generate(?:\?|$)/, route => {
                    modelRequests.push(route.request().url());
                    return route.fulfill({ status: 503, json: { error: 'Generation disabled for UI test' } });
                });
                await openAgents(page, true);
                const requestHeaders = await headers(page);
                try {
                    await checkClose(page);
                    if (width < 769) {
                        await expect(page.locator('#ica--workspaceNav [role="tablist"]')).toBeVisible();
                        await expect(page.locator('#ica--workspaceSelect')).toBeHidden();
                        await page.locator('.ica--workspace-tab[data-workspace-view="connections"]').click();
                        await expect(page.locator('[data-ica-view="connections"]')).toBeVisible();
                        await expect(page.locator('#ica--settings .ica--overview')).toBeHidden();
                        await page.locator('.ica--workspace-tab[data-workspace-view="manage"]').click();
                        await expect(page.locator('#ica--settings .ica--overview')).toBeVisible();
                        await expect(page.locator('#ica--agentTabs')).toBeVisible();
                        await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="quick"]').click();
                        await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]').click();
                    } else {
                        const tabs = page.locator('.ica--workspace-tab');
                        const firstTab = await tabs.nth(0).boundingBox();
                        const secondTab = await tabs.nth(1).boundingBox();
                        expect(Math.abs(secondTab.y - firstTab.y)).toBeLessThanOrEqual(8);
                        expect(secondTab.x).toBeGreaterThan(firstTab.x + firstTab.width - 1);
                        await tabs.nth(0).focus();
                        await page.keyboard.press('ArrowRight');
                        await expect(page.locator('[data-ica-view="library"]')).toBeVisible();
                        await expect(page.locator('#ica--settings .ica--overview')).toBeHidden();
                        await page.keyboard.press('ArrowRight');
                        await expect(page.locator('[data-ica-view="connections"]')).toBeVisible();
                        await expect(page.locator('#ica--settings .ica--overview')).toBeHidden();
                        await page.keyboard.press('Home');
                        await expect(page.locator('[data-ica-view="manage"]')).toBeVisible();
                        await expect(page.locator('#ica--settings .ica--overview')).toBeVisible();
                        await expect(page.locator('#ica--agentTabs')).toBeVisible();
                        if (width <= 1100) {
                            const filters = page.locator('#ica--agentTabs .ica--agent-tab');
                            const first = await filters.first().boundingBox();
                            const second = await filters.nth(1).boundingBox();
                            expect(Math.abs(second.y - first.y)).toBeLessThanOrEqual(8);
                        } else {
                            const filters = page.locator('#ica--agentTabs .ica--agent-tab');
                            const first = await filters.first().boundingBox();
                            const last = await filters.last().boundingBox();
                            expect(last.y).toBeGreaterThan(first.y + first.height);
                        }
                    }
                    const geometry = await page.evaluate(() => ({
                        documentWidth: document.documentElement.scrollWidth,
                        viewportWidth: window.innerWidth,
                        panelWidth: document.querySelector('#ica--settings')?.getBoundingClientRect().width ?? 0,
                    }));
                    expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewportWidth + 1);
                    expect(geometry.panelWidth).toBeGreaterThan(0);
                    await page.locator('#ica--search').fill('no-match-for-this-agent-audit');
                    await expect(page.locator('.ica--clear-agent-filters')).toBeVisible();
                    await page.locator('.ica--clear-agent-filters').click();
                    await expect(page.locator('#ica--search')).toHaveValue('');
                    const settingsGeometry = await page.locator('#ica--settings').evaluate(root => ({ width: root.clientWidth, scrollWidth: root.scrollWidth }));
                    expect(settingsGeometry.scrollWidth).toBeLessThanOrEqual(settingsGeometry.width + 1);
                    await page.locator('#ica--moreTools > summary').click();
                    const toolButtons = page.locator('.ica--more-tools-menu .menu_button:visible');
                    for (let index = 0; index < await toolButtons.count(); index++) {
                        await toolButtons.nth(index).scrollIntoViewIfNeeded();
                        expect(await toolButtons.nth(index).evaluate(element => {
                            const box = element.getBoundingClientRect();
                            const panel = document.querySelector('#ica--settings').getBoundingClientRect();
                            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
                            return box.left >= panel.left - 1 && box.right <= panel.right + 1 && (element === hit || element.contains(hit));
                        })).toBe(true);
                    }
                    await page.locator('#ica--moreTools > summary').click();
                    await capture(page, info, 'manage');

                    await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="library"]').click();
                    const library = page.locator('.ica--template-browser');
                    await expect(library).toBeVisible();
                    await library.locator('.ica--template-search').fill('no-template-with-this-name');
                    await expect(library.locator('.ica--template-empty button')).toBeVisible();
                    await library.locator('.ica--template-empty button').click();
                    await library.locator('.ica--template-pill[data-category="content"]').click();
                    await expect(library.locator('.ica--library-kits')).toBeHidden();
                    await searchAgentTemplates(page, 'Grounded Prose', { count: 2 });
                    const groundedProseCard = library.locator('.ica--template-card[data-id="tpl-grounded-prose"]');
                    await expect(groundedProseCard).toHaveCount(1);
                    await expect(groundedProseCard.locator('.ica--template-card-name')).toHaveText(/^Grounded Prose v\d+$/);
                    await capture(page, info, 'library');
                    const templateId = 'tpl-grounded-prose';
                    let addedPayload;
                    await page.route('**/api/in-chat-agents/save', async route => {
                        const payload = route.request().postDataJSON();
                        if (payload?.sourceTemplateId !== templateId) return route.continue();
                        addedPayload = payload;
                        return route.fulfill({ status: 200, body: '' });
                    });
                    const added = page.waitForResponse(response => response.url().endsWith('/api/in-chat-agents/save') && response.request().postDataJSON()?.sourceTemplateId === templateId);
                    await groundedProseCard.locator('.ica--template-add').click();
                    const addedResponse = await added;
                    expect(addedResponse.ok()).toBe(true);
                    expect(addedPayload).toEqual(expect.objectContaining({
                        name: 'Grounded Prose',
                        sourceTemplateId: templateId,
                        enabled: false,
                        phase: 'pre',
                    }));
                    createdIds.add(addedResponse.request().postDataJSON().id);
                    await page.unroute('**/api/in-chat-agents/save');
                    await expect(library.locator('.ica--template-pill.is-active')).toHaveAttribute('data-category', 'content');
                    await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="manage"]').click();
                    await expect(library).toBeHidden();

                    await page.locator('#ica--addAgent').click();
                    const editor = page.locator('#ica--editor');
                    const popup = page.locator('dialog.popup:visible').filter({ has: editor });
                    await expect(editor).toBeVisible();
                    for (const id of ['ica--companion-view', 'ica--tracker-builder-view', 'ica--when-view']) {
                        await expect(editor.locator(`#${id}`)).toHaveCount(1);
                    }
                    const name = `UI audit ${width} ${Date.now()}`;
                    await editor.locator('#ica--editor-name').fill(name);
                    await editor.locator('#ica--editor-description').fill('Keep this draft through an unavailable server.');
                    await editor.locator('#ica--editor-execution').selectOption('companion');
                    await popup.locator('.popup-button-ok').click();
                    await expect(editor.locator('#ica--editor-save-error')).toContainText('Add instructions');
                    await expect(editor.locator('#ica--editor-prompt')).toBeFocused();
                    await editor.locator('#ica--editor-prompt').fill('Write one short note about the scene.');
                    await chooseEditorSection(page, 'companion');
                    await expect(editor.locator('#ica--companion-view')).toBeVisible();
                    await editor.locator('#ica--editor-companion-trigger').selectOption('manual');
                    await chooseEditorSection(page, 'when');
                    await expect(editor.locator('#ica--tracker-builder-view')).toBeHidden();
                    await chooseEditorSection(page, 'basics');
                    await checkSelectText(editor.locator('#ica--editor-execution'));
                    await capture(page, info, 'editor');

                    let saves = 0;
                    let releaseSave;
                    const saveGate = new Promise(resolve => { releaseSave = resolve; });
                    await page.route('**/api/in-chat-agents/save', async route => {
                        const data = route.request().postDataJSON();
                        if (data.name !== name) return route.continue();
                        createdIds.add(data.id);
                        saves++;
                        if (saves === 1) return route.fulfill({ status: 503, json: { error: 'Temporary storage outage' } });
                        await saveGate;
                        return route.continue();
                    });
                    await popup.locator('.popup-button-ok').click();
                    await expect(editor.locator('#ica--editor-save-error')).toContainText('Your changes are still here');
                    await expect(editor.locator('#ica--editor-name')).toHaveValue(name);
                    await expect(editor.locator('#ica--editor-description')).toHaveValue('Keep this draft through an unavailable server.');
                    await popup.locator('.popup-button-ok').click();
                    await expect(popup).toHaveAttribute('aria-busy', 'true');
                    await expect(popup.locator('.popup-button-ok')).toHaveAttribute('aria-disabled', 'true');
                    await popup.locator('.popup-button-ok').dispatchEvent('click');
                    await page.keyboard.press('Escape');
                    await expect(popup).toBeVisible();
                    expect(saves).toBe(2);
                    releaseSave();
                    await expect(editor).toBeHidden();
                    await page.unroute('**/api/in-chat-agents/save');
                    await searchAgentList(page, name, { count: 1 });

                    const saved = (await readSavedAgents(page.request, await headers(page))).find(agent => agent.name === name);
                    expect(saved.companion.trigger).toBe('manual');
                    const seeded = { ...saved, settings: { ...saved.settings, auditMarker: 'keep unknown settings' } };
                    expect((await page.request.post('/api/in-chat-agents/save', { headers: await headers(page), data: seeded })).ok()).toBe(true);
                    await openAgents(page, true);
                    await searchAgentList(page, name, { count: 1 });
                    // The filtered card can sit below the phone viewport's setup controls.
                    const editButton = page.locator('#ica--agentList .ica--card-primary-actions .ica--btn-edit');
                    await editButton.scrollIntoViewIfNeeded();
                    await expect(editButton).toBeInViewport();
                    expect(await editButton.evaluate(element => {
                        const box = element.getBoundingClientRect();
                        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
                        return element === hit || element.contains(hit);
                    })).toBe(true);
                    await openFullEditor(page);
                    await chooseEditorSection(page, 'basics');
                    await expect(editor.locator('#ica--editor-name')).toHaveValue(name);
                    await expect(editor.locator('#ica--editor-description')).toHaveValue('Keep this draft through an unavailable server.');
                    await editor.locator('#ica--editor-description').fill('Saved after reloading.');
                    const updatedAgent = page.waitForResponse(response => response.url().endsWith('/api/in-chat-agents/save')
                        && response.request().postDataJSON()?.description === 'Saved after reloading.');
                    await page.locator('dialog.popup:visible .popup-button-ok').click();
                    expect((await updatedAgent).ok()).toBe(true);
                    await expect(editor).toBeHidden();
                    const persisted = (await readSavedAgents(page.request, await headers(page))).find(agent => agent.id === saved.id);
                    expect(persisted.description).toBe('Saved after reloading.');
                    expect(persisted.settings.auditMarker).toBe('keep unknown settings');
                    expect(persisted.prompt).toBe('Write one short note about the scene.');

                    const master = page.locator('#ica--globalEnabled');
                    if (await master.getAttribute('aria-pressed') !== 'true') await master.click();
                    await master.click();
                    await expect(master).toHaveAttribute('aria-pressed', 'false');
                    for (const run of await page.locator('#ica--agentList .ica--btn-run, #ica--agentList .ica--btn-run-target').all()) await expect(run).toBeDisabled();
                    await master.click();
                    await expect(master).toHaveAttribute('aria-pressed', 'true');
                    await expect(page.locator('#ica--agentList .ica--btn-run')).toBeEnabled();
                    expect(modelRequests).toEqual([]);
                    expect(pageErrors).toEqual([]);
                } finally {
                    for (const id of createdIds) await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id } });
                }
            });
        });
    }
});

for (const width of WIDTHS) {
    test.describe(`Agents at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : width === 1280 ? 900 : 1000 }, isMobile: width < 769, hasTouch: width < 769 });

        test('light surfaces keep Manage, Library and Editor readable', async ({ page }, info) => {
            const { name, ...theme } = JSON.parse(readFileSync(new URL('../default/content/themes/Neconyan Calico.json', import.meta.url), 'utf8'));
            await isolateSettingsSaves(page, settings => {
                openOnManage(settings);
                Object.assign(settings.power_user, theme, { theme: name });
            });
            await openAgents(page);
            await checkClose(page);
            for (const [shell, tab, root] of [['left', 'api', '#left-nav-panel'], ['right', 'settings', '#user-settings-block'], ['right', 'extensions', '#user-settings-block']]) {
                await page.evaluate(([shell, tab]) => window.NeconyanShell.openTab(shell, tab), [shell, tab]);
                await checkClose(page, root);
            }
            await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
            await capture(page, info, 'manage-light');
            await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="library"]').click();
            await expect(page.locator('.ica--template-browser')).toBeVisible();
            await capture(page, info, 'library-light');
            await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="manage"]').click();
            await page.locator('#ica--addAgent').click();
            await expect(page.locator('#ica--editor')).toBeVisible();
            await capture(page, info, 'editor-light');
            await page.keyboard.press('Escape');
            await expect(page.locator('#ica--editor')).toBeHidden();
        });
    });
}

for (const width of [1280, 393]) {
    test.describe(`Library filter bar at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });

        test('the search and category bar leaves the panel colour showing instead of painting the page canvas', async ({ page }, info) => {
            const { name, ...theme } = JSON.parse(readFileSync(new URL('../default/content/themes/Neconyan Calico Dark.json', import.meta.url), 'utf8'));
            await isolateSettingsSaves(page, settings => {
                openOnManage(settings);
                Object.assign(settings.power_user, theme, { theme: name });
            });
            await openAgents(page);
            await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="library"]').click();
            await expect(page.locator('.ica--template-card').first()).toBeVisible();
            const paints = await page.evaluate(() => {
                const barStyle = window.getComputedStyle(document.querySelector('.ica--template-filter-bar'));
                const panelStyle = window.getComputedStyle(document.querySelector('.ica--template-filter-bar').closest('.ica--workspace-main'));
                return { bar: barStyle.backgroundColor, barImage: barStyle.backgroundImage, panel: panelStyle.backgroundColor };
            });
            await capture(page, info, 'library-filter-bar-dark');
            // The panel behind the bar paints the theme fill, so the bar itself must stay see-through.
            expect(paints.panel).not.toBe('rgba(0, 0, 0, 0)');
            expect(paints.bar).toBe('rgba(0, 0, 0, 0)');
            expect(paints.barImage).toBe('none');
            // A see-through bar is only safe while no card scrolls underneath it.
            const cardsUnderBar = await page.evaluate(async () => {
                const scroller = document.querySelector('#sb-shell-panel-left-agents .sb-shell-panel-scroller');
                let count = 0;
                for (const top of [0, 300, Number.MAX_SAFE_INTEGER]) {
                    scroller.scrollTop = top;
                    await new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
                    const bar = document.querySelector('.ica--template-filter-bar').getBoundingClientRect();
                    for (const card of document.querySelectorAll('.ica--template-card')) {
                        const rect = card.getBoundingClientRect();
                        if (rect.left < bar.right && rect.right > bar.left && rect.top < bar.bottom && rect.bottom > bar.top) count += 1;
                    }
                }
                return count;
            });
            expect(cardsUnderBar).toBe(0);
            expect(await page.locator('.ica--template-browser').evaluate(element => getComputedStyle(element).overflowY)).toBe('visible');
        });
    });
}

async function libraryFilterBarGeometry(page) {
    return page.evaluate(() => {
        const rect = selector => {
            const box = document.querySelector(selector).getBoundingClientRect();
            return { top: box.top, bottom: box.bottom, left: box.left, width: box.width };
        };
        const search = rect('#ica--settings .ica--template-browser .ica--template-search');
        const hit = document.elementFromPoint(search.left + search.width / 2, search.top + 3);
        const bar = document.querySelector('#ica--settings .ica--template-filter-bar');
        return {
            tabsBottom: rect('#ica--settings .ica--workspace-tabs').bottom,
            barTop: rect('#ica--settings .ica--template-filter-bar').top,
            searchTop: search.top,
            searchWidth: search.width,
            searchHitSelf: !!hit && hit.closest('.ica--template-search') !== null,
            barPosition: getComputedStyle(bar).position,
            barBottom: rect('#ica--settings .ica--template-filter-bar').bottom,
            innerHeight: window.innerHeight,
        };
    });
}

async function scrollLibrary(page, position) {
    await page.evaluate(position => {
        const scroller = document.querySelector('#sb-shell-panel-left-agents .sb-shell-panel-scroller');
        scroller.scrollTop = position === 'end' ? scroller.scrollHeight - scroller.clientHeight : position;
    }, position);
}

// The bar's position can still change a frame after a layout change, so wait until it stops moving
// instead of trusting a fixed number of frames.
async function settleLibraryFilterBar(page) {
    await expect.poll(() => page.evaluate(async () => {
        const read = () => Math.round(document.querySelector('#ica--settings .ica--template-filter-bar').getBoundingClientRect().top * 10) / 10;
        const first = read();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return first === read();
    }), { message: 'the Library filter bar is still moving' }).toBe(true);
}

async function setCompactMode(page, enabled) {
    await page.evaluate(on => {
        if (on) {
            document.documentElement.dataset.sbCompactMode = 'true';
            document.body.classList.add('sb-compact-mode');
        } else {
            delete document.documentElement.dataset.sbCompactMode;
            document.body.classList.remove('sb-compact-mode');
        }
    }, enabled);
}

async function expectLibrarySearchBelowTabs(page) {
    const geometry = await libraryFilterBarGeometry(page);
    expect(geometry.barPosition).toBe('sticky');
    expect(geometry.searchWidth).toBeGreaterThan(100);
    expect(geometry.searchTop, `search box top ${geometry.searchTop} against tab row bottom ${geometry.tabsBottom}`).toBeGreaterThanOrEqual(geometry.tabsBottom);
    expect(geometry.searchHitSelf, 'the tab row covers the search box').toBe(true);
    return geometry;
}

for (const compact of [false, true]) {
    test.describe(`Agents Library filter bar while scrolling ${compact ? 'in Compact Mode' : 'on desktop'}`, () => {
        test.use({ viewport: { width: 1280, height: 900 } });

        test('the search box stays below the sticky workspace tabs', async ({ page }, info) => {
            await openAgents(page);
            const lastLabel = page.locator('#ica--settings .ica--workspace-tab span').last();
            let originalLabel = null;
            try {
                await setCompactMode(page, compact);
                await page.locator('#ica--settings .ica--workspace-tab[data-workspace-view="library"]').click();
                await expect(page.locator('#ica--settings .ica--template-search')).toBeVisible();
                for (const viewport of [{ width: 1101, height: 900 }, { width: 1280, height: 900 }, { width: 1600, height: 900 }, { width: 1280, height: 700 }]) {
                    await page.setViewportSize(viewport);
                    await scrollLibrary(page, 0);
                    await settleLibraryFilterBar(page);
                    const resting = await expectLibrarySearchBelowTabs(page);
                    expect(resting.barTop).toBeGreaterThan(resting.tabsBottom);

                    // The page is the only scroller: the bar sticks below the tab row wherever it is, even at the end.
                    for (const position of [420, 1500, 'end', 420, 'end']) {
                        await scrollLibrary(page, position);
                        await settleLibraryFilterBar(page);
                        const stuck = await expectLibrarySearchBelowTabs(page);
                        expect(stuck.barTop).toBeGreaterThanOrEqual(stuck.tabsBottom);
                        expect(stuck.barBottom).toBeLessThanOrEqual(stuck.innerHeight);
                    }
                    await capture(page, info, `library-scrolled-${viewport.width}x${viewport.height}`);

                    // Scrolling back up restores the resting position exactly.
                    await scrollLibrary(page, 0);
                    await settleLibraryFilterBar(page);
                    const restored = await expectLibrarySearchBelowTabs(page);
                    expect(restored.barTop).toBeCloseTo(resting.barTop, 0);
                    expect(restored.searchTop).toBeCloseTo(resting.searchTop, 0);
                }

                // Switching Compact Mode while the panel is scrolled changes the tab row height without a scroll event.
                await scrollLibrary(page, 'end');
                await setCompactMode(page, !compact);
                await settleLibraryFilterBar(page);
                await expectLibrarySearchBelowTabs(page);
                await setCompactMode(page, compact);
                await settleLibraryFilterBar(page);
                await expectLibrarySearchBelowTabs(page);

                // A wrapped tab row (a long translation) is taller than the row the sticky offset started from.
                // The page stays scrolled to the end, so only the height observer can move the bar.
                const navHeight = () => page.locator('#ica--settings .ica--workspace-nav').evaluate(element => element.getBoundingClientRect().height);
                const heightBefore = await navHeight();
                originalLabel = await lastLabel.textContent();
                await lastLabel.evaluate(element => { element.textContent = 'A very long translated label that cannot fit on the one line of the workspace tabs and so wraps the row onto a second line of tabs'; });
                await expect.poll(navHeight, { message: 'the tab row did not wrap' }).toBeGreaterThan(heightBefore);
                await settleLibraryFilterBar(page);
                await expectLibrarySearchBelowTabs(page);
                await expect.poll(() => page.evaluate(() => {
                    const nav = document.querySelector('#ica--settings .ica--workspace-nav').getBoundingClientRect();
                    return document.querySelector('#ica--settings .ica--template-filter-bar').getBoundingClientRect().top - nav.bottom;
                }), { message: 'the filter bar sits under the wrapped tab row' }).toBeGreaterThanOrEqual(0);
                await lastLabel.evaluate((element, text) => { element.textContent = text; }, originalLabel);
                originalLabel = null;
                await settleLibraryFilterBar(page);

                // At narrow widths the bar scrolls away with the page.
                await page.setViewportSize({ width: 1000, height: 900 });
                await scrollLibrary(page, 'end');
                await settleLibraryFilterBar(page);
                const narrow = await libraryFilterBarGeometry(page);
                expect(narrow.barPosition).toBe('static');
            } finally {
                if (originalLabel !== null) await lastLabel.evaluate((element, text) => { element.textContent = text; }, originalLabel);
                await setCompactMode(page, false);
            }
        });
    });
}

const PAGE_SCROLLER = '#sb-shell-panel-left-agents .sb-shell-panel-scroller';

async function openLibraryTab(page) {
    await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="library"]').click();
    await expect(page.locator('.ica--template-card').first()).toBeVisible();
}

const scrollPage = (page, value) => page.evaluate(([selector, top]) => {
    const scroller = document.querySelector(selector);
    scroller.scrollTop = top;
    return scroller.scrollTop;
}, [PAGE_SCROLLER, value]);
const readScroll = page => page.evaluate(selector => document.querySelector(selector).scrollTop, PAGE_SCROLLER);
const navBottom = page => page.evaluate(() => document.querySelector('#ica--settings .ica--workspace-nav').getBoundingClientRect().bottom);

for (const width of [1280, 393]) {
    test.describe(`Library single scroller at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });

        test('the page is the only vertical scroller', async ({ page }) => {
            await openAgents(page);
            await openLibraryTab(page);
            const report = await page.evaluate(selector => {
                const scroller = document.querySelector(selector);
                const bar = document.querySelector('#ica--settings .ica--template-filter-bar');
                const blocking = [];
                for (let node = bar; node && node !== scroller; node = node.parentElement) {
                    if (getComputedStyle(node).overflowY !== 'visible') blocking.push(node.className || node.id || node.tagName);
                }
                const scrolling = [...document.querySelectorAll('#ica--panel-library, #ica--panel-library *')]
                    .filter(element => ['auto', 'scroll'].includes(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1)
                    .map(element => element.className || element.id);
                return { blocking, scrolling, range: scroller.scrollHeight - scroller.clientHeight, overflowX: document.documentElement.scrollWidth - window.innerWidth };
            }, PAGE_SCROLLER);
            expect(report.blocking).toEqual([]);
            expect(report.scrolling).toEqual([]);
            // An empty or failed Library cannot pass: the real list makes the page long.
            expect(report.range).toBeGreaterThan(3000);
            if (width === 393) expect(report.overflowX).toBeLessThanOrEqual(0);
        });

        test('filtering from far down brings the first result back into view', async ({ page }) => {
            await openAgents(page);
            await openLibraryTab(page);
            const firstCardVisible = async () => {
                const card = await page.locator('.ica--template-card').first().evaluate(element => {
                    const box = element.getBoundingClientRect();
                    return { top: box.top, innerHeight: window.innerHeight };
                });
                expect(card.top).toBeGreaterThanOrEqual(await navBottom(page));
                expect(card.top).toBeLessThan(card.innerHeight);
            };
            await scrollPage(page, 3000);
            await page.locator('.ica--template-pill[data-category="tracker"]').click();
            await expect(page.locator('.ica--template-pill[data-category="tracker"]')).toHaveAttribute('aria-pressed', 'true');
            if (width === 1280) {
                const top = await page.locator('.ica--template-results').evaluate(element => element.getBoundingClientRect().top);
                const bottom = await navBottom(page);
                expect(top).toBeGreaterThanOrEqual(bottom);
                expect(top).toBeLessThan(bottom + 40);
            } else {
                await firstCardVisible();
            }
            await page.locator('.ica--template-pill[data-category=""]').click();
            await scrollPage(page, 3000);
            const name = await page.locator('.ica--template-card .ica--template-card-name').last().evaluate(element => element.firstChild.textContent.trim());
            await searchAgentTemplates(page, name);
            await firstCardVisible();
        });

        test('adding an agent from far down keeps the scroll place', async ({ page }) => {
            await openAgents(page);
            await openLibraryTab(page);
            const requestHeaders = await headers(page);
            const placed = await scrollPage(page, 3000);
            const added = await page.evaluateHandle(() => [...document.querySelectorAll('.ica--template-card:not(.ica--template-card--added) .ica--template-add')]
                .find(button => { const box = button.getBoundingClientRect(); return box.top > 200 && box.bottom < window.innerHeight; }));
            const button = added.asElement();
            expect(button).not.toBeNull();
            const card = await button.evaluateHandle(element => element.closest('.ica--template-card'));
            const templateId = await card.evaluate(element => element.dataset.id);
            const saved = page.waitForResponse(response => response.url().endsWith('/api/in-chat-agents/save') && response.request().postDataJSON()?.sourceTemplateId === templateId);
            await button.click();
            const response = await saved;
            try {
                expect(response.ok()).toBe(true);
                await expect(page.locator(`.ica--template-card[data-id="${templateId}"]`)).toHaveClass(/ica--template-card--added/);
                await page.waitForTimeout(300);
                expect(Math.abs(await readScroll(page) - placed)).toBeLessThanOrEqual(2);
            } finally {
                await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: response.request().postDataJSON().id } });
            }
        });
    });
}

test.describe('Agents tabs remember their scroll place', () => {
    test.use({ viewport: { width: 1280, height: 900 } });
    // A Playwright click first scrolls the page to the tab, which would move the very place being remembered.
    const tab = (page, view) => ({ click: () => page.locator(`#ica--workspaceNav .ica--workspace-tab[data-workspace-view="${view}"]`).evaluate(element => element.click()) });
    const openLibrary = async page => {
        await tab(page, 'library').click();
        await expect(page.locator('.ica--template-card').first()).toBeVisible();
    };

    test('each view keeps its own place by click and by arrow key', async ({ page }) => {
        await openAgents(page);
        await openLibrary(page);
        await scrollPage(page, 3000);
        await tab(page, 'connections').click();
        await expect(page.locator('[data-ica-view="connections"]')).toBeVisible();
        expect(await readScroll(page)).toBe(0);
        await tab(page, 'library').click();
        await expect.poll(async () => Math.abs(await readScroll(page) - 3000)).toBeLessThanOrEqual(2);

        // My agents keeps a place of its own, whatever its height lets it reach.
        await tab(page, 'manage').click();
        const reached = await scrollPage(page, 400);
        await tab(page, 'library').click();
        await expect.poll(async () => Math.abs(await readScroll(page) - 3000)).toBeLessThanOrEqual(2);
        await tab(page, 'manage').click();
        await expect.poll(async () => Math.abs(await readScroll(page) - reached)).toBeLessThanOrEqual(2);

        // The same switch with the arrow keys. Keyboard presses go to the focused tab without scrolling first.
        await tab(page, 'library').click();
        await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="library"]').focus({ preventScroll: true });
        await scrollPage(page, 3000);
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('[data-ica-view="connections"]')).toBeVisible();
        expect(await readScroll(page)).toBe(0);
        await page.keyboard.press('ArrowLeft');
        await expect(page.locator('[data-ica-view="library"]')).toBeVisible();
        await expect.poll(async () => Math.abs(await readScroll(page) - 3000)).toBeLessThanOrEqual(2);
    });

    test('a Library search still pending does not move the tab the user went to', async ({ page }) => {
        await openAgents(page);
        const template = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/knowledge-guard.json', import.meta.url)));
        const agents = Array.from({ length: 12 }, (_, index) => ({
            ...template, id: `scroll-memory-${index}`, sourceTemplateId: '',
            name: `Scroll memory ${String(index).padStart(2, '0')}`, enabled: false,
        }));
        const requestHeaders = await headers(page);
        try {
            for (const agent of agents) expect((await page.request.post('/api/in-chat-agents/save', { headers: requestHeaders, data: agent })).ok()).toBe(true);
            await openAgents(page);
            await tab(page, 'manage').click();
            await page.locator('#ica--agentTabs [data-tab="all"]').click();
            const start = await scrollPage(page, 400);
            expect(start).toBeGreaterThanOrEqual(300);
            await openLibrary(page);
            await scrollPage(page, 3000);
            const text = 'tracker';
            await page.evaluate(([value, selector]) => {
                const input = document.querySelector('#ica--settings .ica--template-search');
                input.value = value;
                input.dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector(selector).click();
            }, [text, '#ica--workspaceNav .ica--workspace-tab[data-workspace-view="manage"]']);
            await expect(page.locator('.ica--template-browser')).not.toHaveAttribute('data-rendered-search', text);
            await expect(page.locator('.ica--template-browser')).toHaveAttribute('data-rendered-search', text);
            expect(Math.abs(await readScroll(page) - start)).toBeLessThanOrEqual(2);
        } finally {
            for (const agent of agents) await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: agent.id } });
        }
    });
});

const PARITY_STYLE = ['color', 'backgroundColor', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderTopStyle',
    'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius', 'opacity', 'fontSize', 'fontWeight', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'minHeight', 'boxShadow'];

const measureRow = (page, selector, focused) => page.locator(selector).first().evaluate((element, [names, withOutline]) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    // A category tab sits in a `display: contents` group with no box of its own, so the visible row is the nearest boxed ancestor.
    let container = element.parentElement;
    while (container && container !== document.body && container.getBoundingClientRect().width === 0) container = container.parentElement;
    const row = container.getBoundingClientRect();
    const label = element.querySelector('i + span, span');
    const result = Object.fromEntries(names.map(name => [name, style[name]]));
    result.height = Math.round(box.height * 10) / 10;
    // The label's distance from its own row edge. Phone rows are sideways rails, so there a row sits at its own place along the rail.
    result.labelLeft = Math.round((label.getBoundingClientRect().left - box.left) * 10) / 10;
    if (window.innerWidth > 1100) result.rowInset = Math.round((box.left - row.left) * 10) / 10;
    if (withOutline) Object.assign(result, { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, outlineColor: style.outlineColor, outlineOffset: style.outlineOffset });
    return result;
}, [PARITY_STYLE, focused]);

for (const width of [1280, 393]) {
    test.describe(`Library controls match My agents at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });

        test('filter rows look and size like My agents rows in every state', async ({ page }) => {
            await openAgents(page);
            await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
            const states = {};
            const sample = async (name, selector) => {
                const control = page.locator(selector).first();
                await control.scrollIntoViewIfNeeded();
                await page.mouse.move(0, 0);
                const rest = await measureRow(page, selector, false);
                await control.hover();
                const hover = await measureRow(page, selector, false);
                await page.mouse.move(0, 0);
                await control.focus();
                await page.keyboard.press('Shift');
                const focus = await measureRow(page, selector, true);
                await control.blur();
                states[name] = { rest, hover, focus };
            };
            await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="manage"]').click();
            await sample('tab', '#ica--agentTabs .ica--agent-tab[aria-selected="false"]');
            await sample('tabSelected', '#ica--agentTabs .ica--agent-tab[aria-selected="true"]');
            // A category tab sits in a `display: contents` group, which has no box: its row must still measure like the others.
            const kinds = page.locator('#ica--agentTabs .ica--agent-tab-kinds .ica--agent-tab');
            if (await kinds.count()) {
                await kinds.first().click();
                await expect(kinds.first()).toHaveAttribute('aria-selected', 'true');
                await sample('tabKindSelected', '#ica--agentTabs .ica--agent-tab[aria-selected="true"]');
                expect(states.tabKindSelected).toEqual(states.tabSelected);
            }
            await openLibraryTab(page);
            await sample('pill', '.ica--template-pill[aria-pressed="false"]');
            await sample('pillSelected', '.ica--template-pill[aria-pressed="true"]');
            expect(states.pill).toEqual(states.tab);
            expect(states.pillSelected).toEqual(states.tabSelected);
            if (width === 393) {
                const heights = await page.evaluate(() => [...document.querySelectorAll('.ica--template-pill, .ica--template-add')].map(element => element.getBoundingClientRect().height));
                for (const height of heights) expect(height).toBeGreaterThanOrEqual(44);
            }
        });

        test('an added template is full strength and Add another matches Add agent', async ({ page }) => {
            await openAgents(page);
            await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
            await openLibraryTab(page);
            const requestHeaders = await headers(page);
            const first = page.locator('.ica--template-card:not(.ica--template-card--added)').first();
            const templateId = await first.evaluate(element => element.dataset.id);
            const saved = page.waitForResponse(response => response.url().endsWith('/api/in-chat-agents/save') && response.request().postDataJSON()?.sourceTemplateId === templateId);
            await first.locator('.ica--template-add').click();
            const response = await saved;
            try {
                const card = page.locator(`.ica--template-card[data-id="${templateId}"]`);
                await expect(card).toHaveClass(/ica--template-card--added/);
                await expect(card.locator('.ica--template-add')).toHaveText('Add another');
                await page.mouse.move(0, 0);
                const report = await page.evaluate(([id, selector]) => {
                    const added = document.querySelector(`.ica--template-card[data-id="${id}"]`);
                    const dimmed = [];
                    for (let node = added; node && node !== document.querySelector(selector).parentElement; node = node.parentElement) {
                        const style = getComputedStyle(node);
                        if (style.opacity !== '1' || style.filter !== 'none') dimmed.push({ node: node.className || node.id, opacity: style.opacity, filter: style.filter });
                    }
                    const read = button => {
                        const style = getComputedStyle(button);
                        return { color: style.color, background: style.backgroundColor, border: style.borderTopColor, opacity: style.opacity, disabled: button.disabled };
                    };
                    const fresh = document.querySelector('.ica--template-card:not(.ica--template-card--added) .ica--template-add');
                    return { dimmed, another: read(added.querySelector('.ica--template-add')), agent: read(fresh) };
                }, [templateId, PAGE_SCROLLER]);
                expect(report.dimmed).toEqual([]);
                expect(report.another.disabled).toBe(false);
                expect(report.another).toEqual(report.agent);
            } finally {
                await page.request.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: response.request().postDataJSON().id } });
            }
        });
    });
}

for (const width of [1280, 393]) {
    test.describe(`Agents list tab at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });

        test('a category tab saved by the account is selected again', async ({ page }) => {
            // Control for the test below: without the reset the saved tab comes back, inside a group that has no box.
            await isolateSettingsSaves(page, settings => {
                (settings.accountStorage ??= {})['ica--agent-list-tab'] = 'companion';
            });
            await openAgents(page);
            const selected = page.locator('#ica--agentTabs .ica--agent-tab-kinds .ica--agent-tab[aria-selected="true"]');
            await expect(selected).toHaveAttribute('data-tab', 'companion');
            expect(await selected.evaluate(element => element.parentElement.getBoundingClientRect().width)).toBe(0);
        });

        test('a category tab saved by an earlier visit does not become the starting tab', async ({ page }) => {
            const saves = [];
            await page.route('**/api/settings/save', route => {
                saves.push(route.request().postDataJSON());
                return route.fallback();
            });
            await openAgents(page);
            const kindTab = page.locator('#ica--agentTabs .ica--agent-tab-kinds .ica--agent-tab').first();
            await kindTab.click();
            const savedTab = await kindTab.getAttribute('data-tab');
            await expect(kindTab).toHaveAttribute('aria-selected', 'true');
            await expect.poll(() => saves.some(settings => settings.accountStorage?.['ica--agent-list-tab'] === savedTab)).toBe(true);
            // The extension also keeps this tab in the browser's own storage, which outranks the account. A new test starts
            // with none of that, so drop it here and let the account copy alone decide where the list opens.
            await page.evaluate(() => {
                for (const key of Object.keys(localStorage)) {
                    if (key.startsWith('ica--ui:')) localStorage.removeItem(key);
                }
            });
            await openAgents(page);
            await expect(page.locator('#ica--agentTabs .ica--agent-tab[aria-selected="true"]')).toHaveAttribute('data-tab', /^(all|on|quick)$/);
            await expect(page.locator('#ica--agentTabs .ica--agent-tab-kinds .ica--agent-tab[aria-selected="true"]')).toHaveCount(0);
        });
    });
}

test('empty workspace and failed library load can be recovered without losing the page', async ({ page }) => {
    let mode = 'fail';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await isolateSettingsSaves(page, openOnManage, data => { data.inChatAgents = []; });
    await page.route(/\/in-chat-agents\/templates\/index\.json(?:\?|$)/, async route => {
        if (mode === 'fail') return route.fulfill({ status: 503, json: {} });
        if (mode === 'delay') await gate;
        return route.continue();
    });
    try {
        await openAgents(page);
        await expect(page.locator('.ica--empty-state')).toContainText('No agents yet');
        await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="library"]').click();
        await expect(page.locator('.toast-error')).toContainText('Could not load the library');
        await expect(page.locator('.ica--library-retry')).toBeVisible();
        mode = 'delay';
        await page.locator('.ica--library-retry').click();
        await expect(page.locator('#ica--libraryMount')).toHaveAttribute('aria-busy', 'true');
        release();
        await expect(page.locator('.ica--template-browser')).toBeVisible();
        await expect(page.locator('.ica--template-card').first()).toBeVisible();
    } finally { release(); }
});

async function openSavedSetups(page) {
    const menu = page.locator('#ica--moreTools');
    if (!(await menu.evaluate(element => element.open))) await menu.locator(':scope > summary').click();
    await expect(page.locator('#ica--setupSelect')).toBeVisible();
}

async function answerPopup(page, value) {
    const popup = page.locator('dialog.popup[open]').last();
    await expect(popup).toBeVisible();
    if (value !== undefined) await popup.locator('.popup-input').fill(value);
    await popup.locator('.popup-button-ok').click();
    await expect(popup).toBeHidden();
}

test('saved agent setups survive reload and recover from a failed load without deleting agents', async ({ page }, info) => {
    const { errors, navigate } = trackNavigationErrors(page);
    await page.route(/\/api\/.*\/(?:generate|generate-quiet)(?:\?|$)/, route => route.fulfill({ status: 503, json: { error: 'No model calls during setup checks.' } }));
    await page.setViewportSize({ width: 1024, height: 900 });
    await openAgents(page, false, navigate);
    const api = page.request;
    const requestHeaders = await headers(page);
    const initial = await (await api.post('/api/settings/get', { headers: requestHeaders, data: {} })).json();
    const initialAgents = await readSavedAgents(api, requestHeaders);
    const initialSettings = JSON.parse(initial.settings);
    const originalGlobals = structuredClone(initialSettings.extension_settings.inChatAgents?.globalSettings);
    const originalSelection = initialSettings.accountStorage?.['ica--selected-setup'];
    const globals = originalGlobals || {};
    const referencedProfiles = [...new Set([
        ...initialAgents.map(agent => agent.connectionProfile),
        globals.connectionProfile, globals.companionConnectionProfile, globals.trackerRepairConnectionProfile,
        ...[globals.connectionFallbacks, globals.companionConnectionFallbacks, globals.trackerRepairConnectionFallbacks]
            .flatMap(list => Array.isArray(list) ? list : []),
    ].filter(Boolean))];
    // Shared preview agents can refer to profiles created by another test. Give
    // this recovery fixture matching supported profiles without making a model call.
    await isolateSettingsSaves(page, settings => {
        openOnManage(settings);
        const manager = settings.extension_settings.connectionManager ??= {};
        manager.profiles = [
            ...(manager.profiles || []).filter(profile => !referencedProfiles.includes(profile.id)),
            ...referencedProfiles.map(id => ({ id, name: `Setup fixture ${id}`, api: 'custom', model: 'setup-fixture' })),
        ];
    });
    const id = `setup-ui-agent-${Date.now()}`;
    const name = `Setup UI ${Date.now()}`;
    const agent = { id, name, prompt: 'Saved instructions', enabled: false, category: 'custom', settings: { secretId: 'saved-reference', customOption: 42 }, customSchema: { properties: { password: { type: 'string' } } } };
    let presetId;
    try {
        expect((await api.post('/api/in-chat-agents/save', { headers: requestHeaders, data: agent })).ok()).toBe(true);
        await openAgents(page, false, navigate);
        await openSavedSetups(page);
        await page.locator('#ica--setupSave').click();
        await answerPopup(page, name);
        await expect(page.locator('#ica--setupStatus')).toHaveAttribute('data-tone', 'saved');
        await expect(page.locator('#ica--setupSelect')).not.toHaveValue('');
        presetId = await page.locator('#ica--setupSelect').inputValue();
        await openAgents(page, false, navigate);
        await openSavedSetups(page);
        await expect(page.locator('#ica--setupSelect')).toHaveValue(presetId);
        const savedPresets = async () => (await api.post('/api/in-chat-agents/presets/list', { headers: await headers(page), data: {} })).json();
        const saved = (await savedPresets()).find(preset => preset.id === presetId);
        expect(saved.agents.find(item => item.id === id)).toMatchObject({ settings: agent.settings, customSchema: agent.customSchema });
        expect((await api.post('/api/in-chat-agents/save', { headers: await headers(page), data: { ...agent, prompt: 'Changed after saving' } })).ok()).toBe(true);
        await openAgents(page, false, navigate);
        await openSavedSetups(page);
        await page.locator('#ica--setupSelect').selectOption(presetId);
        let failed = false;
        await page.route('**/api/in-chat-agents/save', async route => {
            const payload = route.request().postDataJSON();
            if (!failed && payload.id === id && payload.prompt === agent.prompt) {
                failed = true;
                return route.fulfill({ status: 503, body: 'Temporary failure' });
            }
            return route.continue();
        });
        await page.locator('#ica--setupLoad').click();
        await expect(page.locator('#ica--setupStatus')).toHaveAttribute('data-tone', 'error');
        expect(failed).toBe(true);
        const readAgent = async () => (await readSavedAgents(api, await headers(page))).find(item => item.id === id);
        expect((await readAgent()).prompt).toBe('Changed after saving');
        await page.locator('#ica--setupLoad').click();
        await expect(page.locator('#ica--setupStatus')).toHaveAttribute('data-tone', 'saved');
        expect(await readAgent()).toMatchObject({ prompt: agent.prompt, settings: agent.settings, customSchema: agent.customSchema });
        expect((await savedPresets()).filter(preset => preset.recoveryFor === presetId)).toEqual([]);
        for (const width of [1280, 1024, 768, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await page.locator('#ica--setupSelect').scrollIntoViewIfNeeded();
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
            await page.screenshot({ path: info.outputPath(`setups-${width}.png`) });
        }
        await page.locator('#ica--setupDelete').click();
        await answerPopup(page);
        await expect(page.locator('#ica--setupSelect')).toHaveValue('');
        expect((await savedPresets()).some(preset => preset.id === presetId)).toBe(false);
        expect((await readAgent()).prompt).toBe(agent.prompt);
        expect(errors).toEqual([]);
    } finally {
        await page.close();
        await api.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id } });
        if (presetId) await api.post('/api/in-chat-agents/presets/delete', { headers: requestHeaders, data: { id: presetId } });
        for (const original of initialAgents) await api.post('/api/in-chat-agents/save', { headers: requestHeaders, data: original });
        const response = await api.post('/api/settings/get', { headers: requestHeaders, data: {} });
        const settings = JSON.parse((await response.json()).settings);
        if (originalGlobals === undefined) delete settings.extension_settings.inChatAgents?.globalSettings;
        else (settings.extension_settings.inChatAgents ??= {}).globalSettings = originalGlobals;
        if (originalSelection === undefined) delete settings.accountStorage['ica--selected-setup'];
        else settings.accountStorage['ica--selected-setup'] = originalSelection;
        expect((await api.post('/api/settings/save', { headers: requestHeaders, data: settings })).ok()).toBe(true);
    }
});

test('setup controls wait for a slow agent library and retry a failed initial load', async ({ page }) => {
    page.setDefaultTimeout(15000);
    await openAgents(page);
    const api = page.request;
    const requestHeaders = await headers(page);
    const initialAgents = await readSavedAgents(api, requestHeaders);
    const preset = { id: `library-ready-${Date.now()}`, name: 'Library readiness check', version: 1, agents: initialAgents, globalSettings: {} };
    expect((await api.post('/api/in-chat-agents/presets/save', { headers: requestHeaders, data: preset })).ok()).toBe(true);
    let release;
    let pending = false;
    const held = new Promise(resolve => { release = resolve; });
    try {
        await page.route('**/api/settings/get', async route => {
            if (pending || !route.request().postDataJSON()?.sections?.includes('agents')) return route.fallback();
            pending = true;
            await held;
            return route.fulfill({ status: 503, body: 'Temporary library failure' });
        });
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await expect.poll(() => pending, { timeout: 45000 }).toBe(true);
        await page.waitForFunction(() => typeof window.NeconyanShell?.openTab === 'function');
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
        await openSavedSetups(page);
        await expect(page.locator(`#ica--setupSelect option[value="${preset.id}"]`)).toHaveCount(1, { timeout: 15000 });
        await expect(page.locator('#ica--setupSave')).toBeDisabled();
        await expect(page.locator('#ica--setupLoad')).toBeDisabled();
        await expect(page.locator('#ica--setupDelete')).toBeDisabled();
        await expect(page.locator('#ica--setupSelect')).toBeDisabled();
        release();
        await expect(page.locator('#ica--setupRefresh')).toBeVisible();
        await expect(page.locator('#ica--setupSave')).toBeDisabled();
        await expect(page.locator('#ica--setupStatus')).toContainText('could not be loaded');
        const saved = await (await api.post('/api/in-chat-agents/presets/list', { headers: requestHeaders, data: {} })).json();
        expect(saved.find(item => item.id === preset.id).agents).toEqual(initialAgents);
        await page.locator('#ica--setupRefresh').click();
        await expect(page.locator('#ica--setupSave')).toBeEnabled();
        await expect(page.locator('#ica--setupSelect')).toBeEnabled();
        await expect(page.locator('#ica--setupRefresh')).toBeHidden();
    } finally {
        release();
        await page.close();
        await api.post('/api/in-chat-agents/presets/delete', { headers: requestHeaders, data: { id: preset.id } });
    }
});

test('a Library that opens first shows your own starter kits', async ({ page }) => {
    await isolateSettingsSaves(page, settings => {
        settings.accountStorage = { ...settings.accountStorage, 'ica--workspace-view': 'library' };
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof window.SillyTavern?.getContext === 'function');
    const api = page.request;
    const requestHeaders = await headers(page);
    const kit = { id: `library-first-${Date.now()}`, name: 'Library first kit', description: '', agentTemplateIds: ['tpl-length-trimmer'], customAgents: [] };
    expect((await api.post('/api/in-chat-agents/groups/save', { headers: requestHeaders, data: kit })).ok()).toBe(true);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    try {
        await page.route('**/api/in-chat-agents/groups/list', async route => {
            await held;
            return route.continue();
        });
        const opening = openAgents(page);
        // The built-in kits are drawn, the user's own are still on their way.
        await expect(page.locator('.ica--group-card')).not.toHaveCount(0, { timeout: 45000 });
        const card = page.locator('.ica--group-card', { hasText: kit.name });
        await expect(card).toHaveCount(0);
        release();
        await opening;
        await expect(card).toHaveCount(1);
    } finally {
        release();
        await api.post('/api/in-chat-agents/groups/delete', { headers: requestHeaders, data: { id: kit.id, disposal: 'for-good' } });
    }
});

test('a deleted Agent waits in the Litterbox and Undo brings it back', async ({ page }) => {
    await openAgents(page);
    const api = page.request;
    const requestHeaders = await headers(page);
    const template = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/length-trimmer.json', import.meta.url)));
    const agent = { ...template, id: `litterbox-${Date.now()}`, sourceTemplateId: template.id, name: `Litterbox check ${Date.now()}` };
    const saved = async () => (await readSavedAgents(api, requestHeaders)).find(item => item.id === agent.id);
    expect((await api.post('/api/in-chat-agents/save', { headers: requestHeaders, data: agent })).ok()).toBe(true);
    try {
        const before = await saved();
        await openAgents(page);
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/litterbox-policy.js')).isLitterboxOn())).toBe(true);
        await page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]').click();
        await searchAgentList(page, agent.name, { count: 1 });
        const card = page.locator(`.ica--agent-card[data-agent-id="${agent.id}"]`);
        const dialog = page.locator('dialog.popup:has(.nn-litterbox-ask)');
        const askToDelete = async () => {
            if (!await card.locator('.ica--btn-delete').isVisible()) await card.locator('.ica--card-secondary .ica--card-more').click();
            await card.locator('.ica--btn-delete').click();
            await expect(dialog).toContainText(agent.name);
        };

        await askToDelete();
        await dialog.getByText('Keep', { exact: true }).click();
        await expect(dialog).toHaveCount(0);
        expect(await saved()).toEqual(before);

        await askToDelete();
        await dialog.getByText('Move to Litterbox', { exact: true }).click();
        const toast = page.locator('#toast-container .toast', { hasText: 'moved to the Litterbox' });
        await expect(toast).toBeVisible();
        expect(await saved()).toBeUndefined();
        await toast.getByRole('button', { name: 'Undo' }).click();
        await expect(page.locator('#toast-container .toast', { hasText: 'is back' })).toBeVisible();
        expect(await saved()).toEqual(before);
        await expect(card).toHaveCount(1);
    } finally {
        await api.post('/api/in-chat-agents/delete', { headers: requestHeaders, data: { id: agent.id, disposal: 'for-good' } });
    }
});
