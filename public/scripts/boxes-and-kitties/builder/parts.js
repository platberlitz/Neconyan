// Part cards after the Brief (plan 1.6, 1.7): chip, summary, and fields once
// opened, in a second column when wide (container query), inside the card on
// a phone; 'Write this part', 'Ask for a change', the padlock, a failed part's
// reason and any waiting suggestion sit on the card itself.

import { button, h, sectionTitle } from '../ui.js';
import { lengthLabel, ordered, tierLabel } from '../shared/labels.js';
import { checkField, linesField, selectField, textField } from './fields.js';
import { changeButton, settingsLink } from './models.js';
import { changeForm, suggestionBox } from './revise.js';
import { CHIP_TEXT, isEmptyValue } from './state.js';

const OWN = 'open-table';
export const pairs = (...list) => list.map(([id, label]) => ({ id, label }));
const UNSET = { id: '', label: 'Not chosen yet' };
const MOODS = pairs(['mild', 'Mild'], ['dark', 'Dark'], ['grim', 'Grim']);
const ATTITUDES = pairs(['hostile', 'Hostile'], ['wary', 'Wary'], ['neutral', 'Neutral'], ['friendly', 'Friendly'], ['devoted', 'Devoted']);
const KINDS = pairs(['faction', 'Faction'], ['history', 'History'], ['custom', 'Custom'], ['other', 'Other']);
const OWNERS = pairs(['player', 'Your character'], ['ally', 'Starting ally']);
// An invited character keeps the keepsake their card names: by card key, or by name from an imported file.
const owners = ctx => [...OWNERS, ...[...new Set((ctx.state.value('keepsakes') ?? []).map(item => item?.owner))]
    .filter(id => id && !OWNERS.some(option => option.id === id))
    .map(id => ({ id, label: id.startsWith('named:') ? id.slice(6) : ctx.invited?.find(item => item.key === id)?.name || id.replace(/\.png$/i, '') }))];
export const SEALED_NOTE = 'This build keeps its secrets sealed. Only the brief, the answers and the setup choices can change.';
export const EMPTY_SUMMARY = 'Nothing written yet.';

export const clone = value => (value === undefined || value === null ? value : JSON.parse(JSON.stringify(value)));
const getAt = (value, path) => path.reduce((node, key) => node?.[key], value);
const joined = items => (items ?? []).map(item => String(item ?? '').trim()).filter(Boolean).join(', ');
const titles = key => value => joined((value ?? []).map(item => item?.[key]));
const BLANK = { premise: {}, core: { digest: '', places: [], acts: [] }, ally: {}, opening: { direction: '', pinned: null } };

function setAt(target, path, value) {
    let node = target;
    path.slice(0, -1).forEach((key, at) => {
        node[key] ??= typeof path[at + 1] === 'number' ? [] : {};
        node = node[key];
    });
    node[path.at(-1)] = value;
    return target;
}

function partIo(state, part) {
    const read = () => clone(state.value(part)) ?? clone(BLANK[part] ?? []);
    return {
        read,
        get: path => getAt(read(), path),
        set: (path, value) => state.editPart(part, path.length ? setAt(read(), path, value) : value),
        change(fn) {
            const next = read();
            fn(next);
            state.editPart(part, next);
        },
    };
}

/** One field: [kind, part, path, label, max, extra]. '#' in a path is the row number. */
export function field(state, [kind, part, rawPath, label, max, extra = {}], row) {
    const io = partIo(state, part);
    const path = rawPath.map(key => (key === '#' ? row : key));
    const name = [part, ...path].join('.');
    const value = io.get(path);
    const { hint = '', rows = 2 } = extra;
    if (kind === 's') return selectField({ name, label, value: value ?? '', options: extra.options, hint, onChange: next => io.set(path, next || null) }).element;
    if (kind === 'l') return linesField({ name, label, value: value ?? [], max, each: extra.each, rows, hint, onInput: next => io.set(path, next) }).element;
    if (kind === 'k') {
        return textField({ name, label, value: (value ?? []).join(', '), max: 600, hint, onInput: next => io.set(path, next.split(',').map(item => item.trim().slice(0, extra.each)).filter(Boolean).slice(0, extra.count)) }).element;
    }
    return textField({ name, label, value: value ?? '', max, area: kind === 'a', rows, hint, onInput: next => io.set(path, next) }).element;
}

export function group(label, nodes, extra = null) {
    return h('div', { class: 'bk-bld-item', role: 'group', 'aria-label': label }, [
        h('div', { class: 'bk-bld-item-head' }, [h('span', { class: 'bk-bld-item-title', text: label }), extra]),
        ...nodes,
    ]);
}

/** An id that was never given out: what still names something taken out must not find the next one. */
let made = Date.now();
export const fresh = prefix => `${prefix}-${(++made).toString(36)}`;

const SAID = new Set(['text', 'label', 'prompt', 'title', 'goal', 'gist', 'question', 'says', 'reveal', 'missed', 'hints']);
/** Whether an entry holds words somebody wrote. */
export const wordy = (value, key = 'text') => (typeof value === 'object' ? Object.entries(value ?? {}).some(([name, entry]) => wordy(entry, Array.isArray(value) ? key : name)) : SAID.has(key) && /\S/.test(value ?? ''));

