// The steps that write a kamige's words (milestone V11). The game has laid out every scene,
// answer, hearing and ending before a model is asked. Each step lists the blanks that are left,
// by key, and puts the replies into a copy of what was laid out. So a reply can hold words and
// picks from closed lists, and never an id, a point, a condition or an outcome.

import { houseBond } from '../content/kamige-house-bonds.js';
import { EXPRESSIONS } from '../prompts/narration-format.js';
import { enforceHouseVoiceOnText } from '../prompts/house-voice.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
import { ROUTE_WARNING, decisionsOf } from '../rules/routes.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { withFactIds } from '../builder/kamige-draft.js';
import { skeletonOf } from '../builder/kamige-frame.js';
import { namesOf } from '../builder/kamige-names.js';
import { kamigeSettings } from '../builder/kamige-parts.js';
import { emptyPartValue, isEmptyPartValue, sanitisePartValue } from '../builder/model.js';
import { dependenciesOf } from '../builder/plan.js';
import { PART_SPECS, partErrors, partStep, partTask } from './build-part.js';

export const SCRIPT_SCENES_PER_STEP = KAMIGE_TABLES.script.scenesAtOnce;
const RESULTS = Object.freeze({
    criticalSuccess: 'it goes better than hoped', success: 'it works', partial: 'it works, at a price',
    failure: 'it fails', criticalFailure: 'it fails and makes things worse',
});
const EARLY = Object.freeze({
    health: 'the player is hurt too badly to go on', resolve: 'the player loses the will to go on',
    doom: 'the threat has won before the story could end', forfeit: 'the player walks away from the story',
});
const PERSON_WORDS = Object.freeze({
    want: 'what they want', guard: 'what they keep to themselves', tell: 'the small habit that gives them away', unsaid: 'what they never say aloud',
});
const CLUE_STAGES = Object.freeze({ acquaintance: 'early on', friendly: 'once they trust the player', close: 'when they are close' });
const PATTERN_WORDS = Object.freeze({
    lie: 'a plain lie: they know better and say otherwise',
    slip: 'a slip: they mention something they should not know',
    timeline: 'a wrong time: what they say cannot have happened when they say it did',
    missing: 'a missing thing: they leave out something that had to be there',
    impossible: 'an impossible witness: they claim to have seen what could not be seen from there',
});
const CLASS_WORDS = Object.freeze({
    triumph: 'a triumph', victory: 'a victory', pyrrhic: 'a victory at a price', defeat: 'a defeat', death: 'a death',
});

const isBlank = text => typeof text !== 'string' || !text.trim();
const tidy = text => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '');

/** What every step has to know about the story, looked up once. */
function storyOf(build) {
    const settings = kamigeSettings(build);
    const names = namesOf(build);
    const person = new Map(names.people.map(entry => [entry.id, entry.name]));
    const place = new Map(names.places.map(entry => [entry.id, entry.name]));
    const fact = new Map(build.parts.facts.value.filter(entry => entry?.id).map(entry => [entry.id, entry.text]));
    const routes = build.parts.routes.value.routes ?? [];
    const nameOf = id => person.get(id) ?? id;
    const routeName = id => {
        const route = routes.find(entry => entry.id === id);
        return !route ? '' : route.npc === 'solo' ? 'the player\'s own way' : nameOf(route.npc);
    };
    let stock = { chart: { scenes: [] }, endings: [], routes: null };
    try {
        stock = skeletonOf(build, settings);
    } catch {
        // Scenes somebody wrote by hand can stand on people or places the frame would not take.
    }
    return { settings, nameOf, placeOf: id => place.get(id) ?? '', factOf: id => fact.get(id) ?? '', routes, routeName, stock, ahead: settings.script === 'ahead' };
}

