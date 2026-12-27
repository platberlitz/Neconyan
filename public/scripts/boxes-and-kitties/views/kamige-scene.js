import { button, h, sectionTitle } from '../ui.js';
import { mountMore } from '../components/kamige-more.js';
import { createReader } from '../components/kamige-reader.js';
import { closedStory } from './kamige-bonds.js';

export { mountBonds } from './kamige-bonds.js';

/**
 * The hearing's part of the page. Its code loads only once a scene offers a
 * hearing or asks a question, so a story without either never asks for it.
 */
export function createHearing(options) {
    let hearing = null;
    let loading = null;
    let waiting = null;
    const parts = () => options.view().state.kamige || {};

    function load() {
        // Safari never asks again for a file that failed inside another one, so each is asked for by itself.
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

/**
 * The Choices page of a kamige scene, top to bottom: a hearing or a question,
 * the decision, the people present, the checked actions, then Move on.
 * @param {{state: object, primary: object[], nodes: HTMLElement[], talkRow?: HTMLElement|null, hearing?: object}} parts
 *   nodes[i] is the card drawn for primary[i]
 */
export function sceneChoices({ state, primary, nodes, talkRow = null, hearing = null }) {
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
        talkRow,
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

/** Puts the reader row under the story pages and moves their Log button into it. */
export function mountReader(host, root, tools) {
    const reader = createReader({ host, root, logButton: host.querySelector('.bk-relog-btn'), tools });
    const more = mountMore(host, root);
    host.append(reader.element);
    return { ...reader, destroy: () => { more.destroy(); reader.destroy(); } };
}
