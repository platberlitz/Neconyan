// Builds compiler input from a loaded campaign. Pure: reads state, writes
// nothing. Only what is on screen or already revealed reaches a prompt;
// sealed facts and cast the hero has not met stay out.

import { turnHearing } from '../rules/testimony.js';
import { authoredEnding } from '../rules/endings.js';
import { GM_AVATAR_ALIAS, avatarKnows } from '../rules/gm-avatar.js';
import { OUTCOMES } from '../rules/outcome.js';
import { ARCHETYPES, SKILLS, STATUSES } from '../rules/tables/v1.js';
import { nameTokensFrom, normaliseProseSettings, POLISH_MODES } from './banned-names.js';
import { bondContext, bondLines } from './kamige-bonds.js';
import { normaliseStorySettings } from './story-controls.js';
import { normaliseTropeGuardSettings, tropeGuardAvoidanceBlock } from './trope-guard.js';
import { plainNarration } from './narration-format.js';
import { houseCompanionVoice, houseVoicePolicy } from './house-voice.js';
import { houseFaces } from '../rules/house-face.js';
import { selectPromptGuests } from '../store/cast.js';
import { storyNames, storyTurnText } from '../store/story-so-far.js';
import { isCustomWorld } from '../genres.js';
import { personaModeOf } from '../narrative-policy.js';
import { resolveSceneCast } from '../scene-cast.js';
import { resolvePartyCastLink } from '../party-cast-link.js';
import { legacyImplicitName } from '../rules/register.js';
import { keepsakeNote, openingDirectionNote } from '../builder/notes.js';
import { characterSheetText, levelGrowthLine, sheetAtWorkLine } from './character-sheet.js';
import { generatedNpcName } from '../../../public/scripts/boxes-and-kitties/shared/display-names.js';

const BAD_OUTCOMES = new Set([OUTCOMES.FAILURE, OUTCOMES.CRITICAL_FAILURE]);
// Whole recent turns sent as they were told; older ones reach the prompt
// through the Story so far, so continuity survives past the kept window.
const RECENT_TURNS = 8;
const LORE_SCAN_TURNS = 2;

function humanise(key) {
    return String(key ?? 'item').replace(/[-_]+/g, ' ').trim();
}

function castById(world) {
    return new Map((world?.sealed?.cast ?? []).map(person => [person.id, person]));
}

function carrySceneSpeakers({ state, world, speakers, names }) {
    const location = state?.scene?.location;
    if (!location || state.kamige || state.mode === 'battle') return;
    if (state.current?.effects?.some(effect => effect.type === 'scene.move')) return;
    const prior = state.turns?.at(-1);
    const lines = prior
        ? (prior.n === state.turn - 1 && prior.location === location ? prior.lines : null)
        : (state.turn === 1 ? state.opening?.lines : null);
    if (!lines?.length) return;

    // Open narration can keep a speaker from the same scene, even when the
    // world normally places them elsewhere. Use the saved speaker ID and
    // the world's spelling; a name mentioned in prose is not enough.
    const cast = castById(world);
    for (const line of lines) {
        const id = line.speaker;
        if (line.tag !== 'say' || Object.hasOwn(speakers, id) || state.npcs?.[id]?.alive !== true) continue;
        const person = cast.get(id);
        if (!person?.name) continue;
        speakers[id] = { alive: true, savedName: person.name };
        names[id] = person.name;
    }
}

function repairLegacySpeakers({ state, world, cast, speakers, names, aliases }) {
    const authored = new Set([...(world?.sealed?.cast ?? []), ...(cast?.members ?? [])].map(person => person.id));
    const technical = new Set([state?.avatar?.id, ...Object.entries(state?.party?.members ?? {})
        .flatMap(([id, member]) => [id, member.id, member.npcId])]);
    const byName = value => String(value ?? '').trim().normalize('NFC').toLowerCase();
    const entries = Object.values(state?.register?.people ?? {});
    const duplicates = new Map();
    for (const person of entries) {
        if (authored.has(person.id) || technical.has(person.id) || Object.hasOwn(aliases, person.id)) continue;
        const name = legacyImplicitName(person);
        if (name) duplicates.set(person.id, byName(name));
    }
    for (const [id, name] of duplicates) {
        const matches = Object.keys(speakers).filter(key => !duplicates.has(key) && byName(names[key]) === name);
        if (matches.length !== 1) continue;
        const [target] = matches;
        if (!authored.has(target) || speakers[target].alive === false) continue;

        // Redirect new model speech only. Old beats and assets still use their saved IDs.
        aliases[id] = target;
        delete speakers[id];
        delete names[id];
    }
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
        items.length ? `Carrying: ${items.join(', ')}` : '',
    ].filter(Boolean).join('\n');
}

/**
 * The player character for prompts. A campaign build's keepsakes, frozen at
 * Begin, ride along as one more Scenario Note: story only, read by no rule.
 */
