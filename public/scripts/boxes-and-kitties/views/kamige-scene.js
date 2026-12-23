import { h, sectionTitle } from '../ui.js';
import { createReader } from '../components/kamige-reader.js';

/** Decisions and Move on roll no dice, so their cards show words only. */
const PLAIN_KINDS = new Set(['decision', 'scene-on']);

function plain(node, choice) {
    const card = node.matches('.bk-plaque') ? node : node.querySelector('.bk-plaque');
    const locked = card.dataset.bkState === 'locked';
    card.classList.add('bk-plaque-plain');
    card.replaceChildren(...[
        h('span', { class: 'bk-plaque-text', text: choice.text }),
        locked ? h('span', { class: 'bk-locked', text: 'Locked' }) : null,
    ].filter(Boolean));
    card.setAttribute('aria-label', choice.text);
    card.removeAttribute('title');
    return node;
}

/**
 * The Choices page of a kamige scene, top to bottom: the decision, the people
 * present, the checked actions, then Move on.
 * @param {{state: object, primary: object[], nodes: HTMLElement[], talkRow?: HTMLElement|null}} parts
 *   nodes[i] is the card drawn for primary[i]
 */
export function sceneChoices({ state, primary, nodes, talkRow = null }) {
    const cards = kinds => primary.flatMap((choice, index) => (kinds(choice.kind) ? [PLAIN_KINDS.has(choice.kind) ? plain(nodes[index], choice) : nodes[index]] : []));
    const group = (label, list) => (list.length ? h('div', { class: 'bk-plaques', role: 'group', 'aria-label': label }, list) : null);
    const decisions = cards(kind => kind === 'decision');
    return [
        sectionTitle((decisions.length && state.kamige.decision?.prompt) || 'What do you do?'),
        group('Your answer', decisions),
        talkRow,
        group('Actions', cards(kind => !PLAIN_KINDS.has(kind))),
        group('Move on', cards(kind => kind === 'scene-on')),
    ].filter(Boolean);
}

/**
 * Shows which card a typed sentence belongs to. Typing it changed nothing, so
 * the card is marked and focused, with the reason in words above it.
 * @param {HTMLElement} box the Choices page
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

/** Puts the reader row under the story pages and moves their Log button into it. */
export function mountReader(host, root) {
    const reader = createReader({ host, root, logButton: host.querySelector('.bk-relog-btn') });
    host.append(reader.element);
    return reader;
}
