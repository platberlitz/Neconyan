/* global window, renderPanel, refreshCompanionPanel */
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const companionPath = '../public/scripts/extensions/in-chat-agents/companion/';
// A blob: module cannot resolve relative imports, so each one becomes its real file, relative ones included.
const inlineCompanionModule = url => readFileSync(url, 'utf8').replace(/^(import .* from ')(\.\.?\/[^']+)(';)$/gm, (_, start, specifier, end) =>
    `${start}data:text/javascript;base64,${Buffer.from(inlineCompanionModule(new URL(specifier, url))).toString('base64')}${end}`);
const readCompanionModule = name => inlineCompanionModule(new URL(`${companionPath}${name}`, import.meta.url));
const panelSource = read('../public/scripts/extensions/in-chat-agents/companion/companion-panel.js');
const panelBody = parse(panelSource, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(node => node.declaration ?? node)
    .filter(node => node.type !== 'ImportDeclaration');
const panelFunctions = new Map(panelBody.filter(node => node.type === 'FunctionDeclaration').map(node => [node.id.name, node]));
// The page below defines these on window, so the fixture must not load the real ones over them.
const stubbedPanelFunctions = new Set(['buildPanelHtml', 'getStoredPanelLocked', 'getStoredHandleHidden', 'getStoredPanelLauncher', 'getStoredPanelWidth']);

function forEachIdentifier(node, visit) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'Identifier') visit(node.name);
    for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
            if (child && typeof child === 'object') forEachIdentifier(child, visit);
        }
    }
}

// Load every module-level helper that rendering and refreshing the panel can reach, so a new helper in
// companion-panel.js does not break this fixture with a ReferenceError.
const neededPanelFunctions = new Set(['renderPanel', 'refreshCompanionPanel']);
const pendingPanelNodes = [...panelBody.filter(node => node.type === 'VariableDeclaration'), ...[...neededPanelFunctions].map(name => panelFunctions.get(name))];
while (pendingPanelNodes.length) {
    forEachIdentifier(pendingPanelNodes.pop(), name => {
        if (panelFunctions.has(name) && !stubbedPanelFunctions.has(name) && !neededPanelFunctions.has(name)) {
            neededPanelFunctions.add(name);
            pendingPanelNodes.push(panelFunctions.get(name));
        }
    });
}
const panelDeclarations = panelBody
    .filter(node => node.type === 'VariableDeclaration' || neededPanelFunctions.has(node.id?.name))
    .map(node => panelSource.slice(node.start, node.end)).join('\n');

