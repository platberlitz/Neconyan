import { loadStylesheetAsync } from './dynamic-styles.js';
import { t } from './i18n.js';
import { addTourInvitationDismiss, BK_TOUR_INVITE_KEY, dismissTourInvitation } from './neconyan-tour-invitations.js';

export const BK_TOUR_STYLESHEET_VERSION = '20261221-preset-arrows';
export const BK_TOUR_ID = 'neconyan-bk-tour';
export const BK_TOUR_ACTIVE_CLASS = 'neconyan-bk-tour-active';

export const BEAU_PORTRAITS = Object.freeze({
    pleased: 'img/boxes-and-kitties/core/gm-beau-pleased.webp',
    neutral: 'img/boxes-and-kitties/core/gm-beau-neutral.webp',
    worried: 'img/boxes-and-kitties/core/gm-beau-worried.webp',
    grim: 'img/boxes-and-kitties/core/gm-beau-grim.webp',
});

export const BK_TOUR_INVITE = Object.freeze({
    heading: 'Take a quick tour with Beau',
    text: 'I\'m Beau, your butler; let me show you how to play before I drop the dice again (；・∀・)',
});

/** @type {{ root: HTMLElement | null, token: number, rootObserver: MutationObserver | null, bodyObserver: MutationObserver | null, menuObserver: MutationObserver | null, menuObservedEl: HTMLElement | null, onRootClick: ((event: MouseEvent) => void) | null, onRootKeydown: ((event: KeyboardEvent) => void) | null, onRootInput: (() => void) | null, onRootChange: (() => void) | null, syncFrame: number, menuFrame: number, runner: any }} */
const mountState = {
    root: null,
    token: 0,
    rootObserver: null,
    bodyObserver: null,
    menuObserver: null,
    menuObservedEl: null,
    onRootClick: null,
    onRootKeydown: null,
    onRootInput: null,
    onRootChange: null,
    syncFrame: 0,
    menuFrame: 0,
    runner: null,
};

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function scheduleFrame(fn) {
    return typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(fn)
        : window.setTimeout(fn, 0);
}

function cancelFrame(id) {
    if (!id) return;
    if (typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(id);
    } else {
        window.clearTimeout(id);
    }
}

function isTourButtonsHidden() {
    return document.documentElement?.dataset?.sbTourButtonsHidden === 'true';
}

function getBkRoot(explicitRoot = null) {
    if (explicitRoot instanceof HTMLElement && explicitRoot.isConnected) return explicitRoot;
    const byId = document.getElementById('bk-root');
    return byId instanceof HTMLElement ? byId : null;
}

let tourStylesheetPromise = null;
let hallStylesFailed = false;

function isTourStylesheetReady(link) {
    if (!link || String(link.tagName || '').toUpperCase() !== 'LINK') return false;
    if (link.dataset?.loaded !== 'true' || !link.sheet) return false;
    try {
        if (link.sheet.cssRules && typeof link.sheet.cssRules.length === 'number') {
            return link.sheet.cssRules.length > 0;
        }
        return true;
    } catch {
        return true;
    }
}

function removeFailedTourStylesheet() {
    const existing = document.getElementById('bk-tour-stylesheet');
    if (existing && String(existing.tagName || '').toUpperCase() === 'LINK' && !isTourStylesheetReady(existing)) {
        existing.remove();
    }
}

function announceTourLoadError() {
    const message = t`Beau's tour could not load its styles. Please try again.`;
    const toaster = /** @type {any} */ (globalThis)?.toastr;
    if (typeof toaster?.error === 'function') {
        toaster.error(message);
    }
    const root = getBkRoot(mountState.root);
    if (!root) return;
    let notice = root.querySelector('.neconyan-bk-tour-error');
    if (!(notice instanceof HTMLElement)) {
        notice = element('p', 'bk-quiet neconyan-bk-tour-error');
        notice.setAttribute('role', 'alert');
        root.prepend(notice);
    }
    notice.textContent = message;
}

