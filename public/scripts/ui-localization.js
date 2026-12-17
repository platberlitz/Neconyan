// Localise known UI captions only, never editable values or user-authored messages.
const userText = [
    '[data-i18n-ignore]', '[translate="no"]', '.notranslate', '[contenteditable="true"]',
    'script', 'style', 'pre', 'code', 'textarea',
    '#chat .mes', '.mes_text', '.mes_reasoning', '.sb-conversation-message', '.sb-conversation-message-text',
    '.ch_name', '.name_text', '.characterName', '.chatName', '.chat_name', '.chatMessage', '.tag', '.tag_name', '.regex_script_name',
    '.persona_name', '#persona_selected_name', '.sb-persona-option-name', '.sb-conversation-persona-option-name', '.sb-conversation-reply-name',
    '.sb-conversation-group-member-name',
    '.sb-chat-file-preview', '.sb-conversation-file-name', '.sb-import-file-name',
    '#sb-topbar-title', '#rm_button_selected_ch h2', '.qr--button-label', '#image_list_header_name',
    '#an_chara_name', '#extension_floating_chara_editing', '.group_select_block_list', '.select_chat_block_filename', '.sb-chat-file-title', '.scratchpad-source',
    '.sbca-filename', '.sbca-owner', '.sbca-owner-choice-name', '.an-note-name', '.neconyan-lorebook-book-name',
    '.neconyan-folder-tab', '.neconyan-folder-tabs-current',
].join(',');
const nonTextareaUserText = userText.split(',').filter(selector => selector !== 'textarea').join(',');
const attributes = ['title', 'placeholder', 'aria-label'];
const nonEmptyDictionaries = new WeakSet();
const localizedText = new WeakMap();
const localizedAttributes = new WeakMap();
const serialMarker = 'data-i18n-rendered';
const textMarker = 'i18n-rendered:';
const dictionaryIds = new WeakMap();
let nextDictionaryId = 0;

function dictionaryId(dictionary) {
    if (!dictionaryIds.has(dictionary)) dictionaryIds.set(dictionary, ++nextDictionaryId);
    return dictionaryIds.get(dictionary);
}

/** Shares explicit attribute provenance with the implicit DOM pass. */
export function rememberLocalizedAttribute(element, dictionary, attribute, value) {
    if (!dictionary || !attributes.includes(attribute)) return;
    let fields = localizedAttributes.get(element);
    if (!fields) localizedAttributes.set(element, fields = new Map());
    fields.set(attribute, { dictionary, value });
}

function wasLocalized(record, dictionary, value) {
    return record?.dictionary === dictionary && record.value === value;
}

// HTML strings from applyLocale carry only the fields that were actually translated.
// Recover those fields on insertion without making their siblings or future text exempt.
function restoreLocalizedFields(element, dictionary) {
    const marker = element.getAttribute(serialMarker);
    if (marker === null) return;
    element.removeAttribute(serialMarker);
    try {
        const [id, fields, texts] = JSON.parse(marker);
        if (id !== dictionaryId(dictionary)) return;
        for (const [attribute, value] of fields) {
            if (element.getAttribute(attribute) === value) rememberLocalizedAttribute(element, dictionary, attribute, value);
        }
        for (const [index, value] of texts) {
            const node = element.childNodes[index];
            if (node?.nodeType === Node.TEXT_NODE && node.data === value) localizedText.set(node, { dictionary, value });
        }
    } catch {
        // Ignore malformed markers in supplied markup.
    }
}

export function serializeLocalizedControls(body, dictionary) {
    for (const element of body.querySelectorAll('*')) {
        const currentFields = localizedAttributes.get(element);
        const fields = currentFields ? Array.from(currentFields).flatMap(([attribute, record]) => {
            const value = element.getAttribute(attribute);
            return wasLocalized(record, dictionary, value) ? [[attribute, value]] : [];
        }) : [];
        const texts = Array.from(element.childNodes).flatMap((node, index) =>
            wasLocalized(localizedText.get(node), dictionary, node.data) ? [[index, node.data]] : []);
        if (!fields.length && !texts.length) continue;
        const protectedSelector = element.tagName === 'TEXTAREA' ? nonTextareaUserText : userText;
        if (!element.closest(protectedSelector)) element.setAttribute(serialMarker, JSON.stringify([dictionaryId(dictionary), fields, texts]));
    }
    // The body wrapper is omitted from the returned fragment. Preserve any bare
    // top-level text as well, with an insertion marker just for that text node.
    for (const node of Array.from(body.childNodes)) {
        if (wasLocalized(localizedText.get(node), dictionary, node.data)) {
            const payload = encodeURIComponent(JSON.stringify([dictionaryId(dictionary), node.data])).replaceAll('-', '%2D');
            node.before(body.ownerDocument.createComment(textMarker + payload));
        }
    }
}

