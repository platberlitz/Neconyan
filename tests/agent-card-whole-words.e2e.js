/* global window, document, NodeFilter */
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const TEMPLATES = new URL('../public/scripts/extensions/in-chat-agents/templates/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, TEMPLATES), 'utf8'));
const THEMES = '/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/';

const CARDS = {
    relationship: {
        template: { ...read('index.json').find(template => template.id === 'tpl-relationship-tracker'), regexScripts: read('regex-bundles.json')['tpl-relationship-tracker'] },
        word: 'Acquaintance',
        content: [
            '[METER|Ryuunosuke|Acquaintance|💛 SHIFTING|🌅 WARMING]',
            'route: 🌱 Slow Burn',
            'path: Noticed > Acquaintance > Familiar',
            'heart: Leaves the seat by the window free.',
            'trust: Hands over the ledger.',
            'want: One honest answer about the harbour.',
            'guard: Says nothing about the key.',
            'likes: the seat by the window',
            'dislikes: the draught from the door',
            'tell: Looks at the door before answering.',
            'unsaid: Stay until the tide turns.',
            'memory: This evening: one umbrella shared for six streets.',
            'date: a walk along the sea wall at dawn',
            'turn: The cup was already poured.',
            'next: an answer about the key',
            '[/METER]',
        ].join('\n'),
    },
    stats: {
        template: read('user-based-stats-generator.json'),
        word: 'USER_STATS.exe',
        content: '[USER_STATS]\nName: Kris\nLevel: 2\n\n**Core Attributes**\n- Strength: 4\n- Luck: 7\n[/USER_STATS]',
    },
    'level-up': {
        template: read('level-up-companion.json'),
        word: 'LEVEL_UP.exe',
        content: '[LEVEL_UP]\nLevel: 3\nReason: Opened the harbour office.\n\nSkill Growth:\n- Insight: +6, now 61/100\n[/LEVEL_UP]',
    },
    map: {
        template: read('visual-map-companion.json'),
        word: 'Tavern',
        content: 'map-start|Harbour at dusk|Rain easing\nplace|Tavern|here|building|Warm and crowded\npin|Kris|By the hearth|Drying a coat\nplace|Docks|east|water|Quiet after sunset\npin|Miruku|Beside the boat|Checking the ropes\nmap-end',
    },
};

for (const phone of [true, false]) {
    test(`agent cards keep their words whole and the compass complete on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(120000);
        const account = await app.account({ phone });
        const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: { ch_name: 'Miruku' } });
        expect(created.ok()).toBe(true);
        const page = await account.open({ workspace: false });
        await page.evaluate(async avatar => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        }, await created.text());
        await expect(page.locator('#send_textarea')).toBeVisible();
        const card = page.locator('#chat .ica--companion-card[data-agent-id="whole-words"]');
        const faults = [];

        for (const theme of [null, 'obsidian-ink']) {
            for (const [name, { template, word, content }] of Object.entries(CARDS)) {
                await page.evaluate(async ({ template, theme, content, base }) => {
                    const core = await import('/script.js');
                    const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                    let regexScripts = template.regexScripts;
                    if (theme) {
                        const { buildAgentScripts } = await import(`${base}build.js`);
                        const { getTheme } = await import(`${base}themes/index.js`);
                        regexScripts = buildAgentScripts(template.id, regexScripts, getTheme(theme), {}, 'preview').scripts;
                    }
                    const format = template.companion?.format ?? 'html';
                    await store.saveAgent({ ...template, id: 'whole-words', sourceTemplateId: template.id, enabled: true, regexScripts,
                        companion: { ...template.companion, format, displayMode: 'card' } });
                    core.chat.splice(0, core.chat.length, {
                        name: 'Miruku', is_user: false, is_system: false, mes: 'Rain ticks against the glass.', send_date: new Date().toISOString(),
                        extra: { inChatAgentCompanionResults: { 'whole-words': {
                            status: 'done', content, agentName: template.name, format, displayMode: 'card',
                        } } },
                    });
                    await core.printMessages();
                    await window.SillyTavern.getContext().eventSource.emit('in_chat_agent_companion_results_updated', { messageIndex: 0 });
                }, { template, theme, content, base: THEMES });
                await expect(card).toBeVisible();
                await card.evaluate(element => element.querySelectorAll('details').forEach(details => { details.open = true; }));
                if (!theme) await expect(card).toContainText(word);

                for (const scale of [1, 1.4]) {
                    const found = await card.evaluate((element, scale) => {
                        document.documentElement.style.setProperty('--fontScale', scale);
                        const broken = [];
                        const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                        while (texts.nextNode()) {
                            for (const word of texts.currentNode.data.matchAll(/\S+/g)) {
                                const range = document.createRange();
                                range.setStart(texts.currentNode, word.index);
                                range.setEnd(texts.currentNode, word.index + word[0].length);
                                const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
                                if (new Set(rects.map(rect => Math.round(rect.top))).size > 1) broken.push(`split ${word[0]}`);
                            }
                        }
                        for (const letter of element.querySelectorAll('svg text')) {
                            // Capitals are about 0.7 of the font size tall.
                            const top = Number(letter.getAttribute('y')) - 0.7 * Number(letter.getAttribute('font-size'));
                            if (top < letter.ownerSVGElement.viewBox.baseVal.y) broken.push(`compass ${letter.textContent} is cut off`);
                        }
                        return broken;
                    }, scale);
                    faults.push(...found.map(fault => `${theme ?? 'stock'}, ${name}, x${scale}, ${fault}`));
                    if (!theme) {
                        const target = name === 'relationship' ? card.getByText('Acquaintance', { exact: false }).last() : name === 'map' ? card.locator('svg text').last() : card.getByText(word).first();
                        await target.evaluate(node => node.scrollIntoView({ block: 'center' }));
                        await page.screenshot({ path: `../screenshots/agent-cards-${phone ? 'phone' : 'desktop'}-${name}-${scale === 1 ? 'normal' : 'large'}-${process.env.NECONYAN_SCREENSHOT_PHASE || 'after'}.png`, scale: 'css' });
                    }
                }
                await page.evaluate(() => document.documentElement.style.setProperty('--fontScale', 1));
            }
        }

        if (process.env.NECONYAN_SCREENSHOT_PHASE) console.log(faults.join('\n'));
        expect(faults).toEqual([]);
    });
}
