/* global document, window, getComputedStyle, NodeFilter */
import { expect } from '@playwright/test';
import { isolateSettingsSaves } from './chat-scroll-regression-helpers.js';

const LONG_WORD = 'Harbourmaster'.repeat(9);
export const steps = (count, word) => Array.from({ length: count }, (_, i) => `${word} ${i + 1}`).join('; ');
export const quest = ({ status = '📜 ACTIVE', title, giver, goal = 'Settle the matter before the tide turns.', done = 'none', left = 'none', outcome = 'pending' }) =>
    `[QUEST|${status}|${title}|${giver}]\ngoal: ${goal}\ndone: ${done}\nleft: ${left}\noutcome: ${outcome}\n[/QUEST]`;

export const LOGS = {
    thirteen: { count: ['8/13', '1/3'], text: [
        quest({ title: 'Find the captain and learn where the ledger went after the storm', giver: 'Kris', done: steps(8, 'Checked berth'), left: steps(5, 'Ask at pier') }),
        quest({ title: 'Carry the lamp oil up to the old lighthouse before dark', giver: 'Ryuunosuke', done: 'Bought the oil', left: 'Climb the stairs; Light the lamp' }),
    ].join('\n\n') },
    sixteen: { count: ['9/16', '8/14'], text: [
        quest({ title: 'Check every lantern on the northern pier', giver: 'Kris', done: steps(9, 'Checked lantern'), left: steps(7, 'Check lantern') }),
        quest({ title: 'Sort the post', giver: 'Miruku', done: steps(8, 'Sorted bag'), left: steps(6, 'Sort bag') }),
    ].join('\n\n') },
    many: { count: ['12/25', '20/23', '3/25'], text: [
        quest({ title: 'Search every berth', giver: 'Makiri', done: steps(12, 'Searched berth'), left: steps(13, 'Search berth') }),
        quest({ status: '✅ FINISHED', title: 'Count the crates', giver: 'Fran', done: steps(20, 'Counted crate'), left: 'Sign the list; Lock the shed; Hand back the key', outcome: 'Every crate accounted for.' }),
        quest({ status: '❌ FAILED', title: 'Mend the nets', giver: 'Coco', done: 'Found twine; Cut the knots; Dried the nets', left: steps(22, 'Mend net'), outcome: 'The boats left first.' }),
    ].join('\n\n') },
    // The card holds 24 marks for each list, so past that it lists the rest and shows no number.
    beyond: { count: ['no count'], text: quest({ title: 'Sort every letter', giver: 'Asa', done: steps(3, 'Sorted letter'), left: steps(40, 'Sort letter') }) },
    long: { count: ['1/2', '0/1'], text: [
        quest({ title: `Bring back ${LONG_WORD} and everything else that was on the shelf`, giver: 'The keeper of the lighthouse at the far end of the northern pier', goal: `Reach ${LONG_WORD} before the watch changes at midnight.`, done: `Wrote to ${LONG_WORD}`, left: `Knock at the door of the office beside the harbour wall and ask for ${LONG_WORD}` }),
        quest({ status: `ON HOLD ${LONG_WORD}`, title: LONG_WORD, giver: LONG_WORD, goal: LONG_WORD, left: LONG_WORD, outcome: LONG_WORD }),
    ].join('\n\n') },
};

/** Everything a person could see leaving a card or its panel, and the parts of the heading that must stay. */
export function measure(holder) {
    const faults = [], counts = [];
    const outer = holder.getBoundingClientRect();
    for (const card of holder.querySelectorAll('details')) {
        const box = card.getBoundingClientRect();
        if (!box.width || !box.height) faults.push('a card is hidden');
        const name = card.querySelector('.custom-ql-title')?.textContent.slice(0, 18) ?? card.textContent.trim().slice(0, 18);
        if (box.left < -1 || box.right > window.innerWidth + 1) faults.push(`${name}: card leaves the window`);
        if (box.right > outer.right + 1 || box.left < outer.left - 1) faults.push(`${name}: card leaves its panel`);
        for (const element of card.querySelectorAll('*')) {
            const rect = element.getBoundingClientRect();
            if (!rect.width || !element.checkVisibility() || getComputedStyle(element).visibility === 'hidden') continue;
            if (rect.right > box.right + 1 || rect.left < box.left - 1) faults.push(`${name}: ${element.className || element.tagName} leaves the card by ${Math.round(Math.max(rect.right - box.right, box.left - rect.left))}px`);
        }
        const walk = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        for (let node; (node = walk.nextNode());) {
            // A closed card keeps its body out of sight; it is measured once it is open.
            if (node.parentElement.closest('style') || !node.parentElement.checkVisibility()) continue;
            for (const word of node.data.matchAll(/\S+/g)) {
                const range = document.createRange();
                range.setStart(node, word.index);
                range.setEnd(node, word.index + word[0].length);
                const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
                if (rects.some(rect => rect.right > box.right + 1 || rect.left < box.left - 1)) faults.push(`${name}: "${word[0].slice(0, 20)}" leaves the card`);
                // Only a word wider than the whole card may break.
                const fits = rects.reduce((width, rect) => width + rect.width, 0) < box.width - 24;
                if (fits && new Set(rects.map(rect => Math.round(rect.top))).size > 1) faults.push(`${name}: "${word[0]}" is split`);
            }
        }
        const head = card.querySelector('.custom-ql-meta');
        if (!head) continue;
        const title = card.querySelector('.custom-ql-title').getBoundingClientRect();
        const state = card.querySelector('.custom-ql-state');
        const from = card.querySelector('.custom-ql-from').getBoundingClientRect();
        if (!state.innerText.trim()) faults.push(`${name}: no state word`);
        const beside = state.innerText.trim() && Math.abs(state.getBoundingClientRect().top - from.top) < 6;
        if (!beside && Math.abs(from.left - title.left) > 1) faults.push(`${name}: "From" is ${Math.round(from.left - title.left)}px off the title`);
        const inner = card.querySelector('.custom-ql-head').getBoundingClientRect();
        for (const part of card.querySelectorAll('.custom-ql-pips, .custom-ql-pips *, .custom-ql-from, .custom-ql-state')) {
            if (part.getBoundingClientRect().right > inner.right + 1) faults.push(`${name}: ${part.className} runs under the arrow`);
        }
        const shown = [...card.querySelectorAll('.custom-ql-pips i')].filter(pip => getComputedStyle(pip).display !== 'none');
        const count = card.querySelector('.custom-ql-count');
        const done = shown.filter(pip => pip.classList.contains('custom-ql-pd')).length;
        counts.push(count?.getBoundingClientRect().width > 8 ? `${done}/${shown.length}` : 'no count');
    }
    if (holder.scrollWidth > holder.clientWidth + 1) faults.push('the panel scrolls sideways');
    return { faults: [...new Set(faults)], counts };
}

