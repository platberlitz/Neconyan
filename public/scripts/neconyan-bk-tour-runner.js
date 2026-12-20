import { t } from './i18n.js';
import { BEAU_PORTRAITS, BK_TOUR_ACTIVE_CLASS, BK_TOUR_ID } from './neconyan-bk-tour.js';

const BK_SETUP_PANELS = Object.freeze(['story', 'gm', 'character', 'rules', 'terms']);
const PHONE_BREAKPOINT = 768;

export const BK_TOUR_STEPS = Object.freeze([
    Object.freeze({
        id: 'hall',
        view: 'hall',
        expression: 'pleased',
        title: 'Welcome to the Hall',
        targets: Object.freeze(['.bk-hall .bk-new-game', '.bk-hall-head']),
        text: 'Welcome to the Hall; your active stories wait under **Continue**, while finished ones rest in the **Hall of Records** (´•ω•`) Tap **New game** yourself or press **Next** to peek at setup.',
    }),
    Object.freeze({
        id: 'story',
        view: 'setup',
        panel: 'story',
        expression: 'pleased',
        title: 'Pick your adventure',
        targets: Object.freeze(['.bk-setup .bk-scn-gallery', '.bk-setup [data-bk-setup-step-panel="story"]']),
        text: 'Choose a scenario here, roll **Surprise Me**, or pick **Make your own** whenever you fancy writing a premise (*´∀`*) Browse freely, then open **Game Master** or press **Next**.',
    }),
    Object.freeze({
        id: 'gm',
        view: 'setup',
        panel: 'gm',
        expression: 'worried',
        title: 'Choose a Game Master',
        targets: Object.freeze(['.bk-setup .bk-gm-picker', '.bk-setup [data-bk-setup-step-panel="gm"]']),
        text: 'Pick who runs your table: me, Bella, Mecha-Kris, or one of your own characters, with your **Storyteller model** right below (；・∀・) Have a look without changing your pick, then head to **Character** or press **Next**.',
    }),
    Object.freeze({
        id: 'character',
        view: 'setup',
        panel: 'character',
        expression: 'neutral',
        title: 'Set up your character',
        targets: Object.freeze(['.bk-setup .bk-persona', '.bk-setup [data-bk-setup-step-panel="character"]']),
        text: 'Pick a persona or enter a **Name** and archetype for who you are playing; nothing locks in until you launch (´•ω•`) When you are ready, open **Rules** or press **Next**.',
    }),
    Object.freeze({
        id: 'rules',
        view: 'setup',
        panel: 'rules',
        expression: 'grim',
        title: 'Choose difficulty and length',
        targets: Object.freeze(['.bk-setup .bk-setup-rules', '.bk-setup [data-bk-setup-step-panel="rules"]']),
        text: 'Choose your difficulty tier, campaign length, and story intensity here; **Housecat** stays forgiving, while higher tiers tighten your rerolls and raise the stakes ( ; ･`д･´) Look them over, then open **Begin** or press **Next**.',
    }),
    Object.freeze({
        id: 'terms',
        view: 'setup',
        panel: 'terms',
        expression: 'worried',
        title: 'Check the rules first',
        targets: Object.freeze(['.bk-setup .bk-terms', '.bk-setup [data-bk-setup-step-panel="terms"]']),
        text: 'You get one save checkpoint, rolls stand once thrown, and rerolls follow your difficulty; endings stay sealed (・_・;) I will not press **Begin** for you, so press **Next** to preview your first turn safely.',
    }),
    Object.freeze({
        id: 'table',
        view: 'table',
        expression: 'pleased',
        title: 'Playing your first turn',
        targets: Object.freeze(['.bk-table-view #bk-choices', '.bk-table-view .bk-stage', '.bk-table-view .bk-manuscript']),
        text: 'Pick a choice card showing your odds (like roll 70 or less), or open **Act or speak** to write your own move such as \'I check under the mat for a key\' (*´∀`*) Press **Done**, and call **Beau\'s tour** anytime.',
    }),
]);

