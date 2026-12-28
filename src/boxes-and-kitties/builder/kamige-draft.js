// The chapters of a kamige laid out for a model that writes its words. On top of the plain
// frame the game decides which scenes hold a hearing or a question, which fact breaks which
// statement and where that fact is learned first. A reply can only fill in words.

import { formatLocaleSlots } from '../../../public/scripts/localization-format.js';
import { uiText } from '../../../public/scripts/ui-text.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { StoreError } from '../store/paths.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
import { kamigeFrame } from './kamige-frame.js';
import { namesOf } from './kamige-names.js';
import { kamigeSettings } from './kamige-parts.js';

export const PATTERNS = Object.freeze(['lie', 'slip', 'timeline', 'missing', 'impossible']);
const STATEMENTS = 4;
const HINTS = 3;

const blanks = count => Array.from({ length: count }, () => '');

/** How many hearings the story holds, and one question beside them. A romance has neither. */
export function puzzleCounts(build) {
    if (kamigeSettings(build).focus === 'romance') return { hearings: 0, questions: 0 };
    return { hearings: KAMIGE_TABLES.testimonies.count[build.parts.premise.value.length] ?? 0, questions: 1 };
}

/** Facts are learned and shown by id, so every fact written as a plain line gets one; written ids stay. */
export function withFactIds(facts) {
    const taken = new Set(facts.map(fact => fact?.id).filter(Boolean));
    let n = 0;
    return facts.map(fact => {
        if (typeof fact !== 'string' || !fact.trim()) return fact;
        do n += 1; while (taken.has(`fact-${n}`));
        return { id: `fact-${n}`, text: fact };
    });
}

/** What the costly way takes: a point of the speaker's bond, or one more on a meter of the whole story. */
function priceOf({ meters, bonds, bonded }, npc) {
    const role = name => meters.find(meter => meter.role === name);
    const bond = bonds && bonded.includes(npc) ? role('safety') ?? role('closeness') : null;
    if (bond) return [{ type: 'meter.add', meter: bond.id, npc, amount: -1 }];
    const story = meters.find(meter => !['closeness', 'safety'].includes(meter.role));
    return story ? [{ type: 'meter.add', meter: story.id, amount: 1 }] : [];
}

function blankHearing({ id, scene, npc, pattern, fact, effects }) {
    return {
        id, act: scene.act, scene: scene.id, npc, title: '', pattern, rewards: [],
        statements: blanks(STATEMENTS).map((text, n) => ({ id: `statement-${n + 1}`, text, press: { gist: '' } })),
        contradictions: [{ statement: 'statement-1', evidence: { fact }, next: 'solved', reveal: '', hints: blanks(HINTS), effects: [] }],
        routes: {
            skill: { text: '', skills: ['persuade'], band: 'easy', risk: 'low', stakes: ['nerve'] },
            costly: { text: '', says: '', effects },
        },
    };
}

/** Every meter must move somewhere: one of the whole story that nothing touches rises when nobody is chosen. */
function moveMeters(scenes, testimonies, meters) {
    const moved = new Set(testimonies.flatMap(hearing => hearing.routes.costly.effects).map(effect => effect.meter));
    const idle = meters.filter(meter => !['closeness', 'safety'].includes(meter.role) && !moved.has(meter.id));
    const last = scenes.find(scene => scene.kind === 'story' && scene.decisions.length)?.decisions[0].options.at(-1);
    if (last) last.effects = [...last.effects, ...idle.map(meter => ({ type: 'meter.add', meter: meter.id, amount: 1 }))];
}

/**
 * Everything the game fixes before a word is written: {parts, brief}. It is worked out from
 * the build alone, so a run that starts again after a restart lays out the same story.
 */
export function draftFrame(build, { gm = null, invited = [] } = {}) {
    const { parts, brief } = kamigeFrame(build, { gm, invited });
    const settings = { ...kamigeSettings(build), ...brief };
    const counts = puzzleCounts(build);
    const scenes = structuredClone(parts.scenes.scenes);
    const facts = withFactIds(build.parts.facts.value);
    const known = facts.filter(fact => fact?.id && String(fact.text ?? '').trim()).map(fact => fact.id);
    const needed = counts.hearings + counts.questions;
    if (needed > 0 && known.length < needed) {
        throw new StoreError(409, 'needs_facts', formatLocaleSlots(uiText('A mystery needs at least ${0} facts before the chapters can be laid out.'), needed));
    }
    const cast = build.parts.cast.value;
    const friendly = namesOf(build, { gm, invited }).people.map(person => person.id).filter((_, at) => at >= cast.length || cast[at]?.disposition !== 'hostile');
    if (settings.bonds && settings.bonded.includes(GM_AVATAR_ID) && !friendly.includes(GM_AVATAR_ID)) friendly.push(GM_AVATAR_ID);
    const talks = {};
    const testimonies = [];
    const deductions = [];

    /** Somebody in the scene who will talk, brought in when nobody there would. */
    const speakerIn = scene => {
        const here = scene.present.find(id => friendly.includes(id));
        if (here || !friendly.length) return here;
        scene.present = [friendly[0], ...scene.present].slice(0, KAMIGE_TABLES.scene.present);
        return friendly[0];
    };
    const line = (scene, npc, effects) => {
        const id = `${scene.id}-ask-${(talks[scene.id]?.length ?? 0) + 1}`;
        (talks[scene.id] ??= []).push({ id, npc, kind: 'ask', label: '', gist: '', effects });
        return id;
    };
    const stories = scenes.filter(scene => scene.kind === 'story');
    const first = stories.filter(scene => scene.act === 1);
    // Chapter 2 holds the hearings; what no longer fits there goes to the end of chapter 1.
    const later = [...stories.filter(scene => scene.act === 2), ...first.slice(1).reverse()].slice(0, counts.hearings + counts.questions);
    const learning = first.filter(scene => !later.includes(scene));
    known.slice(0, counts.hearings + counts.questions).forEach((fact, n) => {
        const scene = later[n];
        const source = learning[n % learning.length];
        const npc = scene && speakerIn(scene);
        const teller = source && speakerIn(source);
        if (!npc || !teller) return;
        source.required = [...(source.required ?? []), line(source, teller, [{ type: 'fact.reveal', id: fact }])];
        if (n < counts.hearings) {
            const id = `hearing-${n + 1}`;
            Object.assign(scene, { kind: 'testimony', testimony: id });
            testimonies.push(blankHearing({ id, scene, npc, pattern: PATTERNS[n % PATTERNS.length], fact, effects: priceOf(settings, npc) }));
        } else {
            const id = `question-${n - counts.hearings + 1}`;
            scene.deduction = id;
            deductions.push({ id, act: scene.act, scene: scene.id, question: '', answer: { fact }, hints: blanks(HINTS), reveal: '', missed: '', effects: [], rewards: [] });
        }
    });
    // One thing to ask everybody else who is there; it is worth words, never points.
    for (const scene of scenes.filter(entry => ['story', 'testimony'].includes(entry.kind))) {
        for (const npc of scene.present) {
            if (friendly.includes(npc) && !talks[scene.id]?.some(entry => entry.npc === npc)) line(scene, npc, []);
        }
    }
    moveMeters(scenes, testimonies, settings.meters);
    return { parts: { ...parts, facts, scenes: { ...parts.scenes, scenes }, talks, testimonies: { testimonies, deductions } }, brief };
}