/** A list of blanks over one copy of a value: only what is still blank is asked for. */
function blanksIn(value) {
    const slots = [];
    return {
        value,
        slots,
        ask(holder, field, key, about, max, min = 1) {
            if (isBlank(holder[field])) slots.push({ key, about, max, min, put: text => { holder[field] = text; } });
        },
        each(holder, field, key, about, max) {
            holder[field].forEach((text, at) => {
                if (isBlank(text)) slots.push({ key: `${key}-${at + 1}`, about: about(at), max, min: 1, put: next => { holder[field][at] = next; } });
            });
        },
        pick(key, about, from, [least, most], put) {
            slots.push({ key, about, from, least, most, put });
        },
        lines(key, about, speakers, [least, most], put) {
            slots.push({ key, about, speakers, least, most, put });
        },
    };
}

function askResults(blanks, holder, key, what) {
    const results = holder.results ?? {};
    if (Object.keys(RESULTS).every(how => !isBlank(results[how]))) return;
    holder.results = Object.fromEntries(Object.keys(RESULTS).map(how => [how, results[how] ?? '']));
    for (const [how, about] of Object.entries(RESULTS)) blanks.ask(holder.results, how, `${key}.${how}`, `what happens when ${what}: ${about}`, 280);
}

const partValue = (ctx, part) => structuredClone(ctx.build.parts[part].value);
const scenesIn = build => build.parts.scenes.value.scenes;
const present = (story, scene) => (scene.present?.length ? `with ${scene.present.map(story.nameOf).join(', ')}` : 'nobody else is there yet');
const sceneLine = (story, scene) => [
    `chapter ${scene.act}`, story.placeOf(scene.place) && `at ${story.placeOf(scene.place)}`, present(story, scene),
    scene.route && scene.route !== 'common' && `only on the route of ${story.routeName(scene.route)}`,
].filter(Boolean).join(', ');

const KINDS = {
    story: 'something happens that moves the story on',
    testimony: 'somebody gives a testimony that does not hold, and the player questions them',
    'free-time': 'a quiet hour, and the player chooses who to spend it with',
    'route-lock': 'the player\'s way through the rest of the story is settled',
    finale: 'the last scene, where everything is decided',
};

