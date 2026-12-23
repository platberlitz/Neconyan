import { button, h, icon } from '../ui.js';
import { loadRoomStyles, roomFeed } from '../components/room-feed.js';

/* The Chatroom's style editor, loaded when 'Edit styles' is pressed: the nine platforms' prompts, and styles of the
   player's own. Only this dialog ever reads prompts. What is typed stays in `drafts` until the account has it, so a
   failed save, a conflict or another tab of the dialog loses nothing. */
const IGNORE = { 'data-i18n-ignore': 'true' };
const PATH = '/chatroom-styles';
const NEW = 'new';
const PREVIEW = [
    { kind: 'post', name: 'Ada', label: 'Dockside', tone: 42, text: '> the bell rang twice\nNobody was near it.' },
    { kind: 'reply', name: 'Netmender', label: 'Harbour wall', tone: 150, to: 'Ada', text: 'Somebody was. Ask who has the key.' },
    { kind: 'event', text: 'The bell is being watched tonight' },
    { kind: 'you', name: 'You', text: 'I have the key.' },
];
let count = 0;
// A browser closes a dialog by itself on a second Escape, whatever is typed in it.
const onEscape = run => event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    run();
};

function ask(host, { title, text, ok, cancel }) {
    return new Promise(resolve => {
        const id = `bk-style-ask-${++count}`;
        const done = answer => { box.close(); box.remove(); resolve(answer); };
        const box = h('dialog', { class: 'popup bk-shop-sheet bk-style-ask', 'aria-labelledby': id, oncancel: event => { event.preventDefault(); done(false); }, onkeydown: onEscape(() => done(false)) }, [
            h('h2', { id, class: 'bk-heading', text: title }),
            h('p', { text, ...IGNORE }),
            h('div', { class: 'bk-style-pair' }, [
                button(cancel, { onclick: () => done(false) }),
                button(ok, { variant: 'primary', className: 'bk-style-yes', onclick: () => done(true) }),
            ]),
        ]);
        host.append(box);
        box.showModal();
    });
}

/**
 * Opens the editor over the table or the builder.
 * @param {object} options current: the style in use; useLabel and onUse(id): the 'use' button; onChange(): the account's styles changed
 */
