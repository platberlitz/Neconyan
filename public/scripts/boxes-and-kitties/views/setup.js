import { button, h, heading, icon, sectionTitle } from '../ui.js';
import { lengthLabel, tierLabel, tierNote } from '../shared/labels.js';
import { createGmPicker } from './gm-picker.js';

const TIER_ORDER = ['housecat', 'alley-cat', 'feral', 'ironcat'];
const LENGTH_ORDER = ['short', 'standard', 'long', 'epic'];
const ARCHETYPE_ORDER = ['bruiser', 'scout', 'scholar', 'face', 'tinkerer', 'survivor', 'trickster', 'guardian'];

function choiceGroup(name, label, options, selected, onPick) {
    const group = h('div', { class: 'bk-options', role: 'radiogroup', 'aria-label': label, dataset: { bkGroup: name } });
    const buttons = options.map(option => h('button', {
        type: 'button',
        class: 'bk-option',
        role: 'radio',
        dataset: { bkOption: option.id, bkGroup: name },
        'aria-checked': String(option.id === selected),
        onclick: () => {
            for (const other of buttons) other.setAttribute('aria-checked', String(other === buttonFor(option.id)));
            onPick(option.id);
        },
    }, [
        h('span', { class: 'bk-option-label', text: option.label }),
        option.note ? h('span', { class: 'bk-option-note', text: option.note }) : null,
    ]));
    function buttonFor(id) {
        return buttons.find(item => item.dataset.bkOption === id);
    }
    group.append(...buttons);
    return h('div', { class: 'bk-field' }, [sectionTitle(label), group]);
}

function ordered(table, order) {
    const ids = Object.keys(table || {});
    return [...order.filter(id => ids.includes(id)), ...ids.filter(id => !order.includes(id))];
}