/** Each part: what the step does, how long its reply may be, and the blanks of its copy. */
const WORDS = {
    places: {
        job: 'Write the six places of the story and what the player can do in each.',
        maxTokens: 4000,
        lay(ctx) {
            const names = ctx.build.parts.core.value.places ?? [];
            const blanks = blanksIn(ctx.skeleton.places.map(place => ({ about: '', actions: place.actions.map(action => ({ skill: action.skill, text: '' })) })));
            blanks.value.forEach((place, at) => {
                const name = names[at]?.name ?? names[at] ?? `place ${at + 1}`;
                blanks.ask(place, 'about', `place-${at + 1}.about`, `what ${name} is like, for the Game Master`, 600);
                place.actions.forEach((action, n) => blanks.ask(action, 'text', `place-${at + 1}.action-${n + 1}`, `one thing to do at ${name} that tests ${action.skill}`, 140, 12));
            });
            return blanks;
        },
    },
    finale: {
        job: 'Write the five things the player can do when everything is decided.',
        maxTokens: 6000,
        lay(ctx, story) {
            const blanks = blanksIn(ctx.skeleton.finale.map(skills => ({ skill: [skills].flat()[0], text: '' })));
            blanks.value.forEach((action, at) => {
                blanks.ask(action, 'text', `action-${at + 1}`, `a last action that tests ${action.skill}`, 140, 12);
                if (story.ahead) askResults(blanks, action, `action-${at + 1}`, 'that last action is tried');
            });
            return blanks;
        },
    },
    facts: {
        job: 'Write nine things that are true in this story and that the player can find out. Each stands alone, can be checked, and could prove a statement wrong.',
        maxTokens: 4000,
        lay(ctx) {
            const blanks = blanksIn(Array.from({ length: ctx.skeleton.facts }, () => ''));
            blanks.each({ list: blanks.value }, 'list', 'fact', () => 'one plain fact', 200);
            return blanks;
        },
        done: withFactIds,
    },
    scenes: {
        job: 'Write the scenes of a story in three chapters: titles, what each scene is about, the questions put to the player and their answers. Every answer keeps the meaning given for it, because the game has already decided what it does.',
        maxTokens: 8000,
        lay(ctx, story) {
            const blanks = blanksIn(partValue(ctx, 'scenes'));
            const stock = new Map(story.stock.chart.scenes.map(scene => [scene.id, scene]));
            for (const scene of blanks.value.scenes) {
                const known = stock.get(scene.id);
                const where = `${sceneLine(story, scene)}: ${KINDS[scene.kind] ?? KINDS.story}`;
                blanks.ask(scene, 'title', `${scene.id}.title`, `title of the scene (${where})`, KAMIGE_TABLES.scene.title);
                blanks.ask(scene, 'goal', `${scene.id}.goal`, 'what this scene is about and what it has to reach, for the Game Master', KAMIGE_TABLES.scene.goal);
                for (const decision of scene.decisions ?? []) {
                    const same = known?.decisions?.find(entry => entry.id === decision.id);
                    blanks.ask(decision, 'prompt', `${decision.id}.ask`, `a question to the player that means: ${same?.prompt || 'what do you do?'}`, 160);
                    for (const option of decision.options) {
                        const meaning = same?.options.find(entry => entry.id === option.id)?.label;
                        blanks.ask(option, 'label', `${decision.id}.${option.id}`, `an answer that means: ${meaning || 'one clear choice'}`, 140, 12);
                    }
                }
            }
            return blanks;
        },
    },
    endings: {
        job: 'Write the endings: a title and the last words the player reads.',
        maxTokens: 4000,
        prose: true,
        lay(ctx, story) {
            const blanks = blanksIn(partValue(ctx, 'endings'));
            for (const [at, ending] of blanks.value.entries()) {
                const leaves = ending.when?.all ?? [ending.when];
                const route = leaves.map(leaf => leaf?.route).find(Boolean);
                const what = `${CLASS_WORDS[ending.class] ?? 'an ending'}${route ? ` on the route of ${story.routeName(route)}` : ''}`;
                const key = ending.id || `ending-${at + 1}`;
                blanks.ask(ending, 'title', `${key}.title`, `title of ${what}`, 60);
                blanks.ask(ending, 'epilogue', `${key}.epilogue`, `the last words of ${what}`, 200);
            }
            return blanks;
        },
    },
    testimonies: {
        job: 'Write the hearings and questions of the mystery. In a hearing one statement is false, and exactly one known fact proves it: that fact and that statement can never both be true. The other statements are true. Nothing but the reveal names the false statement.',
        maxTokens: 6000,
        lay(ctx, story) {
            const blanks = blanksIn(partValue(ctx, 'testimonies'));
            for (const hearing of blanks.value.testimonies) {
                const { id } = hearing;
                const who = story.nameOf(hearing.npc);
                const broken = new Map((hearing.contradictions ?? []).map(entry => [entry.statement, entry]));
                blanks.ask(hearing, 'title', `${id}.title`, `title of the testimony of ${who}`, 60);
                hearing.statements.forEach((statement, at) => {
                    const lie = broken.get(statement.id);
                    const about = lie
                        ? `THE FALSE ONE, said by ${who}: ${PATTERN_WORDS[hearing.pattern] ?? PATTERN_WORDS.lie}. It cannot be true beside this fact: ${story.factOf(lie.evidence?.fact)}`
                        : `a true statement by ${who}, which no fact contradicts`;
                    blanks.ask(statement, 'text', `${id}.${statement.id}`, about, 200);
                    statement.press ??= { gist: '' };
                    blanks.ask(statement.press, 'gist', `${id}.${statement.id}.pressed`, `what ${who} adds when pressed on statement ${at + 1}, and only what they can know`, 280);
                });
                (hearing.contradictions ?? []).forEach((entry, at) => {
                    blanks.ask(entry, 'reveal', `${id}.reveal-${at + 1}`, 'what comes out once the fact is shown', 280);
                    blanks.each(entry, 'hints', `${id}.hint-${at + 1}`, n => `hint ${n + 1} of ${entry.hints.length}, each a little plainer, none names the answer`, 200);
                });
                const { skill, costly } = hearing.routes ?? {};
                if (skill) {
                    blanks.ask(skill, 'text', `${id}.skill`, `how the player gets the truth out of ${who} by ${[skill.skills ?? skill.skill].flat().join(' or ')}`, 140, 12);
                    if (story.ahead) askResults(blanks, skill, `${id}.skill`, 'the player tries that');
                }
                if (costly) {
                    blanks.ask(costly, 'text', `${id}.costly`, 'how the player gets the truth in a way that costs them something', 140, 12);
                    blanks.ask(costly, 'says', `${id}.costly.says`, `what ${who} says then`, 280);
                }
            }
            for (const asked of blanks.value.deductions) {
                const { id } = asked;
                const right = asked.answer?.fact ? story.factOf(asked.answer.fact) : asked.answer?.npc ? story.nameOf(asked.answer.npc) : String(asked.answer?.item ?? '').replace(/-/g, ' ');
                blanks.ask(asked, 'question', `${id}.question`, `a question whose only right answer is: ${right}`, 160);
                if (Array.isArray(asked.hints)) blanks.each(asked, 'hints', `${id}.hint`, n => `hint ${n + 1} of ${asked.hints.length}, each a little plainer, none names the answer`, 200);
                blanks.ask(asked, 'reveal', `${id}.reveal`, 'what the right answer opens up', 280);
                blanks.ask(asked, 'missed', `${id}.missed`, 'what happens when the player does not find it', 280);
            }
            return blanks;
        },
    },
    bonds: {
        job: 'Describe the people the player can grow close to. Every one of them is an adult. Keep to what the cast and any invited card say.',
        maxTokens: 4000,
        lay(ctx, story) {
            const blanks = blanksIn({ people: {} });
            for (const id of story.settings.bonded) {
                // The house Game Masters keep the sheet that was written for them by hand.
                const house = id === GM_AVATAR_ID && ctx.gm ? houseBond(ctx.gm.id, { meters: story.settings.meters }) : null;
                if (house) {
                    blanks.value.people[id] = house.person;
                    continue;
                }
                const sheet = blanks.value.people[id] = { pronouns: '', hook: '', routeType: '', words: {}, clues: {} };
                const who = story.nameOf(id);
                blanks.ask(sheet, 'pronouns', `${id}.pronouns`, `the pronouns of ${who}, such as she/her`, 40);
                blanks.ask(sheet, 'hook', `${id}.hook`, `why somebody would want to know ${who} better`, 160);
                blanks.ask(sheet, 'routeType', `${id}.route-type`, 'the kind of bond in a few words, such as Slow Burn or Found Family', 40);
                blanks.pick(`${id}.likes`, `what ${who} warms to`, KAMIGE_TABLES.tags, [3, 4], picked => { sheet.likes = picked; });
                blanks.pick(`${id}.dislikes`, `what ${who} cannot stand; nothing that is among the likes`, KAMIGE_TABLES.tags, [3, 4], picked => { sheet.dislikes = picked; });
                for (const [word, about] of Object.entries(PERSON_WORDS)) blanks.ask(sheet.words, word, `${id}.${word}`, about, 160);
                for (const [stage, about] of Object.entries(CLUE_STAGES)) blanks.ask(sheet.clues, stage, `${id}.clue-${stage}`, `a small sign of what ${who} feels, ${about}`, 160);
            }
            return blanks;
        },
        check: (value, errors) => {
            for (const [id, sheet] of Object.entries(value.people)) {
                for (const tag of sheet.likes ?? []) if (sheet.dislikes?.includes(tag)) errors.push(`${id}.dislikes:also-liked:${tag}`);
            }
        },
    },
    talks: {
        job: 'Write what the player can ask the people in these scenes, and what they answer.',
        maxTokens: 6000,
        lay(ctx, story, step) {
            const talks = ctx.build.parts.talks.value;
            const wanted = scenesIn(ctx.build).filter(scene => talks[scene.id]?.length && (step === undefined || scene.act === step));
            const blanks = blanksIn(structuredClone(Object.fromEntries(wanted.map(scene => [scene.id, talks[scene.id]]))));
            for (const scene of wanted) {
                for (const line of blanks.value[scene.id]) {
                    const who = story.nameOf(line.npc);
                    const told = (Array.isArray(line.effects) ? line.effects : []).filter(effect => effect.type === 'fact.reveal').map(effect => story.factOf(effect.id));
                    blanks.ask(line, 'label', `${line.id}.ask`, `what the player asks ${who} in '${scene.title}' (${scene.goal})`, 140);
                    blanks.ask(line, 'gist', `${line.id}.answer`, told.length ? `what ${who} answers; it has to make this known: ${told.join(' ')}` : `what ${who} answers, and only what they can know`, 300);
                }
            }
            return blanks;
        },
    },
    routes: {
        job: 'Name the routes of the story.',
        maxTokens: 3000,
        lay(ctx, story) {
            const blanks = blanksIn(partValue(ctx, 'routes'));
            for (const route of blanks.value.routes) blanks.ask(route, 'title', `${route.id}.title`, `title of the route of ${story.routeName(route.id)}`, 60);
            for (const option of blanks.value.lock?.ask?.options ?? []) {
                blanks.ask(option, 'label', `${option.route}.answer`, `the answer by which the player chooses ${story.routeName(option.route)}`, 140, 12);
            }
            return blanks;
        },
    },
    loops: {
        job: 'Choose what the player still knows after each ending when they begin the story again: things that make another telling different.',
        maxTokens: 2500,
        lay(ctx) {
            const blanks = blanksIn(partValue(ctx, 'loops'));
            const facts = ctx.build.parts.facts.value.filter(fact => fact?.id);
            for (const ending of ctx.build.parts.endings.value) {
                if (!ending.id || blanks.value.learned[ending.id]?.length) continue;
                blanks.pick(`${ending.id}.learned`, `what '${ending.title}' leaves the player knowing (${facts.map(fact => `${fact.id}: ${fact.text}`).join(' | ')})`,
                    facts.map(fact => fact.id), [1, 2], picked => { blanks.value.learned[ending.id] = picked; });
            }
            return blanks;
        },
    },
    script: {
        job: 'Write these scenes in full, line by line, as the player will read them. Narration is neutral and never speaks for the player. People say only what they can know at this point of the story. What an answer or a talk leads to is written once for each of them.',
        maxTokens: 12000,
        prose: true,
        lay(ctx, story, step) {
            const saved = ctx.build.parts.script.value;
            if (step === 'early') {
                const early = structuredClone(saved.earlyEndings ?? {});
                const blanks = blanksIn({ earlyEndings: early });
                for (const [how, about] of Object.entries(EARLY)) {
                    early[how] = { title: early[how]?.title ?? '', lines: early[how]?.lines?.length ? early[how].lines : ['', ''] };
                    blanks.ask(early[how], 'title', `early-${how}.title`, `title of the ending when ${about}`, 60);
                    blanks.each(early[how], 'lines', `early-${how}.line`, () => `what the player reads when ${about}`, 200);
                }
                return blanks;
            }
            const blanks = blanksIn({ scenes: {} });
            const talks = ctx.build.parts.talks.value;
            const kamige = { routes: ctx.build.parts.routes.value };
            for (const scene of scenesIn(ctx.build).filter(entry => step.includes(entry.id))) {
                if (saved.scenes[scene.id]?.lines?.length) continue;
                const written = blanks.value.scenes[scene.id] = { lines: [], after: {} };
                const speakers = scene.present ?? [];
                const after = (key, about) => blanks.lines(`${scene.id}.after.${key}`, about, speakers, [1, KAMIGE_TABLES.script.followUps], lines => { written.after[key] = lines; });
                blanks.lines(`${scene.id}.lines`, `'${scene.title}' (${sceneLine(story, scene)}): ${scene.goal} Aim for eight to sixteen lines; stop before any question is put to the player`,
                    speakers, [1, KAMIGE_TABLES.script.linesPerScene], lines => { written.lines = lines; });
                for (const decision of decisionsOf(kamige, scene)) {
                    for (const option of decision.options) after(`${decision.id}:${option.id}`, `what follows when the player answers '${option.label}' to '${decision.prompt}'`);
                }
                for (const line of talks[scene.id] ?? []) after(`line:${line.id}`, `what follows when the player asks ${story.nameOf(line.npc)} '${line.label}'; the answer is: ${line.gist}`);
            }
            return blanks;
        },
    },
};
export const KAMIGE_WORD_PARTS = Object.freeze(Object.keys(WORDS));

