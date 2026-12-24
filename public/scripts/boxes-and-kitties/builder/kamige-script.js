// The script of a story written ahead, one line to a row: who speaks, how they look, the words.
// Loaded when a scene's script is opened.

import { h, sectionTitle } from '../ui.js';
import { textField } from './fields.js';
import { choice, edit, nameOf, read, scenesOf } from './kamige-form.js';
import { note, pairs, rows } from './parts.js';

const FACES = pairs(['neutral', 'Neutral'], ['pleased', 'Pleased'], ['laughing', 'Laughing'], ['proud', 'Proud'], ['smug', 'Smug'], ['thinking', 'Thinking'], ['flustered', 'Flustered'],
    ['worried', 'Worried'], ['shocked', 'Shocked'], ['grim', 'Grim'], ['wince', 'Wincing'], ['mourning', 'Mourning']);
const blankLine = () => ({ tag: 'narrate', text: '' });

/** Rows of script lines kept in the list that `find` gives. */
function lineRows(ctx, { name, speakers, max, find }) {
    const { state } = ctx;
    const change = work => edit(state, 'script', script => work(find(script)));
    return rows({
        label: 'Line', add: 'Add a line', max, change, blank: blankLine,
        list: () => find(read(state, 'script')),
        body: (line, at, draw) => [
            h('div', { class: 'bk-scn-row' }, [
                choice(`${name}.${at}.speaker`, 'Who speaks', line.speaker, speakers.map(id => ({ id, label: nameOf(state, id) })), id => {
                    change(all => {
                        const { expression, ...rest } = all[at];
                        delete rest.speaker;
                        all[at] = id ? { ...rest, tag: 'say', speaker: id, expression: expression ?? 'neutral' } : { ...rest, tag: 'narrate' };
                    });
                    draw(at);
                }, { none: 'The narrator' }),
                line.speaker ? choice(`${name}.${at}.face`, 'Expression', line.expression, FACES, id => change(all => { all[at].expression = id; }), { none: '' }) : null,
            ]),
            textField({ name: `${name}.${at}.text`, label: 'Words', value: line.text, max: 600, area: true, onInput: text => change(all => { all[at].text = text; }) }).element,
            line.when ? note('This line is said only when its condition holds. The condition stays as it is.') : null,
        ].filter(Boolean),
    });
}

/** Everything a scene says: how it opens, what follows each answer and each line, how it closes. */
export function sceneScript(ctx, id) {
    const { state } = ctx;
    const scene = scenesOf(state).find(entry => entry.id === id);
    const speakers = scene?.present ?? [];
    const at = script => {
        script.scenes[id] ??= {};
        const own = script.scenes[id];
        own.lines ??= [];
        own.after ??= {};
        return own;
    };
    const follow = key => script => (at(script).after[key] ??= []);
    const after = [
        ...(scene?.decisions ?? []).flatMap(decision => decision.options.map(option => ({ key: `${decision.id}:${option.id}`, said: option.label }))),
        ...(read(state, 'talks')[id] ?? []).map(line => ({ key: `line:${line.id}`, said: line.label })),
    ];
    return [
        sectionTitle('When the scene opens'),
        lineRows(ctx, { name: `script.${id}.opening`, speakers, max: 40, find: script => at(script).lines }),
        ...after.flatMap(({ key, said }) => [
            h('p', { class: 'bk-bld-item-title' }, [h('span', { text: 'After: ' }), h('span', { 'data-i18n-ignore': 'true', text: said || '...' })]),
            lineRows(ctx, { name: `script.${id}.${key}`, speakers, max: 8, find: follow(key) }),
        ]),
        sectionTitle('Before the scene closes (optional)'),
        lineRows(ctx, { name: `script.${id}.closing`, speakers, max: 8, find: script => (at(script).closing ??= []) }),
    ];
}

/** What a heart event says. */
export const heartScript = (ctx, event, npc) => lineRows(ctx, { name: `script.heart.${event}`, speakers: [npc], max: 8, find: script => (script.hearts[event] ??= []) });

const STOPS = pairs(['health', 'When Health runs out'], ['resolve', 'When Resolve runs out'], ['doom', 'When Doom is full'], ['forfeit', 'When the player gives up']);

/** The four ways a story stops early, each with a title and its own words. */
export function earlyEndings(ctx) {
    const { state } = ctx;
    const change = (how, work) => edit(state, 'script', script => work(script.earlyEndings[how] ??= { title: '', lines: [] }));
    return STOPS.flatMap(({ id, label }) => {
        const saved = read(state, 'script').earlyEndings[id];
        return [
            sectionTitle(label),
            textField({ name: `early.${id}.title`, label: 'Title', value: saved?.title ?? '', max: 60, onInput: text => change(id, entry => { entry.title = text; }) }).element,
            textField({
                name: `early.${id}.lines`, label: 'What is told (one paragraph per line)', value: (saved?.lines ?? []).join('\n'), max: 1000, area: true, rows: 4,
                onInput: text => change(id, entry => { entry.lines = text.split('\n').map(line => line.trim().slice(0, 200)).filter(Boolean).slice(0, 8); }),
            }).element,
        ];
    });
}