export function ensureBkTourStylesheet() {
    if (typeof document === 'undefined' || !document.head) return Promise.resolve(null);
    const existing = document.getElementById('bk-tour-stylesheet');
    if (existing instanceof HTMLLinkElement && isTourStylesheetReady(existing)) return Promise.resolve(existing);
    if (tourStylesheetPromise) return tourStylesheetPromise;
    removeFailedTourStylesheet();
    tourStylesheetPromise = loadStylesheetAsync(`css/neconyan-bk-tour.css?v=${BK_TOUR_STYLESHEET_VERSION}`, { id: 'bk-tour-stylesheet', priority: 'high' })
        .then(link => {
            if (!isTourStylesheetReady(link)) {
                throw new Error('Beau tour stylesheet did not become ready.');
            }
            hallStylesFailed = false;
            return link;
        })
        .catch(error => {
            removeFailedTourStylesheet();
            throw error;
        })
        .finally(() => {
            tourStylesheetPromise = null;
        });
    return tourStylesheetPromise;
}

async function loadRunner() {
    if (mountState.runner) return mountState.runner;
    mountState.runner = await import('./neconyan-bk-tour-runner.js');
    return mountState.runner;
}

/**
 * Start Beau's Boxes & Kitties guided tour, loading the runner module lazily on first use.
 * Never creates or mutates any campaign, Game Master pick, or settings.
 * @param {{ trigger?: HTMLElement | null, stepId?: string }} [options]
 * @returns {Promise<HTMLElement | null>}
 */
export async function startBkTour({ trigger = null, stepId = '' } = {}) {
    const root = getBkRoot(mountState.root);
    if (!root) return null;
    const activeToken = mountState.token;

    let runner;
    try {
        const [, loadedRunner] = await Promise.all([ensureBkTourStylesheet(), loadRunner()]);
        runner = loadedRunner;
    } catch {
        const liveRoot = getBkRoot(mountState.root);
        if (liveRoot && (!activeToken || mountState.token === activeToken)) {
            announceTourLoadError();
            if (trigger instanceof HTMLElement && trigger.isConnected) {
                trigger.focus({ preventScroll: true });
            }
        }
        return null;
    }

    const liveRoot = getBkRoot(mountState.root);
    if (!liveRoot || (activeToken && mountState.token !== activeToken)) return null;
    if (document.body && !document.body.classList.contains('bk-open') && mountState.root !== liveRoot) return null;

    liveRoot.querySelector('.neconyan-bk-tour-error')?.remove();
    const card = runner.openBkTourRunner(liveRoot, { trigger, stepId });
    if (card) dismissTourInvitation(BK_TOUR_INVITE_KEY);
    return card;
}

/**
 * Tear down Beau's active tour card cleanly, restoring any active Home tour and focus.
 * @param {{ restoreFocus?: boolean }} [options]
 */
export function endBkTour({ restoreFocus = true } = {}) {
    mountState.runner?.closeBkTourRunner({ restoreFocus, root: getBkRoot(mountState.root) });
    document.body?.classList.remove(BK_TOUR_ACTIVE_CLASS);
}

function createHallReplayButton() {
    const btn = element('button', 'menu_button neconyan-bk-tour-button');
    btn.type = 'button';
    btn.setAttribute('aria-label', t`Start Beau's Boxes & Kitties tour`);
    btn.title = t`A guided walk through Boxes & Kitties with Beau`;
    const icon = element('i', 'fa-solid fa-compass');
    icon.setAttribute('aria-hidden', 'true');
    btn.append(icon, element('span', '', t`Beau's tour`));
    btn.addEventListener('click', () => void startBkTour({ trigger: btn }));
    return btn;
}

function createHallInvitation(hallHead) {
    const invite = element('section', 'neconyan-bk-tour-invite');
    invite.setAttribute('aria-label', t`Beau's Boxes & Kitties tour invitation`);

    const avatar = element('span', 'neconyan-bk-tour-avatar');
    const portrait = element('img', 'neconyan-bk-tour-portrait');
    portrait.src = BEAU_PORTRAITS.pleased;
    portrait.alt = t`Beau`;
    portrait.decoding = 'async';
    avatar.append(portrait);

    const content = element('div', 'neconyan-bk-tour-invite-copy');
    content.append(
        element('strong', 'neconyan-bk-tour-invite-title', t([BK_TOUR_INVITE.heading])),
        element('p', '', t([BK_TOUR_INVITE.text])),
    );

    const actions = element('div', 'neconyan-bk-tour-invite-actions');
    const start = element('button', 'menu_button menu_button_primary neconyan-bk-tour-next', t`Take Beau's tour`);
    start.type = 'button';
    start.addEventListener('click', () => {
        void startBkTour({ trigger: start });
    });

    const later = element('button', 'menu_button neconyan-bk-tour-later', t`Not now`);
    later.type = 'button';
    later.addEventListener('click', () => {
        dismissTourInvitation(BK_TOUR_INVITE_KEY);
        hallHead?.querySelector('.neconyan-bk-tour-button')?.focus({ preventScroll: true });
    });

    actions.append(start, later);
    invite.append(avatar, content, actions);
    addTourInvitationDismiss(invite, BK_TOUR_INVITE_KEY, hallHead);
    return invite;
}

