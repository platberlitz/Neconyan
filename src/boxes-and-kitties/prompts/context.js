// Builds compiler input from a loaded campaign. Pure: reads state, writes
// nothing. Only what is on screen or already revealed reaches a prompt;
// sealed facts and cast the hero has not met stay out.

import { GM_AVATAR_ALIAS, avatarKnows } from '../rules/gm-avatar.js';
import { OUTCOMES } from '../rules/outcome.js';
import { ARCHETYPES, SKILLS, STATUSES } from '../rules/tables/v1.js';
import { plainNarration } from './narration-format.js';

const BAD_OUTCOMES = new Set([OUTCOMES.FAILURE, OUTCOMES.CRITICAL_FAILURE]);
const RECENT_TURNS = 2;

function humanise(key) {
    return String(key ?? 'item').replace(/[-_]+/g, ' ').trim();
}

function castById(world) {
    return new Map((world?.sealed?.cast ?? []).map(person => [person.id, person]));
}

function locationName(world, id) {
    return (world?.sealed?.locations ?? []).find(place => place.id === id)?.name ?? humanise(id);
}

function factText(world, id) {
    return (world?.sealed?.facts ?? []).find(fact => fact.id === id)?.text ?? '';
}

function effectLine(effect, ctx) {
    const { world, state } = ctx;
    const cast = castById(world);
    switch (effect?.type) {
        case 'health':
            if (effect.value < 0) return effect.value <= -5 ? 'The character is badly hurt.' : 'The character is hurt.';
            return effect.value > 0 ? 'The character recovers a little.' : '';
        case 'resolve':
            return effect.value < 0 ? 'The character\'s nerve frays.' : 'The character steadies.';
        case 'supplies':
            return effect.value < 0 ? 'Supplies run lower.' : 'The character finds supplies.';
        case 'doom':
            return effect.value > 0 ? 'Time is lost and the danger grows.' : 'The danger eases a little.';
        case 'objective':
            return effect.value > 0 ? 'Real progress towards the objective.' : '';
        case 'status.add':
            return `The character is now ${(STATUSES[effect.id]?.label ?? humanise(effect.id)).toLowerCase()}.`;
        case 'status.remove':
            return `The character is no longer ${(STATUSES[effect.id]?.label ?? humanise(effect.id)).toLowerCase()}.`;
        case 'item.add':
            return `The character gains ${effect.item?.name ?? humanise(effect.item?.key)}.`;
        case 'item.lose':
            return `The ${itemName(state, effect.key)} is lost for good.`;
        case 'item.damage':
            return `The ${itemName(state, effect.key)} is damaged.`;
        case 'npc.kill':
            return `${cast.get(effect.npc)?.name ?? humanise(effect.npc)} dies.`;
        case 'npc.disposition': {
            const name = cast.get(effect.npc)?.name ?? humanise(effect.npc);
            return effect.value < 0 ? `${name} turns against the character a little.` : `${name} warms to the character.`;
        }
        case 'fact.reveal': {
            const text = factText(world, effect.id);
            return text ? `The character learns this: ${text}` : '';
        }
        case 'scene.move':
            return `The scene moves to ${locationName(world, effect.location)}.`;
        case 'scar.add':
            return 'The character takes a lasting scar.';
        case 'secondWind.spend':
            return 'The character goes down and only just gets back up.';
        default:
            return '';
    }
}

function itemName(state, key) {
    const item = (state?.sheet?.inventory ?? []).find(entry => entry.key === key);
    return item?.name ?? humanise(key);
}

function isDeath(state) {
    return state?.status === 'ending' && state?.ending?.class === 'death';
}

/** Plain sentences the narration must show. Never numbers. */
export function mustShowFor(state, world) {
    const current = state?.current ?? {};
    const lines = [];
    if (current.calamity?.mustDepict) lines.push(current.calamity.mustDepict);
    for (const effect of current.effects ?? []) {
        const line = effectLine(effect, { world, state });
        if (line && !lines.includes(line)) lines.push(line);
    }
    const avatar = state?.avatar;
    const turn = current.avatar;
    if (avatar && turn) {
        if (turn.dead) lines.push(`${avatar.name} dies in this scene and stays dead.`);
        else if (turn.harm) lines.push(`${avatar.name} is hurt helping.`);
        if (turn.assisted) lines.push(`${avatar.name} helps with this attempt, and the result above already counts that help.`);
    }
    if (isDeath(state)) lines.push('The player character dies in this scene and stays dead.');
    return lines;
}

