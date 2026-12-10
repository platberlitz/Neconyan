import {
    CHARACTER_CAST_MAX_ALIASES,
    CHARACTER_CAST_MAX_MEMBERS,
    CHARACTER_CAST_VERSION,
    isUnknownCastVersion,
    resolveCastMember,
    suggestCastFromName,
} from './character-cast.js';
import { getCharacterChatName, getCharacterDisplayName } from './character-names.js';
import { formatLocaleSlots } from './localization-format.js';

const CAST_TEXT_MAX = 100;
const CAST_STATUS_DELAY = 500;

/**
 * @typedef {{ name: string, avatar: string|null, aliases: string[] }} CastDraftMember
 * A member while it is being edited: the name may still be blank.
 */

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value) {
    // eslint-disable-next-line no-control-regex
    return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, CAST_TEXT_MAX) : '';
}

/**
 * Editable copy of a stored cast value. Blank names survive so a row being typed into stays put.
 * @param {unknown} value Stored or draft cast value.
 * @returns {CastDraftMember[]}
 */
export function readCastDraft(value) {
    if (!isPlainObject(value) || isUnknownCastVersion(value) || !Array.isArray(value.members)) {
        return [];
    }
    return value.members.filter(isPlainObject).slice(0, CHARACTER_CAST_MAX_MEMBERS).map(member => ({
        name: cleanText(member.name),
        avatar: typeof member.avatar === 'string' && member.avatar ? member.avatar : null,
        aliases: Array.isArray(member.aliases) ? member.aliases.map(cleanText).filter(Boolean).slice(0, CHARACTER_CAST_MAX_ALIASES) : [],
    }));
}

/**
 * Apply an edit to a stored cast value without touching the original.
 * @param {unknown} value Stored or draft cast value.
 * @param {(members: CastDraftMember[]) => void} mutate Edits the member list in place.
 * @returns {{ version: number, members: object[] }|null} Null when no member is left.
 */
export function editCastValue(value, mutate) {
    const members = readCastDraft(value);
    mutate(members);
    const kept = members.slice(0, CHARACTER_CAST_MAX_MEMBERS).map(member => {
        const next = { name: cleanText(member.name), avatar: member.avatar || null };
        const aliases = (member.aliases ?? []).map(cleanText).filter(Boolean).slice(0, CHARACTER_CAST_MAX_ALIASES);
        return aliases.length ? { ...next, aliases } : next;
    });
    return kept.length ? { version: CHARACTER_CAST_VERSION, members: kept } : null;
}

/**
 * Comma-separated alias text as a list (at most four, without repeats).
 * @param {string} text
 * @returns {string[]}
 */
export function parseCastAliases(text) {
    const aliases = [];
    for (const part of String(text ?? '').split(',')) {
        const alias = cleanText(part).trim();
        if (alias && !aliases.some(existing => existing.toLowerCase() === alias.toLowerCase())) {
            aliases.push(alias);
        }
        if (aliases.length >= CHARACTER_CAST_MAX_ALIASES) break;
    }
    return aliases;
}

/** @param {string[]|undefined} aliases */
export function formatCastAliases(aliases) {
    return Array.isArray(aliases) ? aliases.join(', ') : '';
}

export function addCastMember(members, name = '') {
    if (members.length >= CHARACTER_CAST_MAX_MEMBERS) return false;
    members.push({ name: cleanText(name), avatar: null, aliases: [] });
    return true;
}

export function moveCastMember(members, index, offset) {
    const target = index + offset;
    if (index < 0 || index >= members.length || target < 0 || target >= members.length) return false;
    const [member] = members.splice(index, 1);
    members.splice(target, 0, member);
    return true;
}

export function removeCastMember(members, index) {
    if (index < 0 || index >= members.length) return false;
    members.splice(index, 1);
    return true;
}

/**
 * Link a member to a solo library card, filling a blank name from the card's chat name.
 * @param {CastDraftMember[]} members
 * @param {number} index
 * @param {object} card
 */
export function linkCastMember(members, index, card) {
    const member = members[index];
    if (!member || !card?.avatar) return false;
    member.avatar = card.avatar;
    if (!member.name.trim()) {
        member.name = cleanText(getCharacterChatName(card) || getCharacterDisplayName(card));
    }
    return true;
}

export function unlinkCastMember(members, index) {
    const member = members[index];
    if (!member) return false;
    member.avatar = null;
    return true;
}

/**
 * How a member finds its solo card.
 * @param {CastDraftMember} member
 * @param {object[]} characters
 * @returns {{ state: 'linked'|'missing'|'matched'|'none', card: object|null }}
 */
