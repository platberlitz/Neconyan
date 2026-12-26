export function h(tag, props = {}, children = []) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') element.className = value;
        else if (key === 'text') element.textContent = value;
        else if (key === 'dataset') Object.assign(element.dataset, value);
        else if (key === 'style') element.setAttribute('style', value);
        else if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2), value);
        else if (value === true) element.setAttribute(key, '');
        else element.setAttribute(key, String(value));
    }
    append(element, children);
    return element;
}

export function append(element, children) {
    for (const child of [].concat(children ?? [])) {
        if (child === null || child === undefined || child === false) continue;
        element.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return element;
}

export function clear(element) {
    while (element?.firstChild) element.firstChild.remove();
    return element;
}

export function icon(name, extra = '') {
    return h('i', { class: ['fa-solid', name, extra].filter(Boolean).join(' '), 'aria-hidden': 'true' });
}

export function button(label, { variant = 'quiet', iconName = '', onclick, disabled = false, className = '', ...rest } = {}) {
    const classes = variant === 'primary'
        ? ['menu_button', 'menu_button_primary', 'bk-button', className]
        : variant === 'menu'
            ? ['menu_button', 'bk-button', className]
            : ['bk-button', `bk-button-${variant}`, className];
    return h('button', {
        type: 'button',
        class: classes.filter(Boolean).join(' '),
        disabled,
        onclick,
        ...rest,
    }, [iconName ? icon(iconName) : null, h('span', { text: label })]);
}

/** A kamige has words of its own. */
export const inKamige = () => Boolean(document.getElementById('bk-root')?.dataset.bkKind);

export function heading(text, level = 2, className = 'bk-heading') {
    return h(`h${level === 1 ? 1 : 2}`, { class: className, text });
}

export function sectionTitle(text) {
    return h('div', { class: 'bk-section-title', role: 'heading', 'aria-level': '3', text });
}
