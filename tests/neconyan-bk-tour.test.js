/* global window, document, globalThis */
import { jest } from '@jest/globals';
import { installMiniDom, MiniEvent, settle } from './boxes-and-kitties-mini-dom.js';

const storageMap = new Map();
const loadedStyles = [];

jest.unstable_mockModule('../public/scripts/dynamic-styles.js', () => ({
    loadStylesheetAsync: jest.fn(async (href, { id } = {}) => {
        loadedStyles.push(href);
        // Like the real loader, the ready sheet sits in <head> under its id.
        const link = document.createElement('link');
        link.id = id;
        link.dataset.loaded = 'true';
        link.sheet = { cssRules: [{ cssText: '#bk-tour { display: block; }' }] };
        document.head.append(link);
        return link;
    }),
}));

jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => {
        if (Array.isArray(strings)) {
            return strings.reduce((acc, part, index) => acc + part + (index < values.length ? String(values[index]) : ''), '');
        }
        return String(strings ?? '');
    },
}));

jest.unstable_mockModule('../public/scripts/events.js', () => ({
    eventSource: { on: jest.fn(), once: jest.fn(), off: jest.fn() },
    event_types: { SETTINGS_LOADED: 'settings_loaded' },
}));

jest.unstable_mockModule('../public/scripts/util/AccountStorage.js', () => ({
    accountStorage: {
        isReady: true,
        getState: () => Object.fromEntries(storageMap.entries()),
        getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
        setItem: (key, value) => storageMap.set(key, String(value)),
        removeItem: key => storageMap.delete(key),
    },
}));

const { BK_TOUR_INVITE_KEY } = await import('../public/scripts/neconyan-tour-invitations.js');
const {
    BK_TOUR_ID,
    BK_TOUR_ACTIVE_CLASS,
    BK_TOUR_INVITE,
    BEAU_PORTRAITS,
    mountBkTour,
    unmountBkTour,
    startBkTour,
} = await import('../public/scripts/neconyan-bk-tour.js');
const {
    BK_TOUR_STEPS,
    parseBkTourCopy,
    resolveBkTourStepForState,
} = await import('../public/scripts/neconyan-bk-tour-runner.js');

function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    node.rect = { width: 160, height: 44 };
    for (const [key, value] of Object.entries(attrs)) {
        if (key === 'className') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'hidden') node.hidden = Boolean(value);
        else node.setAttribute(key, String(value));
    }
    for (const child of children) node.append(child);
    return node;
}

function buildHallRoot({ withOptionalPrompt = false } = {}) {
    document.body.className = 'bk-open';
    const root = el('div', { id: 'bk-root', className: 'bk-root', 'data-bk-view': 'hall' });
    const newGame = el('button', { className: 'menu_button bk-new-game', type: 'button', text: 'New game' });
    const hallHead = el(
        'header',
        { className: 'bk-hall-head' },
        el(
            'div',
            { className: 'bk-hall-titles' },
            el('h1', { className: 'bk-hall-title', text: 'Boxes & Kitties' }),
            el('p', { className: 'bk-quiet', text: 'Campaign Hall' }),
        ),
        el('div', { className: 'bk-hall-actions' }, newGame),
    );
    const hall = el('div', { className: 'bk-hall' }, hallHead);
    if (withOptionalPrompt) {
        hall.append(el('section', { className: 'bk-optional-prompt', text: 'Optional downloads' }));
    }
    root.append(hall);
    document.body.append(root);
    return { root, hall, hallHead, newGame };
}