export function castMemberStatus(member, characters) {
    const library = Array.isArray(characters) ? characters : [];
    if (member?.avatar) {
        const linked = library.find(card => card?.avatar === member.avatar);
        return linked ? { state: 'linked', card: linked } : { state: 'missing', card: null };
    }
    const named = member?.name?.trim() ? resolveCastMember({ name: member.name }, library) : null;
    return named ? { state: 'matched', card: named } : { state: 'none', card: null };
}

/**
 * Library cards a member can link to: every card except the one being edited, filtered by a
 * search across Display name and Character name.
 * @param {object[]} characters
 * @param {string|null} selfAvatar
 * @param {string} query
 */
export function castLinkCandidates(characters, selfAvatar, query = '') {
    const needle = String(query ?? '').trim().toLowerCase();
    return (Array.isArray(characters) ? characters : [])
        .filter(card => isPlainObject(card) && typeof card.avatar === 'string' && card.avatar && card.avatar !== selfAvatar)
        .filter(card => {
            if (!needle) return true;
            const text = [getCharacterDisplayName(card), getCharacterChatName(card), card.avatar].join(' ').toLowerCase();
            return text.includes(needle);
        })
        .sort((a, b) => getCharacterDisplayName(a).localeCompare(getCharacterDisplayName(b), undefined, { sensitivity: 'base' }));
}