/** A Remove button. Where words would be lost, `holds` makes it ask once more. */
export function bin(label, onclick, said = null, holds = null) {
    let sure = false;
    const node = button(label, { iconName: 'fa-trash-can', className: 'bk-bld-remove', 'aria-label': said, onclick: () => {
        if (sure || !holds?.()) return onclick();
        sure = true;
        node.removeAttribute('aria-label');
        node.lastChild.textContent = 'Delete for good';
    } });
    return node;
}

/** Rows of one shape. `change` hands over the list itself; `fixed` rows cannot come or go. */
export function rows({ label, add, max, min = 0, list, change, blank, body, fixed = false, title = () => '', dataset = {}, asks = true }) {
    const host = h('div', { class: 'bk-bld-list', dataset });
    function draw(focus = -1) {
        const items = list();
        const nodes = items.map((item, at) => group(title(item, at) || `${label} ${at + 1}`, body(item, at, draw), fixed || items.length <= min ? null : bin('Remove', () => {
            change(all => all.splice(at, 1));
            draw(Math.min(at, items.length - 2));
        }, ['Remove', label.toLowerCase(), at + 1].join(' '), () => asks && wordy(list()[at]))));
        const more = fixed || !add ? null : button(add, {
            iconName: 'fa-plus',
            className: 'bk-bld-add',
            disabled: items.length >= max,
            onclick: () => {
                change(all => all.push(blank(all)));
                draw(items.length);
            },
        });
        host.replaceChildren(...nodes, ...(more ? [h('div', { class: 'bk-bld-list-foot' }, [more, h('span', { class: 'bk-quiet bk-bld-count', text: `${items.length} of ${max}` })])] : []));
        if (focus >= 0) (nodes[focus]?.querySelector('input, textarea, select') ?? more)?.focus();
    }
    draw();
    return host;
}

function listEditor(state, { part, fields, ...spec }) {
    const { read, change } = partIo(state, part);
    return rows({ ...spec, change, asks: false, dataset: { bkBldList: part }, list: () => (Array.isArray(read()) ? read() : []), body: (_, row) => fields.map(one => field(state, one, row)) });
}

function fixed(state, n, label, fields) {
    return Array.from({ length: n }, (_, row) => group(`${label} ${row + 1}`, fields.map(spec => field(state, spec, row))));
}

export const note = text => h('p', { class: 'bk-quiet bk-bld-note', text });

// ---------------------------------------------------------------- cards

function premiseBody(ctx) {
    const { state } = ctx;
    const io = partIo(state, 'premise');
    const genres = (ctx.genres ?? []).filter(item => item?.id && item.id !== OWN);
    const choices = (list, none, skip = '') => [{ id: '', label: none }, ...list.filter(item => item.id !== skip).map(item => ({ id: item.id, label: item.label || item.id }))];
    const second = selectField({ name: 'premise.secondaryGenre', label: 'Second genre', options: [], onChange: value => io.set(['secondaryGenre'], value || null) });
    const mood = selectField({ name: 'premise.intensity', label: 'Content level', options: [], onChange: value => io.set(['intensity'], value || null) });
    const fill = (select, list, value) => {
        select.control.replaceChildren(...list.map(item => h('option', { value: item.id, text: item.label })));
        select.control.value = list.some(item => item.id === value) ? value : '';
    };
    const refresh = () => {
        const genre = io.get(['genre']) ?? '';
        fill(second, genre === OWN ? [{ id: '', label: 'None' }] : choices(genres, 'None', genre), io.get(['secondaryGenre']));
        const allowed = genres.find(item => item.id === genre)?.content?.allowed;
        fill(mood, [UNSET, ...MOODS.filter(item => !allowed?.length || allowed.includes(item.id))], io.get(['intensity']));
    };
    const genre = selectField({
        name: 'premise.genre',
        label: 'Style pack',
        value: io.get(['genre']) ?? '',
        options: [UNSET, { id: OWN, label: 'None (use my world)' }, ...choices(genres, '').slice(1)],
        hint: 'Optional. Pick one by name to borrow its rules, names and art.',
        onChange: value => {
            io.set(['genre'], value || null);
            refresh();
        },
    });
    refresh();
    const title = textField({ name: 'premise.title', label: 'Title', value: io.get(['title']) ?? '', max: 80, onInput: value => {
        io.set(['title'], value);
        state.editTitle(value);
    } });
    const f = spec => field(state, spec);
    return [
        title.element,
        f(['a', 'premise', ['pitch'], 'Pitch', 300, { hint: 'One or two sentences on the card in Mine.' }]),
        ...(ctx.shell ? [f(['a', 'premise', ['description'], 'What players read first', 2000, { rows: 5, hint: 'On the card in Mine and before the story begins. Say here what it holds that somebody may not want to meet, such as violence or loss.' }])] : []),
        h('div', { class: 'bk-scn-row' }, [genre.element, second.element]),
        h('div', { class: 'bk-scn-row' }, [
            f(['s', 'premise', ['length'], 'Length', 0, { options: lengths(ctx) }]),
            f(['s', 'premise', ['recommendedTier'], 'Recommended difficulty', 0, { options: tiers(ctx) }]),
            mood.element,
        ]),
        f(['a', 'premise', ['setting'], 'Setting', 300, { hint: 'Where and when the story takes place.' }]),
        f(['a', 'premise', ['playerRole'], 'Who you are', 200, { hint: 'The part your character plays.' }]),
        f(['a', 'premise', ['objective'], 'Objective', 200, { hint: 'What winning means.' }]),
        f(['a', 'premise', ['threat'], 'Threat', 200, { hint: 'What stands in the way.' }]),
        f(['a', 'premise', ['notes'], 'Author notes', 2000, { rows: 4, hint: 'Guidance for the Game Master. Players never see it.' }]),
    ];
}