/** Drops prior insertion markers in markup that will be stored inside protected chat content. */
export function discardLocaleProvenance(body) {
    for (const element of body.querySelectorAll(`[${serialMarker}]`)) element.removeAttribute(serialMarker);
    for (const template of body.querySelectorAll('template')) discardLocaleProvenance(template.content);
    const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_COMMENT);
    const comments = [];
    let node;
    while ((node = walker.nextNode())) {
        if (node.data.startsWith(textMarker)) comments.push(node);
    }
    for (const comment of comments) comment.remove();
}

function translatesOwnText(element) {
    const keys = element.getAttribute('data-i18n');
    return keys !== null && keys.split(';').some(key => key.trim() && !key.trim().startsWith('['));
}

const templateIndexes = new WeakMap();
const placeholder = /\$\{(\d+)\}/g;
const structuralAnchor = /[:()[\]"'\u201c\u201d·—–/%]|\.\.\.|\s-\s/;

function isAllowedBroadHole(raw, dictionary) {
    if (!raw || raw !== raw.trim()) return false;
    if (Object.hasOwn(dictionary, raw)) return true;
    if (!/[A-Za-z]/.test(raw)) return !/[\s.。?!？！]/.test(raw);
    return /^\p{Lu}[\p{Script=Latin}\p{M}\p{N}!-~]*$/u.test(raw);
}

// Captions built with t`` before the locale loaded arrive filled in but untranslated, so match them against their ${n} keys.
function templateIndex(dictionary) {
    let index = templateIndexes.get(dictionary);
    if (index) return index;
    index = { byPrefix: new Map(), leading: [], values: new Set() };
    for (const [key, value] of Object.entries(dictionary)) {
        if (typeof value === 'string' && value !== key && value.trim()) index.values.add(value.trim());
        if (!key.includes('${') || typeof value !== 'string') continue;
        const parts = key.split(placeholder);
        if (parts.length < 3 || parts.filter((_, i) => i % 2 === 0).join('').replace(/\s/g, '').length < 3) continue;
        const fixedJoined = parts.filter((_, i) => i % 2 === 0).join(' ');
        const isBroad = (fixedJoined.match(/[A-Za-z]+/g) || []).length < 2 && !structuralAnchor.test(fixedJoined);
        const order = parts.filter((_, i) => i % 2 === 1);
        const isSeparatedRight = idx => idx + 2 < parts.length && parts[idx + 1] === '' && !value.includes(`\${${parts[idx]}}\${${parts[idx + 2]}}`);
        const isSeparatedLeft = idx => idx >= 2 && parts[idx - 1] === '' && !value.includes(`\${${parts[idx - 2]}}\${${parts[idx]}}`);
        const pattern = parts.map((part, i) => {
            if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (isSeparatedRight(i)) return /[a-zA-Z]$/.test(parts[i - 1]) ? '([a-z]*)' : '(.+?)';
            if (isSeparatedLeft(i) && !/[a-zA-Z]$/.test(parts[i - 3])) return '(.+?)';
            return '(.*?)';
        }).join('');
        const template = { expression: new RegExp(`^${pattern}$`, 's'), order, value, fixed: parts.filter((_, i) => i % 2 === 0).join('').length, isBroad, identity: value === key };
        const prefix = parts[0].slice(0, 2);
        if (prefix.length < 2) index.leading.push(template);
        else index.byPrefix.set(prefix, [...(index.byPrefix.get(prefix) || []), template]);
    }
    // The key with the most fixed text is tried first, so a short key such as 'No settings are available for ${0}.' cannot take a
    // longer text that has its own key. Equal lengths keep dictionary order (the sort is stable).
    const mostFixedFirst = (left, right) => right.fixed - left.fixed;
    for (const templates of index.byPrefix.values()) templates.sort(mostFixedFirst);
    index.leading.sort(mostFixedFirst);
    templateIndexes.set(dictionary, index);
    return index;
}

function lookup(key, dictionary, { translateHoles = true } = {}) {
    if (Object.hasOwn(dictionary, key)) return dictionary[key] !== key ? dictionary[key] : null;
    if (!key.length) return null;
    const index = templateIndex(dictionary);
    // Text that is already one of this language's translations (from t``, or localised once already) is not translated again.
    if (index.values.has(key)) return null;
    for (const template of [...(index.byPrefix.get(key.slice(0, 2)) || []), ...index.leading]) {
        const match = template.expression.exec(key);
        if (!match) continue;
        if (template.isBroad && template.order.some((_, i) => !isAllowedBroadHole(match[i + 1], dictionary))) continue;
        if (template.identity) return null;
        const values = Object.fromEntries(template.order.map((slot, i) => [slot, translateHoles && Object.hasOwn(dictionary, match[i + 1]) ? dictionary[match[i + 1]] : match[i + 1]]));
        return template.value.replace(placeholder, (whole, slot) => values[slot] ?? whole);
    }
    return null;
}

function localizeText(text, dictionary) {
    const marker = text.previousSibling;
    if (marker?.nodeType === Node.COMMENT_NODE && marker.data.startsWith(textMarker)) {
        marker.remove();
        try {
            const [id, value] = JSON.parse(decodeURIComponent(marker.data.slice(textMarker.length)));
            if (id === dictionaryId(dictionary) && value === text.data) localizedText.set(text, { dictionary, value });
        } catch {
            // Ignore malformed markers in supplied markup.
        }
    }
    if (wasLocalized(localizedText.get(text), dictionary, text.data)) return;
    localizedText.delete(text);
    const key = text.data.trim();
    const value = key && lookup(key, dictionary);
    if (!value) return;
    text.data = text.data.replace(key, () => value);
    localizedText.set(text, { dictionary, value: text.data });
}

/**
 * One whole message that did not come from a t`` literal (server, provider or browser text), in this dictionary's
 * language: its exact key, else a ${n} key, found the way the run-time localiser finds them. The values in the holes
 * are kept as written, so names, file names, codes and provider wording are never translated. Text with no key, or
 * text that is already a translation, comes back unchanged.
 * @param {string} text
 * @param {Record<string, string>} dictionary
 * @returns {string}
 */
export function localizeString(text, dictionary) {
    const message = String(text ?? '');
    const key = message.trim();
    const value = key && lookup(key, dictionary, { translateHoles: false });
    return value ? message.replace(key, () => value) : message;
}

function localizeAttributes(element, dictionary) {
    restoreLocalizedFields(element, dictionary);
    const scopedBindings = element.getAttribute('data-i18n')?.split(';')
        .map(binding => binding.match(/^\[([^\]]+)\]scoped\./)?.[1]?.trim().toLowerCase());
    for (const attribute of attributes) {
        const source = element.getAttribute(attribute);
        if (wasLocalized(localizedAttributes.get(element)?.get(attribute), dictionary, source)) continue;
        localizedAttributes.get(element)?.delete(attribute);
        // A scoped binding owns its English fallback. Ordinary missing bindings may
        // still find a matching display title, placeholder, or accessible label.
        if (scopedBindings?.includes(attribute)) continue;
        const key = source?.trim();
        const value = key && lookup(key, dictionary);
        if (!value) continue;
        element.setAttribute(attribute, value);
        rememberLocalizedAttribute(element, dictionary, attribute, value);
    }
}

export function localizeControls(root, dictionary) {
    if (!root?.querySelectorAll) return;
    if (!nonEmptyDictionaries.has(dictionary)) {
        if (!Object.keys(dictionary).length) return;
        nonEmptyDictionaries.add(dictionary);
    }
    if (root.closest?.(userText)) {
        if (root.tagName === 'TEXTAREA' && !root.closest(nonTextareaUserText)) localizeAttributes(root, dictionary);
        return;
    }
    if (root.nodeType === Node.ELEMENT_NODE) localizeAttributes(root, dictionary);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
            if (!node.matches(userText)) return NodeFilter.FILTER_ACCEPT;
            if (node.tagName === 'TEXTAREA' && !node.matches(nonTextareaUserText)) localizeAttributes(node, dictionary);
            return NodeFilter.FILTER_REJECT;
        },
    });
    let node;
    while ((node = walker.nextNode())) {
        if (node.nodeType === Node.TEXT_NODE) {
            if (node.parentElement && !translatesOwnText(node.parentElement)) localizeText(node, dictionary);
            continue;
        }
        localizeAttributes(node, dictionary);
    }
}