export function personaFor(state, world, persona = null, keepsakes = null) {
    const sheet = state?.sheet ?? {};
    const kept = keepsakeNote(keepsakes);
    return {
        name: persona?.name ?? sheet.name ?? 'The hero',
        role: ARCHETYPES[sheet.archetype]?.label ?? world?.public?.playerRole ?? '',
        pronouns: persona?.pronouns ?? '',
        description: personaText(persona) || sheet.look || '',
        notes: [
            ...(persona?.notes ?? []).map(note => ({ name: note?.name ?? '', text: note?.description ?? note?.text ?? '' })),
            ...(kept ? [kept] : []),
        ].filter(note => note.text),
    };
}

/**
 * L3b text: the whole frozen description (Purrsist ab2eca55), falling back to
 * the player card only when an old save froze no description, plus the
 * campaign notes. Never the live Roleplay source.
 */
function personaText(persona) {
    if (!persona) return '';
    const description = persona.description || persona.card?.text || '';
    return [description, persona.campaignNotes].filter(Boolean).join('\n');
}

/** Speakers the narration may voice: present and alive cast, plus the GM's avatar when in play. */
export function speakersFor(state, world) {
    const cast = castById(world);
    const speakers = {};
    const names = {};
    for (const id of state?.scene?.npcsPresent ?? []) {
        const npc = state?.npcs?.[id];
        speakers[id] = { alive: npc?.alive !== false };
        names[id] = cast.get(id)?.name ?? (state?.register?.people?.[id]
            ? generatedNpcName(state.register.people[id].name || id)
            : npc?.name ?? humanise(id));
    }
    for (const person of Object.values(state?.register?.people ?? {})) {
        if (speakers[person.id]) continue;
        speakers[person.id] = { alive: state?.npcs?.[person.id]?.alive !== false };
        names[person.id] = generatedNpcName(person.name || person.id);
    }
    for (const id of [...(state?.party?.active ?? []), ...(state?.party?.reserve ?? [])]) {
        const member = state?.party?.members?.[id];
        if (!member) continue;
        const alive = member.alive !== false && member.status !== 'dead' && member.out !== 'dead';
        const key = member.npcId || member.id;
        if (key && !speakers[key]) {
            speakers[key] = { alive };
            names[key] = member.name || humanise(key);
        }
        if (member.id && !speakers[member.id]) {
            speakers[member.id] = { alive };
            names[member.id] = member.name || humanise(member.id);
        }
    }
    const avatar = state?.avatar;
    if (avatar?.id) {
        speakers[avatar.id] = { alive: avatar.alive !== false };
        names[avatar.id] = avatar.name;
    }
    return { speakers, names };
}

/** Names of every dead NPC, dead party member and dead GM avatar. */
export function deadNamesFor(state, world) {
    const cast = castById(world);
    const dead = new Set();
    for (const [id, npc] of Object.entries(state?.npcs ?? {})) {
        if (npc?.alive === false) {
            const name = cast.get(id)?.name ?? npc?.name ?? humanise(id);
            if (name) dead.add(name);
        }
    }
    for (const member of Object.values(state?.party?.members ?? {})) {
        if (member?.alive === false || member?.status === 'dead' || member?.out === 'dead') {
            if (member.name) dead.add(member.name);
        }
    }
    if (state?.avatar?.alive === false && state.avatar.name) {
        dead.add(state.avatar.name);
    }
    return [...dead];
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
    const known = avatarKnows(state, world).map(fact => fact.text).filter(Boolean);
    return [
        `The Game Master's character: ${avatar.name} (speaker id ${avatar.id}), travelling with the player character.`,
        `${avatar.name} knows only what the player character has seen or learned${known.length ? `: ${known.join(' ')}` : '.'}`,
        `${avatar.name} helps only when the RULING says so, and never changes an outcome.`,
    ].join('\n');
}

function isPartyMemberPresent(member) {
    if (!member?.name) return false;
    if (member.alive === false) return false;
    if (member.status === 'dead' || member.status === 'parted' || member.status === 'absent' || member.status === 'fled') return false;
    if (member.out) return false;
    return true;
}

