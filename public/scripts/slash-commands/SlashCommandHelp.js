// Parser-only callers render in the registration language until browser locales are ready.
export let t = (strings, ...values) => String.raw({ raw: strings }, ...values);
export let translate = value => value;
export let helpLocaleReady = false;

export function initSlashCommandHelpLocale(tag, lookup) {
    t = tag;
    translate = lookup;
    helpLocaleReady = true;
}

export function enumDisplayText(entry) {
    if (typeof entry === 'string') return entry;
    return entry.displayRole === 'hint' ? translate(entry.value) : entry.value;
}

/** A command's return value or description in the page's language, or as written when it has no translation. */
export const commandText = value => typeof value === 'string' ? translate(value) : value;

/** Translate the sentences in a command's help. Examples and marked names stay as they are. */
export function localizeCommandHelp(root) {
    for (const node of root.childNodes ?? []) {
        if (node.nodeType === 3) {
            const text = node.data.trim();
            const translated = text ? translate(text) : text;
            if (translated !== text) node.data = node.data.replace(text, () => translated);
        } else if (node.nodeType === 1 && !node.matches('pre, code, [data-i18n-ignore]')) {
            localizeCommandHelp(node);
        }
    }
}

/** Hands the text of a frame such as "(optional) ${0}" to style.css, which draws it before and after the element. */
export function setHelpFrame(element, frame) {
    const [before, after = ''] = frame.split('${0}');
    element.dataset.frameBefore = before;
    element.dataset.frameAfter = after;
}

/** Render the values or types alongside an argument, retaining the spans used for separators. */
export function renderArgumentValues(arg, argumentTitle) {
    const values = document.createElement('span');
    values.setAttribute('data-i18n-ignore', '');
    if (arg.enumList.length) {
        values.classList.add('argument-enums');
        if (argumentTitle) values.title = t`${argumentTitle} - Accepted values`;
        for (const entry of arg.enumList) {
            const item = document.createElement('span');
            item.classList.add('argument-enum');
            item.textContent = enumDisplayText(entry);
            values.append(item);
        }
    } else {
        values.classList.add('argument-types');
        if (argumentTitle) values.title = t`${argumentTitle} - Accepted types`;
        for (const type of arg.typeList) {
            const item = document.createElement('span');
            item.classList.add('argument-type');
            item.textContent = translate(type);
            values.append(item);
        }
    }
    return values;
}
