/* global window, document, getComputedStyle, DOMMatrix, NodeFilter */
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const template = JSON.parse(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/visual-map-companion.json', import.meta.url), 'utf8'));
const THEMES = '/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/';

const map = ({ here, far, unknown, people = true }) => [
    'map-start|Harbour at dusk|Rain easing',
    `place|${here}|here|building|Warm and crowded`,
    'pin|Kris|By the hearth|Drying a coat',
    'place|Docks|east|water|Quiet after sunset',
    'pin|Miruku|Beside the boat|Checking the ropes',
    ...far.flatMap((name, index) => [
        `place|${name}|far|building|Half a day on foot`,
        ...(people ? [`pin|${['Makiri', 'Ryuunosuke'][index]}|At the gate|Waiting for word from the harbour`] : []),
    ]),
    `place|${unknown}|unknown|building|Last seen before the rain`,
    ...(people ? ['pin|Ryuunosuke|Somewhere inside|Out of reach'] : []),
    'map-end',
].join('\n');

const LONG = ' behind the old harbour wall and the long row of shuttered winter storehouses, past the second bridge and the empty market square';
const UNBREAKABLE = 'Harbourmaster'.repeat(5);
const MAPS = {
    'one-line': map({ here: 'Tavern', far: ['Mill'], unknown: 'Cellar' }),
    'two-line': map({ here: `Tavern${LONG}`, far: [`Mill${LONG}`, `Lighthouse${LONG}`], unknown: `Cellar${LONG}` }),
    'empty places': map({ here: 'Tavern', far: ['Mill', 'Lighthouse'], unknown: 'Cellar', people: false }),
    'full row': [
        'map-start|Harbour at dusk|Rain easing',
        'place|Lighthouse|north|building|Lamp burning brightly',
        'pin|Fran|Upstairs|Polishing the lantern',
        'place|Storehouse|west|building|Shuttered since yesterday',
        'pin|Ryuunosuke|Against the doorway|Counting the barrels',
        'place|Tavern|here|building|Warm and crowded',
        'pin|Kris|By the hearth|Drying a coat',
        'place|Boatyard|east|water|Quiet after sunset',
        'pin|Miruku|Beside the boat|Checking the ropes',
        `place|${UNBREAKABLE}|far|building|Half a day on foot`,
        'pin|Makiri|At the gate|Waiting for word from the harbour',
        'place|Cellar|unknown|building|Last seen before the rain',
        'move|Ryuunosuke|Lighthouse|Storehouse',
        'map-end',
    ].join('\n'),
};

for (const phone of [true, false]) {
    test(`Visual Map labels leave room and words stay whole on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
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
        const cards = page.locator('#chat .ica--companion-card[data-agent-id="visual-map-labels"]');
        const measured = [];
        const faults = [];

        for (const theme of [null, 'obsidian-ink']) {
            for (const [name, content] of Object.entries(MAPS)) {
                await page.evaluate(async ({ template, theme, content, base }) => {
                    const core = await import('/script.js');
                    const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                    let regexScripts = template.regexScripts;
                    if (theme) {
                        const { buildAgentScripts } = await import(`${base}build.js`);
                        const { getTheme } = await import(`${base}themes/index.js`);
                        regexScripts = buildAgentScripts(template.id, regexScripts, getTheme(theme), {}, 'preview').scripts;
                    }
                    await store.saveAgent({ ...template, id: 'visual-map-labels', sourceTemplateId: template.id, enabled: true, regexScripts,
                        companion: { ...template.companion, displayMode: 'card' } });
                    core.chat.splice(0, core.chat.length, {
                        name: 'Miruku', is_user: false, is_system: false, mes: 'Rain ticks against the glass.', send_date: new Date().toISOString(),
                        extra: { inChatAgentCompanionResults: { 'visual-map-labels': {
                            status: 'done', content, agentName: 'Visual Map', format: template.companion.format, displayMode: 'card',
                        } } },
                    });
                    await core.printMessages();
                    await window.SillyTavern.getContext().eventSource.emit('in_chat_agent_companion_results_updated', { messageIndex: 0 });
                }, { template, theme, content, base: THEMES });
                await expect(cards.locator('[data-vm-d="unknown"]')).toBeVisible();

                for (const scale of [1, 1.4]) {
                    const places = await cards.evaluate((card, scale) => {
                        document.documentElement.style.setProperty('--fontScale', scale);
                        const px = value => parseFloat(value) || 0;
                        return [...card.querySelectorAll('[data-vm-d]')].flatMap(place => {
                            const label = getComputedStyle(place, '::before');
                            if (label.content === 'none') return [];
                            const extra = label.boxSizing === 'border-box' ? 0
                                : px(label.paddingTop) + px(label.paddingBottom) + px(label.borderTopWidth) + px(label.borderBottomWidth);
                            const bottom = place.getBoundingClientRect().top + px(getComputedStyle(place).borderTopWidth)
                                + px(label.top) + px(label.height) + extra;
                            const rects = [...place.querySelectorAll('*')].filter(element => element.matches('[class*="-ico"], [class*="-pin"], [class*="-name"]'))
                                .flatMap(element => {
                                    const range = document.createRange();
                                    range.selectNodeContents(element);
                                    return [element.getBoundingClientRect(), ...range.getClientRects()];
                                }).filter(rect => rect.height > 0);
                            const name = document.createRange();
                            name.selectNodeContents(place.querySelector('[class*="-name"]'));
                            return [{
                                where: place.getAttribute('data-vm-d'), label: label.content.replaceAll('"', ''),
                                room: +(Math.min(...rects.map(rect => rect.top)) - bottom).toFixed(1),
                                title: +(Math.min(...[...name.getClientRects()].map(rect => rect.top)) - bottom).toFixed(1),
                                lines: new Set([...name.getClientRects()].map(rect => Math.round(rect.top))).size,
                                fontSize: getComputedStyle(place).fontSize,
                            }];
                        });
                    }, scale);
                    const broken = await cards.evaluate((card, longest) => {
                        const found = [];
                        const sheet = card.querySelector('[class*="-sheet"]').getBoundingClientRect();
                        const outside = (rect, box) => rect.left < box.left - 1 || rect.right > box.right + 1 || rect.bottom > box.bottom + 1;
                        for (const box of card.querySelectorAll('[data-vm-d], [class$="-trail"]')) {
                            const edges = box.getBoundingClientRect();
                            const where = box.getAttribute('data-vm-d') ?? 'trail';
                            if (outside(edges, sheet)) found.push(`${where}: box leaves the map`);
                            const label = getComputedStyle(box, '::before');
                            if (box.hasAttribute('data-vm-d') && label.content !== 'none') {
                                const left = edges.left + box.clientLeft + parseFloat(label.left) + (label.transform === 'none' ? 0 : new DOMMatrix(label.transform).m41);
                                if (left < sheet.left || left + parseFloat(label.width) > sheet.right) found.push(`${where}: label leaves the map`);
                            }
                            const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
                            while (texts.nextNode()) {
                                for (const word of texts.currentNode.data.matchAll(/\S+/g)) {
                                    const range = document.createRange();
                                    range.setStart(texts.currentNode, word.index);
                                    range.setEnd(texts.currentNode, word.index + word[0].length);
                                    const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
                                    if (word[0].length < longest && new Set(rects.map(rect => Math.round(rect.top))).size > 1) found.push(`${where}: split ${word[0]}`);
                                    if (rects.some(rect => outside(rect, edges))) found.push(`${where}: ${word[0]} leaves its box`);
                                }
                            }
                        }
                        return found;
                    }, UNBREAKABLE.length);
                    faults.push(...broken.map(fault => `${theme ?? 'stock'}, ${name}, x${scale}, ${fault}`));
                    measured.push(...places.map(place => ({ theme: theme ?? 'stock', map: name, scale, ...place })));
                }
                await page.evaluate(() => document.documentElement.style.setProperty('--fontScale', 1));
                if (!theme) {
                    await cards.locator('[data-vm-d="here"]').evaluate(element => element.scrollIntoView({ block: 'start' }));
                    await page.screenshot({ path: `../screenshots/visual-map-labels-${phone ? 'phone' : 'desktop'}-${name.replace(' ', '-')}-${process.env.NECONYAN_SCREENSHOT_PHASE || 'after'}.png`, scale: 'css' });
                }
            }
        }

        if (process.env.NECONYAN_SCREENSHOT_PHASE) console.log([...faults, ...measured.map(place => JSON.stringify(place))].join('\n'));
        expect(new Set(measured.map(place => place.label))).toEqual(new Set(['You are here', 'Beyond the map', 'Whereabouts unknown']));
        expect(measured.filter(place => place.map === 'two-line' && place.lines < 2)).toEqual([]);
        expect(measured.filter(place => place.room < 2)).toEqual([]);
        expect(faults).toEqual([]);
    });
}