export function travellingAlliesFor(state, world, cast = null) {
    const party = state?.party;
    if (!party?.members) return [];
    const activeIds = party.active ?? [];
    const reserveIds = party.reserve ?? [];
    const activeSet = new Set(activeIds);
    const avatarId = state?.avatar?.id ?? '';
    const avatarName = String(state?.avatar?.name ?? '').trim().toLowerCase();
    const worldAllies = new Map((world?.sealed?.allies ?? []).map(a => [a.id, a]));
    const worldCast = new Map((world?.sealed?.cast ?? []).map(c => [c.id, c]));
    const castList = Array.isArray(cast?.members) ? cast.members : [];
    const castMemberIds = new Set(castList.map(m => m.id));
    const seenIds = new Set();
    const seenNames = new Set();
    const out = [];
    for (const id of [...activeIds, ...reserveIds]) {
        const member = party.members[id];
        if (!isPartyMemberPresent(member)) continue;
        if (avatarId && (member.id === avatarId || member.npcId === avatarId)) continue;
        const nameLower = String(member.name).trim().toLowerCase();
        if (!nameLower || (avatarName && nameLower === avatarName)) continue;
        const linkedCast = resolvePartyCastLink(member, castList, { memberId: id });
        const resolvedCastId = linkedCast?.id || member.castId || null;
        const speakerId = member.npcId || resolvedCastId || member.id;
        if (seenIds.has(speakerId) || seenNames.has(nameLower)) continue;
        seenIds.add(speakerId);
        seenNames.add(nameLower);
        const allyDef = worldAllies.get(member.npcId) || worldAllies.get(member.id) || null;
        const npcDef = worldCast.get(member.npcId) || null;
        out.push({
            id: speakerId,
            memberId: member.id,
            castId: resolvedCastId,
            fromLibraryCast: Boolean(resolvedCastId && castMemberIds.has(resolvedCastId)),
            name: member.name,
            role: allyDef?.role || npcDef?.role || member.role || 'ally',
            about: allyDef?.about || linkedVoice(npcDef) || npcDef?.disposition || houseCompanionVoice(member.gm) || '',
            slot: activeSet.has(id) ? 'active' : 'camp',
        });
    }
    return out;
}

function linkedVoice(person) {
    const face = person?.houseFace;
    const voice = houseCompanionVoice(face);
    return voice && houseVoicePolicy({ id: face })?.forbidKaomoji ? `${voice}; uses no kaomojis` : voice;
}

function sceneText(state, world, pcName = '', mains = [], cast = null, bonds = null) {
    const worldCast = castById(world);
    const lines = [];
    if (state?.scene?.location) lines.push(`Location: ${locationName(world, state.scene.location)}`);
    if (state?.scene?.title) lines.push(`Scene: ${state.scene.title}`);
    const mainIdSet = new Set();
    const mainNameSet = new Set();
    for (const main of mains) {
        if (main?.id) mainIdSet.add(main.id);
        if (main?.name) mainNameSet.add(String(main.name).trim().toLowerCase());
    }
    const travelling = travellingAlliesFor(state, world, cast)
        .filter(ally => !ally.fromLibraryCast && !mainIdSet.has(ally.id) && !mainNameSet.has(ally.name.trim().toLowerCase()));
    const travellingIdSet = new Set([...travelling.map(a => a.id), ...travelling.map(a => a.memberId)]);
    const travellingNameSet = new Set(travelling.map(a => a.name.trim().toLowerCase()));
    const present = (state?.scene?.npcsPresent ?? [])
        .filter(id => state?.npcs?.[id]?.alive !== false && !travellingIdSet.has(id))
        .map(id => {
            const person = worldCast.get(id);
            return {
                id,
                name: person?.name ?? humanise(id),
                role: person?.role ?? '',
                voice: linkedVoice(person),
            };
        })
        .filter(person => !travellingNameSet.has(person.name.trim().toLowerCase()) && !mainNameSet.has(person.name.trim().toLowerCase()))
        .map(person => `${person.name} (speaker id ${person.id}${person.role ? `, ${person.role}` : ''}${person.voice ? `; ${person.voice}` : ''})`);
    if (present.length) {
        lines.push(`Present: ${present.join('; ')}`);
    } else if (!travelling.length && !mains.length) {
        lines.push('Present: nobody else');
    }
    if (travelling.length) {
        lines.push(`Travelling with you: ${travelling.map(a => `${a.name} (speaker id ${a.id}, ${a.role}${a.slot === 'camp' ? ', at camp' : ''}${a.about ? `; ${a.about}` : ''})`).join('; ')}`);
    }
    if (mains.length) lines.push(`Main characters with you: ${mains.map(main => `${main.name} (speaker id ${main.id})`).join('; ')}`);
    for (const person of [...(state?.scene?.npcsPresent ?? []), ...mains.map(main => main.id)].map(id => worldCast.get(id))) {
        if (person?.storyVoice && state?.npcs?.[person.id]?.alive !== false) lines.push(`${person.name}'s voice: ${person.storyVoice}`);
    }
    if (world?.sealed?.storyGenders && !state?.kamige) {
        lines.push('Miso, Taro and Nori are adults with small ears and ordinary human hands. Setbacks are everyday mishaps and nobody gets hurt. End each page on a remark, action or consequence of its own; leave questions that pass the turn to the buttons.');
    }
    if (pcName) lines.push(`Player character: ${pcName} (speaker id pc)`);
    const facts = (state?.revealedFacts ?? []).map(id => factText(world, id)).filter(Boolean);
    if (facts.length) lines.push(`Known so far: ${facts.join(' ')}`);
    const leads = leadsText(state);
    if (leads) lines.push(leads);
    const avatar = avatarText(state, world);
    if (avatar) lines.push(avatar);
    lines.push(...bondLines(bonds));
    return lines.join('\n');
}

function foundLeads(state) {
    return Object.values(state?.adventure?.puzzles ?? {}).filter(entry => entry?.def && entry.status !== 'hidden');
}

