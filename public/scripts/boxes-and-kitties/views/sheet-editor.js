import { button, h, sectionTitle } from '../ui.js';
import { skillLabel } from '../shared/labels.js';
import { reasonClause } from '../components/storyteller.js';
import { createWorkingCard } from '../components/working.js';

/* Setup's 'Character sheet' step (plan 8.4); the server drafts, checks and saves. */
const ATTRS = ['strength', 'perception', 'endurance', 'presence', 'intelligence', 'agility', 'luck'];
const SKILLS = ['melee', 'ranged', 'defence', 'athletics', 'stealth', 'survival', 'tinker', 'lore', 'notice', 'persuade', 'deceive', 'intimidate'];
const SECTIONS = [['attributes', 'Attributes'], ['skills', 'Skills'], ['specialities', 'Specialities'], ['traits', 'Traits'], ['perks', 'Perks'], ['weaknesses', 'Weaknesses']];
const NOTES = { attributes: /^(Strength|Perception|Endurance|Presence|Intelligence|Agility|Luck|Attributes)\b/, skills: /training|^The name/i, specialities: /speciality|rank/i, traits: /trait/i, perks: /perk/i, weaknesses: /weakness/i };
const title = id => id[0].toUpperCase() + id.slice(1);
const total = (values, keys) => keys.reduce((sum, key) => sum + (Number(values?.[key]) || 0), 0);

// Steppers stop at the n-th highest value's limit rather than show an error.
function fits(values, keys, shape) {
    return keys.map(key => Number(values[key]) || 0).sort((a, b) => b - a).every((value, index) => value <= shape[index]);
}

const isSimpleMode = () => Boolean(globalThis.document?.documentElement?.classList?.contains('neconyan-simple-mode'));