function readLines(raw, slot, errors, gm) {
    if (!Array.isArray(raw) || raw.length < slot.least) return void errors.push(`${slot.key}:missing`);
    if (raw.length > slot.most) return void errors.push(`${slot.key}:too-many-lines`);
    return raw.map((line, at) => {
        const where = `${slot.key}.${at + 1}`;
        const tag = line?.tag;
        let text = tidy(line?.text);
        if (!['narrate', 'say'].includes(tag)) errors.push(`${where}:tag`);
        if (!text) errors.push(`${where}:missing`);
        if (text.length > KAMIGE_TABLES.script.line) errors.push(`${where}:too-long`);
        if (tag !== 'say') return { tag: 'narrate', text };
        if (!slot.speakers.includes(line.speaker)) errors.push(`${where}:speaker-not-there`);
        if (line.speaker === GM_AVATAR_ID && gm) text = enforceHouseVoiceOnText(text, gm, { ensureKaomoji: true });
        return { tag, speaker: line.speaker, ...(EXPRESSIONS.includes(line.expression) ? { expression: line.expression } : {}), text };
    });
}

function readSlot(raw, slot, errors, gm) {
    if (slot.speakers) return readLines(raw, slot, errors, gm);
    if (slot.from) {
        const picked = [...new Set((Array.isArray(raw) ? raw : []).map(tidy))];
        const strange = picked.filter(id => !slot.from.includes(id));
        for (const id of strange) errors.push(`${slot.key}:not-in-the-list:${id.slice(0, 40)}`);
        if (picked.length < slot.least || picked.length > slot.most) errors.push(`${slot.key}:choose-${slot.least}-to-${slot.most}`);
        return picked;
    }
    const text = tidy(raw);
    if (!text) errors.push(`${slot.key}:missing`);
    else if (text.length > slot.max) errors.push(`${slot.key}:over-${slot.max}-characters`);
    else if (text.length < slot.min) errors.push(`${slot.key}:under-${slot.min}-characters`);
    return text;
}