const tiers = ctx => [UNSET, ...ordered(ctx.rules?.tiers, ['housecat', 'alley-cat', 'feral', 'ironcat']).map(id => ({ id, label: tierLabel(id) }))];
const lengths = ctx => [UNSET, ...ordered(ctx.rules?.lengths, ['short', 'standard', 'long', 'epic']).map(id => ({ id, label: lengthLabel(id) }))];

function invitedCard(ctx) {
    const { state } = ctx;
    let invited = null;
    let loading = null;
    const waiting = () => (state.setup().invited ?? []).filter(item => item.role !== 'chatroom');
    const load = () => {
        const id = state.setup().castSelection?.id;
        loading ||= (id ? ctx.builderApi.castSelection(id) : Promise.resolve(null))
            .then(selection => { invited = ctx.invited = (selection?.items ?? []).filter(item => item?.key); })
            .catch(() => { invited = []; });
        return loading;
    };
    return {
        id: 'invited',
        label: 'Main characters and guests',
        parts: [],
        none: 'Nobody invited yet.',
        sum: () => state.answer?.castMissingNote ? 'Somebody invited can no longer be found.' : joined((invited ?? []).map(item => item.name)),
        prepare: load,
        // The Chatroom's extra characters have their own row on the Party tab.
        body: () => [
            ...(invited ?? []).map(item => group(item.name || item.key, [
                note(item.role === 'starter' ? 'Main character. The card stays exactly as written.' : 'Guest. The card stays exactly as written.'),
                textField({
                    name: 'castFit',
                    label: 'How they fit this campaign',
                    value: state.setup().castFit?.[item.key] ?? '',
                    max: 1200,
                    area: true,
                    onInput: value => state.editSetup({ castFit: { ...state.setup().castFit, [item.key]: value } }),
                }).element,
            ])),
            // Who was invited and can no longer be found, in the server's words, so nobody is quietly left out.
            invited?.length ? null : state.answer?.castMissingNote ? h('p', { class: 'bk-bld-note bk-error', role: 'alert', text: state.answer.castMissingNote }) : note('Invite characters on the Brief tab, under Bring along.'),
            waiting().length ? note(`Named in an imported file and not matched to a card yet: ${joined(waiting().map(item => item.name))}`) : null,
        ].filter(Boolean),
    };
}

function tableCard(ctx) {
    const { state, translate } = ctx;
    const gms = [...(ctx.gms?.house ?? []), ...(ctx.gms?.custom ?? [])];
    const gmName = () => gms.find(gm => gm.id === state.setup().gm)?.displayName || '';
    const pick = (key, label, options) => selectField({ name: `setup.${key}`, label, value: state.setup()[key] ?? '', options, onChange: value => state.editSetup({ [key]: value || null }) }).element;
    return {
        id: 'table',
        label: 'Table',
        parts: [],
        none: 'Nothing chosen yet.',
        sum: () => [gmName(), state.setup().tier && tierLabel(state.setup().tier), state.setup().length && lengthLabel(state.setup().length)].filter(Boolean).join(' · '),
        body: () => [
            gmName() ? h('p', { class: 'bk-bld-note' }, ['Game Master: ', h('strong', { 'data-i18n-ignore': 'true', text: gmName() })]) : note('Pick a Game Master on the Brief tab.'),
            checkField({ name: 'setup.gmInStory', label: 'Put your Game Master in the story', checked: state.setup().gmInStory === true, onChange: on => state.editSetup({ gmInStory: on }) }).element,
            h('div', { class: 'bk-scn-row' }, [pick('tier', translate('Difficulty', 'scoped.dice.difficulty'), tiers(ctx)), pick('length', 'Length', lengths(ctx))]),
            note('These are filled in when you play, and you can still change them then.'),
        ],
    };
}