/**
 * Leads (plan 5.8): each found lead's title, goal and the rules' verdict,
 * with what moved this turn. An unsolved step's answer is never given.
 */
export function leadsText(state) {
    const entries = foundLeads(state);
    if (!entries.length) return '';
    const lines = entries.map(entry => {
        const steps = Array.isArray(entry.def.steps) ? entry.def.steps : [];
        const done = steps.filter(step => entry.steps?.[step.id]).length;
        const now = steps.filter(step => entry.steps?.[step.id]?.turn === state.turn).map(step => step.reveal).filter(Boolean);
        const verdict = entry.status === 'solved'
            ? (entry.solvedTurn === state.turn ? 'solved this turn' : 'solved')
            : `not solved yet, ${done} of ${steps.length} steps done`;
        return `- ${entry.def.title}: ${entry.def.goal} (${verdict})${now.length ? ` This turn: ${now.join(' ')}` : ''}`;
    });
    return ['Leads (settled by the rules; a lead is finished only when it says solved):', ...lines].join('\n');
}

/** Known lead item names and unsolved leads, for the invented item and invented solve checks. */
export function leadsNet(state) {
    const adventure = state?.adventure;
    if (!adventure) return null;
    const carried = new Set([...(state.sheet?.inventory ?? []), ...(adventure.pockets ?? [])].map(item => String(item?.name ?? '').toLowerCase()));
    const items = foundLeads(state).flatMap(entry => (entry.def.items ?? []).map(item => ({ name: String(item.name ?? ''), carried: carried.has(String(item.name ?? '').toLowerCase()) })));
    const open = foundLeads(state).filter(entry => entry.status !== 'solved').map(entry => ({
        title: String(entry.def.title ?? ''),
        objects: (entry.def.objects ?? []).map(object => String(object.name ?? '')).filter(Boolean),
    }));
    return items.length || open.length ? { items, open } : null;
}

// Where the story is heading: the current act's goal and beats, so the
// narration moves towards them instead of drifting.
function actText(state, world) {
    const act = (world?.sealed?.acts ?? []).find(entry => entry.n === state?.act);
    if (!act) return '';
    const beats = (Array.isArray(act.beats) ? act.beats : []).filter(Boolean);
    return [
        `Act ${act.n}${act.title ? `: ${act.title}` : ''}`,
        act.goal ? `Goal: ${act.goal}` : '',
        beats.length ? `Beats to move towards: ${beats.join(' / ')}` : '',
    ].filter(Boolean).join('\n');
}

/** The whole story to date: the rolling Story so far, then every turn still kept. */
export function wholeStoryText(state) {
    const names = storyNames(state);
    const through = Number(state?.summary?.throughTurn) || 0;
    const turns = (state?.turns ?? []).filter(turn => (Number(turn?.n) || 0) > through);
    return [String(state?.summary?.text ?? '').trim(), ...turns.map(turn => storyTurnText(turn, names))]
        .filter(Boolean)
        .join('\n\n');
}

/**
 * What an AI-written Story so far may read: the played story, the hero's
 * journal and the facts already revealed at the table. Nothing sealed that
 * play has not shown.
 */
export function storySummaryInput(state, world) {
    const turns = state?.turns ?? [];
    const names = storyNames(state);
    const covered = Number(state?.summary?.throughTurn) || 0;
    const opening = !covered && state?.opening
        ? (Array.isArray(state.opening.lines) && state.opening.lines.length ? plainNarration(state.opening.lines, names) : String(state.opening.text ?? ''))
            .replace(/\s*\n+\s*/g, ' ').trim()
        : '';
    return {
        story: [opening ? `Opening: ${opening}` : '', wholeStoryText(state)].filter(Boolean).join('\n\n'),
        journal: (state?.journal ?? []).map(String).filter(line => line.trim()),
        facts: (state?.revealedFacts ?? []).map(id => factText(world, id)).filter(Boolean),
        throughTurn: Math.max(Number(state?.summary?.throughTurn) || 0, ...turns.map(turn => Number(turn?.n) || 0)),
    };
}

/**
 * The Story so far: the folded summary of turns that left the kept window,
 * then every kept turn older than the recent ones, oldest first.
 */
