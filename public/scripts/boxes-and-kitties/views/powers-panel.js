import { button, h, icon, sectionTitle } from '../ui.js';
import { skillLabel, tierLabel } from '../shared/labels.js';
import { reasonClause, storytellerNotice } from '../components/storyteller.js';
import { createWorkingCard } from '../components/working.js';

const TEXT_MAX = 600;
const POLL_MS = 400;
const POLL_LIMIT = 150;

// Shown before the server has answered; the server's budget wins once known.
const BUDGETS = Object.freeze({
    housecat: { count: 3, points: 8 },
    'alley-cat': { count: 3, points: 7 },
    feral: { count: 3, points: 6 },
    ironcat: { count: 2, points: 5 },
});

const KIND_LABELS = Object.freeze({
    attack: 'Attack',
    guard: 'Guard',
    heal: 'Heal',
    control: 'Control',
    support: 'Support',
    mobility: 'Move',
    utility: 'Knack',
});
const BAND_LABELS = Object.freeze({ light: 'Light', solid: 'Solid', heavy: 'Heavy' });
const TARGET_LABELS = Object.freeze({ single: 'one target', area: 'an area', self: 'yourself', ally: 'an ally' });
const RANGE_LABELS = Object.freeze({ close: 'close range', mid: 'middle range', far: 'long range', any: 'any range' });
const SOURCE_NOTES = Object.freeze({
    fit: 'Picked to fit the setting.',
    code: 'Read from your description.',
    model: 'Compiled from your description.',
});

function budgetLine(budget, tier, kittyless) {
    const count = Number(budget?.count) || 0;
    const points = Number(budget?.points) || 0;
    const powers = count === 1 ? '1 power' : `${count} powers`;
    return `Starting budget: ${powers}, ${points} points (${tierLabel(tier, { kittyless })})`;
}

function cardMeta(card) {
    return [
        KIND_LABELS[card.kind] || 'Power',
        skillLabel(card.skill),
        TARGET_LABELS[card.target],
        RANGE_LABELS[card.range],
    ].filter(Boolean).join(', ');
}

function seal(className, iconName, text, label) {
    return h('span', { class: `bk-power-seal ${className}`, title: label, 'aria-label': label }, [
        iconName ? icon(iconName) : null,
        h('span', { text }),
    ]);
}

function powerSeals(card, fits = false) {
    const cost = Number(card.cost) || 0;
    const cooldown = Number(card.cooldown) || 0;
    return h('div', { class: 'bk-power-seals' }, [
        seal('bk-power-cost', 'fa-bolt', String(cost), `Costs ${cost}`),
        seal('bk-power-cooldown', 'fa-hourglass-half', String(cooldown), cooldown === 1 ? 'Rests for 1 round' : `Rests for ${cooldown} rounds`),
        seal('bk-power-band', null, BAND_LABELS[card.band] || 'Solid', `Strength: ${BAND_LABELS[card.band] || 'Solid'}`),
        card.drawback?.kind ? seal('bk-power-drawback', 'fa-triangle-exclamation', card.drawback.kind, `Drawback: ${card.drawback.kind}`) : null,
        fits ? seal('bk-power-fits', 'fa-check', 'Fits the setting', 'The decision model found this power fits the setting and its lore') : null,
    ]);
}

