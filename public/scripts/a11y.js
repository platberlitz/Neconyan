/**
 * Shared module between login and main app.
 * Be careful what you import!
 */

const buttonSelectors = [
    '.menu_button',
    '.right_menu_button',
    '.mes_button',
    '.drawer-icon',
    '.inline-drawer-icon',
    '.swipe_left',
    '.swipe_right',
    '.character_select',
    '.tags .tag',
    '.jg-menu .jg-button',
    '.bg_example .mobile-only-menu-toggle',
    '.paginationjs-pages li a',
    '#show_more_messages',
    '#show_newer_messages',
].join(', ');

const listSelectors = [
    '.options-content',
    '.list-group',
    '#rm_print_characters_block',
    '#rm_group_members',
    '#rm_group_add_members',
    '.tag_view_list_tags',
    '.secretKeyManagerList',
    '.recentChatList',
    '.dataMaidCategoryContent',
    '#userList',
    '.bg_list',
].join(', ');

const listItemSelectors = [
    '.options-content .list-group-item',
    '.list-group .list-group-item',
    '#rm_print_characters_block .entity_block',
    '#rm_group_members .group_member',
    '#rm_group_add_members .group_member',
    '.tag_view_list_tags .tag_view_item',
    '.secretKeyManagerList .secretKeyManagerItem',
    '.recentChatList .recentChat',
    '.dataMaidCategoryContent .dataMaidItem',
    '#userList .userSelect',
    '.bg_list .bg_example',
].join(', ');

const toolbarSelectors = [
    '.jg-menu',
].join(', ');

const tabListSelectors = [
    '#bg_tabs .bg_tabs_list',
].join(', ');

const tabItemSelectors = [
    '#bg_tabs .bg_tabs_list .bg_tab_button',
].join(', ');

let generatedDrawerContentId = 0;
// Neconyan: the main app swaps in a translated phrase, so this file stays free of app imports.
let formatToggleLabel = (expanded, label) => `${expanded ? 'Collapse' : 'Expand'} ${label}`;

/**
 * Sets how a drawer toggle is labelled, so the caller can translate the whole phrase.
 * @param {(expanded: boolean, label: string) => string} formatter Returns the label for an expanded or a collapsed drawer.
 */
export function setToggleLabelFormatter(formatter) {
    formatToggleLabel = formatter;
}

function getInlineDrawerLabel(icon) {
    const header = icon.closest('.inline-drawer-header');
    if (!(header instanceof HTMLElement)) {
        return 'section';
    }

    const labelSource = header.cloneNode(true);
    labelSource.querySelectorAll('.inline-drawer-icon, .inline-drawer-maximize, .sb-group-meta').forEach(node => node.remove());
    const label = labelSource.textContent?.replace(/\s+/g, ' ').trim();
    return label || 'section';
}

function updateInlineDrawerAccessibility(drawer, expanded = null) {
    if (!(drawer instanceof HTMLElement)) {
        return;
    }

    const icon = drawer.querySelector(':scope > .inline-drawer-header .inline-drawer-icon');
    const content = drawer.querySelector(':scope > .inline-drawer-content');
    if (!(icon instanceof HTMLElement) || !(content instanceof HTMLElement)) {
        return;
    }

    if (!content.id) {
        const baseId = drawer.id || `neconyan-inline-drawer-${++generatedDrawerContentId}`;
        content.id = `${baseId}-content`;
    }

    const isExpanded = expanded ?? (icon.classList.contains('up') || (
        !icon.classList.contains('down')
        && content.hidden !== true
        && content.style.display !== 'none'
    ));
    const label = getInlineDrawerLabel(icon);
    icon.setAttribute('role', 'button');
    icon.setAttribute('aria-controls', content.id);
    icon.setAttribute('aria-expanded', String(isExpanded));
    icon.setAttribute('aria-label', formatToggleLabel(isExpanded, label));
}

/** @type {Record<string, (element: Element) => void>} */
const a11yRules = {
    [buttonSelectors]: (element) => {
        element.setAttribute('role', 'button');
    },
    '.inline-drawer-icon': (element) => {
        updateInlineDrawerAccessibility(element.closest('.inline-drawer'), null);
    },
    [listSelectors]: (element) => {
        element.setAttribute('role', 'list');
    },
    [listItemSelectors]: (element) => {
        element.setAttribute('role', 'listitem');
    },
    [toolbarSelectors]: (element) => {
        element.setAttribute('role', 'toolbar');
    },
    [tabListSelectors]: (element) => {
        element.setAttribute('role', 'tablist');
    },
    [tabItemSelectors]: (element) => {
        element.setAttribute('role', 'tab');
    },
    '#toast-container .toast': (element) => {
        element.setAttribute('role', 'status');
    },
};

const anyA11ySelector = Object.keys(a11yRules).join(', ');

/**
 * Apply accessibility rules to an element.
 * @param {Element} element Element to process.
 */
function applyA11yRules(element) {
    try {
        // Streamed text adds leaves by the dozen. One union test skips the eight
        // selector walks below without changing what any of them would match.
        if (!element.matches(anyA11ySelector) && !element.querySelector(anyA11ySelector)) {
            return;
        }
        for (const [selector, rule] of Object.entries(a11yRules)) {
            // Apply if the element directly matches the selector
            if (element.matches(selector)) {
                rule(element);
            }
            // Apply the rule to descendants
            element.querySelectorAll(selector).forEach(rule);
        }
    } catch (error) {
        console.error('Error applying accessibility rules to element:', element, error);
    }
}

function bindInlineDrawerAccessibilityEvents() {
    document.addEventListener('inline-drawer-toggle', event => {
        const target = event.target instanceof Element ? event.target.closest('.inline-drawer') : null;
        updateInlineDrawerAccessibility(target, null);
    });
}

function setAccessibilityObserver() {
    // Apply for existing elements
    applyA11yRules(document.body);

    // Setup observer for dynamic content
    const observer = new MutationObserver((mutationsList) => {
        for (const mutation of mutationsList) {
            if (mutation.type === 'childList') {
                for (const addedNode of mutation.addedNodes) {
                    if (addedNode instanceof Element && addedNode.nodeType === Node.ELEMENT_NODE) {
                        applyA11yRules(addedNode);
                    }
                }
            }
        }
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true,
    });
}

export function initAccessibility() {
    bindInlineDrawerAccessibilityEvents();
    setAccessibilityObserver();
}
