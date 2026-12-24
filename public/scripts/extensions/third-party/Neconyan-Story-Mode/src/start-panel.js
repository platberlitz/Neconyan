/**
 * The page Story Mode opens on while the open chat is not a story: start a new
 * story, continue a saved one, or turn this chat into one. It takes the chat's
 * place in #sheld until one of those happens or another mode is chosen, so
 * picking Story Mode never changes a chat by itself.
 */
import { getAssistantTourSrc } from '../../../../neconyan-assistant-art.js';
import { button, h } from './dom.js';

export const START_CLASS = 'sbstory-start';
const PANEL_ID = 'sbstory-start-panel';
const MISO_ART = 'img/neconyan/tour/tour-07-miso-home.webp';

let panel = null;
let handlers = null;
let ticket = 0;
let guide = null;
let step = -1;
let inGroup = false;
let blankView = null;

function onStoryRestored() {
    if (!isStartPanelShown() || !blankView || !handlers) return;
    void fillBlankStories(ticket, blankView);
}

/** Whether the start page is on screen in place of the chat. */
export function isStartPanelShown() {
    return Boolean(panel?.isConnected) && document.body.classList.contains(START_CLASS);
}

/**
 * Shows the start page, or draws it again for the chat now open.
 * `nextHandlers`: { describe(), startNew(), turnIntoStory(), chooseCharacter(), listStories(), openStory(item) },
 * and for stories without a character { startBlank(), openBundle(file), listBlank(), openBlank(story), exportBlank(story) } plus
 * { renameBlank(story), duplicateBlank(story), deleteBlank(story) }, which resolve true once the list has changed.
 */
export function showStartPanel(nextHandlers) {
    handlers = nextHandlers;
    const sheld = document.getElementById('sheld');
    if (!sheld) return false;
    if (!panel) {
        panel = h('section', 'sbstory-start-panel', '', { id: PANEL_ID, 'aria-labelledby': 'sbstory-start-title' });
        guide = buildGuide();
        panel.append(guide);
        renderGuide();
    }
    if (panel.parentElement !== sheld) {
        const chat = document.getElementById('chat');
        if (chat?.parentElement === sheld) chat.before(panel);
        else sheld.append(panel);
    }
    document.body.classList.add(START_CLASS);
    globalThis.addEventListener('neconyan:story-restored', onStoryRestored);
    render();
    return true;
}

export function hideStartPanel() {
    ticket += 1;
    handlers = null;
    blankView = null;
    globalThis.removeEventListener('neconyan:story-restored', onStoryRestored);
    document.body.classList.remove(START_CLASS);
    panel?.remove();
    panel = null;
    guide = null;
    step = -1;
}

/** The overview's steps. Group chats refuse typed text on Continue, and can refuse a rewrite. */
function guideSteps(isGroup) {
    return [
        ['One long page', 'Your story reads like a book, without chat bubbles. Tap or click any passage to edit it.'],
        ['Continue', isGroup
            ? 'Leave the writing box empty and press Continue. It asks your connected model for the next passage. Retry, Undo and Redo sit beside it.'
            : 'Write the next lines and press Add, or leave the box empty: Continue asks your model for what comes next. Retry, Undo and Redo sit beside it.'],
        ['Steer it', isGroup
            ? 'Direction tells the next passage where to go. Select some text in a passage to see what you can do with just that part.'
            : 'Direction tells the next passage where to go. Select some text in a passage to rewrite, expand or shorten just that part.'],
        ['Outline and Inspector', 'Outline holds chapters, scenes and beats. Inspector holds the Codex with your Cast, Workshop and Librarian. Close or open either from the top.'],
        ['Make it yours', 'Paper & Type changes the paper, font and page width. More has the Story Wizard, Export and Settings, and on a phone Paper & Type is in there too.'],
    ];
}

function guideButton(label, { className = '', iconOnly = false, icon = '', disabled = false, attrs = {}, onClick }) {
    return button(label, {
        icon,
        iconOnly,
        disabled,
        onClick,
        base: 'sbstory-start-btn',
        labelClass: 'sbstory-start-label',
        className: `sbstory-start-secondary ${className}`.trim(),
        attrs,
    });
}

/** Miso and his speech bubble. Built once, so drawing the card again leaves an open overview alone. */
function buildGuide() {
    const node = h('section', 'sbstory-guide', '', { 'aria-label': 'Miso\'s invitation' });
    const miso = h('img', 'sbstory-guide-miso', '', { alt: '', width: 512, height: 768 });
    miso.dataset.assistantTourImage = MISO_ART;
    miso.addEventListener('error', () => miso.remove());
    miso.src = getAssistantTourSrc(MISO_ART);
    const bubble = h('div', 'sbstory-guide-bubble', '', { id: 'sbstory-guide-bubble' });
    bubble.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || step < 0) return;
        event.preventDefault();
        event.stopPropagation();
        showStep(-1);
    });
    node.append(miso, bubble);
    return node;
}

