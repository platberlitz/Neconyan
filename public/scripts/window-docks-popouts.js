import { t } from './i18n.js';
import { createWindowMenuButton, describeDockWindow, syncSideWindows } from './window-docks-ui.js';
import { dockWindows, registerDockWindow } from './window-docks.js';

/** Pop-outs keep MovingUI's free position until the user docks, drags or collapses them. */
const POPOUTS = [
    { id: 'floatingPrompt', title: () => t`Author's Note`, icon: 'fa-pencil', normalWidth: 460, controls: '.an-panel-controls', close: '#ANClose', open: '#option_toggle_AN' },
    { id: 'cfgConfig', title: () => t`CFG Scale`, icon: 'fa-sliders', normalWidth: 420, controls: '.panelControlBar', close: '#CFGClose', open: '#option_toggle_CFG' },
    { id: 'logprobsViewer', title: () => t`Token Probabilities`, icon: 'fa-chart-simple', normalWidth: 360, controls: '.logprobs_panel_controls', close: '#logprobsViewerClose', open: '#option_toggle_logprobs' },
    { id: 'groupMemberListPopout', title: () => t`Group members`, icon: 'fa-users', normalWidth: 400, controls: '.panelControlBar', close: '#groupMemberListPopoutClose' },
    { id: 'gallery', title: () => t`Gallery`, icon: 'fa-images', normalWidth: 420, controls: '.panelControlBar', close: '.dragClose' },
];

const isShown = element => Boolean(element?.isConnected) && getComputedStyle(element).display !== 'none';

function adopt({ id, controls, close, open, ...details }) {
    const element = document.getElementById(id);
    if (!element || element.querySelector('.neco-window-menu-button')) return;
    element.querySelector(controls)?.append(createWindowMenuButton({
        className: 'neco-popout-menu',
        name: details.title(),
        describe: () => describeDockWindow(id),
    }));
    let shown = isShown(element);
    let maximized = element.classList.contains('maximized');
    new MutationObserver(() => {
        if (shown === isShown(element) && maximized === element.classList.contains('maximized')) return;
        shown = isShown(element);
        maximized = element.classList.contains('maximized');
        syncSideWindows();
    }).observe(element, { attributeFilter: ['style', 'class'] });
    registerDockWindow({
        ...details,
        id,
        popout: true,
        defaultSide: () => 'right',
        getElement: () => document.getElementById(id),
        getWidth: () => details.normalWidth,
        setWidth: () => {},
        isOpen: () => isShown(document.getElementById(id)),
        isBeside: () => window.innerWidth > 768 && !document.getElementById(id)?.classList.contains('maximized'),
        showBeside: () => document.getElementById(id)?.classList.remove('maximized'),
        open: () => open && document.querySelector(open)?.click(),
        close: () => document.getElementById(id)?.querySelector(close)?.click(),
    });
}

export function watchPopouts() {
    const host = document.getElementById('movingDivs');
    if (!host) return;
    POPOUTS.forEach(adopt);
    new MutationObserver(() => {
        POPOUTS.forEach(adopt);
        if (POPOUTS.some(({ id }) => dockWindows.has(id) && !document.getElementById(id))) syncSideWindows();
    }).observe(host, { childList: true });
}
