// Special moments: a hug, a comfort, a celebration or a farewell with someone
// the story knows by name. Found in the narration the table already wrote, so
// spotting one costs nothing and works with or without a model. Drawing one is
// opt-in (table.moments) and capped per campaign.

import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';

export const MOMENT_ART_MAX = 3;
const SENTENCE_MAX = 240;
const WHO_MAX = 3;

const MOMENTS = [
    ['hug', 'A hug', /\b(?:hugs?|hugged|hugging|embrac(?:e|es|ed|ing)|(?:wraps?|wrapped|throws?|threw) (?:his|her|their|both) arms (?:around|round))\b/i],
    ['comfort', 'A moment of comfort', /\b(?:(?:squeezes?|squeezed|holds?|held|takes?|took) (?:his|her|their|your) hand|wip(?:e|es|ed) (?:away )?(?:the |a |your |his |her |their )?tears?|(?:rests?|rested|leans?|leaned) (?:her|his|their) head on)\b/i],
    ['celebrate', 'A celebration', /\b(?:cheers? (?:go(?:es)? up|erupts?|break out)|rais(?:e|es|ed) (?:a|their|his|her|your) (?:glass|mug|cup|tankard)|clink(?:s|ed)? (?:glasses|mugs|cups)|danc(?:e|es|ed|ing) (?:with|together))\b/i],
    ['farewell', 'A farewell', /\b(?:wav(?:e|es|ed) (?:goodbye|farewell)|(?:says?|said|bids?|bade) (?:a )?(?:goodbye|farewell))\b/i],
];

function plain(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function sentencesOf(turn) {
    const lines = Array.isArray(turn?.lines) && turn.lines.length
        ? turn.lines.filter(line => line?.tag === 'narrate').map(line => line.text)
        : [turn?.narration];
    return lines
        .map(plain)
        .filter(Boolean)
        .flatMap(text => text.match(/[^.!?]+[.!?]*/g) ?? [])
        .map(plain)
        .filter(Boolean);
}

function named(sentence, name) {
    const clean = plain(name);
    if (clean.length < 2) return false;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^\\p{L}])${escaped}(?:$|[^\\p{L}])`, 'iu').test(sentence);
}

/**
 * Finds the first special moment in one narrated turn.
 * people: [{ name, look, player }] (the player's hero carries player: true;
 * "you" in narration means them). A moment needs someone other than the hero.
 */
export function detectMoment(turn, people = []) {
    if (!Number.isInteger(turn?.n)) return null;
    const list = people.filter(person => plain(person?.name));
    for (const sentence of sentencesOf(turn)) {
        for (const [kind, caption, pattern] of MOMENTS) {
            if (!pattern.test(sentence)) continue;
            const others = list.filter(person => !person.player && named(sentence, person.name));
            if (!others.length) continue;
            const hero = list.find(person => person.player && (named(sentence, person.name) || /\byou\b/i.test(sentence)));
            const who = [...others, ...(hero ? [hero] : [])].slice(0, WHO_MAX)
                .map(person => ({ name: plain(person.name).slice(0, 80), look: plain(person.look).slice(0, 300) }));
            return {
                key: `t${turn.n}-${kind}`,
                kind,
                turn: turn.n,
                caption,
                sentence: sentence.slice(0, SENTENCE_MAX),
                who,
            };
        }
    }
    return null;
}

/** When this telling of a kamige began, or '' for a first one. Pictures older than that belong to another telling. */
export const momentsSince = campaign => campaign?.frozen?.restartedFrom?.restartedAt ?? '';

/** Whether a saved picture is a special moment drawn since then. */
export const drawnSince = (item, since = '') => Boolean(item?.moment?.key) && String(item.createdAt ?? '') >= since;

/** How many moment pictures a game may draw: three in a campaign, six in a kamige. */
export const momentLimit = state => (state?.kamige ? KAMIGE_TABLES.momentPictures : MOMENT_ART_MAX);

/** The moment a hearing's last statement breaks. The rules decided it, so no prose is searched. */
export function hearingMoment(state, world, people = []) {
    const verdict = state?.kamige?.verdict;
    if (verdict?.kind !== 'testimony' || verdict.breaks === undefined) return null;
    const def = (world?.sealed?.kamige?.testimonies ?? []).find(entry => entry.id === verdict.id);
    const sentence = plain(def?.contradictions?.[verdict.breaks]?.reveal);
    const speaker = (world?.sealed?.cast ?? []).find(member => member.id === def?.npc);
    if (!sentence || !speaker) return null;
    const shown = [people.find(person => plain(person?.name) === plain(speaker.name)) ?? { name: speaker.name }, people.find(person => person?.player)];
    return {
        key: `hearing-${def.id}`,
        kind: 'testimony',
        turn: state.turn,
        caption: 'The moment the account breaks',
        sentence: sentence.slice(0, SENTENCE_MAX),
        who: shown.filter(Boolean).map(person => ({ name: plain(person.name).slice(0, 80), look: plain(person.look).slice(0, 300) })),
    };
}

/** People the story can name: hero, Game Master, world cast, party and invited cast. */
export function momentPeople({ state, world, gm, persona, cast } = {}) {
    const people = [];
    const add = (name, look, player = false) => {
        const clean = plain(name);
        if (!clean || people.some(person => person.name.toLowerCase() === clean.toLowerCase())) return;
        people.push({ name: clean, look: plain(look), player });
    };
    add(state?.sheet?.name || persona?.name, persona?.description || state?.sheet?.look, true);
    add(gm?.displayName || gm?.name, gm?.look || gm?.description);
    for (const member of world?.sealed?.cast ?? []) add(member?.name, member?.look || member?.description || member?.role);
    for (const member of Object.values(state?.party?.members ?? {})) add(member?.name, member?.look || member?.role);
    for (const member of cast?.members ?? []) add(member?.name, member?.description);
    return people;
}