export function createPowersPanel({ api, kittyless = false, context, onSettings = null }) {
    const drafts = new Map();
    let scenarioKey = '';
    let view = null;
    let busy = false;
    let openSwap = '';
    let token = 0;
    let autoKey = '';

    const budget = h('p', { class: 'bk-quiet bk-powers-budget' });
    const counter = h('span', { class: 'bk-quiet bk-powers-count', text: `${TEXT_MAX} left` });
    const textarea = h('textarea', {
        class: 'text_pole bk-input bk-powers-text',
        id: 'bk-powers-text',
        rows: '3',
        maxlength: String(TEXT_MAX),
        placeholder: 'A harpoon I never miss with, and a lantern that scares the dark',
        'data-i18n-ignore': 'true',
        oninput: () => refreshControls(),
    });
    const compile = button('Compile my powers', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', className: 'bk-powers-compile', onclick: () => void run(false) });
    const fit = button('Surprise me / Fit the setting', { iconName: 'fa-shuffle', className: 'bk-powers-fit', dataset: { bkPeer: 'true' }, onclick: () => void run(true) });
    const status = h('p', { class: 'bk-quiet bk-powers-status', role: 'status', 'aria-live': 'polite' });
    const workingCard = createWorkingCard({ label: 'Compiling your powers...', compact: true });
    workingCard.setActive(false);
    const error = h('p', { class: 'bk-error bk-powers-error', role: 'alert', hidden: true });
    const list = h('ul', { class: 'bk-power-list', 'aria-label': 'Your power sheet' });
    const usage = h('p', { class: 'bk-quiet bk-powers-usage' });
    const noticeHost = h('div', { class: 'bk-powers-notice' });

    const element = h('section', { class: 'bk-powers', 'aria-labelledby': 'bk-powers-title' }, [
        h('div', { class: 'bk-powers-head', id: 'bk-powers-title' }, [sectionTitle('Your powers')]),
        budget,
        h('label', { class: 'bk-field', for: 'bk-powers-text' }, [
            h('span', { class: 'bk-field-label', text: 'Describe your powers, fighting style, magic, cyberware, gadgets or gifts' }),
            textarea,
            counter,
        ]),
        h('div', { class: 'bk-powers-actions', dataset: { bkPair: 'true' } }, [compile, fit]),
        workingCard.element,
        status,
        noticeHost,
        error,
        list,
        usage,
    ]);

    // Typed powers read by the house rules because no model answered.
    function drawNotice() {
        const reason = view?.status === 'ready' ? view.reason : null;
        noticeHost.replaceChildren(...[reason ? storytellerNotice({ step: 'powers', reason }, {
            onSettings,
            text: `The house rules read your powers, because ${reasonClause(reason, view.reasonDetail)}.`,
        }) : null].filter(Boolean));
    }

    function current() {
        return context?.() || {};
    }

    function showError(message) {
        error.textContent = message || '';
        error.hidden = !message;
    }

    function refreshBudget() {
        const { tier } = current();
        const known = view?.status === 'ready' && view.tier === tier ? view.budget : null;
        budget.textContent = budgetLine(known || BUDGETS[tier] || BUDGETS['alley-cat'], tier || 'alley-cat', kittyless);
    }

    function compilesLeft() {
        if (!view) return 8;
        return Math.max(0, (Number(view.compileLimit) || 8) - (Number(view.compiles) || 0));
    }

    function refreshControls() {
        const typed = String(textarea.value ?? '');
        const left = TEXT_MAX - typed.length;
        counter.textContent = `${left} left`;
        const { card } = current();
        const blocked = busy || !card || compilesLeft() === 0;
        compile.disabled = blocked || !typed.trim();
        fit.disabled = blocked;
        textarea.disabled = busy;
        const used = Number(view?.compiles) || 0;
        usage.textContent = view && used
            ? `${used} of ${Number(view.compileLimit) || 8} compiles used. These powers are frozen when the campaign begins.`
            : 'These powers are frozen when the campaign begins.';
    }

    async function draftId() {
        const { card } = current();
        if (!card) return '';
        if (card.source === 'surprise' && card.draftId) return card.draftId;
        const known = drafts.get(card.id);
        if (known) return known;
        const made = await api.createDraft({ scenarioId: card.id });
        const id = made?.draft?.id || '';
        if (id) drafts.set(card.id, id);
        return id;
    }

    function stockFor(card) {
        const taken = new Set((view?.cards || []).map(item => item.name));
        return (view?.stock || []).filter(option => !taken.has(option.name) && option.name !== card.name);
    }

    // A reply for a scenario the player has left is dropped.
    async function change(patch, done, fail) {
        if (!view || view.status !== 'ready' || busy) return;
        const mine = token;
        busy = true;
        showError('');
        refreshControls();
        try {
            const next = await api.putPowers(view.draftId, { revision: view.revision, ...patch });
            if (mine !== token) return;
            view = next;
            done?.();
        } catch (failure) {
            if (mine === token) showError(failure?.message || fail);
        } finally {
            if (mine === token) {
                busy = false;
                renderSheet();
            }
        }
    }

    function swap(card, option) {
        return change({ swap: { out: card.id, in: option.id } }, () => {
            openSwap = '';
            status.textContent = `${option.name} took the place of ${card.name}.`;
        }, 'That swap did not work. Try another power.');
    }

    function powerItem(card) {
        const options = openSwap === card.id ? stockFor(card) : [];
        const notes = Array.isArray(card.clampNotes) ? card.clampNotes : [];
        return h('li', { class: 'bk-power', dataset: { bkKind: card.kind || 'attack', bkPower: card.id } }, [
            h('div', { class: 'bk-power-top' }, [
                h('div', { class: 'bk-power-name', role: 'heading', 'aria-level': '3', text: card.name, 'data-i18n-ignore': card.source === 'stock' ? null : 'true' }),
                powerSeals(card, Array.isArray(view?.fits) && view.fits.includes(card.id)),
            ]),
            h('p', { class: 'bk-power-meta', text: cardMeta(card) }),
            card.description ? h('p', { class: 'bk-power-text', text: card.description, 'data-i18n-ignore': 'true' }) : null,
            notes.length ? h('ul', { class: 'bk-power-notes', 'aria-label': 'What changed' }, notes.map(note => h('li', { text: note }))) : null,
            button(openSwap === card.id ? 'Keep this power' : 'Swap', {
                variant: 'quiet',
                iconName: 'fa-right-left',
                className: 'bk-power-swap',
                disabled: busy || !(view?.stock || []).length,
                'aria-expanded': String(openSwap === card.id),
                onclick: () => {
                    openSwap = openSwap === card.id ? '' : card.id;
                    renderSheet();
                },
            }),
            openSwap === card.id
                ? h('div', { class: 'bk-power-swap-list', role: 'group', 'aria-label': `Swap ${card.name} for` }, options.length
                    ? options.map(option => h('button', {
                        type: 'button',
                        class: 'bk-power-option',
                        dataset: { bkStock: option.id },
                        disabled: busy,
                        onclick: () => void swap(card, option),
                    }, [
                        h('strong', { text: option.name }),
                        h('span', { class: 'bk-quiet', text: `${BAND_LABELS[option.band] || 'Solid'} ${(KIND_LABELS[option.kind] || 'power').toLowerCase()}, costs ${Number(option.cost) || 0}` }),
                    ]))
                    : [h('p', { class: 'bk-quiet', text: 'Every power for this setting is already on your sheet.' })])
                : null,
        ]);
    }

    function renderSheet() {
        refreshBudget();
        refreshControls();
        const cards = view?.status === 'ready' ? view.cards || [] : [];
        list.replaceChildren(...cards.map(powerItem));
        list.hidden = cards.length === 0;
    }

    async function waitForSheet(id, mine) {
        for (let tries = 0; tries < POLL_LIMIT; tries += 1) {
            await new Promise(resolve => setTimeout(resolve, POLL_MS));
            if (mine !== token) return null;
            const next = await api.powers(id);
            if (next?.status !== 'compiling') return next;
        }
        throw new Error('Your powers are taking a while. Try again in a moment.');
    }

    // The first look drafts a sheet with a connected model.
    async function autoDraft() {
        const key = current().card?.id || '';
        if (!key || key === autoKey || busy || view || textarea.value.trim()) return;
        autoKey = key;
        const s = await api.settings?.().catch(() => null);
        const n = s?.values?.narrator;
        if (key === current().card?.id && n && n.kind !== 'none' && (n.kind === 'profile' || s.storyteller?.active) && !busy && !view) await run(true);
    }

    async function run(useFit) {
        const { tier, persona, lore } = current();
        const typed = String(textarea.value ?? '').trim();
        if (busy || (!useFit && !typed)) return;
        busy = true;
        const mine = ++token;
        showError('');
        status.textContent = '';
        workingCard.setActive(true);
        workingCard.setLabel(useFit ? 'Picking powers that fit the setting...' : 'Compiling your powers...');
        refreshControls();
        let id = '';
        try {
            id = await draftId();
            if (mine !== token) return;
            if (!id) throw new Error('Pick a scenario first.');
            const body = {
                revision: view?.draftId === id ? Number(view.revision) || 0 : 0,
                tier,
                ...(useFit ? { fit: true } : { typed }),
                ...(persona ? { persona } : {}),
                ...(lore ? { lore } : {}),
            };
            const sent = await api.compilePowers(id, body);
            if (mine !== token) return;
            view = sent?.powers || null;
            const done = await waitForSheet(id, mine);
            if (mine !== token) return;
            view = done;
            const notes = (done?.cards || []).reduce((total, card) => total + (card.clampNotes?.length || 0), 0);
            status.textContent = [SOURCE_NOTES[useFit ? 'fit' : done?.source], notes ? 'Notes under each card say what changed.' : ''].filter(Boolean).join(' ');
        } catch (failure) {
            if (mine !== token) return;
            if (failure?.code === 'unknown_draft' && current().card) drafts.delete(current().card.id);
            if (failure?.code === 'draft_changed' && id) view = await api.powers(id).catch(() => view);
            status.textContent = '';
            showError(failure?.message || 'Your powers could not be compiled. Try again.');
        } finally {
            if (mine === token) {
                busy = false;
                workingCard.setActive(false);
                renderSheet();
                drawNotice();
            }
        }
    }

    function reset() {
        const key = current().card?.id || '';
        if (key === scenarioKey) {
            refreshBudget();
            refreshControls();
            return;
        }
        scenarioKey = key;
        const mine = ++token;
        busy = false;
        workingCard.setActive(false);
        view = null;
        openSwap = '';
        status.textContent = '';
        showError('');
        renderSheet();
        drawNotice();
        void restore(mine);
    }

    // Back on a known scenario: its latest sheet, once any compile still running ends.
    async function restore(mine) {
        const { card } = current();
        const id = card?.source === 'surprise' ? card.draftId : drafts.get(card?.id);
        let known = id && await api.powers(id).catch(() => null);
        if (known?.status === 'compiling') known = await waitForSheet(id, mine).catch(() => null);
        if (mine !== token || !known?.draftId || known.status === 'none') return;
        view = known;
        renderSheet();
        drawNotice();
    }

    function setTier(tier) {
        refreshBudget();
        if (view?.tier !== tier) change({ tier }, null, 'Your powers could not follow the new difficulty.');
    }

    renderSheet();
    globalThis.IntersectionObserver && new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) void autoDraft();
    }).observe(element);

    return {
        element,
        reset,
        // False while a requested sheet is still compiling.
        settle: async () => {
            for (let i = 0; busy && i < 200; i += 1) await new Promise(done => setTimeout(done, 300));
            return !busy && view?.status !== 'compiling';
        },
        setTier,
        // The draft that holds an accepted sheet, for Begin to freeze.
        draftId: () => (view?.status === 'ready' && (view.cards || []).length ? view.draftId : ''),
        revision: () => view?.revision,
    };
}