// Party: Setup's sheet editor, kept in the build for Play (plan 1.6, 8.4).
function sheetCard({ state, api }) {
    return {
        id: 'sheet', label: 'Character sheet', parts: [], none: 'Drafted from your persona when you play.',
        sum: () => (state.setup().sheet ? 'Kept in this build' : ''),
        body: () => {
            const persona = state.setup().persona;
            if (!persona?.id) return [note('Pick who you are playing on the Brief tab to draft their sheet here.')];
            const out = h('p', { class: 'bk-quiet', role: 'status' });
            const host = h('div');
            let id;
            state.flush().then(() => Promise.all([api.createDraft({ buildId: state.build.id }), import('../views/sheet-editor.js')])).then(([made, m]) => {
                id = made.draft.id;
                const editor = m.createSheetEditor({ api, context: () => ({ ensureDraft: async () => id, inBuild: true, persona, tier: state.setup().tier || 'alley-cat', archetypeLabel: 'Scout' }) });
                host.replaceChildren(editor.element);
                return editor.open();
            }).catch(error => host.replaceChildren(note(error?.message || 'Finish the build first.')));
            const keep = async () => {
                const v = id && await api.call('GET', `/drafts/${id}/sheet`);
                const ok = v?.status === 'ready' && v.personaId === persona.id;
                if (ok) state.editSetup({ sheet: { personaId: v.personaId, personaHash: v.personaHash, draftRevision: v.revision, sheet: v.sheet } });
                out.textContent = ok ? 'Kept: every campaign from this build starts with it while your persona stays the same.' : 'Draft the sheet first.';
            };
            return [host, h('div', { class: 'bk-powers-actions' }, [
                button('Keep this sheet in the build', { iconName: 'fa-floppy-disk', onclick: () => void keep() }),
                button('Draft it when I play', { onclick: () => { state.editSetup({ sheet: null }); out.textContent = ''; } }),
            ]), out];
        },
    };
}

// Party: levelling (9.8); a short campaign starts at level 1 or 2.
const PACES = pairs(['slow', 'Slow'], ['standard', 'Standard'], ['fast', 'Fast']);
function levelCard({ state }) {
    const lv = () => ({ enabled: true, startLevel: 1, pace: 'standard', ...state.setup().levels });
    const set = patch => state.editSetup({ levels: { ...lv(), ...patch } });
    const pick = (key, label, options) => selectField({ name: `setup.levels.${key}`, label, value: String(lv()[key]), options, onChange: v => set({ [key]: key === 'pace' ? v : Number(v) }) }).element;
    const starts = () => pairs(['1', '1'], ['2', '2'], ['3', '3']).slice(0, (state.setup().length || state.value('premise')?.length) === 'short' ? 2 : 3);
    return {
        id: 'levels', label: 'Levelling', parts: [],
        sum: () => (lv().enabled ? `Level ${lv().startLevel}, ${PACES.find(p => p.id === lv().pace)?.label}` : 'Off'),
        body: () => [
            checkField({ name: 'setup.levels.enabled', label: 'Levelling on', checked: lv().enabled, onChange: enabled => set({ enabled }) }).element,
            h('div', { class: 'bk-scn-row' }, [pick('startLevel', 'Starting level', starts()), pick('pace', 'Pace', PACES)]),
            note('Each act you finish is a level, as are hard fights won and mysteries solved.'),
        ],
    };
}

// Party: extra characters for the Chatroom (10.9). On/off and style are global account settings.
function roomCard({ state, api, signal }) {
    const room = () => ({ enabled: false, style: 'in-world', extraCards: [], ...state.setup().chatroom });
    const set = patch => state.editSetup({ chatroom: { ...room(), ...patch } });
    return {
        id: 'chatroom', label: 'Chatroom', parts: [],
        none: 'Follows your global setting.',
        sum: () => (room().extraCards.length ? `${room().extraCards.length} extra` : ''),
        body: () => {
            const host = h('div', { class: 'bk-bld-section' }, [note('Opening the Chatroom choices.')]);
            import('./room.js').then(m => m.roomEditor({ state, api, signal, room, set })).then(nodes => host.replaceChildren(...nodes))
                .catch(() => host.replaceChildren(note('The Chatroom choices did not load. Check your connection, then open this again.')));
            return [host];
        },
    };
}

