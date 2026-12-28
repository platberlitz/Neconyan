import { button, h, sectionTitle } from '../ui.js';
import { mountMore } from '../components/kamige-more.js';
import { createReader } from '../components/kamige-reader.js';
import { closedStory } from './kamige-bonds.js';

export { mountBonds } from './kamige-bonds.js';

export function createHearing(options) {
    let hearing = null;
    let loading = null;
    let waiting = null;
    const parts = () => options.view().state.kamige || {};

    function load() {
        // Safari never asks again for a file that failed inside another one: each is asked for alone.
        loading ??= Promise.all([import('../api-play.js'), import('../components/present-picker.js'), import('../shared/lead-labels.js')])
            .then(() => import('./kamige-testimony.js')).then(module => {
                hearing = module.createHearing(options);
                const node = waiting && hearing.draw(waiting.page);
                if (node) waiting.host.replaceWith(node);
                else waiting?.host.remove();
            }).catch(() => {
                loading = null;
                waiting?.host.setAttribute('aria-busy', 'false');
                waiting?.host.replaceChildren(
                    h('p', { class: 'bk-hearing-notice', role: 'status', text: 'The hearing could not load. Check your connection and try again.' }),
                    button('Try again', { iconName: 'fa-rotate-right', className: 'bk-hearing-again', onclick: again }),
                );
            });
    }

    function again() {
        waiting.host.setAttribute('aria-busy', 'true');
        waiting.host.replaceChildren();
        load();
    }

    return {
        draw(page) {
            if (hearing) return hearing.draw(page);
            const { testimony, deduction, verdict } = parts();
            if (!testimony && !deduction && !verdict) return null;
            waiting = { page, host: h('section', { class: 'bk-hearing', 'aria-busy': 'true' }) };
            load();
            return waiting.host;
        },
        /** True while the hearing or a question heads the page by itself. */
        leads: () => parts().testimony?.open === true || Boolean(parts().deduction),
        refresh: () => hearing?.refresh(),
    };
}

/** Decisions, a hearing and Move on roll no dice, so their cards show words only. */
const PLAIN_KINDS = new Set(['decision', 'hearing', 'scene-on']);
const isPlain = choice => PLAIN_KINDS.has(choice.kind) || choice.hearing?.route === 'costly';

function plain(node, choice) {
    const card = node.matches('.bk-plaque') ? node : node.querySelector('.bk-plaque');
    const locked = card.dataset.bkState === 'locked';
    const { route, price } = choice.hearing || {};
    const terms = route === 'costly' ? ['Always works, with no roll.', price ? `Costs you: ${price}.` : ''].filter(Boolean).join(' ') : '';
    card.classList.add('bk-plaque-plain');
    card.replaceChildren(...[
        h('span', { class: 'bk-plaque-text' }, [h('span', { text: choice.text }), terms ? h('span', { class: 'bk-plaque-terms', text: terms }) : null].filter(Boolean)),
        locked ? h('span', { class: 'bk-locked', text: 'Locked' }) : null,
    ].filter(Boolean));
    card.setAttribute('aria-label', [choice.text, terms].filter(Boolean).join('. '));
    card.removeAttribute('title');
    return node;
}

/** nodes[i] is the card for primary[i]. */
export function sceneChoices({ state, primary, nodes, talkRow = null, hearing = null, reader = null }) {
    const cards = kinds => primary.flatMap((choice, index) => (kinds(choice.kind) && choice.kind !== 'press' ? [isPlain(choice) ? plain(nodes[index], choice) : nodes[index]] : []));
    const group = (label, list) => (list.length ? h('div', { class: 'bk-plaques', role: 'group', 'aria-label': label }, list) : null);
    const decisions = cards(kind => kind === 'decision');
    const box = hearing?.draw({ primary, nodes });
    const { scene, bonds = [] } = state.kamige;
    const closed = decisions.length && scene?.kind === 'route-lock' ? bonds.filter(bond => scene.present.includes(bond.npc)) : [];
    return [
        box,
        hearing?.leads() ? null : sectionTitle((decisions.length && state.kamige.decision?.prompt) || 'What do you do?'),
        ...closed.map(bond => closedStory(state, bond, true)).filter(Boolean).map(text => h('p', { class: 'bk-quiet bk-route-closed', text })),
        group('Your answer', decisions),
        group('Hearing', cards(kind => kind === 'hearing')),
        reader?.talkRow(talkRow) ?? talkRow,
        group('Actions', cards(kind => !PLAIN_KINDS.has(kind))),
        group('Move on', cards(kind => kind === 'scene-on')),
    ].filter(Boolean);
}