/** Shows a step of the overview, or the invitation for -1, and keeps the focus inside the bubble. */
function showStep(next) {
    step = next;
    const focus = renderGuide();
    focus?.focus({ preventScroll: true });
    guide?.scrollIntoView({ block: 'nearest' });
}

function renderGuide() {
    const bubble = guide?.querySelector('.sbstory-guide-bubble');
    if (!bubble) return null;
    if (step < 0) {
        delete bubble.dataset.sbstoryStep;
        const open = guideButton('Show me around', {
            icon: 'fa-map',
            attrs: { id: 'sbstory-guide-open', 'aria-expanded': 'false', 'aria-controls': 'sbstory-guide-bubble' },
            onClick: () => showStep(0),
        });
        bubble.replaceChildren(
            h('p', 'sbstory-guide-text', 'I saved you a blank page, no character needed. Come and write with me in Meownuscript. Want a quick tour first?'),
            open,
        );
        return open;
    }
    bubble.dataset.sbstoryStep = String(step + 1);
    const steps = guideSteps(inGroup);
    const last = step === steps.length - 1;
    const [title, text] = steps[step];
    const head = h('div', 'sbstory-guide-head');
    const heading = h('h3', 'sbstory-guide-title', title, { tabindex: '-1' });
    head.append(
        h('span', 'sbstory-guide-count', `Step ${step + 1} of ${steps.length}`),
        guideButton('Close', { icon: 'fa-xmark', iconOnly: true, className: 'sbstory-guide-close', onClick: () => showStep(-1) }),
    );
    const nav = h('div', 'sbstory-guide-nav');
    nav.append(
        guideButton('Back', { disabled: step === 0, onClick: () => showStep(step - 1) }),
        guideButton(last ? 'Done' : 'Next', { onClick: () => showStep(last ? -1 : step + 1) }),
    );
    bubble.replaceChildren(head, heading, h('p', 'sbstory-guide-text', text), nav);
    return heading;
}