/** @type {{ index: number, root: HTMLElement, card: HTMLElement, target: HTMLElement | null, spacer: HTMLElement | null, opener: HTMLElement | null, openedSetupFromTour: boolean, syncTimer: number, setupObserver: MutationObserver | null, setupObservedEl: HTMLElement | null, onKeydown: (event: KeyboardEvent) => void, onLayout: () => void } | null} */
let activeTour = null;

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export function getBkTourSteps() {
    return BK_TOUR_STEPS;
}

export function isBkTourActive() {
    return activeTour !== null;
}

/**
 * Split Beau's tour copy into paragraphs with optional **bold** spans without HTML strings.
 * @param {string} text
 * @returns {Array<Array<{ text: string, strong: boolean }>>}
 */
export function parseBkTourCopy(text) {
    return String(text || '').split('\n').map(line => {
        const runs = [];
        let cursor = 0;
        const pattern = /\*\*([^*]+)\*\*/g;
        let match;
        while ((match = pattern.exec(line))) {
            if (match.index > cursor) runs.push({ text: line.slice(cursor, match.index), strong: false });
            runs.push({ text: match[1], strong: true });
            cursor = match.index + match[0].length;
        }
        if (cursor < line.length) runs.push({ text: line.slice(cursor), strong: false });
        return runs;
    });
}

/**
 * Translate each paragraph of Beau's copy individually so locale files match clean lines.
 * @param {string} text
 * @returns {string}
 */
export function translateBkTourCopy(text) {
    return String(text || '').split('\n').map(line => (line ? t([line]) : '')).join('\n');
}

function appendFormattedCopy(container, text) {
    container.textContent = '';
    for (const runs of parseBkTourCopy(translateBkTourCopy(text))) {
        const paragraph = document.createElement('p');
        for (const run of runs) {
            paragraph.append(run.strong ? element('strong', '', run.text) : document.createTextNode(run.text));
        }
        container.append(paragraph);
    }
}

function prefersReducedMotion() {
    return Boolean(
        document.body?.classList.contains('reduced-motion')
        || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    );
}

function isButton(node) {
    return node instanceof HTMLElement && node.tagName === 'BUTTON';
}

function isImage(node) {
    return node instanceof HTMLElement && node.tagName === 'IMG';
}

function isVisible(node) {
    if (!(node instanceof HTMLElement) || !node.isConnected || node.hidden) return false;
    const style = window.getComputedStyle?.(node);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    const rect = node.getBoundingClientRect?.();
    if (!rect) return true;
    return rect.width > 0 || rect.height > 0 || node.getClientRects?.().length > 0;
}

function isSetupWizardAccessible(root) {
    const steps = root?.querySelector('.bk-setup .bk-wizard-steps');
    if (!(steps instanceof HTMLElement)) return false;
    const setupBody = steps.closest('.bk-setup-body');
    return !(setupBody instanceof HTMLElement && setupBody.hidden);
}

function getActiveSetupPanel(root) {
    const activeTab = root?.querySelector('.bk-setup [data-bk-setup-step][aria-current="step"]');
    const tabPanel = activeTab?.getAttribute('data-bk-setup-step');
    if (tabPanel && BK_SETUP_PANELS.includes(tabPanel)) return tabPanel;
    const activePagePanel = root?.querySelector('.bk-setup .bk-page[data-bk-active="true"] [data-bk-setup-step-panel]')?.getAttribute('data-bk-setup-step-panel');
    if (activePagePanel && BK_SETUP_PANELS.includes(activePagePanel)) return activePagePanel;
    for (const panel of BK_SETUP_PANELS) {
        const node = root?.querySelector(`.bk-setup [data-bk-setup-step-panel="${panel}"]`);
        if (node && !node.hidden) return panel;
    }
    return 'story';
}

/**
 * Map the current Boxes & Kitties view and setup wizard panel to the matching tour step id.
 * Returns null for auxiliary views (studio, workshop, chronicle, ending, scenario editor) so the tour stays docked.
 * @param {HTMLElement | null} root
 * @param {string} [currentStepId]
 * @returns {string | null}
 */