const layout = (part, ctx, step) => WORDS[part].lay(ctx, storyOf(ctx.build), step);

/** The blanks a step asks for: {key, about, max | from | speakers}. */
export const slotsFor = (part, ctx, step) => layout(part, ctx, step).slots;

/** True while a part holds no word: nobody has written in it, however much of it is laid out. */
export function wordless(part, build) {
    const { value } = build.parts[part];
    if (isEmptyPartValue(part, value)) return true;
    const words = {
        scenes: () => value.scenes.flatMap(scene => [scene.title, scene.goal, ...(scene.decisions ?? []).flatMap(decision => [decision.prompt?.includes(ROUTE_WARNING) ? '' : decision.prompt, ...decision.options.map(option => option.label)])]),
        endings: () => value.flatMap(ending => [ending.title, ending.epilogue]),
        routes: () => [...value.routes.map(route => route.title), ...(value.lock?.ask?.options ?? []).map(option => option.label)],
        talks: () => Object.values(value).flat().flatMap(line => [line.label, line.gist]),
        testimonies: () => [
            ...value.testimonies.flatMap(hearing => [hearing.title, ...hearing.statements.map(statement => statement.text)]),
            ...value.deductions.flatMap(asked => [asked.question, asked.reveal]),
        ],
    }[part];
    return Boolean(words) && words().every(isBlank);
}