function buildSetupInto(root, initialPanel = 'story') {
    root.dataset.bkView = 'setup';
    root.replaceChildren();
    const panels = ['story', 'gm', 'character', 'rules', 'terms'];
    const tabs = {};
    const sections = {};
    const switchPanel = next => {
        for (const id of panels) {
            tabs[id].setAttribute('aria-current', id === next ? 'step' : 'false');
            sections[id].hidden = id !== next;
        }
    };

    const backBtn = el('button', { className: 'menu_button bk-back', type: 'button', text: 'Back' });
    const wizardSteps = el('nav', { className: 'bk-wizard-steps' });
    const pager = el('div', { className: 'bk-setup-pager' });

    for (const id of panels) {
        const tab = el('button', {
            className: 'bk-wizard-step',
            type: 'button',
            'data-bk-setup-step': id,
            'aria-current': id === initialPanel ? 'step' : 'false',
            text: id,
        });
        tab.addEventListener('click', () => switchPanel(id));
        tabs[id] = tab;
        wizardSteps.append(tab);

        const panel = el('section', {
            className: 'bk-setup-step',
            'data-bk-setup-step-panel': id,
            hidden: id !== initialPanel,
        });
        if (id === 'story') panel.append(el('div', { className: 'bk-scn-gallery' }));
        if (id === 'gm') panel.append(el('div', { className: 'bk-gm-picker' }));
        if (id === 'character') panel.append(el('div', { className: 'bk-persona' }));
        if (id === 'rules') panel.append(el('div', { className: 'bk-setup-rules' }));
        if (id === 'terms') {
            panel.append(
                el('div', { className: 'bk-terms' }),
                el('input', { id: 'bk-setup-accept', type: 'checkbox' }),
                el('button', { className: 'bk-begin', type: 'button', text: 'Begin' }),
            );
        }
        sections[id] = panel;
        pager.append(panel);
    }

    const setupBody = el('div', { className: 'bk-setup-body' }, wizardSteps, pager);
    const setup = el('div', { className: 'bk-setup' }, el('header', { className: 'bk-page-head' }, backBtn), setupBody);
    root.append(setup);

    return {
        setup,
        setupBody,
        backBtn,
        tabs,
        sections,
        beginBtn: root.querySelector('.bk-begin'),
        acceptBox: root.querySelector('#bk-setup-accept'),
        switchPanel,
    };
}