function startButton(label, icon, { primary = false, id, onClick }) {
    const node = button(label, {
        icon,
        variant: primary ? 'primary' : 'secondary',
        base: 'sbstory-start-btn',
        labelClass: 'sbstory-start-label',
        className: primary ? 'sbstory-start-primary' : 'sbstory-start-secondary',
        attrs: id ? { id } : {},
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
    if (inGroup !== state.isGroup) {
        inGroup = state.isGroup;
        renderGuide();
    }
    const card = h('div', 'sbstory-start-card neconyan-cat-panel');
    card.append(h('h2', 'sbstory-start-title', 'Meownuscript', { id: 'sbstory-start-title' }));
    if (!state.hasCharacter) {
        card.append(
            h('p', 'sbstory-start-lead', 'Start with a blank page and write it your way, or write with a character.'),
            startActions(
                blankButton(true),
                startButton('Write with a character', 'fa-user', { id: 'sbstory-start-choose', onClick: () => handlers?.chooseCharacter() }),
                ...bundleButton(),
            ),
            blankSection(current, 'Nothing here yet. Your first story will be waiting when you come back.'),
        );
        placeCard(card);
        return;
    }
    card.append(h('p', 'sbstory-start-lead', `Write with ${state.name} as one continuous story, passage by passage.`));
    const actions = startActions();
    if (state.canStartNew) {
        actions.append(startButton('Start a new story', 'fa-feather-pointed', { primary: true, id: 'sbstory-start-new', onClick: () => handlers?.startNew() }));
    }
    if (state.hasChat) {
        actions.append(startButton('Turn this chat into a story', 'fa-book-open', { id: 'sbstory-start-convert', onClick: () => handlers?.turnIntoStory() }));
    }
    actions.append(blankButton(false), ...bundleButton());
    card.append(actions);
    const section = h('section', 'sbstory-start-continue', '', { 'aria-labelledby': 'sbstory-start-continue-title' });
    const list = h('ul', 'sbstory-start-list', '', { 'aria-busy': 'true' });
    const status = h('p', 'sbstory-start-note', 'Looking for your stories…', { role: 'status' });
    section.append(h('h3', 'sbstory-start-subtitle', 'Continue a story', { id: 'sbstory-start-continue-title' }), status, list);
    card.append(section, blankSection(current));
    placeCard(card);
    void fillStories(current, list, status, state.name);
}

function startActions(...buttons) {
    const row = h('div', 'sbstory-start-actions');
    row.append(...buttons);
    return row;
}

/** The button and the hidden file chooser it opens. Closing the chooser without a file fires no change event, so nothing waits for one. */
function bundleButton() {
    const file = h('input', '', '', {
        type: 'file',
        accept: '.json,.zip,application/json,application/zip',
        hidden: true,
        'aria-hidden': 'true',
        tabindex: '-1',
    });
    const open = startButton('Open a Story Bundle', 'fa-file-import', { id: 'sbstory-start-bundle', onClick: () => file.click() });
    file.addEventListener('change', async () => {
        const chosen = file.files?.[0];
        file.value = '';
        if (!chosen || open.disabled) return;
        open.disabled = true;
        try {
            await handlers?.openBundle(chosen);
        } finally {
            open.disabled = false;
        }
    });
    return [open, file];
}

function blankButton(primary) {
    return startButton('Start a blank story', 'fa-file-circle-plus', { primary, id: 'sbstory-start-blank', onClick: () => handlers?.startBlank() });
}

/** The stories that belong to no character. Without `emptyText` the section stays away while there are none. */
function blankSection(current, emptyText = '') {
    const section = h('section', 'sbstory-start-continue', '', { id: 'sbstory-start-blank-stories', 'aria-labelledby': 'sbstory-start-blank-title' });
    const list = h('ul', 'sbstory-start-list', '', { 'aria-busy': 'true' });
    const status = h('p', 'sbstory-start-note', 'Looking for your stories…', { role: 'status' });
    section.append(h('h3', 'sbstory-start-subtitle', 'Your stories', { id: 'sbstory-start-blank-title' }), status, list);
    section.hidden = !emptyText;
    blankView = { section, list, status, emptyText };
    void fillBlankStories(current, blankView);
    return section;
}

async function fillBlankStories(current, view) {
    const { section, list, status, emptyText } = view;
    let stories = null;
    try {
        stories = await handlers?.listBlank() ?? [];
    } catch (error) {
        console.warn('[Story Mode] blank stories not listed', error);
    }
    if (current !== ticket || !handlers) return;
    list.removeAttribute('aria-busy');
    section.hidden = stories?.length === 0 && !emptyText;
    status.hidden = Boolean(stories?.length);
    status.textContent = stories ? emptyText : 'Your stories could not be loaded. Close this page and open it again.';
    list.replaceChildren(...(stories ?? []).map((story) => blankItem(story, () => fillBlankStories(current, view))));
}

function lastWritten(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86400000);
    if (days <= 0) return 'today';
    return days === 1 ? 'yesterday' : date.toLocaleDateString();
}

function blankItem(story, redraw) {
    const item = h('li', 'sbstory-start-item');
    const row = h('div', 'sbstory-start-row');
    const words = `${story.words.toLocaleString()} ${story.words === 1 ? 'word' : 'words'}`;
    const open = h('button', 'menu_button sbstory-start-story', '', { type: 'button', 'data-sbstory-blank': story.id });
    open.append(
        h('i', 'fa-solid fa-book-bookmark', '', { 'aria-hidden': 'true' }),
        h('span', 'sbstory-start-story-title', story.title, { 'data-i18n-ignore': '' }),
        h('span', 'sbstory-start-story-meta', [words, lastWritten(story.updated)].filter(Boolean).join(' - ')),
    );
    open.addEventListener('click', async () => {
        if (open.disabled) return;
        open.disabled = true;
        try {
            await handlers?.openBlank(story);
        } finally {
            open.disabled = false;
        }
    });
    const tools = h('div', 'sbstory-start-tools', '', { id: `sbstory-start-tools-${story.id}` });
    tools.hidden = true;
    const run = (name) => async () => {
        if (await handlers?.[name](story)) await redraw();
    };
    tools.append(
        startButton('Rename', 'fa-pen', { onClick: run('renameBlank') }),
        startButton('Duplicate', 'fa-copy', { onClick: run('duplicateBlank') }),
        startButton('Export', 'fa-file-export', { onClick: () => handlers?.exportBlank(story) }),
        startButton('Delete', 'fa-trash-can', { onClick: run('deleteBlank') }),
    );
    const more = guideButton(`More for ${story.title}`, {
        icon: 'fa-ellipsis',
        iconOnly: true,
        className: 'sbstory-start-more',
        attrs: { 'aria-expanded': 'false', 'aria-controls': tools.id },
        onClick: () => {
            tools.hidden = !tools.hidden;
            more.setAttribute('aria-expanded', String(!tools.hidden));
        },
    });
    row.append(open, more);
    item.append(row, tools);
    return item;
}

function placeCard(card) {
    panel.querySelector('.sbstory-start-card')?.remove();
    panel.prepend(card);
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