/** Words, not numbers, for the hero's current condition. */
export function sheetSummary(state) {
    const sheet = state?.sheet;
    if (!sheet) return '';
    const ratio = sheet.health?.max ? sheet.health.now / sheet.health.max : 1;
    const condition = ratio <= 0 ? 'down' : ratio < 0.34 ? 'badly hurt' : ratio < 0.75 ? 'hurt' : 'on their feet';
    const statuses = (sheet.statuses ?? []).map(status => STATUSES[status.id]?.label ?? humanise(status.id));
    const items = (sheet.inventory ?? []).map(item => item.name ?? humanise(item.key));
    return [
        `Condition: ${condition}`,
        statuses.length ? `Statuses: ${statuses.join(', ')}` : '',
        items.length ? `Carrying: ${items.slice(0, 8).join(', ')}` : '',
    ].filter(Boolean).join('\n');
}

export function personaFor(state, world, persona = null) {
    const sheet = state?.sheet ?? {};
    return {
        name: persona?.name ?? sheet.name ?? 'The hero',
        role: ARCHETYPES[sheet.archetype]?.label ?? world?.public?.playerRole ?? '',
        pronouns: persona?.pronouns ?? '',
        description: personaText(persona) || sheet.look || '',
    };
}

/** L3b text: the player card when one exists, plus the campaign notes, never the raw source. */
function personaText(persona) {
    if (!persona) return '';
    const card = persona.card?.text || persona.description || '';
    return [card, persona.campaignNotes].filter(Boolean).join('\n');
}

/** Speakers the narration may voice: present and alive cast, plus the GM's avatar when in play. */
export function speakersFor(state, world) {
    const cast = castById(world);
    const speakers = {};
    const names = {};
    for (const id of state?.scene?.npcsPresent ?? []) {
        const npc = state?.npcs?.[id];
        speakers[id] = { alive: npc?.alive !== false };
        names[id] = cast.get(id)?.name ?? npc?.name ?? humanise(id);
    }
    const avatar = state?.avatar;
    if (avatar?.id) {
        speakers[avatar.id] = { alive: avatar.alive !== false };
        names[avatar.id] = avatar.name;
    }
    return { speakers, names };
}

/** Speaker rules for the GM's own character: alias, and silence once fallen. */
export function avatarSpeech(state) {
    const avatar = state?.avatar;
    if (!avatar?.id) return { avatar: null, speakerAliases: {}, silenced: [] };
    return {
        avatar: { id: avatar.id, name: avatar.name, alive: avatar.alive !== false },
        speakerAliases: { [GM_AVATAR_ALIAS]: avatar.id },
        silenced: avatar.alive === false || state?.mode === 'battle' ? [avatar.id] : [],
    };
}

function avatarText(state, world) {
    const avatar = state?.avatar;
    if (!avatar) return '';
    if (avatar.alive === false) return `The Game Master's character, ${avatar.name}, is dead. ${avatar.name} does not speak or act.`;
    const known = avatarKnows(state, world).map(fact => fact.text).filter(Boolean).slice(-6);
    return [
        `The Game Master's character: ${avatar.name} (speaker id ${avatar.id}), travelling with the player character.`,
        `${avatar.name} knows only what the player character has seen or learned${known.length ? `: ${known.join(' ')}` : '.'}`,
        `${avatar.name} helps only when the RULING says so, and never changes an outcome.`,
    ].join('\n');
}

function sceneText(state, world) {
    const cast = castById(world);
    const lines = [];
    if (state?.scene?.location) lines.push(`Location: ${locationName(world, state.scene.location)}`);
    if (state?.scene?.title) lines.push(`Scene: ${state.scene.title}`);
    const present = (state?.scene?.npcsPresent ?? [])
        .filter(id => state?.npcs?.[id]?.alive !== false)
        .map(id => {
            const person = cast.get(id);
            return `${person?.name ?? humanise(id)} (speaker id ${id}${person?.role ? `, ${person.role}` : ''})`;
        });
    lines.push(present.length ? `Present: ${present.join('; ')}` : 'Present: nobody else');
    const facts = (state?.revealedFacts ?? []).map(id => factText(world, id)).filter(Boolean);
    if (facts.length) lines.push(`Known so far: ${facts.slice(-6).join(' ')}`);
    const avatar = avatarText(state, world);
    if (avatar) lines.push(avatar);
    return lines.join('\n');
}

function recentTurns(state, names) {
    return (state?.turns ?? []).slice(-RECENT_TURNS).map(turn => {
        const text = Array.isArray(turn.lines) && turn.lines.length ? plainNarration(turn.lines, names) : String(turn.narration ?? '');
        const line = `Turn ${turn.n}: ${text.replace(/\s*\n+\s*/g, ' ')}`;
        return turn.spoken ? { text: line, spoken: turn.spoken } : line;
    });
}