function slotText(slot) {
    if (slot.speakers) {
        const who = slot.speakers.length ? `"narrate" or "say" by ${slot.speakers.join(', ')}` : '"narrate" only';
        return `- "${slot.key}" (${slot.least} to ${slot.most} lines, ${who}): ${slot.about}`;
    }
    if (slot.from) return `- "${slot.key}" (${slot.least} to ${slot.most} of the list): ${slot.about}`;
    return `- "${slot.key}" (${slot.min > 1 ? `${slot.min} to ${slot.max}` : `at most ${slot.max}`} characters): ${slot.about}`;
}

/** What kind of story it is; every step of a kamige is told the same. */
function storyLines(build) {
    const { focus, bonds, meters, bonded } = kamigeSettings(build);
    const { nameOf } = storyOf(build);
    const kinds = { mystery: 'a mystery: what happened, and who is lying', romance: 'a romance: who the player grows close to', both: 'a mystery and a romance at once' };
    return [
        `A kamige is a story told in scenes over three chapters, with choices that are remembered. This one is ${kinds[focus] ?? kinds.both}.`,
        bonds && bonded.length ? `The player can grow close to: ${bonded.map(id => `${nameOf(id)} (${id})`).join(', ')}.` : '',
        meters.length ? `The game counts: ${meters.map(meter => meter.name).join(', ')}. Never write a number or promise a change of them.` : '',
    ].filter(Boolean).join('\n');
}