export function createSheetEditor({ api, context }) {
    let view = null;
    let work = null;
    let mode = 'persona';
    let accepted = false;
    let saving = null;
    let asking = false;
    let timer = 0;
    let token = 0;
    let note = '';
    const body = h('div', { class: 'bk-powers' });
    const status = h('p', { class: 'bk-quiet', role: 'status', 'aria-live': 'polite' });
    const error = h('p', { class: 'bk-error', role: 'alert', hidden: true });
    const working = createWorkingCard({ label: 'Drafting your sheet...', compact: true });
    working.setActive(false);
    const element = h('section', { class: 'bk-powers bk-sheet-step', 'aria-labelledby': 'bk-sheet-step-title' }, [
        h('div', { id: 'bk-sheet-step-title' }, [sectionTitle('Character sheet')]),
        h('p', { class: 'bk-quiet', text: 'Drafted from your persona and every Scenario Note you picked. The rules check every number and keep it to the same budget as an archetype.' }),
        working.element, status, error, body,
    ]);
    const path = (id, tail = '') => `/drafts/${encodeURIComponent(id)}/sheet${tail}`;
    const show = message => { error.textContent = message || ''; error.hidden = !message; };

    // The catalogue for swaps comes once, with the first read.
    const adopt = next => { view = { catalogue: view?.catalogue, ...next }; };

    async function load(catalogue = false) {
        const id = await context().ensureDraft?.();
        if (!id) return;
        adopt(await api.call('GET', path(id, catalogue ? '?catalogue=1' : '')));
        work = view.sheet ? structuredClone(view.sheet) : null;
    }

    async function follow(mine) {
        while (mine === token && view?.status === 'drafting') {
            await new Promise(done => setTimeout(done, 600));
            if (mine !== token) return;
            await load();
            render();
        }
        working.setActive(false);
    }

    async function draft(section = null) {
        const ctx = context();
        if (!ctx.persona?.id || asking) return;
        asking = true;
        show('');
        mode = 'persona';
        accepted = false;
        try {
            // A change still waiting to be saved goes first, so the redraft keeps it.
            await settle();
            const mine = ++token;
            if (!view) await load(true);
            const made = await api.call('POST', path(view.draftId, '/draft'), { revision: view.revision, persona: ctx.persona, tier: ctx.tier, section, powers: ctx.powers || [] });
            asking = false;
            adopt(made.sheet);
            // Another persona's sheet is never carried over.
            if (!view.sheet) work = null;
            working.setLabel(section ? `Drafting your ${section} again...` : 'Drafting your sheet...');
            working.setActive(true);
            render();
            await follow(mine);
        } catch (failure) {
            asking = false;
            working.setActive(false);
            show(failure?.message || 'The sheet could not be drafted. Try again.');
        }
    }

    const flat = sheet => JSON.stringify({ ...sheet, ratings: 0 });
    // Sends the edited copy; the server checks it again. A field being typed in keeps focus.
    function send() {
        timer = 0;
        const mine = token;
        const sent = flat(work);
        saving = api.call('PUT', path(view.draftId), { revision: view.revision, tier: context().tier, sheet: work })
            .then(next => {
                if (mine !== token) return;
                adopt(next);
                const typing = body.contains(globalThis.document?.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(globalThis.document.activeElement.tagName);
                // Take a changed server copy unless the player edited since.
                if (typing || flat(work) !== sent || flat(view.sheet) === sent) return;
                work = structuredClone(view.sheet);
                render();
            })
            .catch(failure => show(failure?.message || 'Your change was not saved. Try again.'))
            .finally(() => { saving = null; });
        return saving;
    }

    async function settle() {
        if (timer) {
            clearTimeout(timer);
            await send();
        }
        await saving;
    }

    // Saves once every point is spent.
    function save() {
        clearTimeout(timer);
        timer = complete() ? setTimeout(send, 400) : 0;
    }

    function left() {
        const b = view.budget;
        const ranks = (work.specialities || []).reduce((sum, entry) => sum + entry.rank, 0);
        return { attributes: b.attributeTotal - total(work.attributes, ATTRS), training: b.trainingTotal - ranks * b.rankCost - total(work.training, SKILLS), ranks };
    }

    function complete() {
        if (!work) return false;
        const now = left();
        return now.attributes === 0 && now.training === 0;
    }

    const change = fn => { fn(); render(); save(); };
    const named = key => work.skillLabels?.[key] || skillLabel(key);
    const row = children => h('div', { class: 'bk-powers-actions' }, children);
    const redraft = (section, label) => button('Redraft', { iconName: 'fa-rotate', ...(label ? { 'aria-label': `Redraft ${label}` } : {}), disabled: view?.status === 'drafting', onclick: () => void draft(section) });
    const draftButton = () => button('Draft from my persona', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', disabled: view?.status === 'drafting', onclick: () => void draft() });
    const step = (word, icon, label, ok, fn) => button(word, { iconName: icon, className: 'bk-icon-btn', disabled: !ok, 'aria-label': `One ${word.toLowerCase()}: ${label}`, onclick: () => change(fn) });
    const stepper = (label, value, less, more, onLess, onMore) => h('li', {}, [
        h('span', { text: label }),
        h('span', { class: 'bk-rest-row' }, [step('Less', 'fa-minus', label, less, onLess), h('strong', { class: 'bk-rest-value', text: String(value) }), step('More', 'fa-plus', label, more, onMore)]),
    ]);

    function textInput(label, value, max, onInput, multi = false) {
        return h('label', { class: 'bk-field' }, [
            h('span', { class: 'bk-field-label', text: label }),
            h(multi ? 'textarea' : 'input', { class: 'text_pole bk-input', ...(multi ? { text: value || '', rows: '2' } : { value: value || '' }), maxlength: String(max), 'data-i18n-ignore': 'true', oninput: event => { onInput(event.target.value); save(); } }),
        ]);
    }

    function swap(entry, side, points) {
        const options = [];
        for (const item of view.catalogue || []) {
            if (item.points !== points || (side === 'strength' && !item.strengthAllowed)) continue;
            if (!item.params.length) options.push([`${item.id}|`, item[side]]);
            for (const param of item.params) options.push([`${item.id}|${param.id}`, param[side]]);
        }
        const current = `${entry.effectId}|${entry.param ?? ''}`;
        return h('label', { class: 'bk-field' }, [
            h('span', { class: 'bk-field-label', text: 'Swap for' }),
            h('select', {
                class: 'text_pole bk-input',
                onchange: event => change(() => {
                    const [effectId, param] = event.target.value.split('|');
                    Object.assign(entry, { effectId, param: param || null });
                }),
            }, options.map(([value, text]) => h('option', { value, text, selected: value === current }))),
        ]);
    }

    function entryBlock(entry, kind) {
        const rules = kind === 'traits'
            ? [`Strength: ${entry.edgeRule}`, `Cost: ${entry.flawRule}`]
            : [entry.rule];
        return h('div', { class: 'bk-setup-extra bk-setup-extra-body', dataset: { bkSheetEntry: kind } }, [
            textInput('Name', entry.name, view.budget.text.name, value => { entry.name = value; }),
            textInput('In a sentence', entry.sentence, view.budget.text.sentence, value => { entry.sentence = value; }, true),
            ...rules.map(line => h('p', { class: 'bk-quiet', text: line })),
            kind === 'traits' ? null : swap(entry, kind === 'perks' ? 'strength' : 'cost', entry.points),
        ]);
    }

    // One stepper list over a budget: attributes or training.
    const budgetList = (values, keys, shape, min, pointsLeft, label) => h('ul', { class: 'bk-inventory' }, keys.map(key => stepper(label(key), values[key],
        values[key] > min,
        pointsLeft > 0 && fits({ ...values, [key]: values[key] + 1 }, keys, shape),
        () => { values[key] -= 1; },
        () => { values[key] += 1; })));

    function sectionBody(id) {
        const b = view.budget;
        const now = left();
        switch (id) {
            case 'attributes': return [
                h('p', { class: 'bk-quiet', text: `${now.attributes} points left` }),
                budgetList(work.attributes, ATTRS, b.attributeShape, b.attributeMin, now.attributes, title),
            ];
            case 'skills': return [
                h('p', { class: 'bk-quiet', text: `${now.training} training points left` }),
                budgetList(work.training, SKILLS, b.trainingShape, 0, now.training, named),
                h('details', { class: 'bk-setup-extra' }, [
                    h('summary', { class: 'bk-setup-extra-summary', text: 'Rename skills for this setting' }),
                    h('div', { class: 'bk-setup-extra-body' }, SKILLS.map(key => textInput(skillLabel(key), work.skillLabels?.[key], b.text.skillLabel, value => {
                        work.skillLabels = { ...work.skillLabels, [key]: value };
                    }))),
                ]),
            ];
            case 'specialities': return [
                h('p', { class: 'bk-quiet', text: `Each rank costs ${b.rankCost} training points; ${b.ranksTotal - now.ranks} of ${b.ranksTotal} ranks left` }),
                ...(work.specialities || []).map(entry => h('div', { class: 'bk-setup-extra bk-setup-extra-body' }, [
                    textInput(`Speciality of ${named(entry.parent)}`, entry.name, b.text.name, value => { entry.name = value; }),
                    h('ul', { class: 'bk-inventory' }, [stepper('Rank', entry.rank,
                        entry.rank > 1,
                        entry.rank < b.rankMax && now.ranks < b.ranksTotal && now.training >= b.rankCost,
                        () => { entry.rank -= 1; work.training[entry.parent] = (work.training[entry.parent] || 0) + b.rankCost; },
                        () => { entry.rank += 1; work.training[entry.parent] = Math.max(0, (work.training[entry.parent] || 0) - b.rankCost); })]),
                ])),
            ];
            default: return (work[id] || []).map(entry => entryBlock(entry, id));
        }
    }

    function section([id, label]) {
        const notes = (view.sheet?.clampNotes || []).filter(note => NOTES[id].test(note));
        return h('div', { class: 'bk-field', dataset: { bkSheetSection: id } }, [
            h('div', { class: 'bk-powers-head' }, [
                sectionTitle(label),
                redraft(id, label.toLowerCase()),
            ]),
            ...sectionBody(id),
            notes.length ? h('ul', { class: 'bk-quiet', 'aria-label': 'What the rules changed' }, notes.map(note => h('li', { text: note }))) : null,
        ]);
    }

    function strongest() {
        const ratings = view.sheet?.ratings || {};
        return SKILLS.slice().sort((a, b) => (ratings[b] || 0) - (ratings[a] || 0)).slice(0, 3).map(named);
    }

    // Simple Mode (plan 8.4): a summary with 'Looks good' and 'Redraft', no steppers.
    function summary() {
        const names = list => (list || []).map(entry => entry.name).join(', ') || 'None';
        return h('div', { class: 'bk-setup-extra bk-setup-extra-body', dataset: { bkSheetSummary: 'true' } }, [
            h('strong', { text: context().persona?.name || 'Your character', 'data-i18n-ignore': 'true' }),
            ...[['Strongest skills', strongest().join(', ')], ['Specialities', names(work.specialities)], ['Traits', names(work.traits)], ['Perks', names(work.perks)], ['Weaknesses', names(work.weaknesses)]]
                .map(([label, text]) => h('p', {}, [h('span', { class: 'bk-quiet', text: `${label}: ` }), h('span', { text, 'data-i18n-ignore': 'true' })])),
            row([
                button(accepted ? 'Looks good: kept' : 'Looks good', { variant: 'primary', iconName: 'fa-check', 'aria-pressed': String(accepted), onclick: () => { accepted = true; render(); } }),
                redraft(null),
            ]),
        ]);
    }

    // A sheet drafted for another persona is not used: Begin takes the archetype route.
    const mine = () => Boolean(work && view?.personaId === context().persona?.id);

    function render() {
        const ctx = context();
        const archetype = ctx.archetypeLabel || 'chosen';
        status.textContent = note;
        if (!ctx.persona?.id || mode === 'archetype') {
            body.replaceChildren(
                h('p', { text: ctx.persona?.id
                    ? `You will play the ${archetype} archetype with its own traits, perks and weaknesses. Change it on the Character step.`
                    : `Pick a persona on the Character step to draft a sheet from it. Without one, you play the ${archetype} archetype with its own traits, perks and weaknesses.` }),
                ctx.persona?.id ? row([mine()
                    ? button('Use my drafted sheet', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', onclick: () => { mode = 'persona'; render(); } })
                    : draftButton()]) : null,
            );
            return;
        }
        const failed = view?.status === 'failed';
        if (failed) status.textContent = `Your sheet could not be drafted, because ${reasonClause(view.reason, view.reasonDetail)}. Begin uses the ${archetype} archetype instead.`;
        const actions = h('div', { class: 'bk-powers-actions', dataset: { bkPair: 'true' } }, [
            mine() ? null : draftButton(),
            ctx.inBuild ? null : button('Use an archetype instead', { iconName: 'fa-shuffle', onclick: () => { mode = 'archetype'; render(); } }),
        ]);
        if (!mine()) {
            body.replaceChildren(actions);
            return;
        }
        const pending = complete() ? null : h('p', { class: 'bk-quiet', text: 'Spend every point left to keep your changes.' });
        // A pressed stepper keeps focus.
        const label = body.contains(document.activeElement) && document.activeElement.getAttribute('aria-label');
        body.replaceChildren(...(isSimpleMode() ? [summary(), actions] : [pending, ...SECTIONS.map(section), actions]).filter(Boolean));
        if (label) body.querySelector(`[aria-label="${CSS.escape(label)}"]`)?.focus();
    }

    return {
        element,
        async open() {
            try {
                if (!view) await load(true);
                const persona = context().persona?.id;
                // A build's sheet for another persona is redrafted (8.4).
                const stale = (view?.notice && !view.drafts) || (view?.build && view.sheet && view.personaId !== persona);
                if (stale && persona && view.status !== 'drafting') {
                    note = view.notice ? 'Your persona changed since this build kept its sheet, so a new one is drafted.' : 'This build\'s sheet was made for another persona, so a new one is drafted.';
                    await draft();
                // Simple Mode drafts at once; the full editor waits for 'Draft from my persona'.
                } else if (isSimpleMode() && persona && view?.status === 'none') await draft();
                else if (view?.status === 'drafting') {
                    working.setActive(true);
                    void follow(token);
                }
            } catch (failure) {
                show(failure?.message || 'The sheet could not be loaded.');
            }
            render();
        },
        // What Begin sends: a ready persona sheet, or nothing for the archetype route.
        async forBegin() {
            await settle();
            return mode === 'persona' && view?.status === 'ready' && mine() ? { sheetDraftId: view.draftId, sheetRevision: view.revision } : {};
        },
        reset() {
            token += 1;
            note = '';
            view = null;
            work = null;
            mode = 'persona';
            body.replaceChildren();
        },
    };
}
