// Says a condition of a kamige in words, so that somebody who edits a scene or a line can read
// when it plays. The Maker shows the words; the condition itself stays as it is.

import { labelsOf, routeKey } from './kamige-names.js';

const HOW_MUCH = { '>=': 'at least', '<=': 'at most', '>': 'more than', '<': 'less than', '==': 'exactly', '=': 'exactly', '!=': 'not' };

const list = (parts, word) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} ${word} ${parts.at(-1)}`);
const quoted = text => `'${String(text).trim().replace(/\.$/, '')}'`;
const plain = id => String(id).replace(/-/g, ' ');

/** What the ids of a build are called by whoever wrote it. */
function wordsOf(build, { gm = null, invited = [] } = {}) {
    const value = part => build.parts[part]?.value;
    const { scenes = [] } = value('scenes') ?? {};
    const { testimonies = [], deductions = [] } = value('testimonies') ?? {};
    const titles = (entries, key) => new Map((entries ?? []).filter(entry => entry?.[key]).map(entry => [entry.id, entry[key]]));
    const from = found => id => quoted(found.get(id) ?? plain(id));
    const labels = labelsOf(build, gm, invited);
    return {
        name: id => labels[id] ?? plain(id),
        route: id => quoted(labels[routeKey(id)] ?? labels[id] ?? plain(id)),
        scene: from(titles(scenes, 'title')),
        hearing: from(titles(testimonies, 'title')),
        question: from(titles(deductions, 'question')),
        ending: from(titles(value('endings'), 'title')),
        fact: from(titles(value('facts'), 'text')),
        answer: from(new Map(scenes.flatMap(scene => scene.decisions ?? [])
            .flatMap(decision => decision.options.map(option => [`${decision.id}:${option.id}`, option.label || option.id])))),
    };
}

function say(condition, words) {
    if (!condition || typeof condition !== 'object') return 'something this page does not know';
    const { op, value, npc } = condition;
    const amount = `${HOW_MUCH[op] ?? op} ${value}`;
    if (Array.isArray(condition.all)) return list(condition.all.map(part => say(part, words)), 'and');
    if (Array.isArray(condition.any)) return `either ${list(condition.any.map(part => say(part, words)), 'or')}`;
    if (condition.not) {
        if (typeof condition.not.fact === 'string') return `${words.fact(condition.not.fact)} is not known yet`;
        return `it is not so that ${say(condition.not, words)}`;
    }
    if (typeof condition.chose === 'string') return `the player answered ${words.answer(condition.chose)}`;
    if (typeof condition.meter === 'string') return `${words.name(condition.meter)}${npc ? ` with ${words.name(npc)}` : ''} is ${amount}`;
    if (condition.stage === true) return `the stage with ${words.name(npc)} is ${HOW_MUCH[op] ?? op} ${quoted(plain(value))}`;
    if (typeof condition.route === 'string') return `the route is ${words.route(condition.route)}`;
    if (typeof condition.scene === 'string') return `the scene ${words.scene(condition.scene)} ${condition.done === false ? 'has not happened yet' : 'has happened'}`;
    if (condition.seen) {
        const { ending, route, scene } = condition.seen;
        if (ending) return `the ending ${words.ending(ending)} was found in an earlier telling`;
        if (route) return `the route ${words.route(route)} was followed in an earlier telling`;
        return `the scene ${words.scene(scene)} was seen in an earlier telling`;
    }
    if (condition.telling === true) return `the number of this telling is ${amount}`;
    if (typeof condition.carried === 'string') return `${words.fact(condition.carried)} was learned in an earlier telling`;
    if (typeof condition.testimony === 'string') return `the hearing ${words.hearing(condition.testimony)} was ${condition.solved === false ? 'lost' : 'won'}`;
    if (typeof condition.deduction === 'string') return `the question ${words.question(condition.deduction)} was answered ${condition.solved === false ? 'wrong' : 'right'}`;
    if (typeof condition.item === 'string') return `the player carries ${quoted(plain(condition.item))}`;
    if (typeof condition.fact === 'string') return `${words.fact(condition.fact)} is known`;
    if (typeof condition.flag === 'string') return `the story has set ${quoted(plain(condition.flag))}`;
    return 'something this page does not know';
}

/**
 * Every condition on a scene or a script line, by its own JSON, in words.
 * @param {{gm?: object|null, invited?: object[]}} [cast] who leads and who was invited, so that they are named too
 */
export function conditionsOf(build, cast = {}) {
    const words = wordsOf(build, cast);
    const found = {};
    const walk = value => {
        if (!value || typeof value !== 'object') return;
        if (value.when) found[JSON.stringify(value.when)] ??= say(value.when, words);
        Object.values(value).forEach(walk);
    };
    walk(build.parts.scenes?.value);
    walk(build.parts.script?.value);
    return found;
}
