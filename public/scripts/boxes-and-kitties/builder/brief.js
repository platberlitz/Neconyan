// The Brief tab (plan 1.3): what to play, who runs the table, what comes
// along and which model will write, then 'Ask me questions first'. The Game
// Master, cast and persona pickers are the ones Setup uses, loaded when first
// needed; Fine-tuning holds the models, 'Check the campaign' and Versions.

import { createLorebookPicker } from '../components/lore-picker.js';
import { button, h, icon, sectionTitle } from '../ui.js';
import { checkField, missingNote, note, textField } from './fields.js';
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
        const chosen = state.setup().lore?.books ?? [];
        const updateBadge = list => { badge.textContent = list.length ? `${list.length} attached` : ''; };
        const picker = createLorebookPicker({
            books, max, idPrefix: 'bk-bld-lore', selected: chosen,
            onChange: next => { state.editSetup({ lore: { ...state.setup().lore, books: next } }); updateBadge(next); },
        });
        body.append(picker.element);
        updateBadge(chosen);
    });
}

export function renderBrief(ctx) {
    const { state, api, signal } = ctx;
    const setup = state.setup();
    // Drawn again with each change.
    const live = [];
    const dispose = state.subscribe?.(() => live.forEach(draw => draw()));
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
        // Kept above the picker, in the server's words, where the person is invited again.
        const missing = h('p', { class: 'bk-error', role: 'alert', 'data-i18n-ignore': 'true' });
        const tell = () => {
            const text = missingNote(ctx) ?? '';
            if (text !== missing.textContent) missing.textContent = text;
            if (!text) missing.remove();
            else if (missing.parentNode !== body) body.prepend(missing);
        };
        live.push(tell);
        body.append(h('p', { class: 'bk-quiet', text: 'Opening your library.' }));
        tell();
        import('../components/cast-picker.js').then(({ createCastPicker }) => {
            if (signal?.aborted) return;
            const picker = createCastPicker({
                api,
                signal,
                hasAuthoredCompanion: state.setup().gmInStory === true,
                initialSelection: state.setup().castSelection?.id ?? null,
                room: ctx.shell ? 'A kamige has room for two invited characters, or one when your Game Master is somebody to bond with.' : '',
                onChange: next => {
                    badge.textContent = next?.count ? `${next.count} selected` : '';
                    const ref = next?.selection ?? null;
                    if (!sameRef(ref, state.setup().castSelection)) state.editSetup({ castSelection: ref });
                },
            });
            body.replaceChildren(picker.element);
            tell();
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
            ...jobLines(snap, ctx.shell?.models(state).jobs).map(text => h('p', { class: 'bk-quiet bk-bld-note', 'data-i18n-ignore': 'true', text })),
            snap?.values?.builder?.primary ? null : note('Same as scenario prep model.'),
        ].filter(Boolean));
    }
    const fine = drawer('Fine-tuning', '', body => {
        const check = ctx.shell?.SAY.review || 'Check the campaign';
        tuning = modelChoice({ api, link, onFallbacks: fallbacks(api, link), extra: ctx.shell?.models(state) });
        const versions = h('div', { class: 'bk-bld-section', dataset: { bkSimpleHide: 'true' } });
        const review = button(check, { iconName: 'fa-list-check', className: 'bk-bld-review', onclick: () => void ctx.jobs?.run('review') });
        // A press while another job still ends would be lost.
        const wait = () => { review.disabled = Boolean(ctx.shell && ctx.jobs?.busy); };
        const unwatch = ctx.jobs?.watch(wait);
        signal?.addEventListener('abort', () => unwatch?.());
        wait();
        body.append(tuning.element, h('div', { class: 'bk-bld-section' }, [
            sectionTitle(check),
            note('Reads every written part and lists what does not fit together. It changes nothing by itself.'),
            review,
        ]), versions);
        import('./versions.js').then(({ renderVersions }) => {
            if (!signal?.aborted) versions.replaceChildren(renderVersions(ctx));
        }).catch(() => failed(versions));
    }, { bkBldFine: '' });
    const askFirst = checkField({ name: 'askFirst', label: 'Ask me questions first', checked: ctx.askFirst !== false, onChange: on => ctx.jobs?.setAskFirst(on) });

    // A kamige has choices of its own here.
    const own = h('div');
    if (ctx.shell) import('./kamige-brief.js').then(m => signal?.aborted || own.replaceChildren(m.kamigeBrief(ctx, live))).catch(() => failed(own));

    const element = h('div', { class: 'bk-bld-brief' }, [
        h('div', { class: 'bk-bld-section' }, [brief.element, limit]),
        ctx.shell ? own : null,
        h('div', { class: 'bk-bld-section' }, [
            sectionTitle('Who runs the table?'),
            note('Optional. Your pick is filled in when you play, and you can still change it then.'),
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
    return { element, dispose };
}

export const renderTab = (_id, ctx) => renderBrief(ctx);
