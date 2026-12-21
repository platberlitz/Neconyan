// The Brief tab (plan 1.3): what to play, who runs the table, what comes
// along and which model will write, then 'Ask me questions first'. The Game
// Master, cast and persona pickers are the ones Setup uses, loaded when first
// needed; Fine-tuning holds the models, 'Check the campaign' and Versions.

import { button, h, icon, sectionTitle } from '../ui.js';
import { checkField, textField } from './fields.js';
import { changeButton, fallbacks, jobLines, modelChoice, settingsLink, writerLabel } from './models.js';
import { BRIEF_MAX } from './state.js';

export { writerLabel };

export const BRIEF_HINT = 'A setting, a fandom, a mood, a single scene. A few words is enough.';
export const BRIEF_LIMIT = 'The brief holds up to 8,000 characters. Shorten it to add more.';

function drawer(title, key, open, dataset = { bkBldBring: key }) {
    const body = h('div', { class: 'bk-setup-extra-body' });
    const badge = h('span', { class: 'bk-setup-cast-badge' });
    let opened = false;
    const node = h('details', {
        class: 'bk-setup-extra',
        dataset,
        ontoggle: () => {
            if (!node.open || opened) return;
            opened = true;
            open(body, badge);
        },
    }, [h('summary', { class: 'bk-setup-extra-summary' }, [h('span', { text: title }), badge, icon('fa-chevron-down')]), body]);
    return node;
}

function failed(host) {
    host.replaceChildren(h('p', { class: 'bk-error', role: 'alert', text: 'This did not load. Close it and open it again.' }));
}

const sameRef = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function loreDrawer(state, lorebooks) {
    const books = Array.isArray(lorebooks?.books) ? lorebooks.books : [];
    if (!books.length) return null;
    const max = Number(lorebooks?.maxAttached) || 6;
    return drawer('Lorebooks (optional)', 'lore', (body, badge) => {
        const status = h('p', { class: 'bk-quiet bk-lore-status' });
        const boxes = [];
        const chosen = () => state.setup().lore?.books ?? [];
        const refresh = () => {
            const count = chosen().length;
            for (const box of boxes) box.disabled = !box.checked && count >= max;
            status.textContent = count
                ? `${count} of ${max} lorebooks attached. Read-only: Roleplay World Info stays untouched.`
                : 'Read-only attachment. Never changes your Roleplay World Info settings.';
            badge.textContent = count ? `${count} attached` : '';
        };
        const rows = books.map((book, index) => {
            const id = `bk-bld-lore-${index}`;
            const box = h('input', {
                type: 'checkbox',
                id,
                class: 'bk-accept-box',
                checked: chosen().includes(book.name),
                dataset: { bkLoreBook: book.name },
                onchange: () => {
                    const next = chosen().filter(name => name !== book.name);
                    if (box.checked) {
                        if (next.length >= max) {
                            box.checked = false;
                            return;
                        }
                        next.push(book.name);
                    }
                    state.editSetup({ lore: { ...state.setup().lore, books: next } });
                    refresh();
                },
            });
            boxes.push(box);
            return h('label', { class: 'bk-accept bk-lore-item', for: id }, [
                box,
                h('span', { class: 'bk-lore-name', text: book.name, 'data-i18n-ignore': 'true' }),
                h('span', { class: 'bk-quiet bk-lore-count', text: book.entryCount === 1 ? '1 entry' : `${book.entryCount} entries` }),
            ]);
        });
        body.append(h('div', { class: 'bk-field bk-lore-picker' }, [status, h('div', { class: 'bk-lore-list', role: 'group', 'aria-label': 'Attach lorebooks' }, rows)]));
        refresh();
    });
}