export function resolveBkTourStepForState(root, currentStepId = '') {
    if (!root) return null;
    const view = root.dataset?.bkView || '';
    if (view === 'hall' || root.querySelector('.bk-hall')) return 'hall';
    if (view === 'setup' || root.querySelector('.bk-setup')) {
        if (!isSetupWizardAccessible(root)) return null;
        const panel = getActiveSetupPanel(root);
        if (currentStepId === 'table' && panel === 'terms') return 'table';
        return panel;
    }
    if (view === 'table' || root.querySelector('.bk-table-view')) return 'table';
    return null;
}

function stepIndexById(id) {
    return BK_TOUR_STEPS.findIndex(step => step.id === id);
}

function findStepTarget(root, step) {
    if (!root || !step) return null;
    if (step.view === 'setup' && !isSetupWizardAccessible(root)) return null;
    for (const selector of step.targets) {
        const candidate = root.querySelector(selector);
        if (candidate instanceof HTMLElement && isVisible(candidate)) return candidate;
    }
    return null;
}

function disconnectSetupObserver() {
    if (!activeTour) return;
    activeTour.setupObserver?.disconnect();
    activeTour.setupObserver = null;
    activeTour.setupObservedEl = null;
}

function syncSetupObserver(root) {
    if (!activeTour || !root || typeof MutationObserver !== 'function') {
        disconnectSetupObserver();
        return;
    }
    const wizardSteps = root.querySelector('.bk-setup .bk-wizard-steps');
    if (!(wizardSteps instanceof HTMLElement)) {
        disconnectSetupObserver();
        return;
    }
    if (activeTour.setupObservedEl === wizardSteps && activeTour.setupObserver) return;
    disconnectSetupObserver();
    activeTour.setupObservedEl = wizardSteps;
    activeTour.setupObserver = new MutationObserver(() => syncBkTourRunner(root));
    activeTour.setupObserver.observe(wizardSteps, {
        attributes: true,
        attributeFilter: ['aria-current'],
        subtree: true,
    });
}

function removeSpacer() {
    if (!activeTour?.spacer) return;
    activeTour.spacer.remove();
    activeTour.spacer = null;
}

function syncSpacer() {
    if (!activeTour) return;
    const { root, card } = activeTour;
    if (!root?.isConnected || !card.isConnected) {
        removeSpacer();
        return;
    }
    const cardHeight = Math.ceil(card.getBoundingClientRect?.().height || 0);
    const height = cardHeight ? cardHeight + 24 : 0;
    if (!height) {
        removeSpacer();
        return;
    }
    if (!activeTour.spacer || !root.contains(activeTour.spacer)) {
        removeSpacer();
        const spacer = element('div', 'neconyan-bk-tour-spacer');
        spacer.setAttribute('aria-hidden', 'true');
        root.append(spacer);
        activeTour.spacer = spacer;
    }
    activeTour.spacer.style.height = `${height}px`;
}

function dockCardAway(target) {
    if (!activeTour?.card) return;
    const { card, root } = activeTour;
    if (window.innerWidth <= PHONE_BREAKPOINT || !target) {
        card.removeAttribute('data-dock');
        card.style.removeProperty('--neconyan-bk-tour-dock-left');
        return;
    }
    card.removeAttribute('data-dock');
    const cardRect = card.getBoundingClientRect?.();
    const targetRect = target.getBoundingClientRect?.();
    if (!cardRect || !targetRect || (!cardRect.width && !cardRect.height)) return;
    const overlaps = cardRect.left < targetRect.right && cardRect.right > targetRect.left
        && cardRect.top < targetRect.bottom && cardRect.bottom > targetRect.top;
    if (!overlaps) return;
    const rootLeft = Math.max(0, Math.round(root?.getBoundingClientRect?.().left || 0));
    card.style.setProperty('--neconyan-bk-tour-dock-left', `${rootLeft + 24}px`);
    card.setAttribute('data-dock', 'left');
}

function syncHighlight({ scroll = true } = {}) {
    if (!activeTour) return;
    const step = BK_TOUR_STEPS[activeTour.index];
    const target = findStepTarget(activeTour.root, step);
    if (activeTour.target && activeTour.target !== target) {
        activeTour.target.classList.remove('neconyan-bk-tour-target');
    }
    activeTour.target = target;
    if (target) {
        target.classList.add('neconyan-bk-tour-target');
        if (scroll && typeof target.scrollIntoView === 'function') {
            target.scrollIntoView({
                block: 'nearest',
                inline: 'nearest',
                behavior: prefersReducedMotion() ? 'auto' : 'smooth',
            });
        }
    }
    dockCardAway(target);
    syncSpacer();
}