function storySoFar(state, names) {
    const through = Number(state?.summary?.throughTurn) || 0;
    const turns = (state?.turns ?? []).slice(0, -RECENT_TURNS).filter(turn => (Number(turn?.n) || 0) > through);
    return [String(state?.summary?.text ?? '').trim(), ...turns.map(turn => storyTurnText(turn, names))]
        .filter(Boolean)
        .join('\n\n');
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
    const parts = (state?.turns ?? []).slice(-LORE_SCAN_TURNS).map(turn => String(turn.narration ?? ''));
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

export function customPromptFor(campaign, state, accountSettings = null) {
    if (typeof accountSettings?.customPrompt === 'string' && accountSettings.customPrompt.trim()) {
        return accountSettings.customPrompt;
    }
    if (typeof state?.table?.customPrompt === 'string') return state.table.customPrompt;
    if (typeof campaign?.frozen?.initialCustomPrompt === 'string') return campaign.frozen.initialCustomPrompt;
    return '';
}

export function proseFor(state, accountSettings = null) {
    const campaignProse = normaliseProseSettings(state?.table?.prose);
    const out = { ...campaignProse };
    const globalPolish = accountSettings?.prose?.polishMode;
    const campaignPolish = state?.table?.prose?.polishMode;
    if (typeof globalPolish === 'string' && POLISH_MODES.includes(globalPolish)) {
        const hasExplicitCampaignMode = typeof campaignPolish === 'string'
            && POLISH_MODES.includes(campaignPolish)
            && campaignPolish !== 'auto';
        if (globalPolish !== 'auto' || !hasExplicitCampaignMode) {
            out.polishMode = globalPolish;
        }
    }
    if (typeof state?.table?.prose?.groundedInline !== 'boolean' && typeof accountSettings?.prose?.groundedInline === 'boolean') {
        out.groundedInline = accountSettings.prose.groundedInline;
    }
    if (typeof state?.table?.prose?.groundedInlineText !== 'string' && typeof accountSettings?.prose?.groundedInlineText === 'string') {
        out.groundedInlineText = accountSettings.prose.groundedInlineText;
    }
    if (accountSettings?.storyLanguage) out.storyLanguage = accountSettings.storyLanguage;
    if (Array.isArray(accountSettings?.globalAllowNames) && accountSettings.globalAllowNames.length) {
        out.globalAllowNames = [...new Set(
            accountSettings.globalAllowNames
                .filter(name => typeof name === 'string')
                .map(name => name.trim())
                .filter(Boolean),
        )].slice(0, 90);
    }
    return out;
}

export function tropeGuardFor(state) {
    return normaliseTropeGuardSettings(state?.table?.tropeGuard);
}

/**
 * Established names in the active campaign (player character, cast, party,
 * GM avatar) that are always allowed through the banned-name lexicon.
 */
export function allowNamesFor(state, world, persona = null, cast = null) {
    const names = [];
    if (persona?.name) names.push(persona.name);
    if (state?.sheet?.name) names.push(state.sheet.name);
    if (state?.avatar?.name) names.push(state.avatar.name);
    for (const member of world?.sealed?.cast ?? []) {
        if (member?.name) names.push(member.name);
    }
    for (const place of world?.sealed?.locations ?? []) {
        if (place?.name) names.push(place.name);
    }
    for (const member of Object.values(state?.party?.members ?? {})) {
        if (member?.name) names.push(member.name);
    }
    for (const guest of cast?.members ?? []) {
        if (guest?.name) names.push(guest.name);
    }
    return nameTokensFrom(names);
}

function personaAliasesFor(pcName, speakers, names, existingAliases = {}) {
    const taken = new Set([
        ...Object.keys(speakers ?? {}).map(key => key.toLowerCase()),
        ...Object.keys(existingAliases ?? {}).map(key => key.toLowerCase()),
    ]);
    const otherNameTokens = new Set();
    for (const [id, label] of Object.entries(names ?? {})) {
        if (id === 'pc' || id === 'player') continue;
        const cleanLabel = String(label ?? '').trim().toLowerCase();
        if (!cleanLabel) continue;
        otherNameTokens.add(cleanLabel);
        otherNameTokens.add(cleanLabel.replace(/\s+/g, '-'));
        const first = cleanLabel.split(/\s+/)[0];
        if (first) otherNameTokens.add(first);
    }
    const aliases = {};
    const addAlias = raw => {
        const key = String(raw ?? '').trim().toLowerCase();
        if (!key || key === 'pc' || taken.has(key) || otherNameTokens.has(key)) return;
        aliases[key] = 'pc';
    };
    addAlias('player');
    addAlias('you');
    const full = String(pcName ?? '').trim();
    if (full && full.toLowerCase() !== 'the hero') {
        addAlias(full);
        addAlias(full.replace(/\s+/g, '-'));
        const first = full.split(/\s+/)[0] ?? '';
        if (first.length >= 2) addAlias(first);
    }
    return aliases;
}

/**
 * Shared compiler input for a campaign moment.
 * @param {{campaign: object, world: object, state: object, persona?: object, gm?: object, cast?: object|null}} loaded
 */
export function baseContext({ campaign, world, state, persona = null, gm = null, cast = null, accountSettings = null }) {
    const { speakers, names } = speakersFor(state, world);
    const newSpeakers = isCustomWorld(campaign?.frozen);
    if (newSpeakers) carrySceneSpeakers({ state, world, speakers, names });
    const resolvedPersona = personaFor(state, world, persona, campaign?.keepsakes);
    const tropeGuard = tropeGuardFor(state);
    const pcName = resolvedPersona?.name || state?.sheet?.name || '';
    const sceneCast = resolveSceneCast({ state, cast });
    const bonds = bondContext(state, world, gm);
    const sceneLine = sceneText(state, world, pcName, sceneCast.required, cast, bonds);
    const recent = recentTurns(state, { ...names, pc: pcName || 'You' });
    const recentText = recent.map(entry => (typeof entry === 'string' ? entry : `${entry.text} ${entry.spoken || ''}`)).join('\n');
    const guests = cast?.members?.length
        ? selectPromptGuests(cast, state, { sceneText: sceneLine, recentText })
        : null;
    const mainAliases = {};
    for (const guest of [...sceneCast.required, ...(guests?.focused ?? []), ...(guests?.secondary ?? [])]) {
        if (!speakers[guest.id]) {
            speakers[guest.id] = { alive: true };
            names[guest.id] = guest.name;
        }
        if (guest.partyId && guest.partyId !== guest.id) mainAliases[guest.partyId] = guest.id;
    }
    for (const ally of travellingAlliesFor(state, world, cast)) {
        if (!speakers[ally.id]) {
            speakers[ally.id] = { alive: true };
            names[ally.id] = ally.name;
        }
        if (ally.memberId && ally.memberId !== ally.id) mainAliases[ally.memberId] = ally.id;
    }
    const avatarInfo = avatarSpeech(state);
    repairLegacySpeakers({ state, world, cast, speakers, names, aliases: mainAliases });
    const personaAliases = personaAliasesFor(pcName, speakers, names, avatarInfo.speakerAliases);
    if (!speakers.pc) {
        speakers.pc = { alive: !isDeath(state) };
    }
    if (!names.pc) {
        names.pc = pcName || 'You';
    }
    // Used by the parser only: a person outside this scene must not be introduced again.
    const establishedNames = [
        names.pc,
        ...(world?.sealed?.cast ?? []).map(person => person.name),
        ...(cast?.members ?? []).map(person => person.name),
    ];
    const quietSpeakers = houseFaces(world).filter(person => houseVoicePolicy({ id: person.houseFace })?.forbidKaomoji).map(person => person.id);
    return {
        campaign,
        world: worldDigest(world),
        persona: resolvedPersona,
        gm,
        guests,
        style: customPromptFor(campaign, state, accountSettings),
        prose: proseFor(state, accountSettings),
        story: normaliseStorySettings(state?.table?.story),
        tropeGuard,
        tropeGuardText: tropeGuardAvoidanceBlock(tropeGuard, pcName),
        characterSheet: characterSheetText(state),
        allowNames: allowNamesFor(state, world, resolvedPersona, cast),
        writeForPlayer: personaModeOf(state?.table) !== 'off',
        personaMode: personaModeOf(state?.table),
        newSpeakers,
        establishedNames,
        speakers,
        names,
        ...(quietSpeakers.length ? { quietSpeakers } : {}),
        deadNames: deadNamesFor(state, world),
        ...avatarInfo,
        speakerAliases: { ...mainAliases, ...personaAliases, ...(avatarInfo.speakerAliases ?? {}) },
        sceneCast,
        ...(bonds ? { bonds } : {}),
        history: {
            summary: storySoFar(state, names),
            journal: (state?.journal ?? []).map(String).filter(line => line.trim()),
            recent,
            scene: sceneLine,
            act: actText(state, world),
        },
    };
}

// A level gained this turn is shown in the same reply (plan 9.7).
function growthShown(state) {
    const line = levelGrowthLine(state);
    return line ? `The character grows: ${line}` : '';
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
    const hearing = state?.kamige ? turnHearing(state, world, ruling?.outcome) : null;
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
            mustShow: [...mustShowFor(state, world), hearing?.show, death ? '' : mainsLine(base.sceneCast), death ? '' : growthShown(state)].filter(Boolean),
            sheet: sheetSummary(state),
            ...(sheetAtWorkLine(state?.current?.check?.modifiers) ? { note: sheetAtWorkLine(state.current.check.modifiers) } : {}),
        },
        spoken: state?.current?.spoken ?? '',
        speechGuard: state?.current?.speechGuard ?? null,
        freeAction: state?.current?.freeAction ?? null,
        callout: state?.current?.callout ?? null,
        loreScan: loreScanText(state, world, loaded.lore),
        lastWords: death,
        template,
        ...(leadsNet(state) ? { leads: leadsNet(state) } : {}),
        ...(hearing ? { hearing: { result: hearing.result, statement: hearing.statement } } : {}),
    };
}

