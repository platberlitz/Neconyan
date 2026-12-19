import { button, h, heading, sectionTitle } from '../ui.js';
import { lengthLabel, ordered, tierLabel } from '../shared/labels.js';
import { createSetupAdvance } from '../components/setup-advance.js';

const LENGTH_ORDER = ['short', 'standard', 'long', 'epic'];
const TIER_ORDER = ['housecat', 'alley-cat', 'feral', 'ironcat'];
const INTENSITY_LABELS = Object.freeze({ mild: 'Mild', dark: 'Dark', grim: 'Grim' });
const PREMISE = Object.freeze([
    { key: 'setting', label: 'Setting', max: 300, hint: 'Where and when the story takes place.' },
    { key: 'playerRole', label: 'Who you are', max: 200, hint: 'The part your character plays.' },
    { key: 'objective', label: 'Objective', max: 200, hint: 'What winning means. Required.' },
    { key: 'threat', label: 'Threat', max: 200, hint: 'What stands in the way.' },
]);
const NOTES_MAX = 2000;
const SEED_PLACES = 6;
const SEED_PEOPLE = 8;
const WORLD_NOTE = 'Changing the style pack or premise means a new world is written when you begin.';
const OWN_WORLD = Object.freeze({ id: 'open-table', label: 'None (use my world)', content: { defaultIntensity: 'dark', allowed: ['mild', 'dark', 'grim'] } });

let fieldCount = 0;

function fieldId(name) {
    fieldCount += 1;
    return `bk-scn-${name}-${fieldCount}`;
}

function counted(control, max) {
    const counter = h('span', { class: 'bk-scn-count', 'aria-hidden': 'true' });
    const update = () => {
        counter.textContent = `${control.value.length} / ${max}`;
    };
    control.addEventListener('input', update);
    update();
    return counter;
}

function textField({ name, label, value = '', max, hint = '', multiline = false, rows = 3, required = false }) {
    const id = fieldId(name);
    const control = h(multiline ? 'textarea' : 'input', {
        id,
        class: multiline ? 'text_pole bk-input bk-scn-textarea' : 'text_pole bk-input',
        type: multiline ? null : 'text',
        rows: multiline ? String(rows) : null,
        maxlength: String(max),
        autocomplete: 'off',
        required,
        'data-bk-scn-field': name,
    });
    control.value = value || '';
    return {
        control,
        element: h('div', { class: 'bk-field bk-scn-field' }, [
            h('label', { class: 'bk-field-label', for: id, text: label }),
            control,
            h('span', { class: 'bk-scn-field-foot' }, [
                hint ? h('span', { class: 'bk-quiet bk-scn-hint', text: hint }) : null,
                counted(control, max),
            ]),
        ]),
    };
}

function selectField({ name, label, options, value, onchange, hint = '' }) {
    const id = fieldId(name);
    const control = h('select', { id, class: 'text_pole bk-input bk-scn-select', 'data-bk-scn-field': name, onchange });
    control.replaceChildren(...options.map(option => h('option', { value: option.id, text: option.label })));
    control.value = value;
    return {
        control,
        element: h('div', { class: 'bk-field bk-scn-field' }, [
            h('label', { class: 'bk-field-label', for: id, text: label }),
            control,
            hint ? h('span', { class: 'bk-scn-field-foot' }, [h('span', { class: 'bk-quiet bk-scn-hint', text: hint })]) : null,
        ]),
    };
}

function seedPeopleText(seeds) {
    return (seeds?.cast || []).map(person => [person.name, person.role].filter(Boolean).join(', ')).join('\n');
}

function parsePeople(text) {
    return text.split('\n').map(line => line.trim()).filter(Boolean).slice(0, SEED_PEOPLE).map(line => {
        const [name, ...role] = line.split(',');
        return { name: name.trim().slice(0, 48), role: role.join(',').trim().slice(0, 60), disposition: 'neutral' };
    }).filter(person => person.name);
}

function problemText(error) {
    const problems = Array.isArray(error?.body?.problems) ? error.body.problems : [];
    if (problems.some(problem => String(problem).startsWith('title'))) return 'Give the scenario a title.';
    if (problems.some(problem => String(problem).startsWith('premise.objective'))) return 'Write the objective: what winning means.';
    if (problems.some(problem => String(problem).startsWith('genre'))) return 'Pick a genre that is available.';
    return error?.message || 'The scenario could not be saved. Try again.';
}

