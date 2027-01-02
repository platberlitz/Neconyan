import { t } from './i18n.js';
import { isUiClosing } from './ui-motion.js';
import { createWindowMenuButton, describeDockWindow, syncSideWindows } from './window-docks-ui.js';
import { registerDockWindow } from './window-docks.js';

/** The full pages. Each frame holds several tabs, so the whole frame docks as one window. */
const PAGES = [
    { id: 'left-nav-panel', icon: 'fa-sliders', fallback: () => t`Connections` },
    { id: 'user-settings-block', icon: 'fa-gear', fallback: () => t`Settings` },
    { id: 'right-nav-panel', icon: 'fa-address-card', fallback: () => t`Characters` },
];
const PAGE_WIDTH = 480;

function adopt({ id, icon, fallback }) {
    const element = document.getElementById(id);
    const header = element?.querySelector('.sb-shell-header');
    if (!header || header.querySelector('.neco-page-menu')) return;
    const title = () => (id === 'right-nav-panel' ? '' : header.querySelector('.sb-shell-title')?.textContent.trim()) || fallback();
    const isOpen = () => element.classList.contains('openDrawer') && !isUiClosing(element);
    header.querySelector('.sb-shell-close')?.after(createWindowMenuButton({
        className: 'neco-popout-menu neco-page-menu',
        name: fallback(),
        describe: () => describeDockWindow(id),
    }));
    registerDockWindow({
        id,
        icon,
        title,
        page: true,
        normalWidth: PAGE_WIDTH,
        defaultSide: () => 'right',
        getElement: () => element,
        getWidth: () => PAGE_WIDTH,
        setWidth: () => {},
        isOpen,
        isBeside: () => window.innerWidth > 768 && !element.classList.contains('sb-character-editor-fullscreen'),
        showBeside: () => {},
        open: () => {},
        close: () => header.querySelector('.sb-shell-close')?.click(),
    });
    let last = '';
    new MutationObserver(() => {
        const now = [isOpen(), element.classList.contains('sb-character-editor-fullscreen'), title()].join();
        if (now === last) return;
        last = now;
        syncSideWindows();
    }).observe(element, { attributeFilter: ['class', 'data-ui-closing', 'data-sb-active-tab'] });
}

export function watchPages() {
    PAGES.forEach(adopt);
    // The settings frames are built after startup.
    const holder = document.getElementById('top-settings-holder');
    if (holder && PAGES.some(({ id }) => !document.querySelector(`#${id} .neco-page-menu`))) {
        const waiting = new MutationObserver(() => {
            PAGES.forEach(adopt);
            if (PAGES.every(({ id }) => document.querySelector(`#${id} .neco-page-menu`))) waiting.disconnect();
        });
        waiting.observe(holder, { childList: true, subtree: true });
    }
}
