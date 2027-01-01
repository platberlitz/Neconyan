// Conversations (bk.dialogue/1, plan 5.1 to 5.5). Code owns every rule here:
// which lines a person offers, what patience they have, which line needs a
// check, what a line gives and when the talk ends. Topic trees, conditions
// and lead steps stay on the server; the browser sees the offered lines,
// patience, what was said and the reply.

import { clone } from './canonical.js';
import { activeEdge } from './adventure.js';
import { actCompletes, actCompletionEvents } from './arc.js';
import { buildCheckRecord, publicCheck } from './check-record.js';
import { skillRating } from './character.js';
import { rollFor } from './dice.js';
import { resolveEffects, turnTickEffects } from './effects.js';
import { evaluateCondition, evaluateEnding } from './endings.js';
import { afterTalk, cutShort, sceneTopics } from './kamige.js';
import { GM_AVATAR_ID } from './gm-avatar.js';
import { bkOutcome, formatRuling, outcomeKey, OUTCOMES } from './outcome.js';
import { PlayError } from './play-error.js';
import { applyPreview, event } from './preview.js';
import { currentStep, leadOutcomeEvent, matchTrigger, openLock, progressEvents, routeCards } from './puzzles.js';
import { partnerCanReceiveGift, partnerDisposition, talkPartners } from './talk-targets.js';
import { enforceHouseVoiceOnText } from '../prompts/house-voice.js';
import { scripted, scriptedReply } from './script.js';
import { signatureFor } from './signature.js';
import { partialCost, sealChoice, stakeCost } from './stakes.js';
import { EDGE_KEEP, PATIENCE, TALK_COSTS, TOPICS_OFFERED_MAX } from './tables/adventure-v1.js';
import { CONSUMABLES, DISPOSITION_MIN, SKILLS, TIERS } from './tables/v1.js';
import { FREE_ACTION_MAX_CHARS } from './constants.js';

export const DIALOGUE_SCHEMA = 'bk.dialogue/1';
// At most this many locals get a chip on the Talk row.
export const TALK_ROW_MAX = 3;
export const TALK_LABEL = Object.freeze({ min: 12, max: 140 });
export const TALK_GIST_MAX = 280;
// A runaway guard for a written reply (was 600): the prompt asks for a few
// short sentences, and a longer reply in the person's voice still lands whole.
export const TALK_REPLY_MAX = 4000;
export const TALK_END_REASONS = Object.freeze(['left', 'patience', 'solved']);
// What only a pressed card may do in a kamige.
const BOND_EFFECTS = new Set(['meter.add', 'bond.condition', 'bond.reveal', 'npc.disposition']);
// A typed line that matches nothing costs what a wrong Show costs.
export const MUDDLE_COST = TALK_COSTS['show-wrong'];

const SOCIAL_SKILLS = Object.freeze(['persuade', 'deceive', 'intimidate']);
const WON = new Set([OUTCOMES.CRITICAL_SUCCESS, OUTCOMES.SUCCESS, OUTCOMES.PARTIAL_SUCCESS]);
const ITEM_TALK_VERBS = new Set(['show', 'give']);

// Banter: a joke line with no effect, at most two per person, costs no patience.
// Some lines draw on who the person is and where the conversation happens, so
// two people in the same place do not get the same small talk.
const BANTER = Object.freeze([
    { id: 'banter-smell', label: 'Ask {name} whether {place} always smells like this', gist: '\'Only on days ending in y,\' {name} says, without a flicker.', keys: ['smell', 'smells', 'stink'], contextual: true },
    { id: 'banter-cats', label: 'Ask {name} whether they are a cat person', gist: '{name} gives you a long look. \'That depends entirely on the cat.\'', keys: ['cat', 'cats', 'person'] },
    { id: 'banter-owed', label: 'Tell {name} they look like someone you once owed money', gist: '\'Everyone says that,\' {name} sighs. \'Nobody ever pays up.\'', keys: ['owed', 'money'] },
    { id: 'banter-coat', label: 'Whisper that you are secretly three cats in a coat', gist: '{name} nods slowly. \'That would explain the coat.\'', keys: ['coat', 'secretly', 'three'] },
    { id: 'banter-meal', label: 'Ask {name} where a hungry hero gets a decent meal round {place}', gist: '\'Somewhere else,\' {name} says, perfectly calm.', keys: ['meal', 'hungry', 'food', 'eat'], contextual: true },
    { id: 'banter-pose', label: 'Practise your most heroic pose on {name}', gist: '{name} watches the whole thing. \'Bold. Wrong, but bold.\'', keys: ['pose', 'heroic', 'practise'] },
    { id: 'banter-riddle', label: 'Ask {name} a riddle you do not know the answer to', gist: '{name} thinks hard. \'A teapot,\' they decide, and you let it stand.', keys: ['riddle'] },
    { id: 'banter-rumour', label: 'Start a rumour about yourself, to {name}\'s face', gist: '\'I shall tell everyone,\' {name} promises. \'Badly.\'', keys: ['rumour', 'yourself'] },
    { id: 'banter-place-odd', label: 'Ask {name} what the strangest thing to happen in {place} was', gist: '{name} laughs quietly. \'You would not believe me if I told you.\'', keys: ['strangest', 'happen', 'odd'], contextual: true },
    { id: 'banter-place-quiet', label: 'Ask {name} what they do when {place} is quiet', gist: '\'Enjoy the quiet,\' {name} says. \'It never lasts.\'', keys: ['quiet', 'busy', 'evening'], contextual: true },
    { id: 'banter-role', label: 'Ask {name} how they came to be a {role} round {place}', gist: '{name} considers the question. \'Mostly by accident,\' they admit, looking round {place}.', keys: ['came', 'work', 'role'], contextual: true },
    { id: 'banter-story', label: 'Ask {name} for the story everyone in {place} tells wrong', gist: '\'They tell it wrong on purpose,\' {name} says, with some pride.', keys: ['story', 'tells', 'wrong'], contextual: true },
    { id: 'banter-need', label: 'Ask {name} what {place} needs most right now', gist: '\'A quiet week,\' {name} says. \'It will not get one.\'', keys: ['needs', 'most', 'right'], contextual: true },
    { id: 'banter-true', label: 'Ask {name} for something true about {place} that visitors never guess', gist: '{name} leans in. \'Everyone here knows, and nobody says it aloud.\'', keys: ['true', 'visitors', 'guess'], contextual: true },
    { id: 'banter-carry', label: 'Ask {name} what a {role} keeps in their pockets in {place}', gist: '\'String, crumbs and one good knife,\' {name} says, patting a pocket.', keys: ['keeps', 'pockets', 'pocket'], contextual: true },
]);
export const BANTER_PER_PERSON = 2;

const REFUSE_ITEM = Object.freeze([
    '{name} looks at it, then at you. \'And what am I meant to do with that?\'',
    '{name} shakes their head. \'That is no use to me.\'',
    '\'Put that away,\' {name} says, not unkindly.',
]);

const STOP_WORDS = new Set(['about', 'after', 'again', 'their', 'there', 'these', 'they', 'this', 'that', 'them', 'what', 'with', 'your', 'from', 'have', 'into', 'would', 'tell', 'were', 'been', 'here', 'some', 'just', 'like', 'will', 'want', 'does', 'make', 'whether', 'round']);

const list = value => (Array.isArray(value) ? value : []);
const words = value => String(value ?? '').toLowerCase().match(/[a-z]+/g) ?? [];
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function clip(text, max) {
    const value = String(text ?? '').replace(/\s+/g, ' ').trim();
    return value.length <= max ? value : value.slice(0, max).replace(/\s+\S*$/, '').trim();
}