function slotSpec(part, step) {
    return {
        job: WORDS[part].job,
        slots(ctx) {
            const { slots } = layout(part, ctx, step);
            const lists = [...new Set(slots.filter(slot => slot.from && slot.from === KAMIGE_TABLES.tags).map(() => `The list of ways to act: ${KAMIGE_TABLES.tags.join(', ')}.`))];
            return [
                storyLines(ctx.build),
                '"value" is one object with exactly these keys. Write each one, and no other key:',
                ...slots.map(slotText),
                ...lists,
                slots.some(slot => slot.from) ? 'A pick from a list is an array of its entries, spelled as they stand there.' : '',
                slots.some(slot => slot.speakers) ? `A list of lines is an array of { "tag": "narrate", "text": "" } and { "tag": "say", "speaker": "<id>", "expression": "", "text": "" }, each text at most ${KAMIGE_TABLES.script.line} characters. An expression is one of ${EXPRESSIONS.join(', ')}.` : '',
            ].filter(Boolean).join('\n');
        },
        example: '{ "<key>": "" }',
    };
}

/** The world of a kamige as a campaign's checks read it: plain sentences, and endings of its own. */
export function campaignView(build) {
    const plain = list => list.map(entry => entry?.text ?? entry);
    const { parts } = build;
    return {
        ...build,
        kind: 'campaign',
        parts: {
            ...parts,
            places: { ...parts.places, value: parts.places.value.map(place => ({ ...place, actions: plain(place.actions ?? []) })) },
            finale: { ...parts.finale, value: plain(parts.finale.value) },
            facts: { ...parts.facts, value: plain(parts.facts.value) },
            endings: { ...parts.endings, value: emptyPartValue('endings', 'campaign'), status: 'empty' },
        },
    };
}

function judge(part, value, ctx) {
    // Only the whole story can say whether a lead stands in it.
    if (part === 'puzzles') return partErrors(ctx.build, part, value);
    if (part === 'premise') {
        const { description, ...rest } = value;
        void description;
        return partErrors(campaignView(ctx.build), part, rest, ctx);
    }
    const plain = part === 'places' ? value.map(place => ({ ...place, actions: place.actions.map(action => action.text ?? action) })) : part === 'finale' || part === 'facts' ? value.map(entry => entry.text ?? entry) : value;
    return partErrors(campaignView(ctx.build), part, plain, ctx);
}

const WORLD_CHECKED = new Set(['premise', 'core', 'cast', 'places', 'loot', 'calamities', 'finale', 'facts', 'encounters', 'bestiary', 'puzzles']);

function clean(part, value, checks) {
    const ctx = { errors: [], warnings: [] };
    const kept = sanitisePartValue(part, value, ctx, part, 'kamige');
    checks.errors.push(...ctx.errors);
    return kept;
}