export async function openRoomStyles({ api, trigger, current = '', useLabel = 'Use this style', onUse, onChange = () => {} }) {
    await loadRoomStyles();
    let library = await api.call('GET', `${PATH}/library`);
    let part = 'platforms';
    let platform = library.platforms.some(item => item.id === current) ? current : library.platforms[0].id;
    let editing = null;
    let busy = false;
    const drafts = new Map();
    if (library.styles.some(item => item.id === current)) { part = 'styles'; editing = current; }

    const title = `bk-style-title-${++count}`;
    const status = h('p', { class: 'bk-quiet bk-style-status', role: 'status' });
    const error = h('p', { class: 'bk-error', role: 'alert', hidden: true });
    const body = h('div', { class: 'popup-body bk-style-body', id: `${title}-panel`, role: 'tabpanel' });
    const tabs = [['platforms', 'Platform prompts'], ['styles', 'Your styles']].map(([id, text]) => h('button', {
        type: 'button', role: 'tab', id: `${title}-${id}`, 'aria-controls': `${title}-panel`, dataset: { bkStylePart: id },
        onclick: () => show(id),
        onkeydown: event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            show(event.key === 'Home' ? 'platforms' : event.key === 'End' ? 'styles' : id === 'styles' ? 'platforms' : 'styles');
            tabs.find(tab => tab.dataset.bkStylePart === part).focus();
        },
    }, [h('span', { text })]));
    const dialog = h('dialog', { class: 'popup bk-shop-sheet bk-style-sheet', 'aria-labelledby': title, oncancel: event => { event.preventDefault(); void leave(); }, onkeydown: onEscape(() => void leave()), onclick: event => { if (event.target === dialog) void leave(); } }, [
        h('header', { class: 'bk-room-sheet-head' }, [
            h('span', { class: 'bk-drawer-title', id: title, text: 'Chatroom styles' }),
            h('button', { type: 'button', class: 'bk-drawer-close', 'aria-label': 'Close the style editor', onclick: () => void leave() }, [icon('fa-xmark')]),
        ]),
        h('div', { class: 'bk-style-tabs', role: 'tablist', 'aria-label': 'Chatroom styles' }, tabs),
        body,
    ]);

    const say = (text, bad = false) => {
        status.textContent = bad ? '' : text;
        error.textContent = bad ? text : '';
        error.hidden = !bad;
    };
    const platformOf = id => library.platforms.find(item => item.id === id);
    const styleOf = id => library.styles.find(item => item.id === id);
    // A key the account does not have is a style still to be added: a new one, or one deleted on another screen.
    const saved = key => styleOf(key) ?? platformOf(key) ?? { name: '', prompt: '', look: 'mixed' };
    const value = key => ({ ...saved(key), ...drafts.get(key) });
    const lookLabel = id => platformOf(id)?.label ?? id;

    function draft(key, patch) {
        const next = { ...drafts.get(key), ...patch };
        const base = saved(key);
        if (Object.entries(next).every(([name, text]) => text === base?.[name])) drafts.delete(key);
        else drafts.set(key, next);
        sync();
    }

    function close() {
        dialog.close();
        dialog.remove();
        trigger?.focus();
    }

    const mayLeave = async () => !busy && (!drafts.size || ask(dialog, { title: 'Leave without saving?', text: 'What you typed has not been saved.', ok: 'Leave', cancel: 'Keep editing' }));
    const leave = async () => { if (await mayLeave()) close(); };

    // One change to the account's library. Whatever goes wrong, the drafts stay.
    async function send(method, tail, payload, done) {
        if (busy) return false;
        busy = true;
        say('Saving...');
        sync();
        try {
            library = await api.call(method, PATH + tail, { revision: library.revision, ...payload });
            onChange();
            say(done);
            return true;
        } catch (failure) {
            const latest = failure?.body?.chatroomStyles;
            if (latest) {
                for (const [key, typed] of drafts) if (styleOf(key)) drafts.set(key, { ...styleOf(key), ...typed });
                library = latest;
                onChange();
            }
            const gone = latest && part === 'styles' && editing && editing !== NEW && !styleOf(editing);
            if (gone && !drafts.has(editing)) editing = null;
            say(gone
                ? editing ? 'That style was deleted on another screen. Save it here to add it again.' : 'That style was already deleted on another screen.'
                : latest ? `Your styles changed on another screen. ${drafts.size ? 'What you typed is still here: check it, then save again.' : 'Check them, then try again.'}` : failure?.message || 'That could not be saved. Try again.', true);
            return false;
        } finally {
            busy = false;
            draw();
        }
    }

    // Set by each part: its pills and buttons, after a change to a draft.
    let sync = () => {};

    function field(label, control, key, name, max) {
        const id = `${title}-${name}`;
        const counter = max ? h('span', { class: 'bk-scn-count', 'aria-hidden': 'true' }) : null;
        const tell = () => { if (counter) counter.textContent = `${control.value.length} / ${max.toLocaleString('en-GB')}`; };
        control.id = id;
        control.value = value(key)[name];
        control.disabled = library.readOnly;
        control.addEventListener(control.tagName === 'SELECT' ? 'change' : 'input', () => { draft(key, { [name]: control.value }); tell(); });
        if (max) {
            control.setAttribute('maxlength', String(max));
            tell();
        }
        return h('div', { class: 'bk-field' }, [h('label', { class: 'bk-field-label', for: id, text: label }), control, counter]);
    }

    const instructions = (key, save) => h('textarea', { class: 'text_pole bk-input bk-scn-textarea bk-style-prompt', rows: '7', onkeydown: event => {
        // The page's own Ctrl+Enter would regenerate a chat reply.
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); void save(); }
    } });
    const pill = (text, on) => h('span', { class: 'bk-style-pill', text, dataset: { bkOn: String(on) } });

    function drawPlatforms() {
        const item = platformOf(platform);
        const changed = library.platforms.filter(entry => entry.changed).length;
        const pick = h('select', { class: 'text_pole bk-input', id: `${title}-platform`, onchange: () => { platform = pick.value; say(''); draw(); } },
            library.platforms.map(entry => h('option', { value: entry.id, text: entry.changed ? `${entry.label} (changed)` : entry.label })));
        pick.value = platform;
        const save = async () => {
            if (!drafts.has(platform)) return;
            const id = platform;
            const { prompt } = value(id);
            // What is typed is dropped only once the account has it; anything typed meanwhile is kept.
            const sent = drafts.get(id);
            if (await send('PUT', '/platforms', { platform: id, prompt }, `Saved. ${item.label} uses your prompt from the next feed.`) && drafts.get(id) === sent) { drafts.delete(id); draw(); }
        };
        const reset = async id => {
            const all = id === null;
            const mine = library.platforms.filter(entry => (all || entry.id === id) && entry.changed);
            const where = all ? 'All nine platforms' : item.label;
            if (!await ask(dialog, { title: all ? 'Reset all nine?' : `Reset ${item.label}?`, text: `${where} will use the stock prompt again. Your version is not kept.`, ok: 'Reset', cancel: 'Keep mine' })) return;
            if (mine.length && !await send('POST', '/platforms/reset', { platform: id }, all ? 'All nine platforms use their stock prompts.' : `${item.label} uses its stock prompt.`)) return;
            for (const entry of library.platforms) if (all || entry.id === id) drafts.delete(entry.id);
            draw();
        };
        const saveButton = button('Save prompt', { variant: 'primary', className: 'bk-style-save', onclick: () => void save() });
        const resetButton = button('Reset to stock', { className: 'bk-style-reset', onclick: () => void reset(platform) });
        const resetAll = button('Reset all nine', { iconName: 'fa-rotate-left', className: 'bk-style-reset-all', onclick: () => void reset(null) });
        const state = pill('', false);
        sync = () => {
            const open = drafts.has(platform);
            state.textContent = open ? 'Unsaved' : item.changed ? 'Changed' : 'Stock';
            state.dataset.bkOn = String(open || item.changed);
            saveButton.disabled = busy || library.readOnly || !open;
            resetButton.disabled = busy || library.readOnly || (!open && !item.changed);
            resetAll.disabled = busy || library.readOnly || (!changed && !library.platforms.some(entry => drafts.has(entry.id)));
        };
        return [
            h('p', { class: 'bk-quiet', text: 'The instructions each platform gives the room. Only the chosen one is sent.' }),
            h('div', { class: 'bk-field' }, [h('label', { class: 'bk-field-label', for: `${title}-platform`, text: 'Platform' }), h('div', { class: 'bk-style-row' }, [pick, state])]),
            field('Prompt', instructions(platform, save), platform, 'prompt', library.limits.platformPrompt),
            error, status,
            h('div', { class: 'bk-style-pair' }, [resetButton, saveButton]),
            resetAll,
        ];
    }

    function drawList() {
        const full = library.styles.length >= library.limits.styles;
        const add = button(drafts.has(NEW) ? 'Finish your new style' : 'New style', { variant: 'primary', iconName: 'fa-plus', className: 'bk-style-new', disabled: library.readOnly || full, onclick: () => open(NEW) });
        sync = () => {};
        const lost = [...drafts].filter(([key]) => key !== NEW && !styleOf(key) && !platformOf(key)).map(([id, typed]) => ({ id, ...typed }));
        const items = [...library.styles, ...lost];
        return [
            h('p', { class: 'bk-quiet', text: 'A venue, a platform or a crowd of your own. These belong to Boxes & Kitties; the Chatroom Agent keeps its own.' }),
            items.length
                ? h('ul', { class: 'bk-style-list' }, items.map(item => h('li', {}, [h('button', { type: 'button', class: 'bk-style-item', dataset: { bkStyle: item.id }, onclick: () => open(item.id) }, [
                    h('strong', { text: item.name, ...IGNORE }),
                    h('span', { class: 'bk-quiet', text: `${lookLabel(item.look)} look` }),
                    item.id === current ? pill('In use', true) : null,
                    drafts.has(item.id) ? pill('Unsaved', true) : null,
                    icon('fa-chevron-right'),
                ])])))
                : h('p', { class: 'bk-style-empty', text: 'No styles of your own yet.' }),
            error, status, add,
            full ? h('p', { class: 'bk-quiet', text: `That is all ${library.limits.styles} the game keeps. Delete one to add another.` }) : null,
        ];
    }

    function open(id) {
        editing = id;
        say('');
        draw();
        body.scrollTop = 0;
        body.querySelector(id ? 'input' : '.bk-style-new')?.focus({ preventScroll: true });
    }

    function drawForm() {
        const key = editing;
        const save = async () => {
            if (!drafts.has(key)) return true;
            const { name, prompt, look } = value(key);
            const fresh = !styleOf(key);
            const sent = drafts.get(key);
            if (!await send(fresh ? 'POST' : 'PUT', fresh ? '' : `/${key}`, { name, prompt, look }, 'Saved.')) return false;
            const later = drafts.get(key);
            drafts.delete(key);
            if (fresh) editing = library.styleId;
            if (later && later !== sent) drafts.set(editing, later);
            draw();
            return true;
        };
        const use = async () => {
            if (!await save()) return;
            const id = editing;
            if (!await mayLeave()) return;
            close();
            await onUse?.(id);
        };
        const remove = async () => {
            const { name } = styleOf(key);
            if (!await ask(dialog, { title: 'Delete this style?', text: `Rooms and builds that use '${name}' go back to In-World. What was already said keeps its look.`, ok: 'Delete', cancel: 'Keep it' })) return;
            if (!await send('DELETE', `/${key}`, {}, 'Deleted.')) return;
            drafts.delete(key);
            open(null);
            say('Deleted.');
        };
        const look = h('select', { class: 'text_pole bk-input bk-style-look' }, library.platforms.map(item => h('option', { value: item.id, text: item.label })));
        const preview = h('div', { class: 'bk-style-preview', role: 'group', 'aria-label': 'Look preview' });
        const paint = () => {
            const feed = roomFeed(value(key).look);
            for (const row of PREVIEW) feed.add(row);
            preview.replaceChildren(feed.node);
        };
        const saveButton = button('Save style', { className: 'bk-style-save', onclick: () => void save() });
        const useButton = button(useLabel, { variant: 'primary', className: 'bk-style-use', onclick: () => void use() });
        sync = () => {
            const { name, prompt } = value(key);
            const ready = Boolean(name.trim() && prompt.trim());
            saveButton.disabled = busy || library.readOnly || !drafts.has(key) || !ready;
            useButton.disabled = busy || !ready || (library.readOnly && !styleOf(key)) || (key === current && !drafts.has(key));
            paint();
        };
        return [
            button('Your styles', { iconName: 'fa-arrow-left', className: 'bk-style-back', onclick: () => open(null) }),
            field('Name', h('input', { type: 'text', class: 'text_pole bk-input', autocomplete: 'off', placeholder: 'Radio call-in' }), key, 'name', library.limits.name),
            field('Instructions', Object.assign(instructions(key, save), { placeholder: 'Who is talking, how they sound, and what they pick on.' }), key, 'prompt', library.limits.prompt),
            field('Look', look, key, 'look'),
            preview,
            error, status,
            h('div', { class: 'bk-style-pair' }, [saveButton, useButton]),
            !styleOf(key) || library.readOnly ? null : button('Delete style', { iconName: 'fa-trash-can', className: 'bk-style-delete', onclick: () => void remove() }),
        ];
    }

    function draw() {
        for (const tab of tabs) {
            const on = tab.dataset.bkStylePart === part;
            tab.setAttribute('aria-selected', String(on));
            tab.setAttribute('tabindex', on ? '0' : '-1');
        }
        body.setAttribute('aria-labelledby', `${title}-${part}`);
        // A redraw leaves the keyboard where it was, or on the open tab when the pressed button is gone.
        const held = body.contains(document.activeElement) ? document.activeElement.id || `${title}-${part}` : null;
        const nodes = part === 'platforms' ? drawPlatforms() : editing ? drawForm() : drawList();
        body.replaceChildren(...[library.notice ? h('p', { class: 'bk-error', text: library.notice }) : null, ...nodes].filter(Boolean));
        sync();
        if (held) document.getElementById(held)?.focus({ preventScroll: true });
    }

    function show(next) {
        if (part === next) return;
        part = next;
        say('');
        draw();
        body.scrollTop = 0;
    }

    draw();
    document.getElementById('bk-root').append(dialog);
    dialog.showModal();
    return { dialog, close };
}