/** Speaker ids for battle actors: a member speaks as their cast entry, a foe by its actor id. */
function battleSpeakerId(state, actor) {
    if (actor.kind === 'member') return state?.party?.members?.[actor.id]?.npcId || actor.id;
    if (actor.kind === 'enemy') return actor.id;
    return null;
}

/**
 * Compiler input for narrating one battle round from its saved block
 * (spec 14.13). The block replaces the RULING; standing fighters can speak,
 * casualties are silenced, and the template is the fallback.
 * @param {object} loaded {campaign, world, state, persona, gm}
 * @param {{report: string, block: object, actors: object[], previous?: string, battleName?: string}} round
 * @param {{text: string}} template
 */
export function battleContext(loaded, round, template) {
    const base = baseContext(loaded);
    const { state } = loaded;
    const block = round.block;
    const pcName = base.persona.name;
    const speakers = { ...base.speakers };
    const names = { ...base.names };
    const speakerAliases = { ...(base.speakerAliases ?? {}) };
    const silenced = [...base.silenced];
    const casualtySpeakers = [];
    const casualties = [];
    const speakerIds = {};
    const standingNames = [];
    for (const actor of round.actors ?? []) {
        const fallen = Boolean(actor.downed || actor.out);
        const name = actor.kind === 'pc' ? pcName : actor.name;
        if (fallen) casualties.push({ id: actor.id, name, out: actor.out || 'down' });
        else standingNames.push(name);
        const id = battleSpeakerId(state, actor);
        if (!id) continue;
        names[id] = actor.name;
        if (actor.id && actor.id !== id) {
            names[actor.id] = actor.name;
            speakerAliases[actor.id] = id;
        }
        if (fallen) {
            delete speakers[id];
            silenced.push(id);
            casualtySpeakers.push(id);
            if (actor.id && actor.id !== id) {
                delete speakers[actor.id];
                silenced.push(actor.id);
                casualtySpeakers.push(actor.id);
            }
        } else {
            speakers[id] = { alive: true };
            speakerIds[actor.id] = id;
        }
    }
    const pcAction = block.actions.find(action => action.name === pcName) ?? null;
    const choice = (state?.choices?.offered ?? []).find(entry => entry.id === state?.current?.choiceId)
        ?? (state?.current?.choiceId && state?.current?.freeAction?.id === state.current.choiceId ? state.current.freeAction : null);
    const death = isDeath(state);
    const pcFallen = casualties.some(entry => entry.id === 'pc');
    const outcome = pcAction?.outcome ?? null;
    const partyNames = new Set((round.actors ?? []).filter(actor => actor.side === 'party').map(actor => (actor.kind === 'pc' ? pcName : actor.name)));
    const foeNames = new Set((round.actors ?? []).filter(actor => actor.side === 'foe').map(actor => actor.name));
    // A foe blow that landed on the party is a cost the narration may not wave away.
    const partyHurt = block.actions.some(action => foeNames.has(action.name)
        && (!action.targetName || partyNames.has(action.targetName))
        && !/FAIL/.test(action.outcome ?? ''))
        || casualties.some(entry => partyNames.has(entry.name));
    return {
        ...base,
        speakers,
        names,
        speakerAliases,
        silenced: [...new Set(silenced)],
        kind: 'battle',
        outcome,
        bad: /FAIL/.test(outcome ?? '') && !/SUCCESS/.test(outcome ?? '') || pcFallen || partyHurt || death,
        critical: /CRITICAL FAIL/.test(outcome ?? ''),
        death,
        ruling: {
            action: choice?.text ?? pcAction?.verb ?? '',
            line: '',
            outcome,
            roll: pcAction?.roll ?? null,
            target: pcAction?.target ?? null,
            skillLabel: null,
            mustShow: [],
            battle: round.report,
            previous: String(round.previous ?? ''),
            roster: rosterFor(round.actors ?? [], speakerIds, pcName),
            sheet: sheetSummary(state),
        },
        spoken: state?.current?.spoken ?? '',
        speechGuard: state?.current?.speechGuard ?? null,
        freeAction: state?.current?.freeAction ?? null,
        callout: state?.current?.callout ?? null,
        lastWords: death,
        block,
        casualties,
        casualtySpeakers,
        standingNames,
        template,
    };
}