export function renderBrief(ctx) {
    const { state, api, signal } = ctx;
    const setup = state.setup();
    const brief = textField({
        name: 'brief',
        label: 'What do you want to play?',
        value: state.brief()?.text ?? '',
        max: BRIEF_MAX,
        hint: BRIEF_HINT,
        area: true,
        rows: 6,
        onInput: text => {
            limit.hidden = text.length < BRIEF_MAX;
            state.editBrief({ text });
        },
    });
    const limit = h('p', { class: 'bk-quiet bk-bld-limit', role: 'status', text: BRIEF_LIMIT, hidden: brief.control.value.length < BRIEF_MAX });

    const gmHost = h('div', { class: 'bk-bld-gm' }, [h('p', { class: 'bk-quiet', text: 'Opening the Game Masters.' })]);
    import('../views/gm-picker.js').then(({ createGmPicker }) => {
        if (signal?.aborted) return;
        const picker = createGmPicker({
            gms: ctx.gms,
            api,
            compact: true,
            selected: setup.gm || '',
            onPick: gm => {
                if ((gm?.id ?? null) !== (state.setup().gm ?? null)) state.editSetup({ gm: gm?.id ?? null });
            },
        });
        gmHost.replaceChildren(picker.element);
        // 'Pick a Game Master' on the Questions tab lands here.
        if (ctx.focusGm) {
            ctx.focusGm = false;
            gmHost.scrollIntoView?.({ block: 'center' });
            gmHost.querySelector('.bk-gm-card')?.focus({ preventScroll: true });
        }
    }).catch(() => failed(gmHost));

    const cast = drawer('Invite characters from your library (optional)', 'cast', (body, badge) => {
        body.append(h('p', { class: 'bk-quiet', text: 'Opening your library.' }));
        import('../components/cast-picker.js').then(({ createCastPicker }) => {
            if (signal?.aborted) return;
            const picker = createCastPicker({
                api,
                signal,
                hasAuthoredCompanion: state.setup().gmInStory === true,
                initialSelection: state.setup().castSelection?.id ?? null,
                onChange: next => {
                    badge.textContent = next?.count ? `${next.count} selected` : '';
                    const ref = next?.selection ?? null;
                    if (!sameRef(ref, state.setup().castSelection)) state.editSetup({ castSelection: ref });
                },
            });
            body.replaceChildren(picker.element);
        }).catch(() => failed(body));
    });

    const persona = drawer('Who are you playing?', 'persona', body => {
        import('../views/persona-picker.js').then(({ createPersonaPicker }) => {
            if (signal?.aborted) return;
            const picker = createPersonaPicker({
                personas: ctx.personas,
                notes: ctx.notes,
                api,
                lite: true,
                initial: state.setup().persona ?? null,
                onChange: chosen => {
                    const next = { id: chosen?.id ?? null, noteIds: chosen?.noteIds ?? [] };
                    if (!sameRef(next, state.setup().persona)) state.editSetup({ persona: next });
                },
            });
            body.replaceChildren(picker.element);
        }).catch(() => failed(body));
    });

    let tuning = null;
    const link = settingsLink(ctx, () => {
        drawWriter();
        tuning?.draw();
    });
    const writer = h('div', { class: 'bk-bld-section bk-bld-writer' });
    const change = changeButton(ctx, link);
    function drawWriter() {
        const snap = link.read();
        writer.replaceChildren(...[
            sectionTitle('Written by'),
            h('div', { class: 'bk-bld-writer-row' }, [h('p', { class: 'bk-bld-writer-name', 'data-i18n-ignore': 'true', text: writerLabel(snap) }), change]),
            ...jobLines(snap).map(text => h('p', { class: 'bk-quiet bk-bld-note', 'data-i18n-ignore': 'true', text })),
            snap?.values?.builder?.primary ? null : h('p', { class: 'bk-quiet bk-bld-note', text: 'Same as scenario prep model.' }),
        ].filter(Boolean));
    }
    const fine = drawer('Fine-tuning', '', body => {
        tuning = modelChoice({ api, link, onFallbacks: fallbacks(api, link) });
        const versions = h('div', { class: 'bk-bld-section', dataset: { bkSimpleHide: 'true' } });
        body.append(tuning.element, h('div', { class: 'bk-bld-section' }, [
            sectionTitle('Check the campaign'),
            h('p', { class: 'bk-quiet bk-bld-note', text: 'Reads every written part and lists what does not fit together. It changes nothing by itself.' }),
            button('Check the campaign', { iconName: 'fa-list-check', className: 'bk-bld-review', onclick: () => void ctx.jobs?.run('review') }),
        ]), versions);
        import('./versions.js').then(({ renderVersions }) => {
            if (!signal?.aborted) versions.replaceChildren(renderVersions(ctx));
        }).catch(() => failed(versions));
    }, { bkBldFine: '' });
    const askFirst = checkField({ name: 'askFirst', label: 'Ask me questions first', checked: ctx.askFirst !== false, onChange: on => ctx.jobs?.setAskFirst(on) });

    const element = h('div', { class: 'bk-bld-brief' }, [
        h('div', { class: 'bk-bld-section' }, [brief.element, limit]),
        h('div', { class: 'bk-bld-section' }, [
            sectionTitle('Who runs the table?'),
            h('p', { class: 'bk-quiet bk-bld-note', text: 'Optional. Your pick is filled in when you play, and you can still change it then.' }),
            gmHost,
        ]),
        h('div', { class: 'bk-bld-section' }, [
            sectionTitle('Bring along'),
            loreDrawer(state, ctx.lorebooks),
            cast,
            persona,
        ]),
        writer,
        h('div', { class: 'bk-bld-section' }, [askFirst.element]),
        h('div', { class: 'bk-bld-section' }, [fine]),
    ]);
    drawWriter();
    return { element };
}

export const renderTab = (_id, ctx) => renderBrief(ctx);