const TABS = {
    premise: ctx => [{ id: 'premise', label: 'Premise', parts: ['premise'], sum: v => v.premise?.pitch || v.premise?.title, body: () => premiseBody(ctx) }],
    world: ({ state }) => [
        { id: 'truth', label: 'The truth', parts: ['core'], slice: v => v.core?.digest, sum: v => v.core?.digest, body: () => [field(state, ['a', 'core', ['digest'], 'What is really going on', 1200, { rows: 5, hint: 'What lies behind the threat. Only the Game Master reads it.' }])] },
        {
            id: 'places', label: 'Places', parts: ['places', 'core'], slice: v => [v.core?.places, v.places], sum: v => joined(v.core?.places),
            body: () => fixed(state, 6, 'Place', [['t', 'core', ['places', '#'], 'Name', 48], ['a', 'places', ['#', 'about'], 'Description', 600], ['l', 'places', ['#', 'actions'], 'Things to do there (one per line)', 8, { each: 140, rows: 3 }]]),
        },
        { id: 'facts', label: 'Facts', parts: ['facts'], sum: v => joined(v.facts), body: () => [field(state, ['l', 'facts', [], 'Things the party can learn (one per line)', 12, { each: 200, rows: 9, hint: 'Nine is the usual number.' }])] },
        {
            id: 'bible', label: 'Bible', parts: ['bible'], sum: v => titles('title')(v.bible),
            body: () => [note('Factions, history, customs and anything else the Game Master should know. Entries add no rules.'), listEditor(state, {
                part: 'bible', label: 'Entry', add: 'Add an entry', max: 24,
                blank: () => ({ id: `entry-${Date.now().toString(36)}`, title: '', kind: 'other', keys: [], text: '' }),
                fields: [['t', 'bible', ['#', 'title'], 'Title', 80], ['s', 'bible', ['#', 'kind'], 'Kind', 0, { options: KINDS }], ['k', 'bible', ['#', 'keys'], 'Keywords (comma separated)', 0, { each: 48, count: 12 }], ['a', 'bible', ['#', 'text'], 'Entry', 4000, { rows: 5 }]],
            })],
        },
    ],
    cast: ctx => [
        {
            id: 'people', label: 'People', parts: ['cast'], sum: v => titles('name')(v.cast),
            body: () => [note(ctx.shell ? 'Six people the player can meet.' : 'Six to eight people the party can meet.'), listEditor(ctx.state, {
                part: 'cast', label: 'Person', add: 'Add a person', max: ctx.shell ? 6 : 8, blank: () => ({ ...(ctx.shell ? { key: fresh('person') } : {}), name: '', role: '', secret: '', disposition: 'neutral' }),
                fields: [['t', 'cast', ['#', 'name'], 'Name', 48], ['t', 'cast', ['#', 'role'], 'Role', 60], ['a', 'cast', ['#', 'secret'], 'Secret', 200], ...(ctx.shell ? [] : [['s', 'cast', ['#', 'disposition'], 'Attitude', 0, { options: ATTITUDES }]])],
            })],
        },
        invitedCard(ctx),
        {
            id: 'ally', label: 'Starting ally', parts: ['ally'], sum: v => v.ally?.name,
            body: () => [
                ctx.state.value('premise')?.genre === OWN ? note('Your own world starts without an ally.') : null,
                field(ctx.state, ['t', 'ally', ['name'], 'Name', 48]),
                field(ctx.state, ['a', 'ally', ['about'], 'About them', 200]),
            ].filter(Boolean),
        },
    ],
    story: ({ state }) => [
        {
            id: 'chapters', label: 'Chapters', parts: ['core'], slice: v => v.core?.acts, sum: v => titles('title')(v.core?.acts),
            body: () => fixed(state, 3, 'Chapter', [['t', 'core', ['acts', '#', 'title'], 'Title', 60], ['a', 'core', ['acts', '#', 'goal'], 'Goal', 200], ...[0, 1, 2].map(beat => ['t', 'core', ['acts', '#', 'beats', beat], `Beat ${beat + 1}`, 160])]),
        },
        {
            id: 'calamities', label: 'Complications', parts: ['calamities'], sum: v => titles('title')(v.calamities),
            body: () => [note('Four or more things that go wrong.'), listEditor(state, {
                part: 'calamities', label: 'Complication', add: 'Add a complication', max: 20, blank: () => ({ title: '', mustDepict: '' }),
                fields: [['t', 'calamities', ['#', 'title'], 'Title', 60], ['a', 'calamities', ['#', 'mustDepict'], 'What must be shown', 200]],
            })],
        },
        {
            id: 'encounters', label: 'Encounters and creatures', parts: ['encounters', 'bestiary'], sum: v => titles('title')(v.encounters),
            body: () => [
                sectionTitle('Encounters'),
                listEditor(state, {
                    part: 'encounters', label: 'Encounter', add: 'Add an encounter', max: 6, blank: () => ({ title: '', prompt: '', foes: [] }),
                    fields: [['t', 'encounters', ['#', 'title'], 'Title', 60], ['a', 'encounters', ['#', 'prompt'], 'Set-up', 200], ['l', 'encounters', ['#', 'foes'], 'Foes (one per line)', 4, { each: 48 }]],
                }),
                sectionTitle('Creatures'),
                listEditor(state, {
                    part: 'bestiary', label: 'Creature', add: 'Add a creature', max: 12, blank: () => ({ look: '', weak: [], resist: [] }),
                    fields: [['a', 'bestiary', ['#', 'look'], 'Look', 160], ['k', 'bestiary', ['#', 'weak'], 'Weakness (up to two)', 0, { each: 24, count: 2 }], ['k', 'bestiary', ['#', 'resist'], 'Resistance (up to two)', 0, { each: 24, count: 2 }]],
                }),
            ],
        },
        { id: 'finale', label: 'Finale', parts: ['finale'], sum: v => joined(v.finale), body: () => [field(state, ['l', 'finale', [], 'The five final actions (one per line)', 5, { each: 140, rows: 5 }])] },
        {
            id: 'endings', label: 'Endings', parts: ['endings'], sum: v => titles('title')(v.endings),
            body: () => [note('At least one win and one loss.'), listEditor(state, {
                part: 'endings', label: 'Ending', add: 'Add an ending', max: 8, blank: () => ({ title: '', epilogue: '' }),
                fields: [['t', 'endings', ['#', 'title'], 'Title', 60], ['a', 'endings', ['#', 'epilogue'], 'Epilogue', 200]],
            })],
        },
        { id: 'loot', label: 'Loot', parts: ['loot'], sum: v => joined(v.loot), body: () => [field(state, ['l', 'loot', [], 'Item names (one per line)', 24, { each: 40, rows: 6, hint: 'Three or more for each chapter.' }])] },
        {
            id: 'puzzles', label: 'Puzzles', parts: ['puzzles'], sum: v => titles('title')(v.puzzles),
            body: () => [note('Optional leads the party can follow.'), listEditor(state, {
                part: 'puzzles', label: 'Lead', add: 'Add a lead', max: 8, blank: () => ({ title: '', goal: '', items: [], reveals: [], hints: [], skill: '', costly: '' }),
                fields: [['t', 'puzzles', ['#', 'title'], 'Title', 400], ['a', 'puzzles', ['#', 'goal'], 'Goal', 400], ['l', 'puzzles', ['#', 'items'], 'Clues (one per line)', 8, { each: 400, rows: 3 }], ['l', 'puzzles', ['#', 'reveals'], 'What it reveals (one per line)', 8, { each: 400, rows: 3 }]],
            })],
        },
    ],
    opening: ({ state }) => [{
        id: 'opening', label: 'Opening direction', parts: ['opening'], sum: v => v.opening?.direction, sample: true,
        body: () => [
            field(state, ['a', 'opening', ['direction'], 'How the campaign opens', 2000, { rows: 5, hint: 'Where it starts, who is there, the first hook, the mood.' }]),
            field(state, ['a', 'opening', ['pinned', 'text'], 'Keep this opening (optional)', 8000, { rows: 6, hint: 'Left empty, every campaign gets a newly written first scene. Written here, every campaign starts on it word for word, as long as it names the main characters.' }]),
        ],
    }],
    party: ctx => [
        {
            id: 'keepsakes', label: 'Keepsakes', parts: ['keepsakes'], sum: v => titles('name')(v.keepsakes),
            body: () => [note('Named things to start with, up to four each. Story only: a keepsake gives no dice bonus. Invited characters carry only what their card says.'), listEditor(ctx.state, {
                part: 'keepsakes', label: 'Keepsake', add: 'Add a keepsake', max: 8, blank: () => ({ owner: 'player', name: '', about: '' }),
                fields: [['s', 'keepsakes', ['#', 'owner'], 'Carried by', 0, { options: owners(ctx) }], ['t', 'keepsakes', ['#', 'name'], 'Name', 60], ['a', 'keepsakes', ['#', 'about'], 'About it', 200]],
            })],
        },
        tableCard(ctx),
        sheetCard(ctx),
        // Simple Mode: levelling on, level 1, Standard (1.11), and the build's Chatroom as it is (10.9).
        ...(ctx.simple?.() ? [] : [levelCard(ctx), roomCard(ctx)]),
    ],
};