/** A page of the given width with an open chat. close() removes the agents and the character again. */
export async function openQuestPage(browser, width, id, prepare = () => {}) {
    const phone = width < 1000;
    const context = await browser.newContext({ viewport: { width, height: phone ? 852 : 900 }, hasTouch: phone, isMobile: phone, serviceWorkers: 'block', reducedMotion: 'reduce' });
    const page = await context.newPage();
    let avatar;
    const close = async () => {
        await page.evaluate(async id => {
            const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            for (const agentId of [id, `${id}-note`]) await store.deleteAgent(agentId);
        }, id).catch(() => {});
        if (avatar) {
            await page.evaluate(async avatar => fetch('/api/characters/delete', { method: 'POST', headers: (await import('/script.js')).getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar, delete_chats: true }) }), avatar).catch(() => {});
        }
        await context.close();
    };
    try {
        await isolateSettingsSaves(page, settings => {
            settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
            prepare(settings);
        });
        await page.goto('/');
        await page.waitForFunction(() => window.NeconyanShell && document.body.classList.contains('neconyan-rail-ready'));
        await expect(page.locator('#ica--run-status')).not.toHaveText('Loading your agents...');
        // Without an open chat the welcome page hides every message and note.
        avatar = await page.evaluate(async () => {
            const core = await import('/script.js');
            const response = await fetch('/api/characters/create', { method: 'POST', headers: core.getRequestHeaders(), body: JSON.stringify({ ch_name: 'Miruku' }) });
            const avatar = await response.text();
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
            return avatar;
        });
        await expect(page.locator('#send_textarea')).toBeVisible();
    } catch (error) {
        await close();
        throw error;
    }
    return { page, close };
}

/** Draws one log in a message, in a note card and in the side panel. With refs the message follows its agent's present card. */
export async function drawQuests(page, { id, content, refs = false }) {
    await page.evaluate(async ({ id, content, refs }) => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        const base = '/scripts/extensions/in-chat-agents/templates/';
        const [template, bundles] = await Promise.all(['quest-log.json', 'regex-bundles.json'].map(file => fetch(base + file).then(response => response.json())));
        const regexScripts = bundles[template.id];
        for (const [agentId, displayMode] of [[id, 'panel'], [`${id}-note`, 'card']]) {
            await store.saveAgent({ ...template, id: agentId, sourceTemplateId: template.id, enabled: true, execution: 'companion', regexScripts, companion: { ...template.companion, displayMode } });
        }
        const { buildRegexScriptRefsForAgent } = await import('/scripts/extensions/in-chat-agents/regex-snapshot-store.js');
        const result = { status: 'done', agentName: 'Quest Log', format: 'markdown', content };
        const core = await import('/script.js');
        core.chat.splice(0, core.chat.length, { name: 'Miruku', is_user: false, mes: `Rain ticks against the glass.\n\n${content}`, extra: {
            inChatAgents: refs ? { regexScriptRefs: buildRegexScriptRefsForAgent(id, regexScripts) } : { regexScripts },
            inChatAgentCompanionResults: { [id]: { ...result, displayMode: 'panel' }, [`${id}-note`]: { ...result, displayMode: 'card' } },
        } });
        await core.printMessages();
        const panel = await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js');
        panel.openCompanionPanel();
        panel.refreshCompanionPanel();
        (await import('/scripts/extensions/in-chat-agents/companion/companion-ui.js')).refreshCompanionCards();
    }, { id, content, refs });
}