function rosterFor(actors, speakerIds, pcName) {
    const describe = actor => {
        const tag = speakerIds[actor.id] ? ` [@say ${speakerIds[actor.id]}]` : '';
        const fate = actor.out === 'dead' ? ', DEAD' : ['fled', 'broke'].includes(actor.out) ? ', FLED' : actor.out || actor.downed ? ', DOWNED' : '';
        return `${actor.kind === 'pc' ? `${pcName} (the player character)` : actor.name}${tag}${fate}`;
    };
    const party = actors.filter(actor => actor.side === 'party').map(describe).join('; ');
    const foes = actors.filter(actor => actor.side === 'foe').map(describe).join('; ');
    return [`Party: ${party || 'nobody'}`, `Foes: ${foes || 'nobody'}`].join('\n');
}

/**
 * The main characters an own-world opening must bring on stage by name:
 * everyone who travels with the player, then invited guests, at least two.
 * @returns {{id: string, name: string}[]}
 */
function andList(names) {
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
}

/** The MUST SHOW line keeping chosen mains present with natural relevance, never a roll-call quota. */
function mainsLine(sceneCast) {
    const required = sceneCast?.required ?? [];
    if (!required.length) return '';
    const due = required.filter(main => sceneCast.due.includes(main.id)).map(main => main.name);
    return [
        `Main characters present in the scene: ${andList(required.map(main => main.name))}. Let only those with a reason speak (aim for about 1 to 3 speakers in an ordinary turn); others can react briefly in narration or stay quiet.`,
        due.length ? `${andList(due)} sat out the last turn, so give them a natural moment when it fits, not as a roll-call quota.` : '',
    ].filter(Boolean).join(' ');
}

