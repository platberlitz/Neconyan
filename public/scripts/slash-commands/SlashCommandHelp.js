// Parser-only callers render in the registration language until browser locales are ready.
export let t = (strings, ...values) => String.raw({ raw: strings }, ...values);
let translate = value => value;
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
