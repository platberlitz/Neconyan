/* global document, getComputedStyle */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
    contrastProblems,
    findEncounter,
    goToSetupStep,
    layoutProblems,
    openAccount,
    openMode,
    openStudioTab,
    press,
    settle,
    useAccent,
    waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const SHOT_DIR = path.resolve(process.cwd(), '..', 'screenshots', 'batch2');
const PHASE = process.env.BK_BATCH2_PHASE || 'after';
const CAMPAIGN = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+(?:\?.*)?$/;
const STREAM = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+\/stream/;

function saveShotPath(name) {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    return path.join(SHOT_DIR, `${PHASE}-${name}.png`);
}

async function openStudio(page, tab, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await expect(page.locator(`${ROOT} .bk-menu`)).toBeVisible();
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 20000 });
    await openStudioTab(page, tab, phone);
}

async function seedLibraryCharacters(account, names) {
    for (const name of names) {
        const created = await account.context.request.post('/api/characters/create', {
            headers: account.headers,
            data: { ch_name: name, description: `${name} is a seasoned companion from the lantern docks.` },
        });
        expect(created.ok(), await created.text()).toBe(true);
    }
}

for (const vp of [
    { label: 'phone', phone: true },
    { label: 'desktop', phone: false },
]) {
    test(`Batch 2 (${vp.label}): Storybook Folio GM nameplate, mid-campaign length, large cast +N badge, Act 1 ally, and battle dialogue`, async ({ app }) => {
        test.setTimeout(240_000);
        const { account, page } = await openAccount(app, { phone: vp.phone, activeConnection: true });
        await seedLibraryCharacters(account, ['Maren Cole', 'Pip Halcyon', 'Rowan Pike', 'Tessa Quay']);
        const capturedPrompts = [];
        app.provider.mode.reply = body => {
            const prompt = (body.messages || []).map(m => String(m?.content || '')).join('\n');
            capturedPrompts.push(prompt);
            const content = [
                '@narrate (thinking): Fog rolls across Saltmere Quay as the lantern boats creak against the pilings.',
                '@say tam (pleased): Good, you brought the whole crew. My uncle\'s lantern still flickers out on the causeway.',
                '@aside (worried): Keep your coat buttoned; that tide looks hungrier than usual.',
            ].join('\n');
            return {
                id: `b2-${Date.now()}`,
                object: 'chat.completion',
                model: body.model,
                choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            };
        };
        await openMode(page);

        // 1. Outcome 5 + Outcome 4 in Setup: Act 1 ally preview, unlimited main characters & >3 warning across accents.
        await press(page, page.locator(`${ROOT} .bk-new-game`), vp.phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 30000 });
        const lanternCard = page.locator(`${ROOT} .bk-scn-card`, { hasText: 'The Lantern Below' });
        await expect(lanternCard).toBeVisible();
        await expect(lanternCard.locator('.bk-scn-ally')).toContainText('Tam Wren');
        await press(page, lanternCard, vp.phone);

        await goToSetupStep(page, 'character', vp.phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        const castDrawer = page.locator(`${ROOT} details.bk-setup-cast-drawer`);
        await press(page, castDrawer.locator('summary'), vp.phone);
        const seededNames = ['Maren Cole', 'Pip Halcyon', 'Rowan Pike', 'Tessa Quay'];
        for (const name of seededNames) {
            const row = page.locator(`${ROOT} .bk-cast-picker-row`, { hasText: name });
            await expect(row).toBeVisible({ timeout: 20000 });
            await row.locator('.bk-cast-picker-check').check();
            await expect(row.locator('.bk-cast-role-toggle')).toBeVisible({ timeout: 10000 });
            await press(page, row.locator('.bk-cast-role-toggle'), vp.phone);
        }
        const largeWarn = page.locator(`${ROOT} .bk-cast-large-warn`);
        await expect(largeWarn).toBeVisible();
        await expect(largeWarn).toContainText('state-of-the-art model');
        await expect(largeWarn).toContainText('Three fight in battle');
        await page.screenshot({ path: saveShotPath(`cast-warning-${vp.label}`) });

        // Check contrast of the large-cast warning under default, pale (Mint Glass), and dark (Plum Wine) accents.
        for (const accent of [
            { name: 'default', rgba: null },
            { name: 'pale', rgba: 'rgba(110,231,183,1)' },
            { name: 'dark', rgba: 'rgba(126,34,206,1)' },
        ]) {
            if (accent.rgba) await useAccent(page, accent.rgba);
            await settle(page);
            const bad = await contrastProblems(page, `${ROOT} .bk-cast-large-warn`);
            expect(bad, `${vp.label} ${accent.name} accent contrast on large-cast warning`).toEqual([]);
        }
        // Reset back to default Calico accent for remaining screenshots.
        await useAccent(page, 'rgba(217,119,6,1)');
        await settle(page);

        // Finish setup and verify Terms shows Act 1 ally + large-cast warning.
        await goToSetupStep(page, 'terms', vp.phone);
        await expect(page.locator(`${ROOT} .bk-setup-large-cast-warn`)).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('Tam Wren');

        // Accept terms and start campaign!
        await press(page, page.locator(`${ROOT} #bk-setup-accept`), vp.phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), vp.phone);
        await expect(page.locator(`${ROOT} .bk-table`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);

        // Verify opening prompt & rendered text include Tam Wren (Outcome 5) + all 4 main characters + +N table badge (Outcome 4).
        expect(capturedPrompts.some(p => p.includes('Tam Wren') && p.includes('Maren Cole') && p.includes('Tessa Quay')), 'Opening prompt must include Tam Wren and all 4 main characters').toBe(true);
        await expect(page.locator(`${ROOT} .bk-story`)).toContainText('Tam Wren');
        const moreBadge = page.locator(`${ROOT} .bk-strip-party-more`);
        await expect(moreBadge).toBeVisible();
        await expect(moreBadge).toContainText('+2');

        // 2. Storybook Folio GM nameplate overlap check (without notice).
        await openStudio(page, 'layout', vp.phone);
        await press(page, page.locator(`${ROOT} .bk-studio-preset`, { hasText: 'Storybook Folio' }), vp.phone);
        await settle(page);
        await press(page, page.locator(`${ROOT} .bk-studio-back`), vp.phone);
        await expect(page.locator(`${ROOT} .bk-table`)).toBeVisible({ timeout: 20000 });
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-craft', 'folio', { timeout: 20000 });
        await page.evaluate(() => {
            const notice = document.querySelector('#bk-root .bk-table-notice');
            if (notice) notice.replaceChildren();
        });
        await settle(page);
        await page.screenshot({ path: saveShotPath(`storybook-folio-${vp.label}`) });

        const folioCheck = await page.evaluate(() => {
            const caption = document.querySelector('#bk-root .bk-caption');
            const stageActors = document.querySelector('#bk-root .bk-stage-actors');
            if (!caption) return { found: false };
            const r = caption.getBoundingClientRect();
            const points = [
                [r.left + 4, r.top + r.height / 2],
                [r.left + r.width / 2, r.top + r.height / 2],
                [r.right - 4, r.top + r.height / 2],
            ];
            const hits = points.map(([x, y]) => {
                const top = document.elementFromPoint(x, y);
                const insideCaption = Boolean(top && (top === caption || caption.contains(top)));
                return { x: Math.round(x), y: Math.round(y), insideCaption, topClass: top?.className || top?.tagName || '' };
            });
            return {
                found: true,
                captionZ: getComputedStyle(caption).zIndex,
                actorsZ: stageActors ? getComputedStyle(stageActors).zIndex : 'none',
                rect: { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
                hits,
            };
        });
        expect(folioCheck.found).toBe(true);
        if (PHASE !== 'before') {
            for (const hit of folioCheck.hits) {
                expect(hit.insideCaption, `Storybook Folio (${vp.label}) GM nameplate hit covered by ${hit.topClass} (caption z=${folioCheck.captionZ}, actors z=${folioCheck.actorsZ})`).toBe(true);
            }
        }

        // 3. Outcome 1: Table Studio -> Notes -> Story & prose -> Campaign length dropdown.
        await openStudio(page, 'notes', vp.phone);
        const lengthField = page.locator(`${ROOT} [data-bk-field="campaign.length"]`);
        const lengthSelect = lengthField.locator('select');
        await expect(lengthSelect).toBeVisible({ timeout: 15000 });
        await expect(lengthSelect).toBeEnabled();
        await lengthSelect.selectOption('short');
        await expect(lengthField).toContainText('16-turn cap', { timeout: 15000 });
        await page.screenshot({ path: saveShotPath(`campaign-length-studio-${vp.label}`) });
        await press(page, page.locator(`${ROOT} .bk-studio-back`), vp.phone);
        await expect(page.locator(`${ROOT} .bk-table`)).toBeVisible({ timeout: 20000 });
        await expect(page.locator(`${ROOT} .bk-strip`)).toContainText('Doom 0 of 6');

        // 4. Outcome 6: Battle rendered spoken lines, speaker names & expressions on phone and desktop.
        const offered = await findEncounter(page, vp.phone);
        expect(offered, 'Expected an encounter offer during Act 1').toBe(true);
        const encBtn = page.locator(`${ROOT} .bk-encounter .bk-plaque`).first();
        await press(page, encBtn, vp.phone);
        const confirmBtn = page.locator(`${ROOT} .bk-confirm-move`);
        if (await confirmBtn.isVisible().catch(() => false)) {
            await press(page, confirmBtn, vp.phone);
        } else if (await encBtn.getAttribute('data-bk-confirm') === 'true') {
            await press(page, encBtn, vp.phone);
        }
        await expect(page.locator(`${ROOT}[data-bk-mode="battle"]`)).toBeVisible({ timeout: 30000 });
        await page.route(STREAM, route => route.abort());
        await page.route(CAMPAIGN, async route => {
            if (route.request().method() !== 'GET') return route.continue();
            const response = await route.fetch();
            const body = await response.json();
            if (body?.state?.mode === 'battle' && body.state.battle) {
                const foe = body.state.battle.actors.find(a => a.side === 'foe') || { id: 'foe-1', name: 'Harbour Cutthroat' };
                body.state.battle.lines = [
                    { tag: 'narrate', text: 'Lantern oil spits across the wet planks as blades cross.' },
                    { tag: 'say', speaker: 'tam', speakerName: 'Tam Wren', expression: 'smug', text: 'Keep your boots off my uncle\'s pier!' },
                    { tag: 'say', speaker: foe.id, speakerName: foe.name, expression: 'grim', text: 'Bold talk for a dock-rat with a boathook.' },
                ];
            }
            return route.fulfill({ response, json: body });
        });
        await openStudio(page, 'notes', vp.phone);
        await press(page, page.locator(`${ROOT} .bk-studio-back`), vp.phone);
        await expect(page.locator(`${ROOT}[data-bk-mode="battle"]`)).toBeVisible({ timeout: 20000 });
        await settle(page);

        const story = page.locator(`${ROOT} .bk-story`);
        await expect(story).toBeVisible();
        const nextBtn = page.locator(`${ROOT} .bk-page-next`);
        const seenSpeakers = [];
        let tookBattleShot = false;
        for (let step = 0; step < 3; step += 1) {
            const text = await story.innerText();
            const speakerAttr = await page.locator(`${ROOT} .bk-battle-speaker`).getAttribute('data-bk-expression').catch(() => null);
            const bubbleNames = await page.locator(`${ROOT} .bk-bubble-name`).allInnerTexts().catch(() => []);
            const bubbleExprs = await page.locator(`${ROOT} .bk-bubble-expr, ${ROOT} .bk-bubble-role`).allInnerTexts().catch(() => []);
            seenSpeakers.push({ text, speakerAttr, bubbleNames, bubbleExprs });
            if (text.includes('Tam Wren') && !tookBattleShot) {
                await page.screenshot({ path: saveShotPath(`battle-dialogue-${vp.label}`) });
                tookBattleShot = true;
            }
            if (await nextBtn.isVisible().catch(() => false) && await nextBtn.isEnabled().catch(() => false)) {
                await press(page, nextBtn, vp.phone);
                await settle(page);
            }
        }
        const combined = seenSpeakers.map(s => s.text).join('\n');
        const allBubbleNames = seenSpeakers.flatMap(s => s.bubbleNames);
        expect(combined).toContain('Tam Wren');
        expect(combined).toContain('Keep your boots off my uncle\'s pier!');
        expect(combined).toContain('Bold talk for a dock-rat with a boathook.');
        expect(allBubbleNames.some(n => n.includes('Tam Wren'))).toBe(true);
        expect(seenSpeakers.some(s => s.speakerAttr === 'smug') || combined.toLowerCase().includes('smug')).toBe(true);
        expect(seenSpeakers.some(s => s.speakerAttr === 'grim') || combined.toLowerCase().includes('grim')).toBe(true);

        const problems = await layoutProblems(page);
        expect(problems, `Battle dialogue layout problems (${vp.label})`).toEqual([]);
    });
}