for (const viewport of [{ width: 393, height: 852 }, { width: 1280, height: 900 }]) {
    test.describe(`companion panel reorder at ${viewport.width}px`, () => {
        test.use({ viewport, hasTouch: viewport.width === 393 });

        test.beforeEach(async ({ page }) => {
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.setContent('<aside id="ica--tracker-panel" class="ica--tpanel is-open" data-edge="right"></aside>');
            await page.addStyleTag({ content: read('../public/scripts/extensions/in-chat-agents/style.css') });
            await page.addStyleTag({ content: '#ica--tracker-panel { --mainFontSize: 15px; box-sizing: border-box; } .test-content { height: 120px; }' });
            await page.addScriptTag({ content: read('../public/lib/jquery-3.5.1.min.js') });
            await page.addScriptTag({ content: read('../public/lib/jquery-ui.min.js') });
            await page.addScriptTag({ content: read('../public/lib/jquery.ui.touch-punch.min.js') });
            await page.evaluate(async source => {
                const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
                Object.assign(window, await import(url));
                URL.revokeObjectURL(url);
                window.getStoredPanelLocked = () => false;
                window.getStoredHandleHidden = () => false;
                window.getStoredPanelLauncher = () => 'handle';
                window.getStoredPanelWidth = () => 0;
                window.foldSearchText = value => String(value ?? '').toLowerCase();
                window.captureVisibleMessageAnchor = () => null;
                window.restoreVisibleMessageAnchor = () => {};
                window.measureVisibleMessageAnchorShift = () => null;
                // companion-panel.js imports this from companion-windows.js, which this fixture does not load.
                window.refreshCompanionWindows = () => {};
                // Dice widgets are outside this reorder fixture, but panel rendering preserves them.
                window.captureDiceCompanionWidget = () => null;
                window.restoreDiceCompanionWidget = () => {};
                window.notifyDiceCompanionHostsChanged = () => {};
                window.captureMessageTargetState = () => ({});
                window.isMessageTargetCurrent = () => true;
                window.toastr = { error: message => { window.saveError = message; } };
                window.escapeHtml = value => String(value);
                window.savedOrder = ['a', 'b', 'c'];
                window.saveCalls = [];
                window.reorderAgentsIntoOrderSlots = async ids => {
                    window.saveCalls.push(ids);
                    await new Promise(resolve => { window.finishSave = resolve; });
                    if (window.rejectSave) throw new Error('Could not save order');
                    window.savedOrder = ids;
                    return true;
                };
                window.buildPanelHtml = () => `<div class="ica--tpanel-body" id="ica--tpanel-results">${window.savedOrder.map(id => `
                    <section class="ica--tpanel-agent" data-agent-id="${id}">
                        <button class="ica--cdash-action ica--tpanel-drag-handle" aria-label="Move ${id}">Move ${id}</button>
                        <div class="test-content">${window.resultText ?? 'Saved result'}</div>
                    </section>`).join('')}</div>`;
            }, readCompanionModule('view-state.js'));
            await page.addScriptTag({ content: `${panelDeclarations}\npanelOpen = true; renderPanel();` });
            expect(errors, 'Companion panel fixture renders without script errors').toEqual([]);
        });

        async function startDrag(page, from = 'a', to = 'b') {
            const grip = page.getByRole('button', { name: `Move ${from}` });
            expect(await grip.evaluate(node => window.getComputedStyle(node).touchAction)).toBe('none');
            const handle = await grip.boundingBox();
            const next = await page.locator(`[data-agent-id="${to}"]`).boundingBox();
            const x = handle.x + handle.width / 2;
            const y = handle.y + handle.height / 2;
            const targetY = next.y + next.height / 2;
            let release;
            if (viewport.width === 393) {
                const cdp = await page.context().newCDPSession(page);
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
                for (let step = 1; step <= 12; step++) {
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (targetY - y) * step / 12 }] });
                }
                release = async () => {
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                    await cdp.detach();
                };
            } else {
                await page.mouse.move(x, y);
                await page.mouse.down();
                await page.mouse.move(x, targetY, { steps: 12 });
                release = () => page.mouse.up();
            }
            await expect(page.locator('.ui-sortable-helper')).toHaveCount(1);
            return release;
        }

        test('creates the sortable only when a grip is pressed', async ({ page }) => {
            const hasSortable = () => page.evaluate(() => window.$('#ica--tracker-panel .ica--tpanel-body').sortable('instance') !== undefined);
            expect(await hasSortable()).toBe(false);
            await page.evaluate(() => renderPanel());
            expect(await hasSortable()).toBe(false);
            const release = await startDrag(page);
            expect(await hasSortable()).toBe(true);
            await release();
            await expect.poll(() => page.evaluate(() => window.saveCalls)).toEqual([['b', 'a', 'c']]);
        });

        test('redraws only the sections whose markup changed', async ({ page }) => {
            const kept = await page.evaluate(() => {
                const before = [...window.document.querySelectorAll('.ica--tpanel-agent')];
                const body = window.document.querySelector('.ica--tpanel-body');
                window.buildPanelHtml = (build => () => build().replace(
                    /(data-agent-id="b">[\s\S]*?<div class="test-content">)Saved result/,
                    '$1Changed result',
                ))(window.buildPanelHtml);
                renderPanel();
                const after = [...window.document.querySelectorAll('.ica--tpanel-agent')];
                return {
                    body: window.document.querySelector('.ica--tpanel-body') === body,
                    sections: after.map((node, index) => node === before[index]),
                    text: after.map(node => node.querySelector('.test-content').textContent),
                };
            });
            expect(kept).toEqual({
                body: true,
                sections: [true, false, true],
                text: ['Saved result', 'Changed result', 'Saved result'],
            });
            const release = await startDrag(page, 'b', 'a');
            await release();
            await expect.poll(() => page.evaluate(() => window.saveCalls)).toEqual([['b', 'a', 'c']]);
        });

        test('keeps the dropped order after saving and rendering again', async ({ page }) => {
            const release = await startDrag(page);
            await release();
            await expect.poll(() => page.evaluate(() => window.saveCalls)).toEqual([['b', 'a', 'c']]);
            await page.evaluate(() => window.finishSave());
            await expect.poll(() => page.evaluate(() => window.savedOrder)).toEqual(['b', 'a', 'c']);
            await page.evaluate(() => renderPanel());
            expect(await page.locator('.ica--tpanel-agent').evaluateAll(nodes => nodes.map(node => node.dataset.agentId))).toEqual(['b', 'a', 'c']);
        });

        test('defers result refreshes during a drag and its pending save', async ({ page }) => {
            const release = await startDrag(page);
            await page.evaluate(() => {
                window.resultText = 'New result';
                refreshCompanionPanel();
            });
            await expect(page.locator('.ui-sortable-helper')).toHaveCount(1);
            await release();
            await expect.poll(() => page.evaluate(() => window.saveCalls)).toEqual([['b', 'a', 'c']]);
            await page.evaluate(() => refreshCompanionPanel());
            expect(await page.locator('.ica--tpanel-agent').evaluateAll(nodes => nodes.map(node => node.dataset.agentId))).toEqual(['b', 'a', 'c']);
            await page.evaluate(() => window.finishSave());
            await expect(page.locator('.test-content').first()).toHaveText('New result');
            expect(await page.locator('.ica--tpanel-agent').evaluateAll(nodes => nodes.map(node => node.dataset.agentId))).toEqual(['b', 'a', 'c']);
        });

        test('serialises repeated drops without restoring the earlier order', async ({ page }) => {
            const releaseFirst = await startDrag(page);
            await releaseFirst();
            await expect.poll(() => page.evaluate(() => window.saveCalls.length)).toBe(1);
            const releaseSecond = await startDrag(page, 'b', 'a');
            await releaseSecond();
            expect(await page.evaluate(() => window.saveCalls.length)).toBe(1);
            await page.evaluate(() => window.finishSave());
            await expect.poll(() => page.evaluate(() => window.saveCalls)).toEqual([['b', 'a', 'c'], ['a', 'b', 'c']]);
            expect(await page.locator('.ica--tpanel-agent').evaluateAll(nodes => nodes.map(node => node.dataset.agentId))).toEqual(['a', 'b', 'c']);
            await page.evaluate(() => window.finishSave());
            await expect.poll(() => page.evaluate(() => window.savedOrder)).toEqual(['a', 'b', 'c']);
        });

        test('reports a failed save and allows another drag', async ({ page }) => {
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.evaluate(() => { window.rejectSave = true; });
            const release = await startDrag(page);
            await release();
            await expect.poll(() => page.evaluate(() => window.saveCalls.length)).toBe(1);
            await page.evaluate(() => window.finishSave());
            await expect.poll(() => page.evaluate(() => window.saveError)).toContain('Could not save');
            expect(await page.locator('.ica--tpanel-agent').evaluateAll(nodes => nodes.map(node => node.dataset.agentId))).toEqual(['a', 'b', 'c']);
            await page.evaluate(() => { window.rejectSave = false; });
            const releaseRetry = await startDrag(page);
            await releaseRetry();
            await expect.poll(() => page.evaluate(() => window.saveCalls.length)).toBe(2);
            await page.evaluate(() => window.finishSave());
            await expect.poll(() => page.evaluate(() => window.savedOrder)).toEqual(['b', 'a', 'c']);
            expect(errors).toEqual([]);
        });
    });
}