function wordsModule(part, step) {
    const spec = WORDS[part];
    return partStep({
        id: `build-${part}`,
        part,
        maxTokens: spec.maxTokens,
        prose: spec.prose === true,
        task: ctx => partTask({ ...ctx, part }, slotSpec(part, step), { what: 'kamige build', name: part, deps: dependenciesOf('kamige')[part] }),
        read(raw, ctx, checks) {
            const { value, slots } = layout(part, ctx, step);
            const given = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
            for (const slot of slots) {
                const read = readSlot(given[slot.key], slot, checks.errors, ctx.gm);
                if (read !== undefined) slot.put(read);
            }
            const asked = new Set(slots.map(slot => slot.key));
            for (const key of Object.keys(given)) if (!asked.has(key)) checks.advisories.push(`ignored:${key.slice(0, 60)}`);
            if (checks.errors.length) return value;
            spec.check?.(value, checks.errors);
            const done = spec.done ? spec.done(value) : value;
            const kept = clean(part, done, checks);
            if (!checks.errors.length && WORLD_CHECKED.has(part)) checks.errors.push(...judge(part, kept, ctx));
            // A step of several gives back only its own share.
            return step === undefined || part === 'talks' ? kept : value;
        },
    });
}

const PREMISE_MORE = [
    '- "description": what players read before they begin (two to four sentences, under 600 characters, no secrets). Its last sentence says what the story holds that somebody may not want to meet, such as violence or loss.',
].join('\n');

function worldModule(part) {
    const base = PART_SPECS[part];
    const spec = part !== 'premise' ? base : {
        job: base.job.replace('campaign', 'kamige'),
        slots: ctx => [base.slots(ctx), PREMISE_MORE].join('\n'),
        example: base.example.replace(/ }$/, ', "description": "" }'),
    };
    return partStep({
        id: `build-${part}`,
        part,
        maxTokens: part === 'puzzles' ? 8000 : 4000,
        task: ctx => partTask({ ...ctx, part }, { ...spec, slots: inner => [storyLines(ctx.build), spec.slots(inner)].join('\n') }, { what: 'kamige build', name: part, deps: dependenciesOf('kamige')[part] }),
        read(raw, ctx, checks) {
            const shaped = part === 'cast' && Array.isArray(raw) ? raw.map((person, at) => ({ ...person, disposition: ctx.skeleton?.cast?.[at]?.disposition ?? null })) : raw;
            if (part === 'premise' && isBlank(raw?.description)) checks.errors.push('description:missing');
            const kept = clean(part, shaped, checks);
            if (!checks.errors.length && isEmptyPartValue(part, kept)) checks.errors.push(`${part}:empty`);
            if (!checks.errors.length && WORLD_CHECKED.has(part)) checks.errors.push(...judge(part, kept, ctx));
            return kept;
        },
    });
}

/** The module of one step. `step` names its share of a part that is written in several. */
export const kamigeModule = (part, step) => (WORDS[part] ? wordsModule(part, step) : worldModule(part));

/** The steps a part is written in: talk by chapter, a script by three scenes and its early endings. */
export function kamigeSteps(part, build) {
    if (part === 'talks') {
        const talks = build.parts.talks.value;
        return [1, 2, 3].filter(act => scenesIn(build).some(scene => scene.act === act && talks[scene.id]?.some(line => isBlank(line.label) || isBlank(line.gist))));
    }
    if (part !== 'script') return [undefined];
    const { scenes, earlyEndings } = build.parts.script.value;
    const open = scenesIn(build).filter(scene => !scenes[scene.id]?.lines?.length).map(scene => scene.id);
    const steps = [];
    for (let at = 0; at < open.length; at += SCRIPT_SCENES_PER_STEP) steps.push(open.slice(at, at + SCRIPT_SCENES_PER_STEP));
    return Object.keys(EARLY).every(how => earlyEndings?.[how]?.lines?.length) ? steps : [...steps, 'early'];
}

/** One step's share put beside what its part already holds. */
export function mergeKamigeStep(part, current, share) {
    if (part === 'talks') return { ...current, ...share };
    if (part !== 'script') return share;
    return { ...current, scenes: { ...current.scenes, ...share.scenes }, earlyEndings: { ...current.earlyEndings, ...share.earlyEndings } };
}