function fill(template, values) {
    return String(template).replace(/\{(\w+)\}/g, (match, name) => (name in values ? values[name] : match));
}

/** Authored words when they fit, else the stock words. */
function wordsOr(value, min, max, stock) {
    const clean = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return clean.length >= min && clean.length <= max ? clean : clip(stock, max);
}

export function keysOf(text) {
    return [...new Set(words(text).filter(word => word.length >= 4 && !STOP_WORDS.has(word)))].slice(0, 8);
}

function stringHash(text) {
    let hash = 0;
    for (const char of String(text)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return hash;
}

export function castMember(world, npc) {
    return list(world?.sealed?.cast).find(member => member?.id === npc) ?? null;
}

export function npcName(world, npc) {
    return String(castMember(world, npc)?.name || npc || 'them');
}

/** The name on a Talk chip: the whole name when short, else its first word. */
export function shortName(name) {
    const value = String(name ?? '').trim();
    return value.length <= 18 ? value : value.split(/\s+/)[0];
}

/**
 * What the people of a kamige are called to their face: the nickname their name quotes ('Toby'),
 * else a title with the surname ('Dr Peake'), else the first name. One rule for every card.
 */
function calledBy(name) {
    const nickname = /\s['"‘“]([^'"’”]+)['"’”]\s/.exec(name)?.[1];
    if (nickname) return nickname;
    const words = String(name ?? '').trim().split(/\s+/);
    if (/^(mr|mrs|ms|miss|mx|dr|sir|dame|lord|lady|captain|father|mother|sister|brother|professor)\.?$/i.test(words[0]) && words.length > 1) return `${words[0]} ${words.at(-1)}`;
    return /^the$/i.test(words[0]) ? words.join(' ') : words[0];
}

/** The short name a kamige's cards use for somebody. */
export const cardName = (world, npc) => calledBy(npcName(world, npc));

// ------------------------------------------------------------------ topics

function leadTopics(state, npc, name) {
    const out = [];
    for (const [id, entry] of Object.entries(state.adventure?.puzzles ?? {})) {
        const def = entry?.def;
        if (!def || entry.status === 'solved') continue;
        const at = currentStep(entry);
        const trigger = at?.step?.trigger ?? null;
        // A lead step that is a line: asking it is the move.
        if (trigger?.type === 'line' && trigger.npc === npc && typeof trigger.topic === 'string') {
            const authored = def.lines?.[at.step.id] ?? {};
            out.push({
                id: trigger.topic,
                kind: 'ask',
                order: 0,
                label: wordsOr(authored.label, TALK_LABEL.min, TALK_LABEL.max, `Ask ${name} about ${trigger.topic.replace(/-/g, ' ')}`),
                keys: [...keysOf(trigger.topic.replace(/-/g, ' ')), ...list(authored.keys).filter(entry => typeof entry === 'string').map(entry => entry.toLowerCase())],
                ...(at.step.when ? { when: at.step.when } : {}),
                step: { puzzle: id, step: at.step.id },
                gist: wordsOr(authored.gist, 1, TALK_GIST_MAX, at.step.reveal || `${name} tells you what they know.`),
                root: true,
            });
        }
        if (def.holder?.npc !== npc) continue;
        out.push({
            id: `lead-${id}`,
            kind: 'ask',
            order: 2,
            label: wordsOr(def.talk?.ask, TALK_LABEL.min, TALK_LABEL.max, `Ask ${name} what it would take to win their help`),
            keys: ['help', 'favour', 'trust', 'need', 'take', 'win', ...keysOf(def.title)],
            lead: id,
            gist: wordsOr(def.talk?.askGist, 1, TALK_GIST_MAX, `${name} makes the terms clear. ${def.goal ?? ''}`),
            root: entry.status === 'open',
        });
        // Learned elsewhere, told here: a Tell line once the lead's fact is known.
        const fact = list(def.steps).flatMap(step => list(step?.effects)).find(effect => effect?.type === 'fact.reveal')?.id;
        if (fact) {
            out.push({
                id: `tell-${id}`,
                kind: 'tell',
                order: 1,
                label: wordsOr(def.talk?.tell, TALK_LABEL.min, TALK_LABEL.max, `Tell ${name} what you have learned`),
                keys: ['learned', 'learnt', 'know', 'heard', 'found', 'truth', 'tell'],
                when: { fact },
                effects: [{ type: 'npc.disposition', npc, value: 1 }],
                gist: wordsOr(def.talk?.tellGist, 1, TALK_GIST_MAX, `${name} hears you out in silence. Something in their face softens.`),
                root: true,
            });
        }
    }
    return out;
}

// A hidden fact the person can be pressed for: one that names them, or any
// hidden fact for a person the story marks as key.
function pressFact(state, world, npc, name) {
    const revealed = new Set(state.revealedFacts ?? []);
    const hidden = list(world?.sealed?.facts).filter(fact => fact?.hidden && typeof fact.id === 'string' && !revealed.has(fact.id));
    const first = words(name)[0] ?? '';
    const named = hidden.find(fact => first.length >= 3 && words(fact.text).includes(first));
    if (named) return named;
    return castMember(world, npc)?.key === true ? hidden[0] ?? null : null;
}

const FOLLOW_INTENTS = Object.freeze({
    question: [
        { label: 'Ask {name} what they would do in your place', gist: '{name} weighs it up, glancing round {place}, and gives you a straight answer.' },
        { label: 'Ask {name} who else in {place} would give a different answer', gist: '{name} names a few people round {place} and tells you why none of them quite agree.' },
        { label: 'Tell {name} what you think and ask whether they see it the same way', gist: '{name} listens to your view, then gives you theirs without softening it.' },
    ],
    offer: [
        { label: 'Ask {name} what kind of help would actually be welcome', gist: '{name} thinks about it, then tells you what would help and what would only get in the way.' },
        { label: 'Ask {name} who else you should speak to about this', gist: '{name} considers the people round {place} and points you toward the one who would know.' },
        { label: 'Tell {name} what you can do and ask where to start', gist: '{name} looks you over, then gives you a practical place to begin.' },
    ],
    apology: [
        { label: 'Tell {name} you mean to make it right and ask how', gist: '{name} studies you for a moment, then tells you what would help mend things.' },
        { label: 'Ask {name} what they would have done differently', gist: '{name} softens and tells you plainly what they wished you had said or done.' },
        { label: 'Give {name} space and offer to start over', gist: '{name} lets the tension ease and takes you up on the fresh start, warily.' },
    ],
    challenge: [
        { label: 'Ask {name} whether they meant to sound like that', gist: '{name} holds your gaze for a moment, then answers with more care than before.' },
        { label: 'Give {name} a chance to say their piece plainly', gist: '{name} lets out a breath and says what they actually meant, plainly this time.' },
        { label: 'Ask {name} what would change their mind', gist: '{name} considers it seriously, and names the one thing that might.' },
    ],
    joke: [
        { label: 'Ask {name} whether they are always this serious', gist: '{name} fights a smile and loses. \'Not always,\' they admit.' },
        { label: 'Ask {name} what makes them laugh round {place}', gist: '{name} tells you a small, silly thing about {place} that clearly delights them.' },
        { label: 'See whether {name} has a better joke than yours', gist: '{name} takes the challenge seriously, and delivers something considerably worse.' },
    ],
    remark: [
        { label: 'Ask {name} what they make of that, honestly', gist: '{name} turns it over, then tells you what they really think, plainly.' },
        { label: 'Ask {name} how they would handle it themselves', gist: '{name} glances round {place} and describes what they would do in your place.' },
        { label: 'Ask {name} what happens next round {place}', gist: '{name} considers the room and tells you what people round {place} will expect.' },
        { label: 'Tell {name} what you make of it and see what they say', gist: '{name} listens to your read on things, then offers one of their own.' },
    ],
});

function followUpFor(state, npc, name, role, place, talk) {
    if (!talk || talk.npc !== npc) return null;
    const last = list(talk.log).at(-1);
    if (!last || last.kind !== 'free') return null;
    const text = String(last.typed || last.spoken || last.label || '').trim();
    const low = text.toLowerCase();
    const kind = /\?|^(?:ask|say|tell|can|could|would|will|do|does|did|why|what|how|who|when|where|is|are)\b/.test(low)
        ? 'question'
        : /\b(?:help|offer|promise|give|show|protect|stay|come with|take care|start|assist)\b/.test(low)
            ? 'offer'
            : /\b(?:sorry|apolog(?:y|i[sz]e|i[sz]ed|i[sz]ing|ies)|forgive|forgiveness|regret|my\s+mistake|make\s+(?:it|this)\s+right)\b/.test(low)
                ? 'apology'
                : /\b(?:threat|kill|hurt|liar|stupid|idiot|shut|hate|wrong|fool)\b/.test(low)
                    ? 'challenge'
                    : /\b(?:joke|laugh|tease|funny|flirt|kiss|handsome|cute|dance|pose|riddle)\b/.test(low)
                        ? 'joke'
                        : 'remark';
    const intents = FOLLOW_INTENTS[kind];
    const conversation = Number(state.adventure?.counters?.talk) || 0;
    const seed = stringHash(`${npc}|${place}|${role}|${talk.turn}|${conversation}|${talk.exchange}|${text}`);
    const intent = intents[(seed + talk.exchange) % intents.length];
    const values = { name, place, role };
    return {
        id: `follow-${conversation}-${talk.exchange}`,
        kind: 'ask',
        order: 2,
        label: clip(fill(intent.label, values), TALK_LABEL.max),
        keys: keysOf(intent.label),
        gist: clip(fill(intent.gist, values), TALK_GIST_MAX),
        once: true,
        root: true,
    };
}

function stockTopics(state, world, npc, name, hiddenLeads, partner) {
    const member = castMember(world, npc);
    // An invited character's role in a kamige says how they were invited, not what they do in the story.
    const invited = state.kamige && ['starter', 'guest'].includes(member?.role);
    const role = clip((!invited && member?.role) || 'local', 60);
    const out = [{
        id: 'ask-here',
        kind: 'ask',
        order: 3,
        label: `Ask ${name} what is going on here`,
        keys: ['what', 'going', 'happening', 'news', 'here', 'trouble', 'wrong'],
        gist: `${name} tells you what any ${role} round here could: the trouble is real, people are frightened, and nobody wants to be first to say so.`,
        opens: hiddenLeads,
        root: true,
    }];
    if (partner) {
        const table = partner.role === 'narrator';
        out[0].once = false;
        out[0].label = `Ask ${name} what stands out about this place`;
        out[0].gist = table ? `${name} recaps the scene for you at the table.` : `${name} goes over what the two of you have seen so far.`;
        const lock = openLock(state);
        if (lock?.routes?.skill) {
            out.push({
                id: `solve-${lock.id}`, kind: 'ask', order: 1, root: true, once: false,
                label: clip(`Talk through the lead: ${lock.def.title}`, TALK_LABEL.max),
                keys: ['solve', 'through', 'lead', ...keysOf(lock.def.title)],
                check: lock.routes.skill, route: true,
                gist: `Talking it through with ${name}, you work out how to proceed. ${lock.def.steps[lock.lockIndex].reveal}`,
                failGist: `You talk it through with ${name}, but the answer still eludes you.`,
            });
        }
        const canWarm = partnerCanReceiveGift(state, partner);
        for (const [id, entry] of Object.entries(state.adventure?.puzzles ?? {})) {
            const def = entry?.def;
            if (!def || entry.status !== 'open' || def.holder?.npc === npc) continue;
            const fact = list(def.steps).flatMap(step => list(step?.effects)).find(effect => effect?.type === 'fact.reveal')?.id;
            if (!fact) continue;
            out.push({
                id: `tell-${id}`,
                kind: 'tell',
                order: 2,
                label: clip(`Tell ${name} what you have learned`, TALK_LABEL.max),
                keys: ['learned', 'learnt', 'know', 'heard', 'found', 'truth', 'tell', ...keysOf(def.title)],
                when: { fact },
                effects: canWarm ? [{ type: 'npc.disposition', npc, value: 1 }] : [],
                gist: table
                    ? `${name} nods across the table and notes how the pieces fit together.`
                    : `${name} listens closely, piecing what you found together with you.`,
                root: true,
            });
            break;
        }
    }
    const fact = !partner && pressFact(state, world, npc, name);
    if (fact) {
        out.push({
            id: 'press',
            kind: 'ask',
            order: 4,
            label: `Press ${name} for what they are not saying`,
            keys: ['hiding', 'secret', 'truth', 'press', 'really', 'saying', 'lying'],
            check: { skills: [...SOCIAL_SKILLS], band: 'standard', risk: 'low' },
            effects: [{ type: 'fact.reveal', id: fact.id }],
            gist: clip(`${name} glances round, then lowers their voice. '${fact.text}'`, TALK_GIST_MAX),
            failGist: `${name} folds their arms and changes the subject.`,
            root: true,
        });
    }
    const location = list(world?.sealed?.locations).find(entry => entry.id === state?.scene?.location);
    const place = clip(state?.scene?.title || location?.name || 'this place', 60);
    const values = { name, place, role };
    const talk = state.adventure?.talk?.npc === npc ? state.adventure.talk : null;
    const conversation = Number(state.adventure?.counters?.talk) || 0;
    const seed = stringHash(`${npc}|${place}|${role}|${talk?.turn ?? state.turn}`);
    const shift = conversation * 2 + (partner ? Number(talk?.exchange) || 0 : 0);
    const contextual = BANTER.filter(entry => entry.contextual);
    const chosen = [];
    if (contextual.length) chosen.push(contextual[((seed % contextual.length) + shift) % contextual.length]);
    for (let step = 0; chosen.length < BANTER_PER_PERSON && step < BANTER.length * 2; step += 1) {
        const banter = BANTER[(((seed >>> 1) + shift + 1 + step) % BANTER.length + BANTER.length) % BANTER.length];
        if (!chosen.includes(banter)) chosen.push(banter);
    }
    for (const banter of chosen) {
        out.push({
            id: banter.id,
            kind: 'banter',
            order: 5,
            label: clip(fill(banter.label, values), TALK_LABEL.max),
            keys: [...banter.keys],
            gist: clip(fill(banter.gist, values), TALK_GIST_MAX),
            once: !partner,
            root: true,
        });
    }
    const follow = followUpFor(state, npc, name, role, place, talk);
    if (follow) out.push(follow);
    return out;
}

/**
 * Everything one person can talk about (bk.dialogue/1): lines built from the
 * leads they hold, stock asks, a checked press for a hidden fact, two banter
 * lines and Leave. Server only.
 */
export function dialogueFor(state, world, npc) {
    const partner = state.adventure?.talk?.npc === npc ? state.adventure.talk.partner : null;
    const name = partner?.name ?? npcName(world, npc);
    const leads = leadTopics(state, npc, name);
    const hiddenLeads = leads.filter(topic => topic.lead && !topic.root).map(topic => topic.id);
    // A scene written ahead has its own words: the stock small talk would not fit its people.
    const quiet = state.kamige && scripted(state, world) && castMember(world, npc);
    const stock = quiet ? [] : stockTopics(state, world, npc, name, hiddenLeads, partner);
    const topics = [...sceneTopics(state, world, npc), ...leads, ...stock].map(topic => ({
        effects: [],
        opens: [],
        closes: [],
        once: true,
        ...topic,
    }));
    topics.push({ id: 'leave', kind: 'leave', order: 9, label: `Say goodbye to ${name}`, keys: ['bye', 'goodbye', 'leave', 'farewell'], effects: [], opens: [], closes: [], once: false, root: true, gist: '' });
    return { schema: DIALOGUE_SCHEMA, npc, name, topics };
}

function spentTopics(state, npc) {
    const talk = state.adventure?.talk?.npc === npc ? state.adventure.talk : null;
    return new Set([...list(state.adventure?.topics?.[npc]?.spent), ...list(talk?.spent)]);
}

/** Every line the person would take now, best first, Leave not included. */
export function availableTopics(state, world, npc) {
    if (!state?.adventure) return [];
    const talk = state.adventure.talk?.npc === npc ? state.adventure.talk : null;
    const spent = spentTopics(state, npc);
    const base = dialogueFor(state, world, npc).topics;
    const live = state.choices?.liveTopics;
    let topics = base;
    if (live && talk && live.npc === npc && live.exchange === talk.exchange && Array.isArray(live.topics)) {
        const replacements = new Map(live.topics.map(topic => [topic.id, topic]));
        const merged = base.map(topic => replacements.get(topic.id) ?? topic);
        for (const topic of live.topics) {
            if (!merged.some(entry => entry.id === topic.id)) merged.push(topic);
        }
        topics = merged;
    }
    return topics
        .filter(topic => topic.kind !== 'leave' && !spent.has(topic.id))
        .filter(topic => topic.root || list(talk?.open).includes(topic.id))
        .filter(topic => !topic.when || evaluateCondition(topic.when, state))
        .sort((a, b) => a.order - b.order);
}

/** The lines offered now: at most TOPICS_OFFERED_MAX, then Leave on its own card. */
export function offerTopics(state, world, npc) {
    return availableTopics(state, world, npc).slice(0, TOPICS_OFFERED_MAX);
}

/** Patience is 3 plus the person's disposition, kept to 2..5. */
export function startPatience(state, npc, partner = null, travellingDisposition = null) {
    const activePartner = partner ?? (state?.adventure?.talk?.npc === npc ? state.adventure.talk.partner : null);
    const disposition = state?.npcs?.[npc]
        ? (Number(state.npcs[npc].disposition) || 0)
        : travellingDisposition ?? partnerDisposition(state, npc, activePartner);
    return clamp(PATIENCE.base + disposition, PATIENCE.min, PATIENCE.max);
}

/** Whether the hero can open a conversation with this person now. */
export function canTalkTo(state, world, npc) {
    const person = castMember(world, npc);
    if (!state?.adventure || !person || !localWillTalk(state.npcs?.[npc])) return false;
    const travelling = person.houseFace && state.party?.members?.[npc]?.health?.now > 0
        && [...(state.party.active ?? []), ...(state.party.reserve ?? [])].includes(npc);
    return Boolean(travelling || state.scene?.npcsPresent?.includes(npc));
}

/** The local's own refusal and living status, independently of scene presence. */
export function localWillTalk(record) {
    return Boolean(record && record.alive !== false && (Number(record.disposition) || 0) > DISPOSITION_MIN);
}

// --------------------------------------------------------------- the cards

function effectCtx(state, game) {
    return {
        seed: game.seed,
        campaignId: game.campaignId,
        turn: state.turn,
        world: game.world,
        tierId: game.tierId,
        noSecondWind: true,
        signature: signatureFor(game.signatureId ?? 'none'),
    };
}

function sealCtx(state, game, index) {
    return {
        state,
        world: game.world,
        tierId: game.tierId,
        lengthId: game.lengthId,
        turn: state.turn,
        set: 0,
        index,
        seed: game.seed,
        campaignId: game.campaignId,
        consumables: CONSUMABLES,
        signature: signatureFor(game.signatureId ?? 'none'),
    };
}

/**
 * The 'Talk: <name>' chips that ride beside the exploration set, one per
 * person present with something to say, as the encounter card does.
 */
export function talkCards(state, game, set = 0) {
    if (!state?.adventure || state.status !== 'active' || (state.mode && state.mode !== 'exploration')) return [];
    const cards = [];
    const local = state.scene?.npcsPresent ?? [];
    const linked = list(game.world?.sealed?.cast).filter(person => person.houseFace).map(person => person.id);
    for (const npc of new Set([...linked, ...local])) {
        if (cards.length >= TALK_ROW_MAX) break;
        // The Game Master's chip comes from offeredTalks, bonded or not.
        if (npc === GM_AVATAR_ID || !canTalkTo(state, game.world, npc)) continue;
        const topics = availableTopics(state, game.world, npc).filter(topic => topic.kind !== 'banter' || topic.scene);
        const person = linked.includes(npc) ? castMember(game.world, npc) : null;
        if (!topics.length && (!person || state.kamige)) continue;
        const name = person?.name ?? (state.kamige ? calledBy(npcName(game.world, npc)) : shortName(npcName(game.world, npc)));
        const label = person && person.houseFace === game.gm?.id ? `${name} (GM)` : name;
        cards.push(talkCard(`t${state.turn}s${set}k${cards.length}`, npc, label, topics.some(topic => topic.kind === 'tell' || Boolean(topic.scene)), state));
    }
    return cards;
}

function talkCard(id, npc, name, fresh, state, role) {
    return {
        id,
        text: state.kamige ? `Talk to ${name}` : `Talk: ${name}`,
        kind: 'talk',
        npc,
        skill: null,
        band: null,
        risk: 'low',
        stakes: [],
        reward: [],
        target: null,
        chance: null,
        modifiers: [],
        talk: { npc, new: fresh, ...(role ? { role } : {}) },
    };
}

// Add these to the stored local offers at read and pick time. Old saves
// immediately get the same choices without rerolling or rewriting a turn.
export function offeredTalks(state, game) {
    const cards = [...(state.choices?.talks ?? [])];
    if (state.choices?.finale || (state.mode && state.mode !== 'exploration')) return cards;
    // Nobody is taken aside while a hearing or a question is open.
    if (state.kamige?.testimony || state.choices?.deduction) return cards;
    for (const person of talkPartners(state, game)) {
        if (cards.some(card => card.npc === person.id)) continue;
        const scene = state.kamige ? availableTopics(state, game.world, person.id) : [];
        // A scene written ahead gives its own people their words, or none.
        if (state.kamige && castMember(game.world, person.id) && !scene.length) continue;
        const label = state.kamige ? calledBy(person.name) : shortName(person.name);
        const name = person.role === 'companion' ? label : `${label} (GM)`;
        cards.push(talkCard(`t${state.turn}s${state.choices?.set ?? 0}p${person.id}`, person.id, name, scene.some(topic => Boolean(topic.scene)), state, person.role));
    }
    return cards;
}

function bestSkill(sheet, skills) {
    const known = skills.filter(skill => Object.hasOwn(SKILLS, skill));
    return [...known].sort((a, b) => skillRating(sheet, b) - skillRating(sheet, a))[0] ?? 'persuade';
}

/** One line as a card; a checked line is sealed like any choice, with talk rows. */
export function lineCard(state, game, topic, index, id) {
    const talk = state.adventure.talk;
    const card = {
        id,
        text: topic.label,
        kind: topic.kind,
        skill: null,
        band: null,
        risk: 'low',
        stakes: [],
        reward: [],
        target: null,
        chance: null,
        modifiers: [],
        npc: talk.npc,
        source: 'dialogue',
        line: { topic: topic.id, new: topic.kind === 'tell' },
    };
    if (!topic.check) return card;
    if (topic.route) {
        const [skill] = routeCards(state, game, openLock(state));
        return { ...skill, id, text: topic.label, kind: topic.kind, npc: talk.npc, source: card.source, line: card.line };
    }
    const ctx = sealCtx(state, game, index);
    const proposal = {
        text: topic.label,
        skill: bestSkill(state.sheet, list(topic.check.skills)),
        band: topic.check.band,
        risk: topic.check.risk,
        stakes: ['relationship'],
        reward: [],
        kind: 'act',
        npc: talk.npc,
    };
    const sealed = sealChoice(proposal, ctx);
    const won = clone(topic.effects);
    return {
        ...card,
        skill: sealed.skill,
        band: sealed.band,
        risk: sealed.risk,
        stakes: sealed.stakes,
        target: sealed.target,
        chance: sealed.chance,
        modifiers: sealed.modifiers,
        sealed: {
            criticalSuccess: won,
            success: clone(won),
            partial: [...clone(won), ...partialCost(proposal, ctx)],
            failure: stakeCost('relationship', proposal, false, ctx),
            criticalFailure: stakeCost('relationship', proposal, true, ctx),
        },
        ...(sealed.edge ? { edge: sealed.edge } : {}),
    };
}

/** The lines on offer in a conversation, as a choices.offered event with source 'dialogue'. */
export function dialogueOffer(state, game, { include = null } = {}) {
    const talk = state.adventure.talk;
    const name = talk.partner?.name ?? npcName(game.world, talk.npc);
    const prefix = `t${state.turn}d${talk.exchange}`;
    // `include` puts one more open line on offer, in the last place when all are taken.
    const open = availableTopics(state, game.world, talk.npc);
    const wanted = open.findIndex(topic => topic.id === include);
    const places = open.map((_, index) => index).slice(0, TOPICS_OFFERED_MAX);
    if (wanted >= places.length) places.splice(TOPICS_OFFERED_MAX - 1, 1, wanted);
    const cards = places.map(index => lineCard(state, game, open[index], index, `${prefix}l${index}`));
    cards.push({
        id: `${prefix}x`,
        text: `Say goodbye to ${name}`,
        kind: 'leave',
        skill: null,
        band: null,
        risk: 'low',
        stakes: [],
        reward: [],
        target: null,
        chance: null,
        modifiers: [],
        npc: talk.npc,
        source: 'dialogue',
        line: { topic: 'leave', new: false },
    });
    return event('choices.offered', state.turn, { turn: state.turn, set: 0, source: 'dialogue', finale: false, choices: cards });
}

// ------------------------------------------------------------- the talking

/**
 * Starts a conversation, the way an encounter starts: the Talk chip is locked
 * (one conversation is one turn, so the turn's ticks land now), then
 * dialogue.started and the first lines. No narration job runs until it ends.
 */
export function startTalk(state, game, card, say) {
    const partner = talkPartners(state, game).find(person => person.id === card.npc);
    if (!partner && !canTalkTo(state, game.world, card.npc)) throw new PlayError(409, 'cannot_talk', 'They are in no state to talk now.');
    const ctx = effectCtx(state, game);
    const events = [event('choice.locked', state.turn, {
        turn: state.turn,
        set: state.choices.set,
        choiceId: card.id,
        spokenDialogue: say.spoken,
        speechGuard: say.speechGuard,
        noRoll: true,
        talk: clone(card),
    })];
    const ticks = turnTickEffects(state, { tierId: game.tierId, lengthId: game.lengthId, signature: ctx.signature });
    let killedBy = null;
    if (ticks.length) {
        const resolved = resolveEffects(state, ticks, { ...ctx, noSecondWind: false });
        killedBy = resolved.killedBy;
        if (resolved.effects.length) events.push(event('effects.applied', state.turn, { effects: resolved.effects, stage: 'outcome' }));
        events.push(...resolved.events.map(entry => event(entry.type, state.turn, entry.data)));
    }
    let after = applyPreview(state, events, game.at);
    const ending = evaluateEnding(after, game.world, { signatureId: game.signatureId ?? 'none', killedBy, finale: null, check: null });
    if (ending) {
        const tail = event('ending.triggered', state.turn, { ...ending, at: game.at ?? null });
        events.push(tail);
        return { duplicate: false, events, ruling: null, after: applyPreview(after, [tail], game.at), dialogue: null };
    }
    const started = event('dialogue.started', state.turn, { npc: card.npc, ...(partner ? { partner } : {}), patience: startPatience(after, card.npc, partner), open: [], turn: state.turn });
    events.push(started);
    after = applyPreview(after, [started], game.at);
    const offer = dialogueOffer(after, game);
    events.push(offer);
    after = applyPreview(after, [offer], game.at);
    return {
        duplicate: false,
        events,
        ruling: null,
        after,
        dialogue: { npc: card.npc, started: true, patience: after.adventure.talk.patience },
    };
}

function drawRoll(state, game, slot, draws) {
    const committed = game.committedDraws?.[`${state.turn}:${slot}`] ?? null;
    if (committed && Number.isInteger(committed.roll)) {
        draws.family = true;
        draws.source ??= committed.sourceRunId ?? null;
        return committed.roll;
    }
    return rollFor(game.seed, game.campaignId, state.turn, slot);
}

function checkedRoll(state, game, card, choiceId, slot) {
    const draws = { family: false, source: null };
    let roll = drawRoll(state, game, slot, draws);
    const edge = activeEdge(state);
    let pair = null;
    if (edge) {
        const slots = [slot, `${slot}:b`];
        const rolls = [roll, drawRoll(state, game, slots[1], draws)];
        const keep = EDGE_KEEP[edge];
        roll = keep === 'lower' ? Math.min(...rolls) : Math.max(...rolls);
        pair = { slots, rolls, keep };
    }
    const tier = TIERS[game.tierId];
    const outcome = bkOutcome(roll, card.target, tier);
    const check = buildCheckRecord({
        sheet: state.sheet,
        skill: card.skill,
        target: card.target,
        modifiers: card.modifiers,
        roll,
        tier,
        ...(pair ? { dice: pair.rolls, edge } : {}),
    });
    const data = {
        turn: state.turn,
        choiceId,
        slot,
        roll,
        target: card.target,
        outcome,
        skill: card.skill,
        fallback: false,
        ...(check ? { check } : {}),
        ...(pair ? { pair } : {}),
        ...(draws.family ? { familyDraw: true, ...(draws.source ? { sourceRunId: draws.source } : {}) } : {}),
    };
    return { roll, outcome, check, event: event('roll.resolved', state.turn, data) };
}

function pick(lines, state, name) {
    const n = (state.adventure?.talk?.exchange ?? 0) + (state.adventure?.counters?.talk ?? 0);
    return fill(lines[n % lines.length], { name });
}

/**
 * How a conversation goes on after one exchange: it ends when patience runs
 * out, when a lead was solved, or when nothing is left to say; otherwise the
 * next lines are offered. A campaign ending mid-talk closes the talk first.
 */
function closeOrOffer(events, after, game, { solved = false } = {}) {
    let state = after;
    const push = batch => {
        events.push(...batch);
        state = applyPreview(state, batch, game.at);
    };
    const ending = evaluateEnding(state, game.world, { signatureId: game.signatureId ?? 'none', killedBy: null, finale: null, check: null });
    const talk = state.adventure.talk;
    let reason = null;
    if (ending) reason = 'left';
    else if (talk.patience <= 0) reason = 'patience';
    else if (solved) reason = 'solved';
    else if (!availableTopics(state, game.world, talk.npc).length) reason = 'left';
    if (ending) push([event('dialogue.ended', state.turn, { reason, ...(state.kamige ? { answered: true } : {}) }), event('ending.triggered', state.turn, { ...ending, at: game.at ?? null })]);
    else if (reason) push(endEvents(state, game, { reason, ...(state.kamige ? { answered: true } : {}) }));
    else push([dialogueOffer(state, game)]);
    return { after: state, ended: reason };
}

/**
 * The end of a conversation; when what was said filled the act's goal, the
 * act completes with it, as a battle's last round does.
 */
function endEvents(state, game, data) {
    if (state.kamige) return endSceneTalk(state, game, data);
    const ended = event('dialogue.ended', state.turn, data);
    const after = applyPreview(state, [ended], game.at);
    return actCompletes(after) ? [ended, ...actCompletionEvents(after, game.world)] : [ended];
}

// In a kamige a talk that ran out of patience still hands over what the scene
// needed, in short, and may be the last thing its scene waited for.
function endSceneTalk(state, game, data) {
    const cut = data.reason === 'patience' ? cutShort(state, game.world, state.adventure.talk.npc) : { ids: [], gists: [], effects: [] };
    const ended = event('dialogue.ended', state.turn, { ...data, ...(cut.ids.length ? { cut: cut.ids, summary: cut.gists } : {}) });
    const { events, after } = afterTalk(applyPreview(state, [ended], game.at), game, cut, (at, effects) => resolveEffects(at, effects, effectCtx(at, game)).effects);
    const done = actCompletes(after) ? actCompletionEvents(after, game.world) : [];
    return [ended, ...events, ...done];
}

function speakingGm(talk, game) {
    return ['avatar', 'narrator'].includes(talk.partner?.role) ? game.gm : null;
}

function quickReply(talk, game, text, outcome) {
    const gm = speakingGm(talk, game);
    return gm ? enforceHouseVoiceOnText(text, gm, { ensureKaomoji: true, outcome }) : text;
}

function replyContext(state, game, topic, { outcome = null, won = true } = {}) {
    const talk = state.adventure.talk;
    const member = castMember(game.world, talk.npc);
    const name = talk.partner?.name ?? npcName(game.world, talk.npc);
    const gm = speakingGm(talk, game);
    const travelling = talk.partner?.role === 'companion';
    const local = state.kamige && member && state.npcs?.[talk.npc];
    const card = !gm && (travelling || local)
        ? game.cast?.members?.find(entry => entry.id === talk.npc && (entry.role === 'starter' || entry.role === 'guest'))
        : null;
    const profile = card && [card.description, card.personality, card.voiceSample].filter(Boolean).join('\n');
    return {
        npc: talk.npc,
        name,
        role: talk.partner?.role ?? String(member?.role ?? ''),
        ...(profile ? travelling ? { companion: profile } : { invited: profile } : {}),
        ...(member?.storyVoice ? { storyVoice: member.storyVoice } : {}),
        ...(gm ? { gm } : {}),
        disposition: state.npcs?.[talk.npc]
            ? (Number(state.npcs[talk.npc].disposition) || 0)
            : partnerDisposition(state, talk.npc, talk.partner),
        place: String(state.scene?.title ?? ''),
        line: topic.label,
        kind: topic.kind,
        outcome,
        won,
        gist: won ? topic.gist : topic.failGist ?? `${name} does not take it well.`,
    };
}

/**
 * One exchange: the line, its roll when it is checked (a grand roll, with an
 * Edge or Setback when one is held), what it gives, any lead step it moves on,
 * the reply, and then the next lines or the end of the talk.
 */
export function talkExchange(state, game, topic, { card = null, choiceId = null, typed = null, spoken = null } = {}) {
    const talk = state.adventure.talk;
    if (topic.kind === 'leave') {
        const ended = endEvents(state, game, { reason: 'left', ...(choiceId ? { choiceId } : {}) });
        return {
            duplicate: false,
            events: ended,
            ruling: null,
            after: applyPreview(state, ended, game.at),
            dialogue: { npc: talk.npc, topic: 'leave', kind: 'leave', cost: 0, outcome: null, reply: null, ended: 'left' },
        };
    }
    const sealedCard = card ?? (topic.check ? lineCard(state, game, topic, 7, `t${state.turn}d${talk.exchange}typed`) : null);
    const cost = TALK_COSTS[topic.kind] ?? 0;
    const lineEvent = event('dialogue.line', state.turn, {
        topic: topic.id,
        kind: topic.kind,
        label: topic.label,
        cost,
        opens: [],
        closes: list(topic.closes),
        once: topic.once !== false,
        ...(choiceId ? { choiceId } : {}),
        ...(typed ? { typed: String(typed).slice(0, FREE_ACTION_MAX_CHARS) } : {}),
        ...(spoken ? { spoken: spoken.slice(0, FREE_ACTION_MAX_CHARS) } : {}),
    });
    const events = [lineEvent];
    let rolled = null;
    if (sealedCard?.sealed && Number.isInteger(sealedCard.target)) {
        rolled = checkedRoll(state, game, sealedCard, choiceId ?? sealedCard.id, `talk:${talk.exchange + 1}`);
        events.push(rolled.event);
    }
    const won = !rolled || WON.has(rolled.outcome);
    if (won && list(topic.opens).length) lineEvent.data.opens = [...topic.opens];
    let after = applyPreview(state, events, game.at);
    const add = batch => {
        events.push(...batch);
        after = applyPreview(after, batch, game.at);
    };
    if (topic.lead && won && after.adventure.puzzles?.[topic.lead]?.status === 'hidden') {
        add([event('puzzle.found', state.turn, { id: topic.lead, turn: state.turn })]);
    }
    const rows = rolled ? sealedCard.sealed[outcomeKey(rolled.outcome)] ?? [] : list(topic.effects);
    const resolved = resolveEffects(after, clone(rows), effectCtx(after, game));
    const batch = [];
    if (resolved.effects.length) batch.push(event('effects.applied', state.turn, { stage: 'dialogue', effects: resolved.effects }));
    batch.push(...resolved.events.map(entry => event(entry.type, state.turn, entry.data)));
    if (batch.length) add(batch);
    let solved = false;
    if (topic.route && sealedCard && rolled) {
        const progress = leadOutcomeEvent(after, sealedCard, rolled.outcome);
        add([progress]);
        solved = progress.data.solved === true;
    }
    if (topic.step && won) {
        const match = matchTrigger(after, { type: 'line', npc: talk.npc, topic: topic.id });
        if (match) {
            const moved = progressEvents(after, game, match, 'line', { stage: 'dialogue' });
            events.push(...moved.events);
            after = moved.after;
            solved = moved.events.some(entry => entry.type === 'puzzle.advanced' && entry.data?.solved === true);
        }
    }
    // The authored gist goes on the record with the line; a Written reply follows it (service.js).
    const replyCtx = replyContext(state, game, topic, { outcome: rolled?.outcome ?? null, won });
    const reply = (won && scriptedReply(state, game.world, topic.id)) || { text: quickReply(talk, game, replyCtx.gist, replyCtx.outcome), source: 'gist' };
    add([event('dialogue.replied', state.turn, { topic: topic.id, ...reply, exchange: talk.exchange + 1 })]);
    const closed = closeOrOffer(events, after, game, { solved });
    const ruling = rolled ? {
        turn: state.turn,
        choiceId: choiceId ?? sealedCard.id,
        skill: sealedCard.skill,
        roll: rolled.roll,
        target: sealedCard.target,
        outcome: rolled.outcome,
        line: formatRuling({ action: topic.label, skillLabel: SKILLS[sealedCard.skill]?.label ?? 'Fate', roll: rolled.roll, target: sealedCard.target, outcome: rolled.outcome }),
        effects: resolved.effects,
        ...(rolled.check ? { check: publicCheck(rolled.check) } : {}),
    } : null;
    return {
        duplicate: false,
        events,
        ruling,
        after: closed.after,
        dialogue: {
            npc: talk.npc,
            topic: topic.id,
            kind: topic.kind,
            cost,
            outcome: rolled?.outcome ?? null,
            reply,
            ended: closed.ended,
            replyCtx,
        },
    };
}

/** A typed line or spoken remark that matched no preset card: zero patience cost, keeps player text verbatim and asks the NPC to respond in character. */
function freeTalkExchange(state, game, typed, spoken) {
    const talk = state.adventure.talk;
    const line = String(typed ?? '').trim().slice(0, FREE_ACTION_MAX_CHARS);
    const replyCtx = replyContext(state, game, {
        label: line, kind: 'free',
        gist: 'Respond naturally in character to what the player just said, without revealing hidden secrets or changing puzzle state.',
    });
    const fallback = quickReply(talk, game, `${replyCtx.name} listens carefully and answers you in character.`);
    const events = [
        event('dialogue.line', state.turn, {
            topic: 'free', kind: 'free', label: '', cost: 0, opens: [], closes: [], once: false, typed: line,
            ...(spoken ? { spoken: spoken.slice(0, FREE_ACTION_MAX_CHARS) } : {}),
        }),
        event('dialogue.replied', state.turn, { topic: 'free', text: fallback, source: 'gist', exchange: talk.exchange + 1 }),
    ];
    const closed = closeOrOffer(events, applyPreview(state, events, game.at), game);
    return {
        duplicate: false,
        events,
        ruling: null,
        after: closed.after,
        dialogue: { npc: talk.npc, topic: 'free', kind: 'free', cost: 0, outcome: null, reply: { text: fallback, source: 'gist' }, ended: closed.ended, replyCtx },
    };
}

/** Lines a typed action may name, for the Adjudicator: every line available now, then Leave. */
export function typedTopics(state, world) {
    const talk = state?.adventure?.talk;
    if (!talk) return [];
    const leave = dialogueFor(state, world, talk.npc).topics.find(topic => topic.kind === 'leave');
    return [...availableTopics(state, world, talk.npc), leave];
}

/**
 * The line a typed action means: the topic id the Adjudicator named when it
 * is one of the lines available; if the Adjudicator explicitly chose no card
 * ({ topic: null }), never hijack the player's line with a keyword guess.
 * Offline fallback requires a strong match (exact label or >= 2 matching keys).
 */
export function matchTypedTopic(state, world, rawText, adjudication = null) {
    const topics = typedTopics(state, world);
    const trimmed = String(rawText ?? '').trim().toLowerCase();
    const exact = topics.find(topic => String(topic?.label ?? '').trim().toLowerCase() === trimmed);
    // In a kamige a line's own words are that line, whatever the model made of them.
    if (exact && state.kamige) return exact;
    if (adjudication && Object.prototype.hasOwnProperty.call(adjudication, 'topic')) {
        if (adjudication.topic === null) return null;
        return typeof adjudication.topic === 'string'
            ? (topics.find(topic => topic.id === adjudication.topic) ?? null)
            : null;
    }
    if (exact) return exact;
    const rawWords = words(rawText);
    const said = new Set(rawWords);
    const normalised = rawWords.join(' ');
    const hasLabelPhrase = label => {
        const parts = words(label);
        if (parts.length < 3) return false;
        for (let i = 0; i <= parts.length - 3; i += 1) {
            const phrase = parts.slice(i, i + 3).join(' ');
            if (normalised.includes(phrase)) return true;
        }
        return false;
    };
    let best = null;
    let score = 0;
    for (const topic of topics) {
        if (topic.kind === 'leave') {
            if (rawWords.length <= 4 && list(topic.keys).some(entry => said.has(String(entry).toLowerCase()))) {
                return topic;
            }
            continue;
        }
        const meaningful = new Set([...list(topic.keys), ...keysOf(topic.label)]
            .map(entry => String(entry).toLowerCase())
            .filter(entry => entry.length >= 4 && !STOP_WORDS.has(entry)));
        const hits = [...meaningful].filter(entry => said.has(entry)).length;
        const phraseMatch = hasLabelPhrase(topic.label) ? 3 : 0;
        const total = Math.max(hits >= 2 ? hits : 0, phraseMatch);
        if (total > score) {
            best = topic;
            score = total;
        }
    }
    return best;
}

/** An owned item a typed action names, and whether it hands it over or only shows it. */
export function typedItem(state, rawText) {
    const said = new Set(words(rawText));
    const carried = [...list(state.sheet?.inventory), ...list(state.adventure?.pockets)];
    const item = carried.find(entry => typeof entry?.key === 'string' && keysOf(entry.name).some(word => said.has(word)));
    if (!item) return null;
    return { itemKey: item.key, name: item.name, verb: ['give', 'hand', 'offer'].some(word => said.has(word)) ? 'give' : 'show' };
}

/** Whether these events or effect rows would move a meter, a bond or somebody's attitude. */
function movesBond(effects) {
    return effects.some(effect => BOND_EFFECTS.has(effect?.type));
}

const effectsIn = events => events.flatMap(entry => (entry.type === 'effects.applied' ? list(entry.data.effects) : []));

/**
 * Whether a line could change how somebody feels, however its roll went.
 * Only asked about, never played: the check is taken off and the result thrown away.
 */
function lineMovesBond(state, game, topic) {
    if (topic.kind === 'leave') return false;
    const sealed = topic.check ? lineCard(state, game, topic, 7, 'asked').sealed : null;
    if (movesBond([...list(topic.effects), ...Object.values(sealed ?? {}).flatMap(list)])) return true;
    return movesBond(effectsIn(talkExchange(state, game, { ...topic, check: undefined }).events));
}

/**
 * The answer to typed words that mean something which moves a bond in a
 * kamige: nothing happens and nothing is used up, and the player is shown
 * what to press instead. A line that was not on offer is put there first.
 */
function pointTo(state, game, { topic = null, item = null }) {
    const npc = state.adventure.talk.npc;
    const onOffer = offered => (offered ?? []).find(card => card.line?.topic === topic?.id && card.source === 'dialogue');
    const events = topic && !onOffer(state.choices?.offered) ? [dialogueOffer(state, game, { include: topic.id })] : [];
    const after = applyPreview(state, events, game.at);
    const pointed = topic
        ? { choiceId: onOffer(after.choices.offered).id, text: `That sounds like '${topic.label}'. Press that line to say it. Typing it changes nothing.` }
        : { item: item.itemKey, verb: item.verb, text: `To ${item.verb} ${state.adventure.talk.partner?.name ?? npcName(game.world, npc)} '${item.name}', use it from Items. Typing it changes nothing.` };
    return {
        duplicate: false,
        events,
        ruling: null,
        after,
        dialogue: { npc, topic: topic?.id ?? item.verb, kind: topic?.kind ?? item.verb, cost: null, outcome: null, reply: null, ended: null, pointed },
    };
}

/**
 * A choice made while talking: a line card, Leave, a typed action, speech alone,
 * or both combined. `actOnItem` handles explicit Show/Give triggers.
 */
export function talkChoose(state, game, body, { actOnItem }) {
    const talk = state.adventure.talk;
    const rawFree = typeof body.freeAction === 'string' ? body.freeAction.trim() : '';
    const rawSay = typeof body.say === 'string' ? body.say.trim() : '';
    const hasChoiceId = typeof body.choiceId === 'string' && body.choiceId.trim().length > 0;
    const combined = rawFree && rawSay ? `${rawFree} "${rawSay}"` : (rawFree || (!hasChoiceId ? rawSay : ''));
    if (combined) {
        const topic = matchTypedTopic(state, game.world, combined, game.freeActionAdjudication ?? null);
        if (topic && state.kamige && lineMovesBond(state, game, topic)) return pointTo(state, game, { topic });
        if (topic) return talkExchange(state, game, topic, { typed: combined, spoken: rawSay });
        const named = rawFree ? typedItem(state, rawFree) : null;
        if (named) {
            if (named.verb === 'give' && talk.partner && !state.npcs?.[talk.npc] && !partnerCanReceiveGift(state, talk.partner)) {
                const line = `${talk.partner.name} cannot take items directly. Try showing it instead.`;
                const events = talkItemEvents(state, game, { verb: 'give', result: 'refused', line });
                return {
                    duplicate: false,
                    events,
                    ruling: null,
                    after: applyPreview(state, events, game.at),
                    dialogue: { npc: talk.npc, topic: 'give', kind: 'give', cost: TALK_COSTS['show-wrong'], outcome: null, reply: null, ended: null, item: { result: 'refused', line } },
                };
            }
            const acted = actOnItem(state, game, { requestId: null, verb: named.verb, itemKey: named.itemKey, npc: talk.npc });
            if (state.kamige && movesBond(effectsIn(acted.events))) return pointTo(state, game, { item: named });
            return {
                duplicate: false,
                events: acted.events,
                ruling: null,
                after: applyPreview(state, acted.events, game.at),
                dialogue: { npc: talk.npc, topic: named.verb, kind: named.verb, cost: null, outcome: null, reply: null, ended: null, item: acted.outcome },
            };
        }
        return freeTalkExchange(state, game, combined, rawSay);
    }
    const card = (state.choices?.offered ?? []).find(entry => entry.id === body.choiceId && entry.source === 'dialogue');
    if (!card) throw new PlayError(400, 'unknown_choice', 'That line is not on offer.');
    if (card.kind === 'leave') return talkExchange(state, game, { id: 'leave', kind: 'leave' }, { choiceId: card.id });
    const topic = availableTopics(state, game.world, talk.npc).find(entry => entry.id === card.line?.topic);
    if (!topic) throw new PlayError(409, 'line_spent', 'That has already been said.');
    return talkExchange(state, game, topic, { card, choiceId: card.id });
}

/** True when a repeated request names the line (or Leave) the talk already took. */
export function talkDuplicate(state, body) {
    const talk = state?.adventure?.talk;
    const last = state?.adventure?.lastTalk;
    const choiceId = typeof body?.choiceId === 'string' ? body.choiceId : null;
    const rawFree = typeof body?.freeAction === 'string' ? body.freeAction.trim() : '';
    const rawSay = typeof body?.say === 'string' ? body.say.trim() : '';
    const combined = rawFree && rawSay ? `${rawFree} "${rawSay}"` : (rawFree || (!choiceId ? rawSay : ''));
    const typed = combined.slice(0, FREE_ACTION_MAX_CHARS);
    if (talk) return Boolean((choiceId && talk.lastChoiceId === choiceId) || (typed && talk.lastTyped === typed));
    if (!last || state.phase === 'awaiting-choice') return false;
    return Boolean((choiceId && last.lastChoiceId === choiceId) || (typed && last.lastTyped === typed));
}

/**
 * What a Show or Give does inside a conversation, after the item rules
 * judged it: the right item at the right moment costs no patience, the wrong
 * one costs one and earns a refusal. Then the talk goes on or ends.
 */
export function talkItemEvents(state, game, { verb, result, line = null, solved = false }) {
    const talk = state.adventure?.talk;
    if (state.mode !== 'dialogue' || !talk || !ITEM_TALK_VERBS.has(verb)) return [];
    const name = talk.partner?.name ?? npcName(game.world, talk.npc);
    const right = result === 'matched' || result === 'applied';
    const cost = right ? TALK_COSTS['show-right'] : TALK_COSTS['show-wrong'];
    const text = right ? (line || `${name} takes a good look and nods.`) : result === 'refused' && line ? line : pick(REFUSE_ITEM, state, name);
    const events = [
        event('dialogue.line', state.turn, { topic: verb, kind: verb, label: '', cost, opens: [], closes: [], once: false }),
        event('dialogue.replied', state.turn, { topic: verb, text: clip(quickReply(talk, game, text), TALK_REPLY_MAX), source: 'gist', exchange: talk.exchange + 1 }),
    ];
    closeOrOffer(events, applyPreview(state, events, game.at), game, { solved });
    return events;
}

/** Names of lead items the hero has not got yet: a written reply may not name them. */
export function talkSecrets(state) {
    const carried = new Set([...list(state?.sheet?.inventory), ...list(state?.adventure?.pockets)].map(item => item?.key));
    return Object.values(state?.adventure?.puzzles ?? {})
        .filter(entry => entry?.def && entry.status !== 'solved')
        .flatMap(entry => list(entry.def.items).filter(item => !carried.has(item?.key)).map(item => String(item?.name ?? '')))
        .filter(Boolean);
}

/** One line for the narrator: who was talked to, what was said, how it ended. */
export function talkSummary(lastTalk, name = lastTalk?.npc) {
    if (!lastTalk?.npc) return '';
    name = lastTalk.partner?.name ?? name;
    // Every exchange, whole: the narrator retells the talk it was given.
    const said = list(lastTalk.log).map(entry => {
        const spokenWords = entry.spoken ? clip(entry.spoken, Infinity) : '';
        const typedWords = entry.typed ? clip(entry.typed, Infinity) : '';
        const asked = spokenWords
            ? `You: '${spokenWords}'${entry.label ? ` (meaning: ${clip(entry.label, Infinity)})` : ''}`
            : typedWords
                ? `You: '${typedWords}'${entry.label ? ` (meaning: ${clip(entry.label, Infinity)})` : entry.kind === 'muddle' ? ', which they did not follow' : ''}`
                : entry.label ? `You: '${clip(entry.label, Infinity)}'`
                    : entry.kind === 'muddle' ? 'You said something they did not follow' : `You tried to ${entry.kind} them something`;
        const answer = entry.reply ? ` Reply: '${clip(entry.reply, Infinity)}'` : '';
        return `${asked}${entry.outcome ? ` (${entry.outcome.toLowerCase()})` : ''}.${answer}`;
    });
    const why = { left: 'you said goodbye', patience: `${name} ran out of patience`, solved: 'it settled what you came for' }[lastTalk.reason] ?? 'it ended';
    const count = lastTalk.exchanges === 1 ? '1 exchange' : `${lastTalk.exchanges} exchanges`;
    const where = lastTalk.partner?.role === 'narrator' ? ' at the table, outside the story' : '';
    return clip(`You talked with ${name}${where} (${count}; ${why}). ${said.join(' ')}`, Infinity);
}