function syncHallControls(root) {
    const hall = root.querySelector('.bk-hall');
    const hallHead = hall?.querySelector('.bk-hall-head');
    if (!(hall instanceof HTMLElement) || !(hallHead instanceof HTMLElement)) return;

    if (!isTourButtonsHidden() && !hallStylesFailed && !isTourStylesheetReady(document.getElementById('bk-tour-stylesheet'))) {
        // Unstyled, Beau's portrait shows at full sprite size and stretches the Hall.
        // If the styles fail, the invitation still shows so its button can retry.
        const token = mountState.token;
        const resync = () => { if (mountState.token === token) queueDomSync(); };
        ensureBkTourStylesheet().then(resync, () => { hallStylesFailed = true; resync(); });
        return;
    }

    const titles = hallHead.querySelector('.bk-hall-titles');
    if (titles instanceof HTMLElement && !titles.querySelector('.neconyan-bk-tour-button')) {
        titles.append(createHallReplayButton());
    }

    if (!hall.querySelector('.neconyan-bk-tour-invite')) {
        const invite = createHallInvitation(hallHead);
        const optionalPrompt = hall.querySelector(':scope > .bk-optional-prompt');
        const anchor = optionalPrompt instanceof HTMLElement ? optionalPrompt : hallHead;
        anchor.after(invite);
    }
}

function disconnectMenuObserver() {
    mountState.menuObserver?.disconnect();
    mountState.menuObserver = null;
    mountState.menuObservedEl = null;
}

function observeTableMenu(root) {
    if (typeof MutationObserver !== 'function') return;
    const menu = root.querySelector('.bk-table-view .bk-menu');
    if (!(menu instanceof HTMLElement)) {
        disconnectMenuObserver();
        return;
    }
    if (mountState.menuObservedEl === menu && mountState.menuObserver) return;
    disconnectMenuObserver();
    mountState.menuObservedEl = menu;
    mountState.menuObserver = new MutationObserver(() => {
        if (!mountState.root || !menu.isConnected) {
            disconnectMenuObserver();
            return;
        }
        syncTableMenuControl(mountState.root);
    });
    mountState.menuObserver.observe(menu, { childList: true });
}

function syncTableMenuControl(root) {
    const menu = root.querySelector('.bk-table-view .bk-menu');
    if (!(menu instanceof HTMLElement)) return false;
    if (menu.children.length === 0) {
        observeTableMenu(root);
        return false;
    }
    if (menu.querySelector('.neconyan-bk-tour-button')) return true;

    const item = element('button', 'bk-menu-item neconyan-bk-tour-button');
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    const icon = element('i', 'fa-solid fa-compass');
    icon.setAttribute('aria-hidden', 'true');
    item.append(icon, element('span', '', t`Beau's tour`));
    item.addEventListener('click', () => {
        const menuToggle = root.querySelector('.bk-table-view .bk-menu-button');
        menu.hidden = true;
        if (menuToggle instanceof HTMLElement) menuToggle.setAttribute('aria-expanded', 'false');
        void startBkTour({ trigger: menuToggle instanceof HTMLElement ? menuToggle : item, stepId: 'table' });
    });

    const dangerItem = menu.querySelector('.bk-forfeit, .bk-menu-danger');
    if (dangerItem instanceof HTMLElement) {
        dangerItem.before(item);
    } else {
        menu.append(item);
    }
    observeTableMenu(root);
    return true;
}

function syncTourToLiveDom() {
    const root = getBkRoot(mountState.root);
    if (!root) {
        unmountBkTour();
        return;
    }

    if (root.dataset?.bkView === 'hall' || root.querySelector(':scope > .bk-hall')) {
        syncHallControls(root);
    }

    mountState.runner?.syncBkTourRunner(root);
}