function renderActiveStep({ scroll = true } = {}) {
    if (!activeTour) return;
    const step = BK_TOUR_STEPS[activeTour.index];
    const { card } = activeTour;
    card.dataset.bkTourStep = step.id;

    const portrait = card.querySelector('.neconyan-bk-tour-portrait');
    if (isImage(portrait)) {
        portrait.src = BEAU_PORTRAITS[step.expression] || BEAU_PORTRAITS.pleased;
    }

    const count = card.querySelector('.neconyan-bk-tour-count');
    if (count) count.textContent = t`Step ${activeTour.index + 1} of ${BK_TOUR_STEPS.length}`;

    const title = card.querySelector('.neconyan-bk-tour-title');
    if (title) title.textContent = t([step.title]);

    const body = card.querySelector('.neconyan-bk-tour-body');
    if (body) appendFormattedCopy(body, step.text);

    const backBtn = card.querySelector('[data-bk-tour-back]');
    if (isButton(backBtn)) {
        backBtn.disabled = activeTour.index === 0;
    }

    const skipBtn = card.querySelector('[data-bk-tour-skip]');
    if (isButton(skipBtn)) {
        skipBtn.hidden = activeTour.index === BK_TOUR_STEPS.length - 1;
    }

    const nextBtn = card.querySelector('[data-bk-tour-next]');
    if (isButton(nextBtn)) {
        nextBtn.textContent = activeTour.index === BK_TOUR_STEPS.length - 1 ? t`Done` : t`Next`;
    }

    syncHighlight({ scroll });
}

function schedulePostNavigationSync() {
    if (!activeTour) return;
    window.clearTimeout(activeTour.syncTimer);
    activeTour.syncTimer = window.setTimeout(() => {
        if (!activeTour) return;
        syncSetupObserver(activeTour.root);
        syncHighlight({ scroll: true });
    }, 120);
}

/**
 * Navigate purely read-only view/step controls when the user clicks Next or Back on Beau's card.
 * Never clicks Begin, checkboxes, GM cards, scenario cards, choice plaques, saves, or model calls.
 */
function navigateSafelyForStep(fromStep, toStep) {
    if (!activeTour) return;
    const { root } = activeTour;
    const view = root.dataset?.bkView || '';

    if (view === 'table') return;

    if (fromStep.id === 'hall' && toStep.view === 'setup' && view === 'hall') {
        const newGame = root.querySelector('.bk-hall .bk-new-game');
        if (isButton(newGame) && !newGame.disabled && isVisible(newGame)) {
            activeTour.openedSetupFromTour = true;
            newGame.click();
            schedulePostNavigationSync();
        }
        return;
    }

    if (toStep.id === 'hall' && view === 'setup' && activeTour.openedSetupFromTour && isSetupWizardAccessible(root)) {
        const hasSurpriseWork = Boolean(root.querySelector('.bk-setup .bk-srp-result, .bk-setup .bk-srp-card, .bk-setup .bk-srp-draw[disabled], .bk-setup .bk-srp-busy'));
        if (hasSurpriseWork) {
            activeTour.openedSetupFromTour = false;
            return;
        }
        const backBtn = root.querySelector('.bk-setup .bk-back');
        if (isButton(backBtn) && !backBtn.disabled && isVisible(backBtn)) {
            activeTour.openedSetupFromTour = false;
            backBtn.click();
            schedulePostNavigationSync();
        }
        return;
    }

    if (toStep.view === 'setup' && toStep.panel && view === 'setup' && isSetupWizardAccessible(root)) {
        const tab = root.querySelector(`.bk-setup [data-bk-setup-step="${toStep.panel}"]`);
        if (isButton(tab) && !tab.disabled && isVisible(tab) && tab.getAttribute('aria-current') !== 'step') {
            tab.click();
            schedulePostNavigationSync();
        }
    }
}