export function openingCastFor(campaign, cast) {
    if (!isCustomWorld(campaign?.frozen)) return [];
    const members = (cast?.members ?? []).filter(member => member?.id && String(member.name ?? '').trim());
    const travelling = members.filter(member => member.role === 'starter');
    const guests = members.filter(member => member.role !== 'starter');
    return [...travelling, ...guests.slice(0, Math.max(0, 2 - travelling.length))]
        .map(member => ({ id: member.id, name: String(member.name).trim() }));
}

export function openingContext(loaded, template) {
    const base = baseContext(loaded);
    const pub = loaded.world?.public ?? {};
    const openingCast = [];
    const seenIds = new Set();
    const seenNames = new Set();
    const pushMember = item => {
        if (!item?.id || !item?.name) return;
        const key = String(item.name).trim().toLowerCase();
        if (seenIds.has(item.id) || seenNames.has(key)) return;
        seenIds.add(item.id);
        seenNames.add(key);
        openingCast.push({
            id: item.id,
            name: item.name,
            ...(item.role ? { role: item.role } : {}),
            ...(item.about ? { about: item.about } : {}),
        });
    };
    for (const member of openingCastFor(loaded.campaign, loaded.cast)) pushMember(member);
    for (const main of base.sceneCast.required) pushMember(main);
    for (const ally of travellingAlliesFor(loaded.state, loaded.world, loaded.cast)) pushMember(ally);
    const names = openingCast.map(member => member.name);
    const present = names.length ? `In this opening scene, by name: ${andList(names)}.` : '';
    const direction = openingDirectionNote(loaded.campaign);
    return {
        ...base,
        kind: 'opening',
        outcome: null,
        bad: false,
        critical: false,
        death: false,
        openingCast,
        ruling: {
            action: '',
            line: 'The story opens. No dice have been rolled yet.',
            outcome: null,
            ...(direction ? { note: direction } : {}),
            mustShow: [pub.pitch, pub.objective ? `The player character's purpose: ${pub.objective}` : '', present].filter(Boolean),
            sheet: sheetSummary(loaded.state),
        },
        spoken: '',
        lastWords: false,
        template,
    };
}

function workroomFinale(state) {
    const { ending, flags = {} } = state;
    if (!['end-triumph', 'end-victory', 'end-pyrrhic'].includes(ending.id)) return [];
    const card = (state.adventure?.pockets ?? []).some(item => item.name === 'Osgood\'s First-day Card');
    return [
        flags.miso_first_line
            ? `Miso stands on a crate and ${card ? 'starts with \'Good evening, all.\'' : 'uses the first line practised on the stairs.'}`
            : 'Miso stands on a crate, says \'Meowlcome\', stops, and reads out the names of the people who came.',
        flags.taro_page_two
            ? 'Taro reads page two, which says whose desk the lamp was moved for.'
            : 'Taro stops part-way through page one and says \'to be continued\'. People laugh kindly.',
        flags.nori_surprise_ready
            ? 'Nori lifts the sheet: the paper street lights up, with the player character holding a mug in the top window.'
            : 'Nori lifts the sheet: one window of the paper street stays dark. Nori calls it an elephant.',
        'The band plays its one tune. They play upstairs only if the tuba was brought round the stair turn earlier; otherwise they play from the pavement.',
        ending.id === 'end-triumph'
            ? 'Osgood opens the hatbox on his knees and takes out the tram bell.'
            : 'Osgood pats the unopened hatbox on his knees and says that it will keep.',
    ];
}

export function epilogueContext(loaded, template) {
    const base = baseContext(loaded);
    const ending = loaded.state?.ending ?? {};
    const death = ending.class === 'death';
    const quiet = loaded.world?.sealed?.noFights;
    const written = quiet ? authoredEnding(loaded.state, loaded.world) : null;
    return {
        ...base,
        kind: 'epilogue',
        endingClass: ending.class ?? null,
        outcome: null,
        bad: !quiet && ['defeat', 'broken', 'death', 'forfeit'].includes(ending.class),
        critical: false,
        death,
        ruling: {
            action: '',
            line: `The campaign has ended: ${ending.title ?? 'The End'}.`,
            outcome: !quiet && ending.class ? `ENDING: ${String(ending.class).toUpperCase()}` : null,
            mustShow: [
                ending.cause ? `${ending.cause}.` : '',
                death ? 'The player character is dead and stays dead.' : '',
                quiet ? 'End on ordinary kindness in the workroom. Nobody is injured or in danger.' : '',
                written ?? '',
                ...(quiet && loaded.state?.ending ? workroomFinale(loaded.state) : []),
            ].filter(Boolean),
            sheet: sheetSummary(loaded.state),
        },
        spoken: '',
        lastWords: false,
        template,
    };
}