/**
 * Shows which card a typed sentence belongs to. Typing it changed nothing, so
 * the card is marked and focused, with the reason in words above it.
 * @param {{text: string, choiceId?: string}} pointed
 */
export function pointTo(box, pointed) {
    const note = h('p', { class: 'bk-kamige-pointer', id: 'bk-kamige-pointer', role: 'status', text: pointed.text });
    const card = pointed.choiceId ? [...box.querySelectorAll('button[data-choice-id]')].find(node => node.dataset.choiceId === pointed.choiceId) : null;
    if (!card) return void box.prepend(note);
    card.parentNode.insertBefore(note, card);
    card.dataset.bkPointed = 'true';
    card.setAttribute('aria-describedby', note.id);
    card.focus({ preventScroll: true });
}

/** The strip of a kamige counts chapters where a campaign counts acts. */
export function nameChapter(strip, chapter, turn, round) {
    strip.textContent = round
        ? `Chapter ${chapter} · Round ${Number(round.round) || 1} of ${Number(round.maxRounds) || 10}`
        : `Chapter ${chapter} · Turn ${Number(turn) || 1}`;
}

export function mountReader(host, root, tools) {
    const reader = createReader({ host, root, logButton: host.querySelector('.bk-relog-btn'), tools });
    const more = mountMore(host, root);
    host.append(reader.element);
    let chat = null;
    let overflow = null;
    let destroyed = false;

    async function openParty(trigger, visit) {
        if (chat) return;
        trigger.disabled = true;
        try {
            const { openPartyChat } = await import('./kamige-party-chat.js');
            if (destroyed || !trigger.isConnected || tools.view().state.kamige?.myParty?.visit !== visit) return;
            reader.pause();
            chat = openPartyChat({
                ...tools, root, visit,
                onClose: () => {
                    chat = null;
                    if (destroyed) return;
                    reader.resume();
                    root.querySelector('.bk-my-party')?.focus({ preventScroll: true });
                },
            });
        } catch {
            tools.say('My party could not load. Try again.');
        } finally {
            trigger.disabled = false;
        }
    }

    return {
        ...reader,
        refreshParty: () => chat?.refresh(),
        talkRow(row) {
            overflow?.destroy();
            const { visit, roster } = tools.view().state.kamige?.myParty || {};
            if (!row && !roster?.length) return null;
            row ??= h('div', { class: 'bk-talk-row', role: 'group', 'aria-label': 'Talk' });
            const travellers = [...row.querySelectorAll('[data-bk-traveller]')];
            if (travellers.length > 3) {
                const scroller = h('div', { class: 'bk-kamige-travellers', role: 'group', 'aria-label': 'Travelling companions' }, travellers);
                const bar = h('div', { class: 'bk-pager-bar' });
                const box = h('div', {}, [scroller, bar]);
                row.append(box);
                overflow = mountMore(box, root, scroller);
            }
            if (roster?.length) {
                const trigger = button('My party', {
                    className: 'bk-talk-chip bk-my-party', iconName: 'fa-comments', 'aria-haspopup': 'dialog',
                    onclick: () => openParty(trigger, visit),
                });
                row.prepend(trigger);
            }
            return row;
        },
        destroy() {
            destroyed = true;
            chat?.close();
            overflow?.destroy();
            more.destroy();
            reader.destroy();
        },
    };
}