function goToStep(nextIndex, { navigate = true, scroll = true } = {}) {
    if (!activeTour) return;
    if (nextIndex >= BK_TOUR_STEPS.length) {
        closeBkTourRunner({ restoreFocus: true });
        return;
    }
    const clamped = Math.max(0, Math.min(BK_TOUR_STEPS.length - 1, nextIndex));
    const previousStep = BK_TOUR_STEPS[activeTour.index];
    const targetStep = BK_TOUR_STEPS[clamped];
    activeTour.index = clamped;
    if (navigate && previousStep !== targetStep) {
        navigateSafelyForStep(previousStep, targetStep);
    }
    renderActiveStep({ scroll });
}

function createTourDialog() {
    const card = element('aside', 'neconyan-bk-tour');
    card.id = BK_TOUR_ID;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'false');
    card.setAttribute('aria-labelledby', 'neconyan-bk-tour-title');
    card.setAttribute('aria-describedby', 'neconyan-bk-tour-body');
    card.tabIndex = -1;

    const head = element('div', 'neconyan-bk-tour-head');
    const avatar = element('span', 'neconyan-bk-tour-avatar');
    const portrait = element('img', 'neconyan-bk-tour-portrait');
    portrait.src = BEAU_PORTRAITS.pleased;
    portrait.alt = t`Beau`;
    portrait.decoding = 'async';
    avatar.append(portrait);

    const headingWrap = element('div', 'neconyan-bk-tour-heading');
    const meta = element('div', 'neconyan-bk-tour-meta');
    const speaker = element('span', 'neconyan-bk-tour-speaker', t`Beau's Boxes & Kitties tour`);
    const count = element('span', 'neconyan-bk-tour-count');
    count.setAttribute('aria-live', 'polite');
    meta.append(speaker, count);

    const title = element('h2', 'neconyan-bk-tour-title');
    title.id = 'neconyan-bk-tour-title';
    headingWrap.append(meta, title);

    const close = element('button', 'menu_button neconyan-bk-tour-close');
    close.type = 'button';
    close.title = t`Close tour`;
    close.setAttribute('aria-label', t`Close Beau's tour`);
    const closeIcon = element('i', 'fa-solid fa-xmark');
    closeIcon.setAttribute('aria-hidden', 'true');
    close.append(closeIcon);
    close.addEventListener('click', () => closeBkTourRunner({ restoreFocus: true }));

    head.append(avatar, headingWrap, close);

    const body = element('div', 'neconyan-bk-tour-body');
    body.id = 'neconyan-bk-tour-body';

    const actions = element('div', 'neconyan-bk-tour-actions');
    const back = element('button', 'menu_button neconyan-bk-tour-back', t`Back`);
    back.type = 'button';
    back.dataset.bkTourBack = 'true';
    back.addEventListener('click', () => goToStep(activeTour.index - 1));

    const endGroup = element('div', 'neconyan-bk-tour-actions-end');
    const skip = element('button', 'menu_button neconyan-bk-tour-skip', t`Skip`);
    skip.type = 'button';
    skip.dataset.bkTourSkip = 'true';
    skip.addEventListener('click', () => closeBkTourRunner({ restoreFocus: true }));

    const next = element('button', 'menu_button menu_button_primary neconyan-bk-tour-next', t`Next`);
    next.type = 'button';
    next.dataset.bkTourNext = 'true';
    next.addEventListener('click', () => goToStep(activeTour.index + 1));

    endGroup.append(skip, next);
    actions.append(back, endGroup);
    card.append(head, body, actions);
    return card;
}

export function noteUserClick(target) {
    if (!activeTour) return;
    if (!target.closest('.bk-setup')) return;
    if (target.closest('[data-bk-setup-step], .bk-back')) return;
    if (target.closest('.bk-scn-card, .bk-gm-card, .bk-option, .bk-persona-option, .bk-srp-draw, .bk-srp-reroll, .bk-srp-use, [data-bk-persona], [role="radio"], [role="option"], [role="checkbox"], [aria-pressed], input, select, textarea, button')) {
        activeTour.openedSetupFromTour = false;
    }
}

export function noteUserEdit() {
    if (activeTour) activeTour.openedSetupFromTour = false;
}