// ---------------------------------------------------------------- the tab

export function chipOf(state, card, values) {
    if (card.chip) return card.chip(values);
    if (!card.parts.length) return null;
    const chips = card.parts.map(part => state.chip(part));
    if (chips.includes('locked')) return 'locked';
    // A sealed build sends no words, so its part's own status stands.
    if (card.slice && !state.build.sealed && isEmptyValue('', card.slice(values))) return 'empty';
    return ['stale', 'edited', 'drafted'].find(chip => chips.includes(chip)) ?? 'empty';
}

// Changed by a job's draft, a used suggestion or a lock; the player's own typing leaves it as it is.
const writtenKey = (state, parts) => JSON.stringify(parts.map(part => state.build.parts?.[part]).map(record => [record?.locked, record?.by?.kind === 'player' || record?.at]));

/** `change` lets a kamige put its own cards on a tab. */
export function renderTab(id, ctx, change = specs => specs) {
    const { state } = ctx;
    const sealed = state.build.sealed === true;
    const specs = change((TABS[id] ?? (() => []))(ctx));
    // A scene's card has no part of its own: the lock of the parts it uses counts.
    const partsOf = spec => spec.uses ?? spec.parts;
    const detail = h('div', { class: 'bk-bld-detail' });
    const split = h('div', { class: 'bk-bld-split', dataset: { bkBldTab: id } }, [h('div', { class: 'bk-bld-cards' }), detail]);
    let openId = '', editor = null, editorKey = '', turn = 0;
    // The card the player asked a change for: its suggestion takes focus when it arrives.
    let asked = null;
    const link = settingsLink(ctx);
    const run = (action, extra) => void ctx.jobs?.run(action, extra);
    const tool = (label, iconName, className, onclick, extra) => button(label, { iconName, className, onclick, ...extra });
    const cards = specs.map(spec => {
        const item = { spec, chip: h('span', { class: 'bk-badge bk-bld-chip' }), summary: h('p', { class: 'bk-bld-summary', 'data-i18n-ignore': 'true' }), byText: h('span', { 'data-i18n-ignore': 'true' }) };
        item.by = h('p', { class: 'bk-quiet bk-bld-by', hidden: true }, [item.byText, changeButton(ctx, link)]);
        item.open = sealed || !spec.body ? null : button('Open', { className: 'bk-bld-open', 'aria-expanded': 'false', 'aria-controls': `bk-bld-edit-${spec.id}`, dataset: { bkBldOpen: spec.id }, onclick: () => void toggle(spec.id) });
        if (!sealed && spec.parts.length) {
            const write = () => run('write', { parts: spec.parts });
            item.write = tool('Write this part', 'fa-feather', 'bk-bld-write', write);
            item.update = tool('Update this part', 'fa-rotate', 'bk-bld-update', () => {
                asked = spec.id;
                run('revise', { parts: [spec.parts[0]], chip: 'update' });
            });
            item.change = tool('Ask for a change', 'fa-pen', 'bk-bld-change-open', () => toggleForm(item), { 'aria-expanded': 'false' });
            // The padlock is a toggle: it locks or unlocks every part on the card.
            item.lock = tool('', 'fa-lock-open', 'bk-bld-lock', () => void ctx.jobs?.act('PUT', '', revision => ({ revision, parts: Object.fromEntries(spec.parts.map(part => [part, { locked: item.lock.getAttribute('aria-pressed') !== 'true' }])) })), { 'aria-pressed': 'false', 'aria-label': `Lock ${spec.label}`, title: 'Lock' });
            item.state = h('p', { hidden: true });
            item.retry = tool('Try again', 'fa-rotate-right', 'bk-bld-retry', write, { hidden: true });
            // How the first scene of a campaign from this build reads, as a suggestion on the card.
            if (spec.sample) item.sample = tool(ctx.shell?.SAY.sample || 'Write a sample opening', 'fa-book-open', 'bk-bld-sample', () => {
                asked = spec.id;
                run('sample-opening');
            });
            item.suggest = h('div', { class: 'bk-bld-suggests' });
            item.form = h('div');
        }
        item.node = h('article', { class: 'bk-bld-card', dataset: { bkBldCard: spec.id } }, [
            h('div', { class: 'bk-bld-card-head' }, [h('h3', { class: 'bk-bld-card-title', text: spec.label }), h('span', { class: 'bk-bld-marks' }, [item.chip, item.lock])]),
            item.summary,
            item.by,
            item.state ? h('div', { class: 'bk-bld-card-status' }, [item.state, item.retry]) : null,
            item.suggest,
            h('div', { class: 'bk-bld-card-tools' }, [item.open, item.write, item.update, item.change, item.sample]),
            item.form,
        ]);
        return item;
    });
    split.firstChild.append(...cards.map(item => item.node));
    const wide = () => typeof getComputedStyle === 'function' && split.isConnected && getComputedStyle(detail).display !== 'none';

    function toggleForm(item, instruction = null, part = item.spec.parts[0]) {
        const closing = Boolean(item.form.firstChild) && instruction === null;
        item.form.replaceChildren();
        item.change.setAttribute('aria-expanded', String(!closing));
        if (closing) return;
        item.form.append(changeForm(ctx, part, { instruction: instruction ?? '', onAsk: () => {
            asked = item.spec.id;
            toggleForm(item);
            item.change.focus();
        } }));
        item.form.querySelector('textarea')?.focus();
    }

    function drawTools(item, chip) {
        const { jobs } = ctx;
        const locked = chip === 'locked';
        const running = item.spec.parts.some(part => jobs?.partState(part) === 'running');
        const failure = item.spec.parts.map(part => jobs?.failure(part)).find(Boolean);
        const waiting = (state.build.proposals ?? []).filter(proposal => item.spec.parts.includes(proposal.part));
        const key = JSON.stringify([waiting.map(proposal => [proposal.id, proposal.stale]), locked]);
        // A kamige's parts can be laid out and still hold no word.
        const open = ctx.shell ? item.spec.parts.some(part => ctx.shell.toWrite(state).includes(part)) : chip === 'empty';
        [item.write.hidden, item.change.hidden, item.update.hidden] = [locked || !open, locked || open || chip === 'empty', locked || chip !== 'stale'];
        for (const node of [item.write, item.update, item.change, item.retry, item.sample]) if (node) node.disabled = Boolean(jobs?.busy);
        if (item.sample) item.sample.hidden = locked;
        item.lock.setAttribute('aria-pressed', String(locked));
        item.lock.firstChild.className = `fa-solid ${locked ? 'fa-lock' : 'fa-lock-open'}`;
        item.state.hidden = !running && !failure;
        item.state.textContent = running ? 'Being written now...' : failure ? jobs.failText(failure) : '';
        item.state.className = `bk-bld-note bk-bld-card-state ${running || !failure ? 'bk-quiet' : 'bk-error'}`;
        item.retry.hidden = running || !failure || failure.action !== 'write';
        if (locked && item.form.firstChild) toggleForm(item);
        if (key === item.suggestKey) return;
        item.suggestKey = key;
        item.suggest.replaceChildren(...waiting.map(proposal => suggestionBox(ctx, proposal, { locked, after: () => (item.open ?? item.change).focus() })));
    }

    function draw() {
        const values = Object.fromEntries(Object.keys(state.build.parts ?? {}).map(part => [part, state.value(part)]));
        for (const item of cards) {
            const chip = chipOf(state, item.spec, values);
            item.chip.hidden = !chip;
            item.chip.textContent = chip ? CHIP_TEXT[chip] : '';
            if (chip) item.chip.dataset.bkChip = chip;
            const text = String(item.spec.sum(values) ?? '').replace(/\s+/g, ' ').trim();
            // A part a model wrote names it ('Written by Kimi K3, 21 Dec'); a typed part does not.
            const part = item.spec.parts.find(id => state.build.parts?.[id]?.by?.kind === 'model');
            const record = part ? state.build.parts[part] : null;
            item.by.hidden = !record || sealed;
            if (record) item.byText.textContent = `Written by ${[record.by.label || 'a model', record.at && new Date(record.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })].filter(Boolean).join(', ')}`;
            item.summary.textContent = sealed ? ctx.shell?.SEALED || 'Sealed until the campaign ends.' : (text.length > 120 ? `${text.slice(0, 117)}...` : text) || item.spec.none || EMPTY_SUMMARY;
            if (item.lock) drawTools(item, chip);
        }
        // A job's draft or a used suggestion reaches an open editor once the player is not typing in it.
        const open = cards.find(card => card.spec.id === openId);
        if (open && editor && editorKey !== writtenKey(state, partsOf(open.spec)) && !editor.contains(globalThis.document?.activeElement)) void toggle(openId, false, true);
    }

    function label(item, on) {
        item.node.dataset.bkOpen = String(on);
        if (!item.open) return;
        const verb = on && !wide() ? 'Close' : 'Open';
        item.open.setAttribute('aria-expanded', String(on));
        item.open.setAttribute('aria-label', `${verb} ${item.spec.label}`);
        item.open.lastChild.textContent = verb;
    }

    function place() {
        const item = cards.find(card => card.spec.id === openId);
        if (!editor || !item) return;
        if (wide()) {
            if (editor.parentNode !== detail) detail.replaceChildren(editor);
        } else if (editor.parentNode !== item.node) {
            item.node.append(editor);
        }
        label(item, true);
    }

    async function toggle(cardId, focus = true, again = false) {
        const closing = !again && editor && openId === cardId && !wide();
        for (const item of cards) label(item, false);
        editor?.remove();
        editor = null;
        openId = '';
        if (closing) return;
        const item = cards.find(card => card.spec.id === cardId);
        if (!item) return;
        const mine = ++turn;
        // Chosen from here on, so that a wide page does not open its first card meanwhile.
        openId = cardId;
        await item.spec.prepare?.();
        // Pressed again while the save was under way: the later press draws the editor.
        if (mine !== turn) return;
        editorKey = writtenKey(state, partsOf(item.spec));
        const locked = partsOf(item.spec).some(part => state.build.parts?.[part]?.locked);
        editor = h('div', { class: 'bk-bld-editor', id: `bk-bld-edit-${cardId}`, role: 'group', 'aria-label': item.spec.label }, [locked ? note('Unlock this part to change it.') : null, ...item.spec.body()].filter(Boolean));
        if (locked) for (const control of editor.querySelectorAll('input, textarea, select, button')) control.disabled = true;
        place();
        draw();
        if (focus) editor.querySelector('input:not([disabled]), textarea:not([disabled]), select:not([disabled])')?.focus({ preventScroll: wide() });
    }

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
        if (!sealed && wide() && !openId && cards.length) void toggle(cards[0].spec.id, false);
        else place();
    }) : null;
    observer?.observe(split);
    const unsubscribe = state.subscribe(draw);
    const unwatch = ctx.jobs?.watch(() => {
        draw();
        const box = asked && !ctx.jobs.busy && split.querySelector(`[data-bk-proposal='${ctx.jobs.arrived}']`);
        if (!box) return;
        box.focus({ preventScroll: true });
        box.scrollIntoView?.();
        asked = ctx.jobs.arrived = null;
    });
    draw();
    for (const item of cards) void item.spec.prepare?.().then(draw);
    // 'Ask for this change' from the check opens the change box on the part's card.
    const pending = ctx.pendingChange;
    const target = cards.find(item => item.change && item.spec.parts.includes(pending?.part));
    if (target) {
        ctx.pendingChange = null;
        setTimeout(() => toggleForm(target, pending.instruction, pending.part), 0);
    }
    return {
        element: h('div', { class: 'bk-bld-tab-body' }, [sealed ? note(SEALED_NOTE) : null, split]),
        open: toggle,
        dispose() {
            observer?.disconnect();
            unsubscribe();
            unwatch?.();
        },
    };
}