describe('Beau\'s Boxes & Kitties guided tour', () => {
    let dom;
    let windowListeners;

    /** Lets the tour stylesheet load, then runs the queued Hall sync. */
    async function settleTourStyles() {
        await settle();
        dom.runFrames();
    }

    beforeEach(() => {
        dom = installMiniDom();
        windowListeners = new Map();
        window.addEventListener = (type, fn) => {
            const list = windowListeners.get(type) ?? [];
            list.push(fn);
            windowListeners.set(type, list);
        };
        window.removeEventListener = (type, fn) => {
            windowListeners.set(type, (windowListeners.get(type) ?? []).filter(item => item !== fn));
        };
        window.dispatchEvent = event => {
            for (const fn of [...(windowListeners.get(event.type) ?? [])]) fn(event);
            return !event.defaultPrevented;
        };
        storageMap.clear();
        loadedStyles.length = 0;
        globalThis.MutationObserver = undefined;
    });

    afterEach(() => {
        unmountBkTour();
        document.body.replaceChildren();
        document.body.className = '';
        delete document.documentElement.dataset.sbTourButtonsHidden;
    });

    test('uses Beau\'s concise connected voice, natural kaomojis, no em dashes, and bundled portraits', () => {
        expect(BK_TOUR_STEPS).toHaveLength(7);
        const allText = [BK_TOUR_INVITE.heading, BK_TOUR_INVITE.text, ...BK_TOUR_STEPS.map(step => step.text)].join('\n');
        expect(allText).not.toMatch(/\u2014/);
        expect(allText).not.toMatch(/tactical support|unlimited|weave|engine/i);
        expect(BK_TOUR_INVITE.text.split(/\s+/).length).toBeLessThanOrEqual(22);

        for (const step of BK_TOUR_STEPS) {
            expect(BEAU_PORTRAITS[step.expression]).toMatch(/^img\/boxes-and-kitties\/core\/gm-beau-/);
            const words = step.text.split(/\s+/).filter(Boolean).length;
            expect(words).toBeGreaterThanOrEqual(20);
            expect(words).toBeLessThanOrEqual(45);
        }

        const tableStep = BK_TOUR_STEPS.find(step => step.id === 'table');
        expect(tableStep.text).toContain('roll 70 or less');
        expect(tableStep.text).toContain('I check under the mat for a key');

        const parsed = parseBkTourCopy('Hello **Beau** and **New game**.');
        expect(parsed).toEqual([[
            { text: 'Hello ', strong: false },
            { text: 'Beau', strong: true },
            { text: ' and ', strong: false },
            { text: 'New game', strong: true },
            { text: '.', strong: false },
        ]]);
    });

    test('mounts Hall replay chip and gentle invitation without moving .bk-optional-prompt', async () => {
        const { root, hallHead } = buildHallRoot({ withOptionalPrompt: true });
        expect(mountBkTour(root)).toBe(true);
        await settleTourStyles();

        const replayBtn = hallHead.querySelector('.bk-hall-titles > .neconyan-bk-tour-button');
        expect(replayBtn).not.toBeNull();
        expect(hallHead.querySelector('.bk-hall-actions').children).toHaveLength(1);

        const optionalPrompt = root.querySelector('.bk-optional-prompt');
        const invite = root.querySelector('.neconyan-bk-tour-invite');
        expect(optionalPrompt.previousSibling).toBe(hallHead);
        expect(invite.previousSibling).toBe(optionalPrompt);
        expect(loadedStyles.some(href => href.includes('neconyan-bk-tour.css'))).toBe(true);
    });

    test('keeps the Hall tour controls out until their styles load', async () => {
        const { root, hallHead } = buildHallRoot();
        expect(mountBkTour(root)).toBe(true);
        expect(hallHead.querySelector('.neconyan-bk-tour-button')).toBeNull();
        expect(root.querySelector('.neconyan-bk-tour-invite')).toBeNull();

        await settleTourStyles();
        expect(hallHead.querySelector('.neconyan-bk-tour-button')).not.toBeNull();
        expect(root.querySelector('.neconyan-bk-tour-invite')).not.toBeNull();
    });

    test('still shows the Hall invitation when the tour styles fail, so it can retry', async () => {
        const { loadStylesheetAsync } = await import('../public/scripts/dynamic-styles.js');
        loadStylesheetAsync.mockImplementationOnce(async () => { throw new Error('blocked'); });
        const { root, hallHead } = buildHallRoot();
        expect(mountBkTour(root)).toBe(true);
        expect(root.querySelector('.neconyan-bk-tour-invite')).toBeNull();

        await settleTourStyles();
        expect(hallHead.querySelector('.neconyan-bk-tour-button')).not.toBeNull();
        expect(root.querySelector('.neconyan-bk-tour-invite')).not.toBeNull();
    });

    test('does not load tour CSS when tour buttons are hidden in Settings', () => {
        document.documentElement.dataset.sbTourButtonsHidden = 'true';
        const { root } = buildHallRoot();
        expect(mountBkTour(root)).toBe(true);
        expect(loadedStyles).toHaveLength(0);
    });

    test('steps through Setup safely without pressing Begin, changing settings, or calling models', async () => {
        const { root, newGame } = buildHallRoot();
        let setupRefs = null;
        newGame.addEventListener('click', () => {
            setupRefs = buildSetupInto(root, 'story');
        });

        mountBkTour(root);
        const card = await startBkTour();
        expect(card).not.toBeNull();
        expect(card.dataset.bkTourStep).toBe('hall');
        expect(document.body.classList.contains(BK_TOUR_ACTIVE_CLASS)).toBe(true);
        expect(storageMap.get(BK_TOUR_INVITE_KEY)).toBe('seen');

        const beginSpy = jest.fn();
        const acceptSpy = jest.fn();

        // Step 1 -> Step 2 (opens Setup via read-only New game click)
        card.querySelector('[data-bk-tour-next]').click();
        expect(card.dataset.bkTourStep).toBe('story');
        expect(setupRefs).not.toBeNull();
        setupRefs.beginBtn.addEventListener('click', beginSpy);
        setupRefs.acceptBox.addEventListener('click', acceptSpy);

        // Step 2 -> 3 -> 4 -> 5 -> 6 -> 7
        for (const expected of ['gm', 'character', 'rules', 'terms', 'table']) {
            card.querySelector('[data-bk-tour-next]').click();
            expect(card.dataset.bkTourStep).toBe(expected);
        }

        expect(beginSpy).not.toHaveBeenCalled();
        expect(acceptSpy).not.toHaveBeenCalled();
        expect(card.querySelector('[data-bk-tour-next]').textContent).toBe('Done');
        expect(card.querySelector('[data-bk-tour-skip]').hidden).toBe(true);

        // Done closes tour and clears active class so any Home coachmark is restored
        card.querySelector('[data-bk-tour-next]').click();
        expect(document.getElementById(BK_TOUR_ID)).toBeNull();
        expect(document.body.classList.contains(BK_TOUR_ACTIVE_CLASS)).toBe(false);
    });

    test('remains usable if Setup sections are hidden and never navigates away after user edits', async () => {
        const { root, newGame } = buildHallRoot();
        let setupRefs = null;
        let backClicks = 0;
        newGame.addEventListener('click', () => {
            setupRefs = buildSetupInto(root, 'story');
            setupRefs.backBtn.addEventListener('click', () => { backClicks += 1; });
        });

        mountBkTour(root);
        const card = await startBkTour();
        card.querySelector('[data-bk-tour-next]').click();
        expect(card.dataset.bkTourStep).toBe('story');

        // Simulate user editing a Setup field; Back on Step 2 must NOT discard their work.
        setupRefs.setupBody.dispatchEvent(new MiniEvent('input', { bubbles: true }));
        card.querySelector('[data-bk-tour-back]').click();
        expect(backClicks).toBe(0);
        expect(card.dataset.bkTourStep).toBe('hall');

        // Hide the Setup wizard body (e.g. Scenario Editor open): steps still progress cleanly.
        setupRefs.setupBody.hidden = true;
        expect(resolveBkTourStepForState(root, 'story')).toBeNull();
        card.querySelector('[data-bk-tour-next]').click();
        expect(card.dataset.bkTourStep).toBe('story');
        card.querySelector('[data-bk-tour-next]').click();
        expect(card.dataset.bkTourStep).toBe('gm');
    });

    test('closes cleanly on Escape and tears down on B&K exit', async () => {
        const { root } = buildHallRoot();
        mountBkTour(root);
        await settleTourStyles();
        const trigger = root.querySelector('.neconyan-bk-tour-button');
        trigger.rect = { width: 120, height: 44 };
        const card = await startBkTour({ trigger });
        expect(card).not.toBeNull();

        window.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }));
        expect(document.getElementById(BK_TOUR_ID)).toBeNull();
        expect(document.body.classList.contains(BK_TOUR_ACTIVE_CLASS)).toBe(false);
        expect(document.activeElement).toBe(trigger);

        // Reopen and verify unmountBkTour tears down cleanly on exit
        await startBkTour({ trigger });
        expect(document.getElementById(BK_TOUR_ID)).not.toBeNull();
        unmountBkTour();
        expect(document.getElementById(BK_TOUR_ID)).toBeNull();
        expect(document.body.classList.contains(BK_TOUR_ACTIVE_CLASS)).toBe(false);
    });

    test('injects Beau\'s tour into Table menu only when the menu button is clicked', () => {
        document.body.className = 'bk-open';
        const root = el('div', { id: 'bk-root', className: 'bk-root', 'data-bk-view': 'table' });
        const menuToggle = el('button', { className: 'bk-menu-button', type: 'button', text: 'Menu' });
        const menu = el('div', { className: 'bk-menu', hidden: true });
        menuToggle.addEventListener('click', () => {
            if (!menu.children.length) {
                menu.append(
                    el('button', { className: 'bk-menu-item', type: 'button', text: 'Table Studio' }),
                    el('button', { className: 'bk-menu-item bk-menu-danger', type: 'button', text: 'Forfeit' }),
                );
            }
            menu.hidden = false;
        });
        root.append(el('div', { className: 'bk-table-view' }, menuToggle, menu));
        document.body.append(root);

        mountBkTour(root);
        expect(menu.querySelector('.neconyan-bk-tour-button')).toBeNull();
        menuToggle.click();
        dom.runFrames();
        const tourItem = menu.querySelector('.neconyan-bk-tour-button');
        expect(tourItem).not.toBeNull();
        expect(tourItem.nextSibling.className).toContain('bk-menu-danger');
    });

    test('leaves a kamige without the campaign tour, even when a link opened it after the tour mounted', () => {
        document.body.className = 'bk-open';
        const root = el('div', { id: 'bk-root', className: 'bk-root', 'data-bk-view': 'table' });
        const menuToggle = el('button', { className: 'bk-menu-button', type: 'button', text: 'Menu' });
        const menu = el('div', { className: 'bk-menu', hidden: true });
        menuToggle.addEventListener('click', () => {
            if (!menu.children.length) {
                menu.append(
                    el('button', { className: 'bk-menu-item', type: 'button', text: 'Table Studio' }),
                    el('button', { className: 'bk-menu-item bk-menu-danger', type: 'button', text: 'Forfeit' }),
                );
            }
            menu.hidden = false;
        });
        root.append(el('div', { className: 'bk-table-view' }, menuToggle, menu));
        document.body.append(root);

        mountBkTour(root);
        expect(menu.querySelector('.neconyan-bk-tour-button')).toBeNull();
        root.dataset.bkKind = 'kamige';
        menuToggle.click();
        dom.runFrames();
        expect(menu.querySelector('.bk-menu-danger')).not.toBeNull();
        expect(menu.querySelector('.neconyan-bk-tour-button')).toBeNull();
    });
});