export function syncBkTourRunner(root) {
    if (!activeTour) return;
    activeTour.root = root;
    syncSetupObserver(root);

    const currentStep = BK_TOUR_STEPS[activeTour.index];
    const resolvedId = resolveBkTourStepForState(root, currentStep.id);
    if (resolvedId && resolvedId !== currentStep.id) {
        const nextIndex = stepIndexById(resolvedId);
        if (nextIndex >= 0) {
            activeTour.index = nextIndex;
            renderActiveStep({ scroll: true });
            return;
        }
    }
    syncHighlight({ scroll: false });
}

export function openBkTourRunner(root, { trigger = null, stepId = '' } = {}) {
    if (!root) return null;

    if (activeTour) {
        activeTour.root = root;
        const requested = stepId ? stepIndexById(stepId) : -1;
        if (requested >= 0) goToStep(requested, { navigate: false });
        activeTour.card.focus({ preventScroll: true });
        return activeTour.card;
    }

    const opener = trigger instanceof HTMLElement
        ? trigger
        : (document.activeElement instanceof HTMLElement ? document.activeElement : null);

    const detectedStepId = stepId || resolveBkTourStepForState(root) || 'hall';
    const initialIndex = Math.max(0, stepIndexById(detectedStepId));
    const card = createTourDialog();

    const onKeydown = event => {
        if (event.key !== 'Escape' || !activeTour) return;
        event.preventDefault();
        event.stopPropagation();
        closeBkTourRunner({ restoreFocus: true });
    };

    const onLayout = () => {
        if (!activeTour) return;
        dockCardAway(activeTour.target);
        syncSpacer();
    };

    activeTour = {
        index: initialIndex,
        root,
        card,
        target: null,
        spacer: null,
        opener,
        openedSetupFromTour: false,
        syncTimer: 0,
        setupObserver: null,
        setupObservedEl: null,
        onKeydown,
        onLayout,
    };

    document.body.classList.add(BK_TOUR_ACTIVE_CLASS);
    document.body.append(card);
    window.addEventListener('keydown', onKeydown, true);
    window.addEventListener('resize', onLayout, { passive: true });
    root.addEventListener('scroll', onLayout, { passive: true });

    syncSetupObserver(root);
    renderActiveStep({ scroll: true });
    card.focus({ preventScroll: true });
    return card;
}

export function closeBkTourRunner({ restoreFocus = true, root = null } = {}) {
    if (!activeTour) return;
    const state = activeTour;
    disconnectSetupObserver();
    activeTour = null;

    window.clearTimeout(state.syncTimer);
    window.removeEventListener('keydown', state.onKeydown, true);
    window.removeEventListener('resize', state.onLayout);
    state.root?.removeEventListener('scroll', state.onLayout);

    state.target?.classList.remove('neconyan-bk-tour-target');
    state.spacer?.remove();
    state.card.remove();
    document.body?.classList.remove(BK_TOUR_ACTIVE_CLASS);

    const liveRoot = root || (state.root?.isConnected ? state.root : null);
    if (!restoreFocus || !liveRoot) return;
    const isUsable = el => el instanceof HTMLElement && el.isConnected && isVisible(el) && !el.hasAttribute('disabled');
    const setupStep = liveRoot.querySelector('.bk-setup [data-bk-setup-step][aria-current="step"]');
    const setupBack = liveRoot.querySelector('.bk-setup .bk-back');
    const heading = liveRoot.querySelector('h1, h2');
    const replayBtn = liveRoot.querySelector('.neconyan-bk-tour-button');
    let destination = null;
    if (isUsable(state.opener)) {
        destination = state.opener;
    } else if (isUsable(replayBtn)) {
        destination = replayBtn;
    } else if (isUsable(setupStep)) {
        destination = setupStep;
    } else if (isUsable(setupBack)) {
        destination = setupBack;
    } else if (heading instanceof HTMLElement && isVisible(heading)) {
        if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
        destination = heading;
    } else {
        if (!liveRoot.hasAttribute('tabindex')) liveRoot.setAttribute('tabindex', '-1');
        destination = liveRoot;
    }
    if (destination instanceof HTMLElement) {
        destination.focus({ preventScroll: true });
    }
}
