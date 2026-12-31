// The Maker fills blanks by key in the story's fixed outline.

import { houseBond } from '../content/kamige-house-bonds.js';
import { EXPRESSIONS, stripHandover, stripHandoverText } from '../prompts/narration-format.js';
import { enforceHouseVoiceOnText } from '../prompts/house-voice.js';
import { dataBlock } from '../prompts/sanitise.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
import { ROUTE_WARNING, decisionsOf } from '../rules/routes.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { withFactIds } from '../builder/kamige-draft.js';
import { factsOf, sceneKnowledge } from '../builder/kamige-facts.js';
import { skeletonOf } from '../builder/kamige-frame.js';
import { namesOf } from '../builder/kamige-names.js';
import { BOND_ROUTE_TYPE_MAX, kamigeSettings } from '../builder/kamige-parts.js';
import { emptyPartValue, isEmptyPartValue, sanitisePartValue } from '../builder/model.js';
import { dependenciesOf } from '../builder/plan.js';
import { PART_SPECS, partErrors, partStep, partTask } from './build-part.js';
import { foeNameHint } from './worldgen.js';
import { firstObject } from './json-reply.js';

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

// An epic's chart runs to about 15,500 tokens and three full scenes to 14,000: a reply cut off is written twice.
const LONG_REPLY = 24000;
const isBlank = text => typeof text !== 'string' || !text.trim();
const tidy = text => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '');

/** A scene's goal is asked for shorter than it may be, because a model that aims at the limit lands just over it. */
const GOAL_AIM = 170;

/** For the retry: every scene goal that was too long, with the length it had in the refused reply. */
export function longGoals(errors, text) {
    const refused = `.goal:over-${KAMIGE_TABLES.scene.goal}-characters`;
    const keys = errors.filter(code => code.endsWith(refused)).map(code => code.slice(0, code.lastIndexOf(':')));
    if (!keys.length || !text) return '';
    const value = firstObject(text)?.value;
    const long = keys.filter(key => tidy(value?.[key])).map(key => `"${key}" was ${tidy(value[key]).length} characters`);
    return long.length ? `Too long: ${long.join(', ')}. Write each of these again in about ${GOAL_AIM} characters, never more than ${KAMIGE_TABLES.scene.goal}.` : '';
}

/** What every step has to know about the story, looked up once. */
function storyOf(build, gm = null, invited = []) {
    const settings = kamigeSettings(build);
    const names = namesOf(build, { gm, invited });
    const person = new Map(names.people.map(entry => [entry.id, entry.name]));
    const gmName = gm?.displayName || gm?.name;
    if (settings.bonded.includes(GM_AVATAR_ID) && gmName) person.set(GM_AVATAR_ID, gmName);
    const place = new Map(names.places.map(entry => [entry.id, entry.name]));
    const fact = new Map(factsOf(build).filter(entry => entry?.id).map(entry => [entry.id, entry.text]));
    const routes = build.parts.routes.value.routes ?? [];
    const nameOf = id => person.get(id) ?? id;
    const routeName = id => {
        const route = routes.find(entry => entry.id === id);
        return !route ? '' : route.npc === 'solo' ? 'the player\'s own way' : nameOf(route.npc);
    };
    let stock = { chart: { scenes: [] }, endings: [], routes: null };
    try {
        stock = skeletonOf(build, settings, { gm, invited });
    } catch {
        // Scenes somebody wrote by hand can stand on people or places the frame would not take.
    }
    return { settings, nameOf, placeOf: id => place.get(id) ?? '', factOf: id => fact.get(id) ?? '', routes, routeName, stock, ahead: settings.script === 'ahead' };
}

/**
 * A list of blanks over one copy of a value: only what is still blank is asked for. A revision
 * (`ctx.again`) asks for every word, and each blank then knows what stands there `now`.
 */
function blanksIn({ again = false }, value) {
    const slots = [];
    const known = now => (again && now?.length ? { now } : {});
    return {
        value,
        slots,
        again,
        ask(holder, field, key, about, max, min = 1, aim = 0) {
            if (!again && !isBlank(holder[field])) return null;
            const slot = { key, about, max, min, ...(aim ? { aim } : {}), ...known(holder[field]), put: text => { holder[field] = text; } };
            slots.push(slot);
            return slot;
        },
        prose(tag, ...rest) {
            const slot = this.ask(...rest);
            if (slot) slot.tag = tag;
            return slot;
        },
        /** Words somebody says aloud: the only ones the Dialogue Humaniser may touch. */
        said(...rest) {
            const slot = this.prose('say', ...rest);
            if (slot) slot.spoken = true;
        },
        /** One entry of a list that holds plain sentences or records with a text. */
        entry(list, at, ...rest) {
            if (typeof list[at] === 'string') this.ask(list, at, ...rest);
            else this.ask(list[at], 'text', ...rest);
        },
        each(holder, field, key, about, max) {
            holder[field].forEach((text, at) => this.ask(holder[field], at, `${key}-${at + 1}`, about(at), max));
        },
        pick(key, about, from, [least, most], put, now) {
            slots.push({ key, about, from, least, most, ...known(now), put });
        },
        lines(key, about, speakers, [least, most], put, now) {
            // Lines that play only sometimes are worded one by one, so that their conditions stay.
            if (again && now?.some(line => line.when || line.recalls)) {
                now.forEach((line, at) => {
                    const args = [line, 'text', `${key}-${at + 1}`, `line ${at + 1}, ${line.speaker ? `said by ${line.speaker}` : 'narration'}, of: ${about}`, KAMIGE_TABLES.script.line];
                    if (line.tag === 'say') this.said(...args);
                    else this.prose('narrate', ...args);
                });
                put(now);
            } else {
                slots.push({ key, about, speakers, least, most, ...known(now), put });
            }
        },
    };
}