function queueDomSync() {
    if (mountState.syncFrame) return;
    mountState.syncFrame = scheduleFrame(() => {
        mountState.syncFrame = 0;
        syncTourToLiveDom();
    });
}

function queueTableMenuSync() {
    const liveRoot = getBkRoot(mountState.root);
    if (liveRoot) observeTableMenu(liveRoot);
    if (mountState.menuFrame) return;
    mountState.menuFrame = scheduleFrame(() => {
        mountState.menuFrame = 0;
        const root = getBkRoot(mountState.root);
        if (root) syncTableMenuControl(root);
    });
}

/**
 * Mount lightweight Beau tour hooks onto the active #bk-root element.
 * Watches only top-level view swaps (zero subtree scans during gameplay) and tears down on any exit route.
 * @param {HTMLElement | null} [explicitRoot]
 * @returns {boolean}
 */
export function mountBkTour(explicitRoot = null) {
    const root = getBkRoot(explicitRoot);
    if (!root) return false;
    if (mountState.root === root && mountState.rootObserver) {
        syncTourToLiveDom();
        return true;
    }

    unmountBkTour();
    mountState.token += 1;
    mountState.root = root;

    mountState.onRootClick = event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;

        if (target.closest('.bk-menu-button')) {
            queueTableMenuSync();
            return;
        }

        if (!event.isTrusted || !mountState.runner?.isBkTourActive()) return;
        mountState.runner.noteUserClick(target);
        if (target.closest('.bk-new-game, .bk-back, [data-bk-setup-step], .bk-pager-next, .bk-pager-prev, .bk-card, .bk-card-open')) {
            queueDomSync();
        }
    };

    mountState.onRootKeydown = event => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target || !target.closest('.bk-menu-button')) return;
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
            queueTableMenuSync();
        }
    };

    mountState.onRootInput = () => {
        mountState.runner?.noteUserEdit();
    };

    mountState.onRootChange = () => {
        mountState.runner?.noteUserEdit();
    };

    root.addEventListener('click', mountState.onRootClick, true);
    root.addEventListener('keydown', mountState.onRootKeydown, true);
    root.addEventListener('input', mountState.onRootInput, true);
    root.addEventListener('change', mountState.onRootChange, true);

    if (typeof MutationObserver === 'function') {
        mountState.rootObserver = new MutationObserver(() => queueDomSync());
        mountState.rootObserver.observe(root, {
            childList: true,
            attributes: true,
            attributeFilter: ['data-bk-view'],
        });

        mountState.bodyObserver = new MutationObserver(() => {
            if (!mountState.root?.isConnected || !document.body?.classList.contains('bk-open')) {
                unmountBkTour();
            }
        });
        mountState.bodyObserver.observe(document.body, {
            childList: true,
            attributes: true,
            attributeFilter: ['class'],
        });
    }

    syncTourToLiveDom();
    return true;
}

/**
 * Remove all observers, listeners, and active tour UI when Boxes & Kitties closes through any route.
 */
export function unmountBkTour() {
    mountState.token += 1;
    cancelFrame(mountState.syncFrame);
    cancelFrame(mountState.menuFrame);
    mountState.syncFrame = 0;
    mountState.menuFrame = 0;

    endBkTour({ restoreFocus: false });

    if (mountState.root && mountState.onRootClick) {
        mountState.root.removeEventListener('click', mountState.onRootClick, true);
    }
    if (mountState.root && mountState.onRootKeydown) {
        mountState.root.removeEventListener('keydown', mountState.onRootKeydown, true);
    }
    if (mountState.root && mountState.onRootInput) {
        mountState.root.removeEventListener('input', mountState.onRootInput, true);
    }
    if (mountState.root && mountState.onRootChange) {
        mountState.root.removeEventListener('change', mountState.onRootChange, true);
    }
    mountState.rootObserver?.disconnect();
    mountState.bodyObserver?.disconnect();
    disconnectMenuObserver();

    mountState.root = null;
    mountState.rootObserver = null;
    mountState.bodyObserver = null;
    mountState.onRootClick = null;
    mountState.onRootKeydown = null;
    mountState.onRootInput = null;
    mountState.onRootChange = null;
}