export function renderSetup({ overview, rules, settings, kittyless = false, api = null, actions }) {
    const scenarios = Array.isArray(overview?.scenarios) ? overview.scenarios : [];
    const scenario = scenarios[0] || null;
    const draft = {
        scenarioId: scenario?.id || '',
        tier: settings?.defaultTier || scenario?.recommendedTier || 'alley-cat',
        length: settings?.defaultLength || scenario?.length || 'standard',
        archetype: 'scout',
        name: '',
        accepted: false,
        gmInStory: false,
    };

    const error = h('p', { class: 'bk-error', role: 'alert', hidden: true });
    const terms = h('ul', { class: 'bk-terms' });
    const picker = createGmPicker({ gms: overview?.gms, api, onPick: () => refreshTerms() });
    const begin = button('Begin', { variant: 'menu', iconName: 'fa-dice-d20', className: 'bk-begin', disabled: true });

    function refreshTerms() {
        terms.replaceChildren(...[
            h('li', { text: `Scenario: ${scenario?.title || 'None available'}` }),
            h('li', { text: `Difficulty: ${tierLabel(draft.tier, { kittyless })}` }),
            h('li', { text: `Length: ${lengthLabel(draft.length)}` }),
            h('li', { text: `Game Master: ${picker.current()?.displayName || 'the house Game Master'}` }),
            draft.gmInStory ? h('li', { text: 'Your Game Master travels with you and can fall like anyone else.' }) : null,
            h('li', { text: 'Every roll is final. Rerolls follow the difficulty you chose.' }),
        ].filter(Boolean));
    }

    function refreshBegin() {
        const ready = Boolean(draft.scenarioId && draft.name.trim() && draft.accepted);
        begin.disabled = !ready;
        begin.setAttribute('aria-disabled', String(!ready));
    }

    const nameInput = h('input', {
        type: 'text',
        class: 'text_pole bk-input',
        id: 'bk-setup-name',
        maxlength: '200',
        autocomplete: 'off',
        placeholder: 'A name for your character',
        oninput: event => {
            draft.name = event.target.value;
            refreshBegin();
        },
    });

    const tick = h('input', {
        type: 'checkbox',
        id: 'bk-setup-accept',
        class: 'bk-accept-box',
        onchange: event => {
            draft.accepted = event.target.checked;
            refreshBegin();
        },
    });

    const inStory = h('input', {
        type: 'checkbox',
        id: 'bk-setup-gm-story',
        class: 'bk-accept-box',
        onchange: event => {
            draft.gmInStory = event.target.checked;
            refreshTerms();
        },
    });
    const inStoryField = h('div', { class: 'bk-gm-story' }, [
        h('label', { class: 'bk-accept', for: 'bk-setup-gm-story' }, [
            inStory,
            h('span', { text: 'Put your Game Master in the story' }),
        ]),
        h('p', { class: 'bk-quiet bk-gm-story-note', text: 'They walk beside you and can lend a hand a few times. They get hurt, and they can die. They know only what you know.' }),
    ]);

    const archetypes = ordered(rules?.archetypes, ARCHETYPE_ORDER).map(id => ({ id, label: rules.archetypes[id]?.label || id }));
    const tiers = ordered(rules?.tiers, TIER_ORDER).map(id => ({ id, label: tierLabel(id, { kittyless }), note: tierNote(id) }));
    const lengths = ordered(rules?.lengths, LENGTH_ORDER).map(id => ({ id, label: lengthLabel(id) }));

    begin.addEventListener('click', async () => {
        if (begin.disabled) return;
        error.hidden = true;
        begin.disabled = true;
        try {
            await actions.begin({
                scenarioId: draft.scenarioId,
                tier: draft.tier,
                length: draft.length,
                character: { name: draft.name.trim().slice(0, 200), archetype: draft.archetype },
                accept: true,
                ...(picker.current() ? { gm: picker.current().id } : {}),
                ...(draft.gmInStory ? { gmInStory: true } : {}),
            });
        } catch (failure) {
            error.textContent = failure?.message || 'The campaign could not begin. Try again.';
            error.hidden = false;
            refreshBegin();
        }
    });

    refreshTerms();

    const scenarioCard = scenario
        ? h('div', { class: 'bk-scenario', dataset: { scenarioId: scenario.id } }, [
            h('span', { class: 'bk-card-icon' }, [icon('fa-book-open')]),
            h('div', { class: 'bk-card-body' }, [
                h('strong', { class: 'bk-card-title', text: scenario.title }),
                scenario.pitch ? h('span', { class: 'bk-card-meta', text: scenario.pitch }) : null,
            ]),
        ])
        : h('p', { class: 'bk-quiet bk-empty', text: 'No scenarios are available.' });

    return h('section', { class: 'bk-setup', 'aria-label': 'New game' }, [
        h('header', { class: 'bk-page-head' }, [
            button('Back', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => actions.back() }),
            heading('New game', 2, 'bk-heading bk-page-title'),
        ]),
        h('div', { class: 'bk-setup-body' }, [
            sectionTitle('Scenario'),
            scenarioCard,
            picker.element,
            inStoryField,
            sectionTitle('Who are you playing?'),
            h('label', { class: 'bk-field', for: 'bk-setup-name' }, [h('span', { class: 'bk-field-label', text: 'Name' }), nameInput]),
            choiceGroup('archetype', 'Archetype', archetypes, draft.archetype, id => { draft.archetype = id; }),
            choiceGroup('tier', 'Choose a difficulty', tiers, draft.tier, id => { draft.tier = id; refreshTerms(); }),
            choiceGroup('length', 'Length', lengths, draft.length, id => { draft.length = id; refreshTerms(); }),
            sectionTitle('The terms'),
            terms,
            h('label', { class: 'bk-accept', for: 'bk-setup-accept' }, [
                tick,
                h('span', { text: 'I understand this campaign cannot be rewound, edited or restarted' }),
            ]),
            error,
            h('div', { class: 'bk-setup-actions' }, [begin]),
        ]),
    ]);
}