/**
 * Text a lore scan reads for this turn: the last two narrations, where the
 * hero is, who is present and the cards on offer. The player's spoken line
 * joins as untrusted speech so a name can wake an entry, unless the account
 * turned that off. The line itself is never copied into the lore block.
 */
export function loreScanText(state, world, { spokenLinesWakeLore = true } = {}) {
    const cast = castById(world);
    const parts = (state?.turns ?? []).slice(-RECENT_TURNS).map(turn => String(turn.narration ?? ''));
    if (state?.scene?.location) parts.push(locationName(world, state.scene.location));
    for (const tag of Array.isArray(state?.scene?.tags) ? state.scene.tags : []) parts.push(String(tag));
    for (const id of state?.scene?.npcsPresent ?? []) parts.push(cast.get(id)?.name ?? state?.npcs?.[id]?.name ?? humanise(id));
    for (const choice of state?.choices?.offered ?? []) parts.push(String(choice?.text ?? ''));
    const spoken = state?.current?.spoken;
    if (spokenLinesWakeLore && typeof spoken === 'string' && spoken) parts.push(spoken);
    return parts.map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

function worldDigest(world) {
    return { public: world?.public ?? {} };
}

/**
 * Shared compiler input for a campaign moment.
 * @param {{campaign: object, world: object, state: object, persona?: object, gm?: object}} loaded
 */
export function baseContext({ campaign, world, state, persona = null, gm = null }) {
    const { speakers, names } = speakersFor(state, world);
    return {
        campaign,
        world: worldDigest(world),
        persona: personaFor(state, world, persona),
        gm,
        speakers,
        names,
        ...avatarSpeech(state),
        history: {
            summary: state?.summary?.text ?? '',
            recent: recentTurns(state, names),
            scene: sceneText(state, world),
        },
    };
}

/**
 * Compiler input for narrating a resolved turn.
 * @param {object} loaded {campaign, world, state, persona, gm}
 * @param {{action: string, line: string, outcome: string}} ruling from the turn machine
 * @param {string} template deterministic narration for the fallback
 */
export function turnContext(loaded, ruling, template) {
    const base = baseContext(loaded);
    const { state, world } = loaded;
    const death = isDeath(state);
    return {
        ...base,
        kind: 'turn',
        outcome: ruling?.outcome ?? null,
        bad: BAD_OUTCOMES.has(ruling?.outcome) || death,
        critical: ruling?.outcome === OUTCOMES.CRITICAL_FAILURE,
        death,
        ruling: {
            action: ruling?.action ?? '',
            line: ruling?.line ?? 'The moment passes.',
            outcome: ruling?.outcome ?? null,
            roll: Number.isFinite(ruling?.roll) ? ruling.roll : null,
            target: Number.isFinite(ruling?.target) ? ruling.target : null,
            skillLabel: SKILLS[ruling?.skill]?.label ?? null,
            mustShow: mustShowFor(state, world),
            sheet: sheetSummary(state),
        },
        spoken: state?.current?.spoken ?? '',
        loreScan: loreScanText(state, world, loaded.lore),
        lastWords: death,
        template,
    };
}

export function openingContext(loaded, template) {
    const base = baseContext(loaded);
    const pub = loaded.world?.public ?? {};
    return {
        ...base,
        kind: 'opening',
        outcome: null,
        bad: false,
        critical: false,
        death: false,
        ruling: {
            action: '',
            line: 'The story opens. No dice have been rolled yet.',
            outcome: null,
            mustShow: [pub.pitch, pub.objective ? `The player character's purpose: ${pub.objective}` : ''].filter(Boolean),
            sheet: sheetSummary(loaded.state),
        },
        spoken: '',
        lastWords: false,
        template,
    };
}

export function epilogueContext(loaded, template) {
    const base = baseContext(loaded);
    const ending = loaded.state?.ending ?? {};
    const death = ending.class === 'death';
    return {
        ...base,
        kind: 'epilogue',
        outcome: null,
        bad: ['defeat', 'broken', 'death', 'forfeit'].includes(ending.class),
        critical: false,
        death,
        ruling: {
            action: '',
            line: `The campaign has ended: ${ending.title ?? 'The End'}.`,
            outcome: ending.class ? `ENDING: ${String(ending.class).toUpperCase()}` : null,
            mustShow: [
                ending.cause ? `${ending.cause}.` : '',
                death ? 'The player character is dead and stays dead.' : '',
            ].filter(Boolean),
            sheet: sheetSummary(loaded.state),
        },
        spoken: '',
        lastWords: false,
        template,
    };
}
