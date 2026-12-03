/*
 * The History button and the two meters sit in the lorebook entry toolbar. Their markup is built
 * here without imports so the workspace can create it in the task that opens the lorebook tab.
 * The tools module loads after that and binds them. On phones the meters wrap onto their own
 * row, so adding them once a book has opened pushed every entry down under the finger.
 */

function element(tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = className;
    return node;
}

function button(text, className) {
    const node = element('button', text, className);
    node.type = 'button';
    return node;
}

/** Creates the three controls once and returns them. They stay disabled until the tools module binds them. */
export function mountLorebookToolbarSeats(root) {
    const existing = root.querySelector('#neco-lore-token-meter');
    const healthSeat = root.querySelector('#neco-lore-health-button');
    if (existing instanceof HTMLElement && healthSeat instanceof HTMLElement) {
        return {
            historyButton: root.querySelector('#neco-lore-history-button'),
            healthButton: healthSeat,
            healthIcon: healthSeat.querySelector('i'),
            healthBadge: healthSeat.querySelector('.neco-lore-badge'),
            tokenButton: existing,
            batteryFill: existing.querySelector('.neco-lore-battery-fill'),
            tokenLabel: existing.querySelector('.neco-lore-token-label'),
            tokenWarning: existing.querySelector('i'),
        };
    }

    const historyButton = button('History', 'menu_button');
    historyButton.id = 'neco-lore-history-button';
    historyButton.disabled = true;

    const healthButton = button('', 'menu_button neco-lore-health-button');
    healthButton.id = 'neco-lore-health-button';
    healthButton.hidden = true;
    healthButton.disabled = true;
    const healthIcon = element('i', '', 'fa-solid fa-shield-halved');
    healthIcon.setAttribute('aria-hidden', 'true');
    const healthBadge = element('span', '', 'neco-lore-badge');
    healthBadge.hidden = true;
    healthButton.append(healthIcon, element('span', 'Health'), healthBadge);

    const tokenButton = button('', 'menu_button neco-lore-token-meter');
    tokenButton.id = 'neco-lore-token-meter';
    tokenButton.setAttribute('aria-label', 'Always active token footprint - open token inspector');
    tokenButton.hidden = true;
    tokenButton.disabled = true;
    const battery = element('span', '', 'neco-lore-battery');
    battery.setAttribute('aria-hidden', 'true');
    const batteryFill = element('span', '', 'neco-lore-battery-fill');
    battery.append(batteryFill);
    const tokenLabel = element('span', '', 'neco-lore-token-label');
    const tokenWarning = element('i', '', 'fa-solid fa-triangle-exclamation');
    tokenWarning.setAttribute('aria-hidden', 'true');
    tokenWarning.hidden = true;
    tokenButton.append(battery, tokenLabel, tokenWarning);

    root.querySelector('.world_popup_action_group--entry')?.append(historyButton, healthButton, tokenButton);
    return { historyButton, healthButton, healthIcon, healthBadge, tokenButton, batteryFill, tokenLabel, tokenWarning };
}

/** The meters belong to an open book, so they follow the editor in the same task. */
export function syncLorebookToolbarSeats(root, hasBook) {
    const healthButton = root.querySelector('#neco-lore-health-button');
    const tokenButton = root.querySelector('#neco-lore-token-meter');
    if (healthButton instanceof HTMLElement) healthButton.hidden = !hasBook;
    if (tokenButton instanceof HTMLElement) tokenButton.hidden = !hasBook;
}