function askResults(blanks, holder, key, what) {
    const results = holder.results ?? {};
    if (!blanks.again && Object.keys(RESULTS).every(how => !isBlank(results[how]))) return;
    holder.results = Object.fromEntries(Object.keys(RESULTS).map(how => [how, results[how] ?? '']));
    for (const [how, about] of Object.entries(RESULTS)) blanks.prose('narrate', holder.results, how, `${key}.${how}`, `what happens when ${what}: ${about}`, 280);
}

const partValue = (ctx, part) => structuredClone(ctx.build.parts[part].value);
const scenesIn = build => build.parts.scenes.value.scenes;
const present = (story, scene) => (scene.present?.length ? `with ${scene.present.map(story.nameOf).join(', ')}` : 'nobody else is there yet');
const sceneLine = (story, scene) => [
    `chapter ${scene.act}`, story.placeOf(scene.place) && `at ${story.placeOf(scene.place)}`, present(story, scene),
    scene.route && scene.route !== 'common' && `only on the route of ${story.routeName(scene.route)}`,
].filter(Boolean).join(', ');

/** When an ending comes, as far as its own condition says it. */
function reachedBy(ctx, story, leaves, ending) {
    if (leaves.some(leaf => leaf?.stage)) return ', reached when the two have grown close enough';
    const chose = leaves.find(leaf => typeof leaf?.chose === 'string')?.chose;
    if (chose) {
        const decisions = [...scenesIn(ctx.build), ...(story.stock?.chart.scenes ?? [])].flatMap(scene => scene.decisions ?? []);
        const at = chose.lastIndexOf(':');
        const label = decisions.filter(entry => entry.id === chose.slice(0, at)).flatMap(entry => entry.options).find(option => option.id === chose.slice(at + 1) && option.label)?.label;
        return label ? `, reached when the player answered '${label}'` : '';
    }
    const route = leaves.map(leaf => leaf?.route).find(Boolean);
    const others = ctx.build.parts.endings.value.filter(other => other !== ending && other.id !== ending.id).map(other => other.when?.all ?? [other.when]);
    if (!route) return ', reached when nothing better was';
    const rival = others.find(list => list.some(leaf => leaf?.route === route));
    if (rival?.some(leaf => leaf?.stage)) return ', reached when they have not';
    return rival ? ', reached when the better ending was missed' : '';
}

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
            const blanks = blanksIn(ctx, ctx.again ? partValue(ctx, 'places') : ctx.skeleton.places.map(place => ({ about: '', actions: place.actions.map(action => ({ skill: action.skill, text: '' })) })));
            blanks.value.forEach((place, at) => {
                const name = names[at]?.name ?? names[at] ?? `place ${at + 1}`;
                blanks.ask(place, 'about', `place-${at + 1}.about`, `what ${name} is like, for the Game Master`, 600);
                (place.actions ?? []).forEach((action, n) => {
                    const key = `place-${at + 1}.action-${n + 1}`;
                    blanks.entry(place.actions, n, key, `one thing to do at ${name} that tests ${action.skill ?? 'one skill'}`, 140, 12);
                    if (action.results) askResults(blanks, action, key, 'that is tried');
                });
            });
            return blanks;
        },
    },
    finale: {
        job: 'Write the five things the player can do when everything is decided.',
        maxTokens: 6000,
        lay(ctx, story) {
            const blanks = blanksIn(ctx, ctx.again ? partValue(ctx, 'finale') : ctx.skeleton.finale.map(skills => ({ skill: [skills].flat()[0], text: '' })));
            blanks.value.forEach((action, at) => {
                blanks.entry(blanks.value, at, `action-${at + 1}`, `a last action that tests ${action.skill ?? 'one skill'}`, 140, 12);
                if (story.ahead && typeof action !== 'string') askResults(blanks, action, `action-${at + 1}`, 'that last action is tried');
            });
            return blanks;
        },
    },
    facts: {
        job: 'Write nine things that are true in this story and that the player can find out. Each stands alone, can be checked, and could prove a statement wrong.',
        maxTokens: 4000,
        lay(ctx) {
            const blanks = blanksIn(ctx, ctx.again ? partValue(ctx, 'facts') : Array.from({ length: ctx.skeleton.facts }, () => ''));
            blanks.value.forEach((fact, at) => blanks.entry(blanks.value, at, `fact-${at + 1}`, 'one plain fact', 200));
            return blanks;
        },
        done: withFactIds,
    },
    scenes: {
        job: 'Write the scenes of a story in three chapters: titles, what each scene is about, the questions put to the player and their answers. Ground each menu in a different event in the story, even when two scenes ask for the same kind of decision. Make the player choose what to do about that event. Every answer keeps the meaning given for it, because the game has already decided what it does.',
        maxTokens: LONG_REPLY,
        lay(ctx, story) {
            const blanks = blanksIn(ctx, partValue(ctx, 'scenes'));
            const stock = new Map(story.stock.chart.scenes.map(scene => [scene.id, scene]));
            for (const scene of blanks.value.scenes) {
                const known = stock.get(scene.id);
                const where = `${sceneLine(story, scene)}: ${KINDS[scene.kind] ?? KINDS.story}`;
                blanks.ask(scene, 'title', `${scene.id}.title`, `title of the scene (${where})`, KAMIGE_TABLES.scene.title);
                blanks.ask(scene, 'goal', `${scene.id}.goal`, 'what this scene is about and what it has to reach, for the Game Master', KAMIGE_TABLES.scene.goal, 1, GOAL_AIM);
                for (const decision of scene.decisions ?? []) {
                    const same = known?.decisions?.find(entry => entry.id === decision.id);
                    blanks.ask(decision, 'prompt', `${decision.id}.ask`, `a question to the player in ${scene.id} (${where}) about what just happened in this scene, that means: ${same?.prompt || decision.prompt || 'what do you do?'}`, 160);
                    for (const option of decision.options) {
                        const meaning = same?.options.find(entry => entry.id === option.id)?.label;
                        blanks.ask(option, 'label', `${decision.id}.${option.id}`, `an answer ${scene.kind === 'route-lock' && decision.prompt ? `to '${decision.prompt}' ` : ''}that means: ${meaning || option.label || 'one clear choice'}. Say what the player does in this scene.`, 140, 12);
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
            const blanks = blanksIn(ctx, partValue(ctx, 'endings'));
            for (const [at, ending] of blanks.value.entries()) {
                const leaves = ending.when?.all ?? [ending.when];
                const route = leaves.map(leaf => leaf?.route).find(Boolean);
                const what = `${CLASS_WORDS[ending.class] ?? 'an ending'}${route ? ` on the route of ${story.routeName(route)}` : ''}${reachedBy(ctx, story, leaves, ending)}`;
                const key = ending.id || `ending-${at + 1}`;
                blanks.ask(ending, 'title', `${key}.title`, `title of ${what}`, 60);
                blanks.prose('narrate', ending, 'epilogue', `${key}.epilogue`, `the last words of ${what}`, 200);
            }
            return blanks;
        },
    },
    testimonies: {
        job: 'Write the hearings and questions of the mystery. In a hearing one statement is false, and exactly one known fact proves it: that fact and that statement can never both be true. The other statements are true. Nothing but the reveal names the false statement.',
        maxTokens: LONG_REPLY,
        lay(ctx, story) {
            const blanks = blanksIn(ctx, partValue(ctx, 'testimonies'));
            for (const hearing of blanks.value.testimonies) {
                const { id } = hearing;
                const who = story.nameOf(hearing.npc);
                const broken = new Map((hearing.contradictions ?? []).map(entry => [entry.statement, entry]));
                blanks.ask(hearing, 'title', `${id}.title`, `title of the testimony of ${who}`, 60);
                hearing.statements.forEach((statement, at) => {
                    const lie = broken.get(statement.id);
                    const about = lie
                        ? `THE FALSE ONE, said by ${who}: ${PATTERN_WORDS[hearing.pattern] ?? PATTERN_WORDS.lie}. It cannot be true beside this${lie.evidence?.fact ? ` fact: ${story.factOf(lie.evidence.fact)}` : ` item: ${String(lie.evidence?.item ?? '').replace(/-/g, ' ')}`}. Deny outright something it says, so that no order of events lets both be true; where it does not bear that kind of falsehood, a plain denial is right`
                        : `a true statement by ${who}, which no fact contradicts`;
                    blanks.said(statement, 'text', `${id}.${statement.id}`, about, 200);
                    statement.press ??= { gist: '' };
                    blanks.prose('say', statement.press, 'gist', `${id}.${statement.id}.pressed`, `what ${who} adds when pressed on statement ${at + 1}, and only what they can know`, 280);
                });
                (hearing.contradictions ?? []).forEach((entry, at) => {
                    blanks.prose('narrate', entry, 'reveal', `${id}.reveal-${at + 1}`, 'what comes out once the fact is shown', 280);
                    blanks.each(entry, 'hints', `${id}.hint-${at + 1}`, n => `hint ${n + 1} of ${entry.hints.length}, each a little plainer, none names the answer`, 200);
                });
                const { skill, costly } = hearing.routes ?? {};
                if (skill) {
                    blanks.ask(skill, 'text', `${id}.skill`, `how the player gets the truth out of ${who} by ${[skill.skills ?? skill.skill].flat().join(' or ')}`, 140, 12);
                    if (story.ahead) askResults(blanks, skill, `${id}.skill`, 'the player tries that');
                }
                if (costly) {
                    blanks.ask(costly, 'text', `${id}.costly`, 'how the player gets the truth in a way that costs them something', 140, 12);
                    blanks.said(costly, 'says', `${id}.costly.says`, `what ${who} says then`, 280);
                }
            }
            for (const asked of blanks.value.deductions) {
                const { id } = asked;
                const right = asked.answer?.fact ? story.factOf(asked.answer.fact) : asked.answer?.npc ? story.nameOf(asked.answer.npc) : String(asked.answer?.item ?? '').replace(/-/g, ' ');
                blanks.ask(asked, 'question', `${id}.question`, `a question whose only right answer is: ${right}`, 160);
                if (Array.isArray(asked.hints)) blanks.each(asked, 'hints', `${id}.hint`, n => `hint ${n + 1} of ${asked.hints.length}, each a little plainer, none names the answer`, 200);
                blanks.prose('narrate', asked, 'reveal', `${id}.reveal`, 'what the right answer opens up', 280);
                blanks.prose('narrate', asked, 'missed', `${id}.missed`, 'what happens when the player does not find it', 280);
            }
            return blanks;
        },
    },
    bonds: {
        job: 'Describe the people the player can grow close to. Every one of them is an adult. Keep to what the cast and any invited card say.',
        maxTokens: 4000,
        lay(ctx, story) {
            const blanks = blanksIn(ctx, ctx.again ? partValue(ctx, 'bonds') : { people: {} });
            for (const id of story.settings.bonded) {
                // The house Game Masters keep the sheet that was written for them by hand.
                const house = id === GM_AVATAR_ID && ctx.gm ? houseBond(ctx.gm.id, { meters: story.settings.meters }) : null;
                if (house) {
                    blanks.value.people[id] = house.person;
                    continue;
                }
                const sheet = blanks.value.people[id] = { pronouns: '', hook: '', routeType: '', words: {}, clues: {}, ...blanks.value.people[id] };
                const who = story.nameOf(id);
                blanks.ask(sheet, 'pronouns', `${id}.pronouns`, `the pronouns of ${who}, such as she/her`, 40);
                blanks.ask(sheet, 'hook', `${id}.hook`, `why somebody would want to know ${who} better`, 160);
                blanks.ask(sheet, 'routeType', `${id}.route-type`, `the kind of bond the player could develop with ${who}, in a complete phrase or one short sentence`, BOND_ROUTE_TYPE_MAX);
                blanks.pick(`${id}.likes`, `what ${who} warms to`, KAMIGE_TABLES.tags, [3, 4], picked => { sheet.likes = picked; }, sheet.likes);
                blanks.pick(`${id}.dislikes`, `what ${who} cannot stand; nothing that is among the likes`, KAMIGE_TABLES.tags, [3, 4], picked => { sheet.dislikes = picked; }, sheet.dislikes);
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
            const blanks = blanksIn(ctx, structuredClone(Object.fromEntries(wanted.map(scene => [scene.id, talks[scene.id]]))));
            const at = sceneKnowledge(ctx.build);
            for (const scene of wanted) {
                const info = at(scene);
                for (const line of blanks.value[scene.id]) {
                    const who = story.nameOf(line.npc);
                    const br = info.branch(`line:${line.id}`);
                    const req = br.required.length ? `; only reached after learning: ${br.required.join(' / ')}` : '';
                    const told = br.revealedHere;
                    blanks.ask(line, 'label', `${line.id}.ask`, `what the player asks ${who} in '${scene.title}' (${scene.goal})${req}`, 140);
                    blanks.prose('say', line, 'gist', `${line.id}.answer`, told.length ? `what ${who} answers; it has to make this known: ${told.join(' ')}${req}` : `what ${who} answers, and only what they can know${req}`, 300);
                }
            }
            return blanks;
        },
    },
    routes: {
        job: 'Name the routes of the story.',
        maxTokens: 3000,
        lay(ctx, story) {
            const blanks = blanksIn(ctx, partValue(ctx, 'routes'));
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
            const blanks = blanksIn(ctx, partValue(ctx, 'loops'));
            const facts = ctx.build.parts.facts.value.filter(fact => fact?.id);
            for (const ending of ctx.build.parts.endings.value) {
                const now = blanks.value.learned[ending.id];
                if (!ending.id || (now?.length && !ctx.again)) continue;
                blanks.pick(`${ending.id}.learned`, `what '${ending.title}' leaves the player knowing (${facts.map(fact => `${fact.id}: ${fact.text}`).join(' | ')})`,
                    facts.map(fact => fact.id), [1, 2], picked => { blanks.value.learned[ending.id] = picked; }, now);
            }
            return blanks;
        },
    },
    script: {
        job: 'Write these scenes in full, line by line, as the player will read them. Narration is neutral and never speaks for the player. People say only what they can know at this point of the story. What an answer or a talk leads to is written once for each of them, and is short: one to three lines.',
        maxTokens: LONG_REPLY,
        prose: true,
        lay(ctx, story, step) {
            const saved = ctx.build.parts.script.value;
            if (step === 'hearts') {
                const existing = saved.hearts ?? {};
                const hearts = {};
                const blanks = blanksIn(ctx, { hearts });
                for (const [npc, person] of Object.entries(ctx.build.parts.bonds.value.people ?? {})) {
                    for (const event of person.events ?? []) {
                        if (!ctx.again && existing[event.id]?.length) continue;
                        blanks.lines(event.id, `the heart event '${event.title}' for ${story.nameOf(npc)}: ${event.goal}`, [npc], [1, KAMIGE_TABLES.script.followUps], lines => { hearts[event.id] = lines; }, existing[event.id]);
                    }
                }
                return blanks;
            }
            if (step === 'early') {
                const existing = saved.earlyEndings ?? {};
                const early = {};
                const blanks = blanksIn(ctx, { earlyEndings: early });
                for (const [how, about] of Object.entries(EARLY)) {
                    const hasAll = Boolean(existing[how]?.title?.trim() && existing[how]?.lines?.length);
                    if (!ctx.again && hasAll) continue;
                    early[how] = {
                        title: existing[how]?.title ?? '',
                        lines: existing[how]?.lines?.length ? structuredClone(existing[how].lines) : ['', ''],
                    };
                    blanks.ask(early[how], 'title', `early-${how}.title`, `title of the ending when ${about}`, 60);
                    early[how].lines.forEach((_, at, lines) => {
                        blanks.prose('narrate', lines, at, `early-${how}.line-${at + 1}`, `what the player reads when ${about}`, 200);
                    });
                }
                return blanks;
            }
            const blanks = blanksIn(ctx, { scenes: {} });
            const talks = ctx.build.parts.talks.value;
            const kamige = { routes: ctx.build.parts.routes.value };
            const at = sceneKnowledge(ctx.build);
            for (const scene of scenesIn(ctx.build).filter(entry => step.includes(entry.id))) {
                if (!ctx.again && saved.scenes[scene.id]?.lines?.length) continue;
                const written = blanks.value.scenes[scene.id] = { lines: [], after: {}, ...(ctx.again ? structuredClone(saved.scenes[scene.id]) : {}) };
                written.after ??= {};
                const speakers = scene.present ?? [];
                const info = at(scene);
                const branchHint = key => {
                    const br = info.branch(key);
                    return [
                        br.required.length ? `; requires: ${br.required.join(' / ')}` : '',
                        br.revealedHere.length ? `; reveals here: ${br.revealedHere.join(' / ')}` : '',
                    ].join('');
                };
                const after = (key, about) => blanks.lines(`${scene.id}.after.${key}`, `${about}${branchHint(key)}`, speakers, [1, KAMIGE_TABLES.script.followUps], lines => { written.after[key] = lines; }, written.after[key]);
                blanks.lines(`${scene.id}.lines`, `'${scene.title}' (${sceneLine(story, scene)}): ${scene.goal} Aim for eight to sixteen lines; stop before any question is put to the player; only guaranteed prior facts are known here`,
                    speakers, [1, KAMIGE_TABLES.script.linesPerScene], lines => { written.lines = lines; }, written.lines);
                if (written.closing?.length) blanks.lines(`${scene.id}.closing`, `the last lines of '${scene.title}'; only facts guaranteed by the end of this scene are known`, speakers, [1, KAMIGE_TABLES.script.followUps], lines => { written.closing = lines; }, written.closing);
                for (const decision of decisionsOf(kamige, scene)) {
                    for (const option of decision.options) {
                        // An hour spent with somebody names them only by the points it pays.
                        const who = option.npc ?? option.effects?.find(effect => effect.npc)?.npc;
                        const shown = who && !speakers.includes(who) ? `; ${story.nameOf(who)} may be shown in the narration, but has no line of their own` : '';
                        after(`${decision.id}:${option.id}`, `what follows when the player answers '${option.label}' to '${decision.prompt}'${shown}`);
                    }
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
    const lines = raw.map((line, at) => {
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
    const story = stripHandover(lines);
    if (story.length < slot.least) errors.push(`${slot.key}:missing`);
    return story;
}

function readSlot(raw, slot, errors, gm) {
    if (slot.speakers) return readLines(raw, slot, errors, gm);
    if (slot.from) {
        // Some models repeat an entry whole, "fact-8: ...", where its id was asked for.
        const picked = [...new Set((Array.isArray(raw) ? raw : []).map(tidy).map(entry => slot.from.find(id => entry.startsWith(`${id}:`)) ?? entry))];
        const strange = picked.filter(id => !slot.from.includes(id));
        for (const id of strange) errors.push(`${slot.key}:not-in-the-list:${id.slice(0, 40)}`);
        if (picked.length < slot.least || picked.length > slot.most) errors.push(`${slot.key}:choose-${slot.least}-to-${slot.most}`);
        return picked;
    }
    const value = tidy(raw);
    const text = slot.tag ? stripHandoverText(value, slot.tag) : value;
    if (!text) errors.push(`${slot.key}:missing`);
    else if (text.length > slot.max) errors.push(`${slot.key}:over-${slot.max}-characters`);
    else if (text.length < slot.min) errors.push(`${slot.key}:under-${slot.min}-characters`);
    return text;
}

const layout = (part, ctx, step) => WORDS[part].lay(ctx, storyOf(ctx.build, ctx.gm ?? null, ctx.invited ?? []), step);

/** The blanks a step asks for: {key, about, max | from | speakers}. */
export const slotsFor = (part, ctx, step) => layout(part, ctx, step).slots;

const anyText = value => {
    if (typeof value === 'string') return value.trim().length > 0;
    if (Array.isArray(value)) return value.some(anyText);
    if (value && typeof value === 'object') return Object.values(value).some(anyText);
    return false;
};

/** True while a part holds no word: nobody has written in it, however much of it is laid out. */
export function wordless(part, build) {
    const { value } = build.parts[part];
    if (isEmptyPartValue(part, value)) return true;
    const words = {
        scenes: () => value.scenes.flatMap(scene => [
            scene.title,
            scene.goal,
            scene.notes,
            ...(scene.decisions ?? []).flatMap(decision => [
                decision.prompt?.includes(ROUTE_WARNING) ? '' : decision.prompt,
                ...decision.options.flatMap(option => [option.label, option.say]),
            ]),
            scene.hour?.prompt,
            ...(scene.hour?.options ?? []).flatMap(option => [option.label, option.say]),
        ]),
        endings: () => value.flatMap(ending => [ending.title, ending.epilogue, ending.summary, ...(ending.epilogueFacts ?? [])]),
        routes: () => [
            ...value.routes.map(route => route.title),
            value.lock?.ask?.prompt?.includes(ROUTE_WARNING) ? '' : value.lock?.ask?.prompt,
            ...(value.lock?.ask?.options ?? []).map(option => option.label),
            ...(anyText(value.lock?.said) ? ['x'] : []),
        ],
        talks: () => Object.values(value).flat().flatMap(line => [line.label, line.gist, line.say]),
        testimonies: () => [
            ...value.testimonies.flatMap(hearing => [
                hearing.title,
                ...hearing.statements.flatMap(statement => [statement.text, anyText(statement.press) ? 'x' : '']),
                ...(hearing.contradictions ?? []).flatMap(item => [item.reveal, anyText(item.hints) ? 'x' : '']),
                hearing.routes?.skill?.text,
                hearing.routes?.costly?.text,
                hearing.routes?.costly?.says,
            ]),
            ...value.deductions.flatMap(asked => [asked.question, asked.reveal, anyText(asked.hints) ? 'x' : '', anyText(asked.missed) ? 'x' : '']),
        ],
    }[part];
    return Boolean(words) && words().every(isBlank);
}

function slotText(slot) {
    if (slot.speakers) {
        const who = slot.speakers.length ? `"narrate" or "say" by ${slot.speakers.join(', ')}` : '"narrate" only';
        return `- "${slot.key}" (${slot.least} to ${slot.most} lines, ${who}): ${slot.about}`;
    }
    if (slot.from) return `- "${slot.key}" (${slot.least} to ${slot.most} of the list): Give the id alone. ${slot.about}`;
    if (slot.aim) return `- "${slot.key}" (about ${slot.aim} characters, never more than ${slot.max}): ${slot.about}`;
    return `- "${slot.key}" (${slot.min > 1 ? `${slot.min} to ${slot.max}` : `at most ${slot.max}`} characters): ${slot.about}`;
}

/** What kind of story it is; every step of a kamige is told the same. */
function storyLines(build, gm = null, invited = []) {
    const { focus, bonds, meters, bonded } = kamigeSettings(build);
    const { nameOf } = storyOf(build, gm, invited);
    const kinds = { mystery: 'a mystery: what happened, and who is lying', romance: 'a romance: who the player grows close to', both: 'a mystery and a romance at once' };
    return [
        `A kamige is a story told in scenes over three chapters, with choices that are remembered. This one is ${kinds[focus] ?? kinds.both}.`,
        bonds && bonded.length ? `The player can grow close to: ${bonded.map(id => `${nameOf(id)} (${id})`).join(', ')}.` : '',
        meters.length ? `The game counts: ${meters.map(meter => meter.name).join(', ')}. Never write a number or promise a change of them.` : '',
    ].filter(Boolean).join('\n');
}

/** A change somebody asked for touches only the words it is about; a fresh draft touches all. */
const keeps = ctx => ctx.again === true && ctx.chip !== 'write-again';

/** The sample scene the player kept: how everything spoken or told should sound. */
function styleGuide(part, build) {
    const sample = ['talks', 'testimonies', 'script'].includes(part) ? build.parts.opening?.value?.pinned?.text : '';
    return sample ? `The player chose this sample as the style guide. Match its voice, its pace and the way people speak. Take no events from it:\n${dataBlock('sample', sample)}` : '';
}

/** The facts that bind these parts; the ones that speak scene by scene also hear what is still a secret there. */
const BOUND = new Set(['scenes', 'endings', 'bonds', 'talks', 'script']);

function factLines(part, step, build) {
    const facts = factsOf(build);
    if (part === 'facts') {
        const places = namesOf(build).places.map(place => place.name).filter(Boolean);
        return places.length ? `The scenes take place at: ${places.join('; ')}. The player goes to each of them, so no fact may close one off or make it impossible to reach: write none about locked doors, sealed ways out, floods or snow that decides where people can go.` : '';
    }
    if (!BOUND.has(part) || !facts.length) return '';
    const lines = ['These facts are true all through the story. Nothing you write may contradict them:', ...facts.map(fact => `- ${fact.text}`)];
    const mine = part === 'script' && Array.isArray(step) ? scenesIn(build).filter(scene => step.includes(scene.id))
        : part === 'talks' ? scenesIn(build).filter(scene => scene.act === step && build.parts.talks.value[scene.id]?.length) : [];
    if (mine.length) {
        const at = sceneKnowledge(build);
        for (const scene of mine) {
            const info = at(scene);
            if (info.opening.known.length) lines.push(`Guaranteed known before ${scene.id}: ${info.opening.known.join(' / ')}`);
            if (info.opening.unearned.length) lines.push(`Optional earlier clues before ${scene.id} (not guaranteed; never assume earned unless a branch requires them): ${info.opening.unearned.join(' / ')}`);
            if (info.opening.hidden.length) lines.push(`Still a secret in ${scene.id} opening, so it neither says nor hints at it before its reveal branch: ${info.opening.hidden.join(' / ')}`);
        }
    }
    return lines.join('\n');
}

function slotSpec(part, step) {
    return {
        job: WORDS[part].job,
        slots(ctx) {
            const { slots } = layout(part, ctx, step);
            const lists = [...new Set(slots.filter(slot => slot.from && slot.from === KAMIGE_TABLES.tags).map(() => `The list of ways to act: ${KAMIGE_TABLES.tags.join(', ')}.`))];
            return [
                storyLines(ctx.build, ctx.gm ?? null, ctx.invited ?? []),
                factLines(part, step, ctx.build),
                styleGuide(part, ctx.build),
                keeps(ctx)
                    ? '"value" is one object. These are its keys. Give only the ones whose words change, and no other key; every one you leave out stays exactly as it is:'
                    : '"value" is one object with exactly these keys. Write each one, and no other key:',
                ...slots.map(slotText),
                ...lists,
                slots.some(slot => slot.from) ? 'A pick from a list is an array of its entries, spelled as they stand there.' : '',
                slots.some(slot => slot.speakers) ? `A list of lines is an array of { "tag": "narrate", "text": "" } and { "tag": "say", "speaker": "<id>", "expression": "", "text": "" }, each text at most ${KAMIGE_TABLES.script.line} characters. The text of a "say" holds only the words spoken, without quotation marks; what the speaker does goes into a "narrate" of its own. Inside a text, quote with single quotes only. An expression is one of ${EXPRESSIONS.join(', ')}.` : '',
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

/** A revision answers only for what it brings in, never for what was amiss before. */
function judged(part, value, ctx) {
    const errors = judge(part, value, ctx);
    if (!ctx.again || !errors.length) return errors;
    const before = new Set(judge(part, ctx.build.parts[part].value, ctx));
    return errors.filter(code => !before.has(code));
}

const WORLD_CHECKED = new Set(['premise', 'core', 'cast', 'places', 'loot', 'calamities', 'finale', 'facts', 'encounters', 'bestiary', 'puzzles']);

function clean(part, value, checks) {
    const ctx = { errors: [], advisories: [] };
    const kept = sanitisePartValue(part, value, ctx, part, 'kamige');
    checks.errors.push(...ctx.errors);
    checks.advisories.push(...ctx.advisories);
    return kept;
}

/** A copied answer is less reliable than the action the chart paired with that option. */
function repairSceneMenus(value, ctx, advisories) {
    const keys = new Map();
    const counts = new Map();
    for (const scene of value.scenes) {
        for (const decision of scene.decisions ?? []) {
            const labels = decision.options.map(option => tidy(option.label).toLowerCase());
            const menu = JSON.stringify([...labels].sort());
            keys.set(decision.id, { menu, identicalButtons: new Set(labels).size !== labels.length });
            counts.set(menu, (counts.get(menu) ?? 0) + 1);
        }
    }
    let story;
    for (const scene of value.scenes) {
        for (const decision of scene.decisions ?? []) {
            const { menu, identicalButtons } = keys.get(decision.id);
            if (counts.get(menu) < 2 && !identicalButtons) continue;

            story ??= storyOf(ctx.build, ctx.gm, ctx.invited);
            const stockScene = story.stock?.chart.scenes.find(entry => entry.id === scene.id);
            const stock = stockScene?.decisions?.find(entry => entry.id === decision.id);
            const answers = decision.options.map(option => stock?.options.find(entry => entry.id === option.id)?.label);
            if (!stock?.prompt || answers.some(isBlank)) continue;

            const place = story.placeOf(scene.place);
            const prompt = place ? `${place}. ${stock.prompt}` : stock.prompt;
            decision.prompt = prompt.length <= 160 ? prompt : stock.prompt;
            for (const [index, option] of decision.options.entries()) {
                const answer = answers[index];
                // Only attach a location to an action already defined as spending time.
                // 'Leave it for another day at the bridge' would change what was meant.
                const situated = place && (answer.startsWith('Spend it with ') ? `${answer.replace('Spend it with ', 'Spend time with ')} at ${place}`
                    : answer === 'Keep the time to yourself' ? `Have some time to yourself at ${place}` : '');
                option.label = situated && situated.length <= 140 ? situated : answer;
            }
            advisories.push(`${decision.id}:restored-copied-menu`);
        }
    }
}

function wordsModule(part, step) {
    const spec = WORDS[part];
    return partStep({
        id: `build-${part}`,
        part,
        maxTokens: spec.maxTokens,
        prose: spec.prose === true,
        ...(part === 'scenes' ? { hint: longGoals } : {}),
        task: ctx => partTask({ ...ctx, part }, slotSpec(part, step), { what: 'kamige build', name: part, deps: dependenciesOf('kamige')[part] }),
        read(raw, ctx, checks) {
            const { value, slots } = layout(part, ctx, step);
            const given = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
            const asked = new Set(slots.map(slot => slot.key));
            for (const key of Object.keys(given)) if (!asked.has(key)) checks.advisories.push(`ignored:${key.slice(0, 60)}`);
            if (part === 'script' && Array.isArray(step) && step.length > 1) {
                const byScene = new Map();
                for (const slot of slots) {
                    const id = slot.key.split('.')[0];
                    if (!byScene.has(id)) byScene.set(id, []);
                    byScene.get(id).push(slot);
                }
                const bad = [];
                for (const [id, group] of byScene) {
                    const errs = [];
                    for (const slot of group) {
                        if (keeps(ctx) && slot.now && given[slot.key] === undefined) continue;
                        const read = readSlot(given[slot.key], slot, errs, ctx.gm);
                        if (read !== undefined) slot.put(read);
                    }
                    if (!errs.length) {
                        const probe = { errors: [], advisories: [] };
                        clean(part, { scenes: { [id]: value.scenes[id] } }, probe);
                        errs.push(...probe.errors);
                    }
                    if (errs.length) {
                        checks.errors.push(...errs);
                        bad.push(id);
                        delete value.scenes[id];
                    }
                }
                if (bad.length) {
                    if (Object.keys(value.scenes).length) {
                        checks.soft = true;
                        checks.missing = bad;
                    }
                    return value;
                }
                clean(part, value, checks);
                return value;
            }
            let changed = 0;
            for (const slot of slots) {
                if (keeps(ctx) && slot.now && given[slot.key] === undefined) continue;
                const read = readSlot(given[slot.key], slot, checks.errors, ctx.gm);
                if (read === undefined) continue;
                if (JSON.stringify(read) !== JSON.stringify(slot.now)) changed += 1;
                slot.put(read);
            }
            if (ctx.again && !changed && step === undefined) checks.errors.push('value:unchanged');
            if (checks.errors.length) return value;
            if (part === 'scenes' && !ctx.again) repairSceneMenus(value, ctx, checks.advisories);
            spec.check?.(value, checks.errors);
            const done = spec.done ? spec.done(value) : value;
            const kept = clean(part, done, checks);
            if (!checks.errors.length && WORLD_CHECKED.has(part)) checks.errors.push(...judged(part, kept, ctx));
            // A step of several gives back only its own share.
            return step === undefined || part === 'talks' ? kept : value;
        },
        ...(part === 'script' && Array.isArray(step) && step.length > 1 ? {
            combineSoft(prev, next) {
                const prevVal = prev?.value?.value;
                const nextVal = next?.value?.value;
                if (!prevVal || !nextVal) return null;
                const scenes = { ...(prevVal.scenes ?? {}), ...(nextVal.scenes ?? {}) };
                const earlyEndings = { ...(prevVal.earlyEndings ?? {}), ...(nextVal.earlyEndings ?? {}) };
                const hearts = { ...(prevVal.hearts ?? {}), ...(nextVal.hearts ?? {}) };
                const stillMissing = step.filter(id => !scenes[id]);
                const mergedValue = {
                    value: { scenes, earlyEndings, hearts },
                    coverage: next.value.coverage || prev.value.coverage || '',
                    questions: [...(prev.value.questions ?? []), ...(next.value.questions ?? [])],
                    characterChecks: [...(prev.value.characterChecks ?? []), ...(next.value.characterChecks ?? [])],
                };
                const advisories = [...new Set([...(prev.advisories ?? []), ...(next.advisories ?? [])])];
                if (!stillMissing.length) {
                    return { ok: true, value: mergedValue, advisories, errors: [], missing: [] };
                }
                const keptErrors = (next.errors ?? []).filter(err => stillMissing.some(id => String(err).startsWith(`${id}.`)));
                return {
                    ok: false,
                    soft: true,
                    value: mergedValue,
                    advisories,
                    errors: keptErrors.length ? keptErrors : (next.errors ?? prev.errors ?? []),
                    missing: stillMissing,
                    shortfall: null,
                };
            },
        } : {}),
    });
}

const PREMISE_MORE = [
    '- "description": what players read before they begin (two to four sentences, under 600 characters, no secrets). Its last sentence says what the story holds that somebody may not want to meet, such as violence or loss.',
].join('\n');

/** The people the frame will bond with: the ones chosen, else the first of the list. */
function closeOnes(build) {
    const { bonded } = kamigeSettings(build);
    const who = bonded.length ? 'The people named above as those the player can grow close to' : `The first ${KAMIGE_TABLES.bonded.min} people are those the player can grow close to. They`;
    return `${who} are all adults, each worth knowing for a reason of their own.`;
}

function worldSpec(part) {
    const base = PART_SPECS[part];
    return {
        ...base,
        job: base.job.replace('campaign', 'kamige'),
        example: part === 'premise' ? base.example.replace(/ }$/, ', "description": "" }') : base.example,
        slots: ctx => [
            storyLines(ctx.build, ctx.gm ?? null, ctx.invited ?? []),
            base.slots(ctx).replace('to fit this campaign)', 'to fit this kamige)'),
            part === 'premise' ? PREMISE_MORE : '',
            part === 'cast' && kamigeSettings(ctx.build).bonds ? closeOnes(ctx.build) : '',
        ].filter(Boolean).join('\n'),
    };
}

/** What a model may not move: a length already chosen, a pinned sample, uninvited keepsakes, and in a revision who stands how to the player. */
function shapedWorld(part, raw, ctx) {
    const now = ctx.build.parts[part].value;
    if (part === 'cast' && Array.isArray(raw)) return raw.map((person, at) => ({ ...person, disposition: (ctx.again ? now?.[at]?.disposition : null) ?? ctx.skeleton?.cast?.[at]?.disposition ?? null }));
    if (part === 'keepsakes' && Array.isArray(raw)) {
        // Private source evidence may validate ownership on the server, but only
        // the premise relationship check receives it in a model prompt.
        const gmEvidence = ctx.material?.gm ?? ctx.material?.gmEvidence;
        const gmText = String(gmEvidence?.text ?? '').toLowerCase();
        const gmKeys = new Set([GM_AVATAR_ID, gmEvidence?.key, ctx.gm?.id].filter(Boolean));
        return raw.filter(item => {
            if (gmText && gmKeys.has(item?.owner)) {
                return typeof item?.name === 'string' && item.name.trim() && gmText.includes(item.name.trim().toLowerCase());
            }
            const card = (ctx.cards ?? []).find(entry => [entry.id, entry.key, entry.avatar].includes(item?.owner));
            if (!card) return item?.owner === 'player' || (item?.owner === 'ally' && ctx.allyAllowed);
            return typeof item?.name === 'string' && item.name.trim() && card.text.toLowerCase().includes(item.name.trim().toLowerCase());
        });
    }
    if (part === 'opening' && raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return { ...raw, pinned: now?.pinned ?? null };
    }
    return part === 'premise' && now?.length ? { ...raw, length: now.length } : raw;
}

function worldModule(part) {
    return partStep({
        id: `build-${part}`,
        part,
        maxTokens: part === 'puzzles' ? 8000 : 4000,
        hint: foeNameHint,
        task: ctx => partTask({ ...ctx, part }, worldSpec(part), { what: 'kamige build', name: part, deps: dependenciesOf('kamige')[part] }),
        read(raw, ctx, checks) {
            if (part === 'premise' && isBlank(raw?.description)) checks.errors.push('description:missing');
            const kept = clean(part, shapedWorld(part, raw, ctx), checks);
            if (!checks.errors.length && isEmptyPartValue(part, kept)) checks.errors.push(`${part}:empty`);
            if (!checks.errors.length && WORLD_CHECKED.has(part)) checks.errors.push(...judged(part, kept, ctx));
            return kept;
        },
    });
}

/** The module of one step. `step` names its share of a part that is written in several. */
export const kamigeModule = (part, step) => (WORDS[part] ? wordsModule(part, step) : worldModule(part));

/** What a step's part of the prompt says: {job, slots(ctx), example}. */
export const kamigeSpec = (part, step) => (WORDS[part] ? slotSpec(part, step) : worldSpec(part));

/** Whether a part is prose the player reads. */
export const kamigeProse = part => WORDS[part]?.prose === true;

/** What a part says now, as a revision is shown it: its words by key, or a world part whole. */
export function kamigeWords(part, ctx, step) {
    if (!WORDS[part]) return ctx.build.parts[part].value;
    return Object.fromEntries(layout(part, { ...ctx, again: true }, step).slots.filter(slot => slot.now).map(slot => [slot.key, slot.now]));
}

/** The steps a part is written in: talk by chapter, a script by three scenes and its early endings. */
export function kamigeSteps(part, build, again = false, { all = false } = {}) {
    if (part === 'talks') {
        const talks = build.parts.talks.value;
        return [1, 2, 3].filter(act => scenesIn(build).some(scene => scene.act === act && talks[scene.id]?.some(line => again || all || isBlank(line.label) || isBlank(line.gist))));
    }
    if (part !== 'script') return [undefined];
    const { scenes, earlyEndings, hearts = {} } = build.parts.script.value;
    const open = scenesIn(build).filter(scene => all || Boolean(scenes[scene.id]?.lines?.length) === again).map(scene => scene.id);
    const steps = [];
    for (let at = 0; at < open.length; at += SCRIPT_SCENES_PER_STEP) steps.push(open.slice(at, at + SCRIPT_SCENES_PER_STEP));
    const whole = Object.keys(EARLY).every(how => earlyEndings?.[how]?.lines?.length);
    const events = Object.values(build.parts.bonds.value.people ?? {}).flatMap(person => person.events ?? []);
    const heartsDone = events.every(event => hearts[event.id]?.length);
    return [
        ...(all || whole === again ? [...steps, 'early'] : steps),
        ...(events.length && (all || heartsDone === again) ? ['hearts'] : []),
    ];
}

/** One step's share put beside what its part already holds. */
export function mergeKamigeStep(part, current, share) {
    if (part === 'talks') return { ...current, ...share };
    if (part !== 'script') return share;
    return { ...current, scenes: { ...current.scenes, ...share.scenes }, earlyEndings: { ...current.earlyEndings, ...share.earlyEndings }, hearts: { ...current.hearts, ...share.hearts } };
}