// Bundled scenarios are copied before editing; the server caps every field again.
export function renderScenarioEditor({ scenario = null, genres = [], rules = null, api, activeProof = null, signal = null, onSaved, onCancel }) {
    const editing = Boolean(scenario?.id);
    const usable = [OWN_WORLD, ...genres.filter(genre => genre?.id && genre.id !== OWN_WORLD.id)];
    const startGenre = usable.some(genre => genre.id === scenario?.genre) ? scenario.genre : OWN_WORLD.id;
    const genreLock = Boolean(scenario?.locks?.genre);
    const error = h('p', { class: 'bk-error', role: 'alert', hidden: true });
    const saved = h('p', { class: 'bk-quiet bk-scn-saved', role: 'status', 'aria-live': 'polite' });
    let editorRoot = null;
    const advance = createSetupAdvance({ root: () => editorRoot, signal });

    const title = textField({ name: 'title', label: 'Title', value: scenario?.title, max: 80, required: true });
    const pitch = textField({ name: 'pitch', label: 'Pitch', value: scenario?.pitch, max: 300, hint: 'One or two sentences on the gallery card.', multiline: true, rows: 2 });
    const genre = selectField({
        name: 'genre',
        label: 'Style pack',
        options: usable.map(item => ({ id: item.id, label: item.label })),
        value: startGenre,
        hint: genreLock ? 'This scenario keeps its genre.' : 'Optional. Pick one by name to borrow its rules, names and art.',
        onchange: () => {
            refreshSecondary();
            refreshIntensity();
            advance.reveal([length.element, premise[0].field.element], { origin: 'activate', key: 'editor:genre' });
        },
    });
    genre.control.disabled = genreLock;
    const secondary = selectField({ name: 'secondaryGenre', label: 'Second genre', options: [], value: '' });
    const length = selectField({
        name: 'length',
        label: 'Length',
        options: ordered(rules?.lengths, LENGTH_ORDER).map(id => ({ id, label: lengthLabel(id) })),
        value: scenario?.length || 'standard',
        onchange: () => {
            advance.reveal([tier.element, intensity.element, premise[0].field.element], { origin: 'activate', key: 'editor:length' });
        },
    });
    const tier = selectField({
        name: 'recommendedTier',
        label: 'Recommended difficulty',
        options: ordered(rules?.tiers, TIER_ORDER).map(id => ({ id, label: tierLabel(id) })),
        value: scenario?.recommendedTier || 'alley-cat',
        onchange: () => {
            advance.reveal([intensity.element, premise[0].field.element], { origin: 'activate', key: 'editor:tier' });
        },
    });
    const intensity = selectField({
        name: 'intensity',
        label: 'Content level',
        options: [],
        value: '',
        onchange: () => {
            advance.reveal([premise[0].field.element, save], { origin: 'activate', key: 'editor:intensity' });
        },
    });
    const premise = PREMISE.map(item => ({
        ...item,
        field: textField({ name: item.key, label: item.label, value: scenario?.premise?.[item.key], max: item.max, hint: item.hint, multiline: true, rows: 2, required: item.key === 'objective' }),
    }));
    const notes = textField({ name: 'notes', label: 'Author notes', value: scenario?.notes, max: NOTES_MAX, hint: 'Guidance for the Game Master. Players never see it.', multiline: true, rows: 4 });
    const places = textField({ name: 'places', label: 'Places (one per line, up to six)', value: (scenario?.seeds?.locations || []).join('\n'), max: SEED_PLACES * 49, multiline: true, rows: 3 });
    const people = textField({ name: 'people', label: 'People (name, role; one per line, up to eight)', value: seedPeopleText(scenario?.seeds), max: SEED_PEOPLE * 110, multiline: true, rows: 3 });

    function refreshSecondary() {
        const keep = secondary.control.value || scenario?.secondaryGenre || '';
        const own = genre.control.value === OWN_WORLD.id;
        const options = [{ id: '', label: 'None' }, ...(own ? [] : usable.filter(item => item.id !== genre.control.value && item.id !== OWN_WORLD.id)).map(item => ({ id: item.id, label: item.label }))];
        secondary.control.replaceChildren(...options.map(option => h('option', { value: option.id, text: option.label })));
        secondary.control.value = options.some(option => option.id === keep) ? keep : '';
    }

    function refreshIntensity() {
        const pack = usable.find(item => item.id === genre.control.value);
        const allowed = pack?.content?.allowed?.length ? pack.content.allowed : ['mild'];
        const keep = intensity.control.value || scenario?.content?.intensity;
        intensity.control.replaceChildren(...allowed.map(id => h('option', { value: id, text: INTENSITY_LABELS[id] || id })));
        intensity.control.value = allowed.includes(keep) ? keep : (pack?.content?.defaultIntensity || allowed[0]);
    }

    refreshSecondary();
    refreshIntensity();

    const fields = [[title, 'Title'], [pitch, 'Pitch'], [genre, 'Style pack'], [secondary, 'Second genre'], [length, 'Length'], [tier, 'Recommended difficulty'], [intensity, 'Content level'], ...premise.map(item => [item.field, item.label]), [notes, 'Author notes'], [places, 'Places'], [people, 'People']];
    const genNote = h('p', { id: fieldId('gen'), class: 'bk-quiet bk-scn-gen-note', text: 'Generate uses your current connection.' });
    const row = (...items) => h('div', { class: 'bk-scn-gen-actions' }, items);
    function generator([field, label]) {
        const { control, element } = field;
        const key = control.dataset.bkScnField;
        const pick = control.tagName === 'SELECT';
        const host = h('div', { class: 'bk-scn-gen', role: 'group', 'aria-label': `Generated ${label}`, hidden: true });
        const go = button('Generate', { iconName: 'fa-wand-magic-sparkles', className: 'bk-scn-gen-btn', 'aria-describedby': genNote.id, dataset: { bkGenerateField: key } });
        const caption = go.lastChild;
        let stop = null;
        const show = (...nodes) => {
            host.replaceChildren(...nodes);
            host.hidden = !nodes.length;
        };
        const idle = () => {
            stop = null;
            caption.textContent = 'Generate';
            go.setAttribute('aria-label', ['Generate', label].join(' '));
        };
        async function run() {
            if (stop) return stop.abort();
            const controller = stop = new AbortController();
            signal?.addEventListener('abort', () => controller.abort(), { once: true });
            caption.textContent = 'Stop';
            go.setAttribute('aria-label', `Stop generating ${label}`);
            show(h('p', { class: 'bk-quiet', role: 'status', text: 'Generating.' }));
            try {
                const options = pick ? [...control.options].map(option => option.value) : undefined;
                const { value } = await api.generateField({ field: key, active: await activeProof(), values: Object.fromEntries(fields.map(([item]) => [item.control.dataset.bkScnField, item.control.value])), options }, controller.signal);
                const box = h(pick ? 'p' : 'textarea', { class: pick ? 'bk-scn-gen-pick' : 'text_pole bk-input bk-scn-textarea', rows: pick ? null : '3', 'aria-label': 'Generated suggestion', 'data-bk-scn-suggestion': key });
                box[pick ? 'textContent' : 'value'] = pick ? [...control.options].find(option => option.value === value)?.text : value;
                show(h('span', { class: 'bk-field-label', text: 'Generated suggestion' }), box, row(
                    button('Use suggestion', { iconName: 'fa-check', onclick: () => {
                        control.value = pick ? value : box.value;
                        control.dispatchEvent(new Event(pick ? 'change' : 'input'));
                        show();
                        control.focus();
                    } }),
                    button('Discard', { iconName: 'fa-xmark', onclick: () => show() }),
                ));
            } catch (failure) {
                show(...(controller.signal.aborted ? [] : [
                    h('p', { class: 'bk-error', role: 'alert', text: failure?.message || 'Generate failed. Try again.' }),
                    row(button('Retry', { iconName: 'fa-rotate-right', onclick: run }), button('Dismiss', { iconName: 'fa-xmark', onclick: () => show() })),
                ]));
            } finally {
                idle();
            }
        }
        go.addEventListener('click', run);
        go.disabled = control.disabled;
        idle();
        element.prepend(h('div', { class: 'bk-scn-heading' }, [element.querySelector('label'), go]));
        element.append(host);
    }
    const canGenerate = Boolean(api?.generateField && activeProof);
    if (canGenerate) fields.forEach(generator);

    function collect() {
        const placeLines = places.control.value.split('\n').map(line => line.trim()).filter(Boolean).slice(0, SEED_PLACES).map(line => line.slice(0, 48));
        const cast = parsePeople(people.control.value);
        return {
            schema: 'bk.scenario/1',
            ...(editing ? { id: scenario.id } : {}),
            source: 'user',
            title: title.control.value.trim(),
            cover: scenario?.cover ?? null,
            genre: genre.control.value,
            secondaryGenre: secondary.control.value || null,
            pitch: pitch.control.value.trim(),
            length: length.control.value,
            recommendedTier: tier.control.value,
            content: { intensity: intensity.control.value },
            premise: Object.fromEntries(premise.map(item => [item.key, item.field.control.value.trim()])),
            notes: notes.control.value.trim(),
            locks: { genre: genreLock, length: Boolean(scenario?.locks?.length), tier: Boolean(scenario?.locks?.tier) },
            seeds: placeLines.length || cast.length ? { locations: placeLines, cast } : null,
            prebuiltWorld: scenario?.prebuiltWorld ?? null,
            spoilerSealed: false,
            ...(scenario?.basedOn ? { basedOn: scenario.basedOn } : {}),
        };
    }

    const save = button(editing ? 'Save changes' : 'Save scenario', { variant: 'primary', iconName: 'fa-floppy-disk', className: 'bk-scn-save' });
    let busy = false;
    save.addEventListener('click', async () => {
        if (busy) return;
        const body = collect();
        error.hidden = true;
        if (!body.title) {
            error.textContent = 'Give the scenario a title.';
            error.hidden = false;
            title.control.focus();
            return;
        }
        if (!body.premise.objective) {
            error.textContent = 'Write the objective: what winning means.';
            error.hidden = false;
            premise.find(item => item.key === 'objective').field.control.focus();
            return;
        }
        busy = true;
        save.disabled = true;
        saved.textContent = 'Saving.';
        try {
            const detail = editing
                ? await api.putScenario(scenario.id, scenario.revision || 1, body)
                : await api.createScenario(body);
            saved.textContent = '';
            await onSaved?.(detail);
        } catch (failure) {
            saved.textContent = '';
            error.textContent = failure?.code === 'scenario_changed'
                ? 'This scenario changed somewhere else. Go back and open it again.'
                : problemText(failure);
            error.hidden = false;
        } finally {
            busy = false;
            save.disabled = false;
        }
    });

    editorRoot = h('div', { class: 'bk-scn-editor', 'aria-label': editing ? 'Edit scenario' : 'Make your own scenario', role: 'form' }, [
        heading(editing ? 'Edit scenario' : 'Make your own scenario', 2, 'bk-heading bk-scn-editor-title'),
        scenario?.basedOn ? h('p', { class: 'bk-quiet bk-scn-based', text: 'This is your copy. The bundled scenario stays as it was.' }) : null,
        canGenerate ? genNote : null,
        title.element,
        pitch.element,
        sectionTitle('Style and pacing'),
        h('div', { class: 'bk-scn-row' }, [genre.element, secondary.element]),
        h('div', { class: 'bk-scn-row' }, [length.element, tier.element, intensity.element]),
        sectionTitle('Premise'),
        ...premise.map(item => item.field.element),
        sectionTitle('Notes and seeds'),
        notes.element,
        places.element,
        people.element,
        h('p', { class: 'bk-quiet bk-scn-world-note', text: WORLD_NOTE }),
        error,
        saved,
        h('div', { class: 'bk-setup-actions bk-scn-editor-actions', dataset: { bkPair: 'true' } }, [
            button('Cancel', { iconName: 'fa-xmark', className: 'bk-scn-cancel', dataset: { bkPeer: 'true' }, onclick: () => onCancel?.() }),
            save,
        ]),
    ]);
    return editorRoot;
}
