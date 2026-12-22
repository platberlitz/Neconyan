/**
 * The page Story Mode opens on while the open chat is not a story: start a new
 * story, continue a saved one, or turn this chat into one. It takes the chat's
 * place in #sheld until one of those happens or another mode is chosen, so
 * picking Story Mode never changes a chat by itself.
 */
import { button, h } from './dom.js';

export const START_CLASS = 'sbstory-start';
const PANEL_ID = 'sbstory-start-panel';

let panel = null;
let handlers = null;
let ticket = 0;

/** Whether the start page is on screen in place of the chat. */
export function isStartPanelShown() {
    return Boolean(panel?.isConnected) && document.body.classList.contains(START_CLASS);
}

/**
 * Shows the start page, or draws it again for the chat now open.
 * `nextHandlers`: { describe(), startNew(), turnIntoStory(), chooseCharacter(), listStories(), openStory(item) }.
 */
export function showStartPanel(nextHandlers) {
    handlers = nextHandlers;
    const sheld = document.getElementById('sheld');
    if (!sheld) return false;
    if (!panel) {
        panel = h('section', 'sbstory-start-panel', '', { id: PANEL_ID, 'aria-labelledby': 'sbstory-start-title' });
    }
    if (panel.parentElement !== sheld) {
        const chat = document.getElementById('chat');
        if (chat?.parentElement === sheld) chat.before(panel);
        else sheld.append(panel);
    }
    document.body.classList.add(START_CLASS);
    render();
    return true;
}

export function hideStartPanel() {
    ticket += 1;
    handlers = null;
    document.body.classList.remove(START_CLASS);
    panel?.remove();
    panel = null;
}

function startButton(label, icon, { primary = false, id, onClick }) {
    const node = button(label, {
        icon,
        variant: primary ? 'primary' : 'secondary',
        base: 'sbstory-start-btn',
        labelClass: 'sbstory-start-label',
        className: primary ? 'sbstory-start-primary' : 'sbstory-start-secondary',
        attrs: { id },
    });
    node.addEventListener('click', async () => {
        if (node.disabled) return;
        node.disabled = true;
        try {
            await onClick();
        } finally {
            node.disabled = false;
        }
    });
    return node;
}

function render() {
    if (!panel || !handlers) return;
    const current = ++ticket;
    const state = handlers.describe();
    const card = h('div', 'sbstory-start-card neconyan-cat-panel');
    card.append(h('h2', 'sbstory-start-title', 'Meownuscript', { id: 'sbstory-start-title' }));
    if (!state.hasCharacter) {
        card.append(
            h('p', 'sbstory-start-lead', 'A story is written with a character. Choose one, then come back here to start writing.'),
            startButton('Choose a character', 'fa-user', { primary: true, id: 'sbstory-start-choose', onClick: () => handlers?.chooseCharacter() }),
        );
        panel.replaceChildren(card);
        return;
    }
    card.append(h('p', 'sbstory-start-lead', `Write with ${state.name} as one continuous story, passage by passage.`));
    const actions = h('div', 'sbstory-start-actions');
    if (state.canStartNew) {
        actions.append(startButton('Start a new story', 'fa-feather-pointed', { primary: true, id: 'sbstory-start-new', onClick: () => handlers?.startNew() }));
    }
    if (state.hasChat) {
        actions.append(startButton('Turn this chat into a story', 'fa-book-open', { id: 'sbstory-start-convert', onClick: () => handlers?.turnIntoStory() }));
    }
    card.append(actions);
    const section = h('section', 'sbstory-start-continue', '', { 'aria-labelledby': 'sbstory-start-continue-title' });
    const list = h('ul', 'sbstory-start-list', '', { 'aria-busy': 'true' });
    const status = h('p', 'sbstory-start-note', 'Looking for your stories…', { role: 'status' });
    section.append(h('h3', 'sbstory-start-subtitle', 'Continue a story', { id: 'sbstory-start-continue-title' }), status, list);
    card.append(section);
    panel.replaceChildren(card);
    void fillStories(current, list, status, state.name);
}

async function fillStories(current, list, status, name) {
    let stories = [];
    try {
        stories = await handlers?.listStories() ?? [];
    } catch (error) {
        console.warn('[Story Mode] stories not listed', error);
    }
    if (current !== ticket || !handlers) return;
    list.removeAttribute('aria-busy');
    if (!stories.length) {
        status.textContent = `No saved stories with ${name} yet.`;
        return;
    }
    status.textContent = '';
    status.hidden = true;
    for (const story of stories) {
        const item = h('li', 'sbstory-start-item');
        const open = h('button', 'menu_button sbstory-start-story', '', { type: 'button', 'data-sbstory-story': story.id });
        open.append(
            h('i', 'fa-solid fa-book-bookmark', '', { 'aria-hidden': 'true' }),
            h('span', 'sbstory-start-story-title', story.title),
            h('span', 'sbstory-start-story-meta', story.words ? `${story.approximate ? 'about ' : ''}${story.words.toLocaleString()} words` : ''),
        );
        open.addEventListener('click', async () => {
            if (open.disabled) return;
            open.disabled = true;
            try {
                await handlers?.openStory(story);
            } finally {
                open.disabled = false;
            }
        });
        item.append(open);
        list.append(item);
    }
}