function make(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function makeButton(className, text, action) {
    const node = make('button', className, text);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
}

function icon(name) {
    const node = make('i', `fa-solid ${name}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
}

/**
 * Draw the Cast editor into `root` and keep it in step with its host.
 *
 * The host owns the stored value and its persistence: `change` applies a structural edit
 * (add, remove, move, link) and redraws, `bindText` wires a name or alias input to the
 * host's text commit. `read` is called at draw and click time so it always sees the
 * current card.
 *
 * @param {HTMLElement} root
 * @param {object} host
 * @param {string} host.scope Unique per editor, used for ids and focus.
 * @param {() => { value: unknown, cardName: string, selfAvatar: string|null }} host.read
 * @param {() => object[]} host.characters
 * @param {(avatar: string) => string} host.thumbnail
 * @param {(mutate: (members: CastDraftMember[]) => void) => boolean} host.change
 * @param {(input: HTMLInputElement, apply: (members: CastDraftMember[], value: string) => void) => void} host.bindText
 * @param {(text: string, key?: string) => string} [host.translate]
 * @param {number} [host.statusDelay] Wait before badges follow a typed name, in milliseconds.
 * @returns {{ render: () => void, close: () => void }}
 */
export function mountCastEditor(root, host) {
    const translate = host.translate ?? (text => text);
    const ui = { menu: -1, picker: null };
    const macroName = index => `{{char${index + 1}}}`;
    const memberLabel = (index, member) => [macroName(index), member?.name].filter(Boolean).join(' ');

    function focusInside(selector) {
        const target = document.querySelector(`[data-cast-editor="${host.scope}"] ${selector}`);
        if (target instanceof HTMLElement) target.focus();
    }

    function reveal(selector) {
        const target = document.querySelector(`[data-cast-editor="${host.scope}"] ${selector}`);
        if (target instanceof HTMLElement) target.scrollIntoView({ block: 'nearest' });
    }

    function close() {
        if (ui.menu < 0 && !ui.picker) return;
        ui.menu = -1;
        ui.picker = null;
        render();
    }

    // Badges follow a typed name a moment later, without losing the field being typed in.
    let statusTimer = null;
    function refreshStatus() {
        clearTimeout(statusTimer);
        statusTimer = setTimeout(() => {
            if (!root.isConnected || ui.menu >= 0 || ui.picker) return;
            const active = document.activeElement;
            const keep = active instanceof HTMLInputElement && root.contains(active)
                ? { id: active.id, start: active.selectionStart, end: active.selectionEnd }
                : null;
            render();
            const next = keep ? document.getElementById(keep.id) : null;
            if (!(next instanceof HTMLInputElement)) return;
            next.focus({ preventScroll: true });
            next.setSelectionRange(keep.start, keep.end);
        }, host.statusDelay ?? CAST_STATUS_DELAY);
    }

    function structural(mutate, focus = '') {
        ui.menu = -1;
        ui.picker = null;
        const applied = host.change(mutate);
        // The host may redraw the whole page; draw this section again only while it is on screen.
        if (root.isConnected) render();
        if (applied !== false && focus) focusInside(focus);
        return applied;
    }

    function renderMenu(wrap, index, count, member, status) {
        const menu = make('div', 'nn-cast-menu');
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', formatLocaleSlots(translate('Options for ${0}'), memberLabel(index, member)));
        const item = (label, name, action, disabled = false) => {
            const node = makeButton('nn-cast-menu-item', '', action);
            node.setAttribute('role', 'menuitem');
            node.disabled = disabled;
            node.append(icon(name), make('span', '', translate(label)));
            menu.append(node);
        };
        const linked = status.state === 'linked' || status.state === 'missing';
        item(linked ? 'Relink solo card' : 'Link solo card', 'fa-link', () => openPicker(index));
        item('Move up', 'fa-arrow-up', () => structural(members => moveCastMember(members, index, -1), `[data-cast-index="${index - 1}"] .nn-cast-avatar`), index === 0);
        item('Move down', 'fa-arrow-down', () => structural(members => moveCastMember(members, index, 1), `[data-cast-index="${index + 1}"] .nn-cast-avatar`), index >= count - 1);
        item('Unlink', 'fa-link-slash', () => structural(members => unlinkCastMember(members, index), `[data-cast-index="${index}"] .nn-cast-avatar`), !member.avatar);
        menu.addEventListener('keydown', event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            const items = [...menu.querySelectorAll('.nn-cast-menu-item:not(:disabled)')];
            const at = items.indexOf(document.activeElement);
            items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
        });
        wrap.append(menu);
    }

    function openPicker(index) {
        const member = readCastDraft(host.read().value)[index];
        const status = member ? castMemberStatus(member, host.characters()) : { card: null };
        ui.menu = -1;
        ui.picker = { index, query: '', selected: status.card?.avatar ?? null };
        render();
        focusInside('.nn-cast-picker-search');
        reveal('.nn-cast-picker');
    }

    function renderPicker(container) {
        const { index } = ui.picker;
        const read = host.read();
        const picker = make('div', 'nn-cast-picker');
        picker.setAttribute('role', 'group');
        const title = make('p', 'nn-cast-picker-title', formatLocaleSlots(translate('Link a solo card to ${0}'), macroName(index)));
        title.id = `nn-cast-picker-title-${host.scope}`;
        picker.setAttribute('aria-labelledby', title.id);
        const search = make('input', 'text_pole nn-cast-picker-search');
        search.type = 'search';
        search.placeholder = translate('Search your characters');
        search.setAttribute('aria-label', translate('Search your characters'));
        search.autocomplete = 'off';
        search.value = ui.picker.query;
        const list = make('div', 'nn-cast-picker-list');
        list.setAttribute('role', 'listbox');
        list.setAttribute('aria-labelledby', title.id);
        const link = makeButton('menu_button nn-cast-primary nn-cast-link', translate('Link', 'scoped.cast.link'), () => {
            const card = host.characters().find(candidate => candidate?.avatar === ui.picker?.selected);
            if (card) structural(members => linkCastMember(members, index, card), `[data-cast-index="${index}"] .nn-cast-avatar`);
        });
        const fill = () => {
            list.replaceChildren();
            const candidates = castLinkCandidates(host.characters(), read.selfAvatar, ui.picker.query);
            for (const card of candidates) {
                const option = makeButton('nn-cast-picker-option', '', () => {
                    ui.picker.selected = card.avatar;
                    for (const other of list.children) other.setAttribute('aria-selected', String(other === option));
                    link.disabled = false;
                });
                option.setAttribute('role', 'option');
                option.dataset.castAvatar = card.avatar;
                option.setAttribute('aria-selected', String(card.avatar === ui.picker.selected));
                const thumb = make('img', 'nn-cast-picker-thumb');
                thumb.alt = '';
                thumb.loading = 'lazy';
                thumb.src = host.thumbnail(card.avatar);
                const names = make('span', 'nn-cast-picker-names');
                const display = getCharacterDisplayName(card);
                const chat = getCharacterChatName(card);
                names.append(make('span', 'nn-cast-picker-name', display || card.avatar));
                if (chat && chat !== display) names.append(make('span', 'nn-cast-picker-sub', chat));
                for (const name of names.children) name.setAttribute('data-i18n-ignore', '');
                option.append(thumb, names);
                list.append(option);
            }
            if (!candidates.length) list.append(make('p', 'nn-cast-muted', translate('No matching characters')));
            link.disabled = !candidates.some(card => card.avatar === ui.picker.selected);
        };
        search.addEventListener('input', () => { ui.picker.query = search.value; fill(); });
        const actions = make('div', 'nn-cast-picker-actions');
        actions.append(makeButton('menu_button nn-cast-secondary', translate('Cancel'), () => {
            close();
            focusInside(`[data-cast-index="${index}"] .nn-cast-avatar`);
        }), link);
        picker.append(title, search, list, actions);
        fill();
        container.append(picker);
    }

    function renderStatus(li, index, status, duplicateOf) {
        if (duplicateOf < 0 && status.state !== 'missing' && status.state !== 'matched') return;
        const line = make('div', 'nn-cast-status');
        const badge = make('span', 'nn-cast-badge');
        if (duplicateOf >= 0) {
            // Saving keeps only the first member with a name, so say which one wins.
            badge.dataset.tone = 'warning';
            badge.classList.add('nn-cast-duplicate');
            badge.append(icon('fa-triangle-exclamation'), make('span', '', formatLocaleSlots(translate('Same name as ${0}'), macroName(duplicateOf))));
            line.append(badge);
        } else if (status.state === 'missing') {
            badge.dataset.tone = 'warning';
            badge.append(icon('fa-triangle-exclamation'), make('span', '', translate('Solo card not found')));
            line.append(badge,
                makeButton('nn-cast-text-btn nn-cast-relink', translate('Relink'), () => openPicker(index)),
                makeButton('nn-cast-text-btn nn-cast-unlink', translate('Unlink'), () => structural(members => unlinkCastMember(members, index), `[data-cast-index="${index}"] .nn-cast-avatar`)));
        } else {
            badge.dataset.tone = 'info';
            badge.append(icon('fa-link'), make('span', '', translate('Matched by name')));
            badge.title = formatLocaleSlots(translate('Uses ${0} from your library because the names match.'), getCharacterDisplayName(status.card));
            line.append(badge);
        }
        li.append(line);
    }

    function renderMember(list, members, index, characters) {
        const member = members[index];
        const count = members.length;
        const status = castMemberStatus(member, characters);
        const li = make('li', 'nn-cast-member');
        li.dataset.castIndex = String(index);
        li.dataset.castState = status.state;
        const row = make('div', 'nn-cast-row');
        const wrap = make('div', 'nn-cast-avatar-wrap');
        const avatar = makeButton('nn-cast-avatar', '', () => {
            ui.picker = null;
            ui.menu = ui.menu === index ? -1 : index;
            render();
            if (ui.menu !== index) return;
            focusInside(`[data-cast-index="${index}"] .nn-cast-menu-item:not(:disabled)`);
            reveal('.nn-cast-menu');
        });
        avatar.setAttribute('aria-haspopup', 'menu');
        avatar.setAttribute('aria-expanded', String(ui.menu === index));
        avatar.setAttribute('aria-label', formatLocaleSlots(translate('Options for ${0}'), memberLabel(index, member)));
        if (status.card) {
            const img = make('img', 'nn-cast-avatar-img');
            img.alt = '';
            img.src = host.thumbnail(status.card.avatar);
            avatar.append(img);
        } else {
            avatar.append(icon('fa-paw'));
        }
        const number = make('span', 'nn-cast-index', String(index + 1));
        number.setAttribute('aria-hidden', 'true');
        avatar.append(number);
        wrap.append(avatar);
        if (ui.menu === index) renderMenu(wrap, index, count, member, status);

        const fields = make('div', 'nn-cast-fields');
        const name = make('input', 'text_pole nn-cast-name');
        name.type = 'text';
        name.id = `nn-cast-${host.scope}-name-${index}`;
        name.maxLength = CAST_TEXT_MAX;
        name.autocomplete = 'off';
        name.value = member.name;
        name.placeholder = formatLocaleSlots(translate('Name for ${0}'), macroName(index));
        name.setAttribute('aria-label', formatLocaleSlots(translate('Name for ${0}'), macroName(index)));
        host.bindText(name, (members, value) => { if (members[index]) members[index].name = cleanText(value); });
        name.addEventListener('input', refreshStatus);
        const aliases = make('input', 'text_pole nn-cast-aliases');
        aliases.type = 'text';
        aliases.id = `nn-cast-${host.scope}-aliases-${index}`;
        aliases.maxLength = (CAST_TEXT_MAX + 2) * CHARACTER_CAST_MAX_ALIASES;
        aliases.autocomplete = 'off';
        aliases.value = formatCastAliases(member.aliases);
        aliases.placeholder = translate('Aliases, e.g. Haitham');
        aliases.setAttribute('aria-label', formatLocaleSlots(translate('Aliases for ${0}, separated by commas'), macroName(index)));
        host.bindText(aliases, (members, value) => { if (members[index]) members[index].aliases = parseCastAliases(value); });
        fields.append(name, aliases);

        const remove = makeButton('nn-cast-remove', '', () => structural(members => removeCastMember(members, index),
            count > 1 ? `[data-cast-index="${Math.max(0, index - 1)}"] .nn-cast-name` : '.nn-cast-add'));
        remove.setAttribute('aria-label', formatLocaleSlots(translate('Remove ${0}'), memberLabel(index, member)));
        remove.append(icon('fa-xmark'));
        row.append(wrap, fields, remove);
        li.append(row);
        const key = member.name.trim().toLowerCase();
        renderStatus(li, index, status, key ? members.findIndex((other, at) => at < index && other.name.trim().toLowerCase() === key) : -1);
        if (ui.picker?.index === index) renderPicker(li);
        list.append(li);
    }

    function render() {
        const read = host.read();
        const members = readCastDraft(read.value);
        const section = make('div', 'nn-cast');
        section.dataset.castEditor = host.scope;
        section.setAttribute('role', 'group');
        const head = make('div', 'nn-cast-head');
        const title = make('span', 'nn-cast-title', translate('Cast', 'scoped.cast.title'));
        title.id = `nn-cast-title-${host.scope}`;
        section.setAttribute('aria-labelledby', title.id);
        head.append(title);
        if (members.length) head.append(make('span', 'nn-cast-count', formatLocaleSlots(translate('${0} of ${1}'), members.length, CHARACTER_CAST_MAX_MEMBERS)));
        section.append(head);

        if (isUnknownCastVersion(read.value)) {
            section.append(make('p', 'nn-cast-muted', translate('A newer version of Neconyan saved this cast, so it cannot be changed here.')));
            root.replaceChildren(section);
            return;
        }

        if (members.length) {
            const list = make('ol', 'nn-cast-list');
            const characters = host.characters();
            members.forEach((member, index) => renderMember(list, members, index, characters));
            section.append(list);
        } else {
            const suggestion = suggestCastFromName(read.cardName);
            if (suggestion.length >= 2) {
                const hint = make('div', 'nn-cast-suggest');
                hint.append(make('p', 'nn-cast-muted', formatLocaleSlots(translate('This card looks like it plays more than one character: ${0}.'), suggestion.join(', '))));
                hint.append(makeButton('menu_button nn-cast-secondary nn-cast-setup', translate('Set up cast'), () => structural(next => {
                    for (const suggested of suggestCastFromName(host.read().cardName)) addCastMember(next, suggested);
                }, '[data-cast-index="0"] .nn-cast-name')));
                section.append(hint);
            } else {
                section.append(make('p', 'nn-cast-muted', translate('Playing more than one character? Add each one so {{char1}}, {{char2}} and trackers know who is who.')));
            }
        }

        const foot = make('div', 'nn-cast-foot');
        const full = members.length >= CHARACTER_CAST_MAX_MEMBERS;
        const add = makeButton('menu_button nn-cast-secondary nn-cast-add', '', () => structural(next => { addCastMember(next); }, `[data-cast-index="${members.length}"] .nn-cast-name`));
        add.append(icon('fa-plus'), make('span', '', translate('Add character')));
        add.disabled = full;
        foot.append(add);
        if (full) foot.append(make('span', 'nn-cast-muted nn-cast-limit', translate('Up to 8 characters')));
        section.append(foot);
        root.replaceChildren(section);
    }

    root.addEventListener('keydown', event => {
        // The Classic editor sits inside the character form: Enter in a cast field must not submit it.
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
            event.preventDefault();
            event.target.dispatchEvent(new Event('change', { bubbles: true }));
            return;
        }
        if (event.key !== 'Escape' || (ui.menu < 0 && !ui.picker)) return;
        const index = ui.menu >= 0 ? ui.menu : ui.picker.index;
        event.preventDefault();
        event.stopPropagation();
        close();
        focusInside(`[data-cast-index="${index}"] .nn-cast-avatar`);
    });
    const outside = event => {
        if (!root.isConnected) {
            document.removeEventListener('pointerdown', outside, true);
            return;
        }
        if (ui.menu < 0) return;
        const menu = root.querySelector('.nn-cast-menu');
        const wrap = menu?.parentElement;
        if (wrap && event.target instanceof Node && wrap.contains(event.target)) return;
        // Remove the menu in place: a full redraw here would swallow the click that follows.
        ui.menu = -1;
        menu?.remove();
        wrap?.querySelector('.nn-cast-avatar')?.setAttribute('aria-expanded', 'false');
    };
    document.addEventListener('pointerdown', outside, true);

    render();
    return { render, close };
}
