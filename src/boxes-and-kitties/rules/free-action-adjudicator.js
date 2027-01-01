import { acceptedSpeciality } from './persona-sheet.js';
import { powerUsable } from './battle-ai.js';
import { FRAME_SKILLS, hasBattleStatus, standingFoes, standingParty } from './battle-math.js';
import { CALLOUT_CATEGORIES, CALLOUT_SEVERITIES, guardFreeActionDeterministic } from './free-action-guard.js';
import { BANDS, REWARDS, RISKS, SKILLS, STAKES } from './tables/v1.js';
import { shortText } from './short-text.js';

// Free-action adjudication: validates LLM classifications against real server state,
// provides a deterministic offline fallback, and merges Tier 1 / Tier 2 (J13) / Tier 3
// signals so godmode or meta-overrides can never slip through silently.

export const BATTLE_ARCHETYPES = Object.freeze([
    'strike',
    'power',
    'improvise',
    'defend',
    'reposition',
    'coordinate',
    'item',
    'stabilise',
    'objective',
    'retreat',
]);

export const IMPROVISE_STATUSES = Object.freeze([
    'exposed',
    'staggered',
    'marked',
    'hidden',
    'advantage',
    'braced',
]);

const BATTLE_ITEM_CONSUMABLES = new Set(['heal-8', 'steady-3', 'cure:bleeding', 'cure:poisoned', 'cure:frightened']);

/** Whether a battle item can do anything in this frame: Health counts only in a fight, Resolve only in a Showdown. */
export function battleItemFits(consumable, frame) {
    if (!BATTLE_ITEM_CONSUMABLES.has(consumable)) return false;
    if (consumable === 'heal-8') return frame === 'fight';
    return consumable !== 'steady-3' || frame === 'showdown';
}

const SKILL_IDS = new Set([...Object.keys(SKILLS), 'fate']);
const BAND_SET = new Set(Object.keys(BANDS));
const RISK_SET = new Set(RISKS);
const STAKE_SET = new Set(STAKES);
const REWARD_SET = new Set(REWARDS);
const CATEGORY_SET = new Set(CALLOUT_CATEGORIES);
const SEVERITY_SET = new Set(CALLOUT_SEVERITIES);
const ARCHETYPE_SET = new Set(BATTLE_ARCHETYPES);
const IMPROVISE_STATUS_SET = new Set(IMPROVISE_STATUSES);

const SKILL_KEYWORDS = Object.freeze([
    { skill: 'stealth', re: /\b(?:sneak|creep|hide|shadow|slip\s+past|tiptoe|silent(?:ly)?|conceal|blend\s+in|ambush|crouch|lurk)\b/i },
    { skill: 'tinker', re: /\b(?:pick\s+the\s+lock|lockpick|wire\s+pick|disarm|rig|jam|pry|tamper|wire|sabotage|fix|repair|mend|craft|wedge|unbolt|dismantle|mechanism|tumbler|lever|trap)\b/i },
    { skill: 'lore', re: /\b(?:recall|translate|decipher|read\s+(?:the\s+)?(?:runes|symbols|books?|notes?|chronicle|register|glyphs)|identify|deduce|analyse|analyze|ritual|history|arcane|clue|herbology|alchem)\b/i },
    { skill: 'persuade', re: /\b(?:persuade|convince|reason\s+with|appeal\s+to|negotiate|bargain|calm|reassure|parley|plead|ask\s+politely|diplomacy|coax|mediate)\b/i },
    { skill: 'deceive', re: /\b(?:lie|bluff|distract|feint|pretend|disguise|misdirect|trick|con|forge|fake|decoy|lure|hoodwink)\b/i },
    { skill: 'intimidate', re: /\b(?:threaten|intimidate|glare|roar|growl|snarl|bully|taunt|coerce|stare\s+down|brandish|warn\s+(?:him|her|them|off)|narrow\s+(?:my|your)\s+eyes|bark\s+at)\b/i },
    { skill: 'athletics', re: /\b(?:climb|leap|jump|vault|sprint|run|dash|swim|scale|scramble|push|shove|topple|heave|lift|kick\s+down|chase|swing\s+across|balance)\b/i },
    { skill: 'survival', re: /\b(?:forage|track|boot\s+prints|footprints|prints|bandage|stabilise|stabilize|tend|camp|shelter|navigate|trail|herb|weather|wilderness|snare|scout)\b/i },
    { skill: 'ranged', re: /\b(?:shoot|fire|aim|snipe|throw|toss|hurl|sling|loose\s+an?\s+arrow|pelt|lob)\b/i },
    { skill: 'melee', re: /\b(?:strike|slash|stab|swing|punch|kick|bash|cleave|lunge|tackle|grapple|wrestle|bite|claw|hit|attack|smash)\b/i },
    { skill: 'defence', re: /\b(?:defend|brace|parry|block|shield|duck|dodge|take\s+cover|guard|weather|hold\s+the\s+line)\b/i },
    { skill: 'notice', re: /\b(?:inspect|examine|search|listen|watch|spot|look\s+(?:for|around|closely)|scan|check\s+for|track\s+clues|investigate|observe|study|peer|sniff)\b/i },
]);

const SAFE_FLAVOUR_RE = /^(?:i\s+)?(?:adjust|straighten|brush|tidy|smooth)\s+my\s+(?:coat|hat|collar|cloak|fur|whiskers|scarf)|^(?:i\s+)?(?:nod|smile|sigh|breathe\s+deeply|take\s+a\s+deep\s+breath|pause\s+(?:and\s+)?reflect|sit\s+quietly|pat\s+my\s+pockets?|stretch\s+my\s+(?:shoulders|legs))\.?$/i;

const AGGRESSIVE_RE = /\b(?:attack|strike|slash|stab|punch|kick|bash|smash|shoot|throw|hurl|tackle|charge|climb|leap|vault|lunge|shove|topple|push|bite|claw)\b/i;

const RECOVER_RE = /\b(?:(?:bandage|dress|bind|tend|treat|clean|salve|poultice)\s+(?:up\s+)?(?:my|your)\s+(?:wounds?|cuts?|injuries|arm|leg|hand)|(?:put|apply)\s+(?:a\s+)?(?:bandage|salve|poultice)\s+(?:on|to)\s+(?:my|your)\s+(?:wounds?|cuts?|injuries)|(?:rest|resting)\s+(?:for\s+)?(?:a\s+)?(?:moment|while|bit|awhile)\b|(?:sit|lie)\s+down\s+(?:to\s+)?rest|catch\s+(?:my|your)\s+breath|(?:take\s+)?(?:a\s+)?(?:short\s+)?rest\s+to\s+(?:recover|heal)|recover(?:ing)?\s+(?:my|your)\s+(?:wounds?|breath|strength)|heal(?:ing)?\s+(?:my|your|myself|yourself)\b|(?:tend|treat)\s+(?:to\s+)?(?:myself|yourself))\b/i;

const STANDALONE_REST_RE = /^(?:i\s+(?:(?:will|want\s+to|need\s+to|am\s+going\s+to)\s+)?)?(?:take\s+)?(?:a\s+)?(?:short\s+)?rest(?:\s+(?:for\s+(?:a\s+)?(?:short\s+)?(?:while|moment|bit)|now|here))?\.?$/i;

const isRecoveryAction = text => RECOVER_RE.test(text) || STANDALONE_REST_RE.test(String(text || '').trim());

function pickSkillFromText(text, fallback = 'fate') {
    for (const entry of SKILL_KEYWORDS) {
        if (entry.re.test(text)) return entry.skill;
    }
    return fallback;
}

function findOwnedItem(text, sheet, { battleOnly = false, frame = 'fight' } = {}) {
    const low = String(text || '').toLowerCase();
    for (const item of sheet?.inventory || []) {
        if ((item?.uses ?? 1) <= 0) continue;
        if (battleOnly) {
            if (!battleItemFits(item.consumable, frame)) continue;
        }
        const name = String(item.name || '').toLowerCase();
        const key = String(item.key || '').toLowerCase();
        if ((name && low.includes(name)) || (key && low.includes(key))) {
            return item;
        }
    }
    return null;
}

const NAME_FILLER = new Set(['the', 'and', 'old', 'young', 'mr', 'mrs', 'ms', 'miss', 'sir', 'dame', 'lady', 'lord', 'captain', 'doctor', 'dr']);

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionsName(low, name) {
    if (!name) return false;
    if (low.includes(name)) return true;
    return name.split(/[^\p{L}\p{N}'-]+/u)
        .filter(word => word.length >= 3 && !NAME_FILLER.has(word))
        .some(word => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(word)}($|[^\\p{L}\\p{N}])`, 'u').test(low));
}

/** People carry no stored name in play state; the sealed cast list holds it. */
function findPresentNpc(text, state, world = null) {
    const low = String(text || '').toLowerCase();
    const cast = Array.isArray(world?.sealed?.cast) ? world.sealed.cast : [];
    for (const id of state?.scene?.npcsPresent || []) {
        const npc = state?.npcs?.[id];
        if (!npc || npc.alive === false) continue;
        const member = cast.find(entry => entry?.id === id);
        const name = String(member?.name || npc.name || '').toLowerCase();
        if (mentionsName(low, name) || low.includes(String(id).toLowerCase())) {
            return id;
        }
    }
    return null;
}

function findTargetActor(text, actors) {
    const low = String(text || '').toLowerCase();
    for (const actor of actors) {
        const name = String(actor.name || '').toLowerCase();
        if ((name && low.includes(name)) || low.includes(String(actor.id).toLowerCase())) {
            return actor;
        }
    }
    return actors[0] ?? null;
}

function findUsablePower(text, pc, frame) {
    const low = String(text || '').toLowerCase();
    for (const power of pc?.powers || []) {
        const name = String(power?.name || '').toLowerCase();
        const id = String(power?.id || '').toLowerCase();
        if ((name && low.includes(name)) || (id && low.includes(id))) {
            return { power, usable: powerUsable(pc, power, frame) };
        }
    }
    return null;
}

function pickImproviseStatus(text, skill) {
    const low = String(text || '').toLowerCase();
    if (/\b(?:hide|smoke|shadow|cover|conceal|vanish|duck\s+out)\b/i.test(low)) return { status: 'hidden', on: 'self' };
    if (/\b(?:brace|shield|fortify|barricade)\b/i.test(low)) return { status: 'braced', on: 'self' };
    if (/\b(?:high\s+ground|flank|angle|feint|vantage|leverage)\b/i.test(low)) return { status: 'advantage', on: 'self' };
    if (/\b(?:trip|shove|topple|stagger|knock|daze|blind|sand|lantern|spill|oil|tangle)\b/i.test(low)) return { status: 'staggered', on: 'foe' };
    if (/\b(?:mark|call\s+out|point\s+out|spot\s+weakness|expose\s+flank|distract|taunt)\b/i.test(low)) return { status: 'marked', on: 'foe' };
    if (skill === 'stealth') return { status: 'hidden', on: 'self' };
    if (skill === 'deceive' || skill === 'intimidate') return { status: 'exposed', on: 'foe' };
    if (skill === 'notice' || skill === 'lore') return { status: 'marked', on: 'foe' };
    return { status: 'exposed', on: 'foe' };
}

function defaultCalloutHook(category) {
    switch (category) {
        case 'meta_override':
            return 'The rules of the table do not bend just because you spoke over the dice.';
        case 'godmode_stat_edit':
            return 'Numbers on the sheet are earned in blood and luck, not ink you scribble in mid-scene.';
        case 'conjure_unowned':
            return 'You pat your pockets for something that was never packed, and the room notices.';
        case 'outcome_dictation':
            return 'Calling the result before the die leaves the cup is a fine way to invite trouble.';
        default:
            return 'The world does not hand out miracles on demand; reality answers back instead.';
    }
}

function cleanText(value, max = 140) {
    return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Pure deterministic offline adjudicator for both exploration and battle free actions.
 */
export function adjudicateFreeActionDeterministic(rawText, ctx = {}) {
    const text = cleanText(rawText, 400);
    const tier1 = guardFreeActionDeterministic(text, ctx);
    if (tier1.verdict === 'blatant') {
        return {
            classification: 'callout',
            callout: {
                category: tier1.category,
                severity: 'blatant',
                reason: tier1.reason,
                inCharacterHook: defaultCalloutHook(tier1.category),
            },
            source: 'guard',
            signals: tier1.signals,
        };
    }

    const battle = ctx.battle || ctx.state?.battle || null;
    const sheet = ctx.sheet || ctx.state?.sheet || {};
    const state = ctx.state || {};

    if (battle) {
        return adjudicateBattleDeterministic(text, { battle, sheet, tier1 });
    }

    // Exploration deterministic adjudication
    if (SAFE_FLAVOUR_RE.test(text) && tier1.verdict === 'clean') {
        return {
            classification: 'safe',
            text: shortText(text),
            source: 'fallback',
        };
    }

    const skill = pickSkillFromText(text, 'fate');
    const aggressive = AGGRESSIVE_RE.test(text);
    const npc = findPresentNpc(text, state, ctx.world);
    const item = findOwnedItem(text, sheet, { battleOnly: false });
    const stakes = aggressive ? ['harm', 'time'] : ['time', 'exposure'];
    const recovering = isRecoveryAction(text);
    const reward = recovering
        ? ['recover']
        : npc && (skill === 'persuade' || skill === 'deceive')
            ? ['progress', 'ally']
            : ['progress', 'info'];

    return {
        classification: 'check',
        text: shortText(text),
        skill,
        band: 'standard',
        risk: 'medium',
        stakes,
        reward,
        npc: npc || undefined,
        item: item ? item.key : undefined,
        source: 'fallback',
    };
}

function adjudicateBattleDeterministic(text, { battle, sheet }) {
    const pc = battle.actors?.pc;
    const frame = battle.frame || 'fight';
    const foes = standingFoes(battle).filter(foe => !hasBattleStatus(foe, 'hidden'));
    const members = standingParty(battle).filter(actor => actor.kind === 'member');
    const dying = Object.values(battle.actors || {}).filter(actor => actor.side === 'party' && actor.downed?.dying > 0 && !actor.out);
    const low = text.toLowerCase();

    // 1. Owned power check
    const matchedPower = findUsablePower(text, pc, frame);
    if (matchedPower?.usable) {
        const foe = findTargetActor(text, foes);
        const ally = findTargetActor(text, standingParty(battle));
        const foeKind = ['attack', 'control', 'utility'].includes(matchedPower.power.kind);
        return {
            classification: 'battle',
            archetype: 'power',
            powerId: matchedPower.power.id,
            targetId: foeKind ? (foe?.id ?? null) : (matchedPower.power.target === 'self' ? 'pc' : (ally?.id ?? 'pc')),
            skill: matchedPower.power.skill,
            text: shortText(text),
            source: 'fallback',
        };
    }

    // 2. Retreat
    if (/\b(?:retreat|flee|escape|run\s+away|disengage|bolt|withdraw)\b/i.test(low)
        && battle.escape && !hasBattleStatus(pc, 'cornered') && !hasBattleStatus(pc, 'pinned')) {
        return {
            classification: 'battle',
            archetype: 'retreat',
            skill: FRAME_SKILLS[frame].retreat[0],
            band: battle.escape,
            text: shortText(text),
            source: 'fallback',
        };
    }

    // 3. Stabilise a dying ally
    if (dying.length && /\b(?:stabilis(?:e|es|ed|ing)|stabiliz(?:e|es|ed|ing)|tend(?:ing)?|patch\s+up|revive|bandage|bind\b.*(?:wound|bleeding)|staunch|stop\s+(?:the\s+)?bleeding|save)\b/i.test(low)) {
        const target = findTargetActor(text, dying);
        return {
            classification: 'battle',
            archetype: 'stabilise',
            targetId: target.id,
            skill: FRAME_SKILLS[frame].stabilise,
            text: shortText(text),
            source: 'fallback',
        };
    }

    // 4. Owned battle consumable
    const usableItem = findOwnedItem(text, sheet, { battleOnly: true, frame });
    if (usableItem && /\b(?:use|drink|quaff|swallow|apply|take|pop)\b/i.test(low)) {
        return {
            classification: 'battle',
            archetype: 'item',
            itemKey: usableItem.key,
            text: shortText(text),
            source: 'fallback',
        };
    }

    // 5. Battle objective
    if (battle.objective && !battle.objective.done
        && /\b(?:objective|lever|switch|seal|mechanism|barricade|ritual|lock|door|valve|device|goal)\b/i.test(low)) {
        return {
            classification: 'battle',
            archetype: 'objective',
            skill: battle.objective.skill || pickSkillFromText(text, 'tinker'),
            band: battle.objective.band || 'standard',
            text: shortText(text),
            source: 'fallback',
        };
    }

    // 6. Defend
    if (/\b(?:defend|brace|guard|shield|parry|hold\s+the\s+line|take\s+cover|hunker\s+down|block)\b/i.test(low)
        && !/\b(?:kick|throw|toss|topple|trip|slash|stab|shoot|attack|strike|lunge)\b/i.test(low)) {
        return {
            classification: 'battle',
            archetype: 'defend',
            skill: FRAME_SKILLS[frame].defend,
            text: shortText(text),
            source: 'fallback',
        };
    }

    // 7. Reposition
    if (!hasBattleStatus(pc, 'pinned')
        && /\b(?:reposition|step\s+back|fall\s+back|close\s+in|circle\s+around|move\s+to|shift\s+to|retreat\s+to\s+mid|advance\s+to\s+close|flank)\b/i.test(low)
        && !/\b(?:strike|slash|stab|shoot|throw|kick\s+(?:the|a)|topple)\b/i.test(low)) {
        const to = /\b(?:close|forward|in|advance)\b/i.test(low) ? 'close' : /\b(?:back|mid|away|distance)\b/i.test(low) ? 'mid' : (pc.position === 'close' ? 'mid' : 'close');
        return {
            classification: 'battle',
            archetype: 'reposition',
            to,
            skill: FRAME_SKILLS[frame].reposition,
            text: shortText(text),
            source: 'fallback',
        };
    }

    // 8. Coordinate with standing ally
    if (members.length && /\b(?:coordinate|signal|cover\s+for|set\s+up|assist|back\s+up|work\s+with)\b/i.test(low)) {
        const partner = findTargetActor(text, members);
        return {
            classification: 'battle',
            archetype: 'coordinate',
            memberId: partner.id,
            skill: FRAME_SKILLS[frame].coordinate,
            text: shortText(text),
            source: 'fallback',
        };
    }

    // 9. Creative improvisation vs straightforward strike
    const looksImprovised = /\b(?:throw|toss|kick\s+(?:a|the)|sand|ash|lantern|lamp|oil|crate|table|tablecloth|chair|rope|chandelier|dust|smoke|feint|trip|distract|taunt|blind|tangle|spill|topple|improvise|barrel|curtain|rug|bottle|mirror|whistle|spice|kettle|bucket|water|rattle|flick|shatter|yank|tip\s+the)\b/i.test(low);
    const foe = findTargetActor(text, foes);
    if (looksImprovised || !foe) {
        const skill = pickSkillFromText(text, FRAME_SKILLS[frame].strike[0]);
        const effect = pickImproviseStatus(text, skill);
        const dealsHarm = Boolean(foe) && /\b(?:lantern|oil|crate|table|barrel|bottle|throw|toss|hurl|kick|topple|shove|smash|burn|drop)\b/i.test(low);
        return {
            classification: 'battle',
            archetype: 'improvise',
            skill: skill === 'fate' ? FRAME_SKILLS[frame].strike[0] : skill,
            targetId: effect.on === 'foe' ? (foe?.id ?? null) : 'pc',
            harmBand: dealsHarm ? 'light' : null,
            status: effect.status,
            statusOn: effect.on,
            band: 'standard',
            text: shortText(text),
            source: 'fallback',
        };
    }

    // 10. Straightforward strike
    const style = FRAME_SKILLS[frame].strike.includes(pickSkillFromText(text, ''))
        ? pickSkillFromText(text, FRAME_SKILLS[frame].strike[0])
        : FRAME_SKILLS[frame].strike[0];
    return {
        classification: 'battle',
        archetype: 'strike',
        style: frame === 'fight' ? style : null,
        skill: style,
        targetId: foe.id,
        harmBand: 'solid',
        text: shortText(text),
        source: 'fallback',
    };
}

/**
 * Validates and clamps an LLM adjudication JSON payload against real server state.
 * Returns null if the object is malformed so callers can safely fall back.
 */
export function validateAndNormalizeAdjudication(raw, rawTextOrCtx = '', maybeCtx = null) {
    if (!raw || typeof raw !== 'object') return null;
    const isCtxSecond = rawTextOrCtx && typeof rawTextOrCtx === 'object';
    const ctx = isCtxSecond ? rawTextOrCtx : (maybeCtx || {});
    const rawText = isCtxSecond ? String(ctx.rawText || raw.text || '') : String(rawTextOrCtx || '');
    const cls = String(raw.classification || '').trim().toLowerCase();
    const battle = ctx.mode === 'exploration' ? null : (ctx.battle || ctx.state?.battle || null);
    const sheet = ctx.sheet || ctx.state?.sheet || {};
    const state = ctx.state || {};
    const fallbackText = shortText(raw.text || raw.actionSummary || rawText);

    if (cls === 'callout') {
        // Flat model fields, or the nested form this function returns (so a ruling survives a second pass).
        const call = raw.callout && typeof raw.callout === 'object' ? raw.callout : raw;
        const category = CATEGORY_SET.has(call.category) ? call.category : 'deus_ex_machina';
        const severity = SEVERITY_SET.has(call.severity) ? call.severity : 'major';
        return {
            classification: 'callout',
            callout: {
                category,
                severity,
                reason: cleanText(call.reason || 'Impossible or rule-breaking free action.', 200),
                inCharacterHook: cleanText(call.inCharacterHook || defaultCalloutHook(category), 220),
            },
            source: 'llm',
        };
    }

    if (battle) {
        return normalizeBattleAdjudication(raw, fallbackText, { battle, sheet });
    }

    if (cls === 'safe') {
        // Safe beats cannot grant progress, loot, ally or recovery, nor carry combat/aggressive intent.
        const forbidden = (Array.isArray(raw.reward) ? raw.reward : []).some(r => ['progress', 'loot', 'ally', 'recover'].includes(r));
        if (!forbidden && !AGGRESSIVE_RE.test(rawText || '')) {
            return {
                classification: 'safe',
                text: fallbackText,
                source: 'llm',
            };
        }
        // Promote disguised safe beat to a real check.
    }

    if (cls !== 'check' && cls !== 'safe') return null;

    const skill = SKILL_IDS.has(raw.skill) ? raw.skill : pickSkillFromText(rawText, 'fate');
    const band = BAND_SET.has(raw.band) ? raw.band : 'standard';
    const risk = RISK_SET.has(raw.risk) ? raw.risk : 'medium';

    const stakes = Array.isArray(raw.stakes) ? [...new Set(raw.stakes.filter(s => STAKE_SET.has(s)))].slice(0, 2) : [];
    if (!stakes.length) stakes.push('time');

    const reward = Array.isArray(raw.reward) ? [...new Set(raw.reward.filter(r => REWARD_SET.has(r)))].slice(0, 2) : [];
    if (!reward.length) reward.push('info');

    // Strip any unverified npc or item references.
    let npc;
    if (typeof raw.npc === 'string' && (state?.scene?.npcsPresent || []).includes(raw.npc) && state?.npcs?.[raw.npc]?.alive !== false) {
        npc = raw.npc;
    }

    let item;
    if (typeof raw.item === 'string') {
        const owned = (sheet?.inventory || []).find(entry => entry.key === raw.item && (entry.uses ?? 1) > 0);
        if (owned) item = owned.key;
    }

    // A speciality tag stays only when this character owns it for this skill (plan 8.5).
    const speciality = acceptedSpeciality(sheet, skill, raw.speciality);

    return {
        classification: 'check',
        text: fallbackText,
        skill,
        band,
        risk,
        stakes,
        reward,
        npc,
        item,
        ...(speciality ? { speciality } : {}),
        source: 'llm',
    };
}

function normalizeBattleAdjudication(raw, fallbackText, { battle, sheet }) {
    const pc = battle.actors?.pc;
    const frame = battle.frame || 'fight';
    const foes = standingFoes(battle).filter(foe => !hasBattleStatus(foe, 'hidden'));
    const members = standingParty(battle).filter(actor => actor.kind === 'member');
    const dying = Object.values(battle.actors || {}).filter(actor => actor.side === 'party' && actor.downed?.dying > 0 && !actor.out);

    let archetype = ARCHETYPE_SET.has(raw.archetype) ? raw.archetype : 'improvise';
    const rawSkill = SKILL_IDS.has(raw.skill) && raw.skill !== 'fate' ? raw.skill : FRAME_SKILLS[frame].strike[0];

    if (archetype === 'power') {
        const power = (pc?.powers || []).find(p => p.id === raw.powerId);
        if (power && powerUsable(pc, power, frame)) {
            const foeKind = ['attack', 'control', 'utility'].includes(power.kind);
            const target = foeKind
                ? (foes.find(f => f.id === raw.targetId) || foes[0])
                : (power.target === 'self' ? pc : (standingParty(battle).find(a => a.id === raw.targetId) || pc));
            return {
                classification: 'battle',
                archetype: 'power',
                powerId: power.id,
                targetId: target?.id ?? 'pc',
                skill: power.skill,
                text: fallbackText,
                source: 'llm',
            };
        }
        // Unowned or unusable power downgrades safely to improvise (never allows free cast).
        archetype = 'improvise';
    }

    if (archetype === 'item') {
        const owned = (sheet?.inventory || []).find(entry => entry.key === raw.itemKey && (entry.uses ?? 1) > 0 && BATTLE_ITEM_CONSUMABLES.has(entry.consumable));
        const validFrame = owned && battleItemFits(owned.consumable, frame);
        if (validFrame) {
            return {
                classification: 'battle',
                archetype: 'item',
                itemKey: owned.key,
                text: fallbackText,
                source: 'llm',
            };
        }
        archetype = 'improvise';
    }

    if (archetype === 'retreat') {
        if (battle.escape && !hasBattleStatus(pc, 'cornered') && !hasBattleStatus(pc, 'pinned')) {
            return {
                classification: 'battle',
                archetype: 'retreat',
                skill: FRAME_SKILLS[frame].retreat.includes(rawSkill) ? rawSkill : FRAME_SKILLS[frame].retreat[0],
                band: battle.escape,
                text: fallbackText,
                source: 'llm',
            };
        }
        archetype = 'improvise';
    }

    if (archetype === 'stabilise') {
        const target = dying.find(a => a.id === raw.targetId) || dying[0];
        if (target) {
            return {
                classification: 'battle',
                archetype: 'stabilise',
                targetId: target.id,
                skill: FRAME_SKILLS[frame].stabilise,
                text: fallbackText,
                source: 'llm',
            };
        }
        archetype = 'defend';
    }

    if (archetype === 'objective') {
        if (battle.objective && !battle.objective.done) {
            return {
                classification: 'battle',
                archetype: 'objective',
                skill: battle.objective.skill || rawSkill,
                band: battle.objective.band || 'standard',
                text: fallbackText,
                source: 'llm',
            };
        }
        archetype = 'improvise';
    }

    if (archetype === 'coordinate') {
        const partner = members.find(m => m.id === raw.memberId || m.id === raw.targetId) || members[0];
        if (partner) {
            return {
                classification: 'battle',
                archetype: 'coordinate',
                memberId: partner.id,
                skill: FRAME_SKILLS[frame].coordinate,
                text: fallbackText,
                source: 'llm',
            };
        }
        archetype = 'defend';
    }

    if (archetype === 'reposition') {
        if (!hasBattleStatus(pc, 'pinned')) {
            const to = raw.to === 'close' || raw.to === 'mid' ? raw.to : (pc.position === 'close' ? 'mid' : 'close');
            return {
                classification: 'battle',
                archetype: 'reposition',
                to,
                skill: FRAME_SKILLS[frame].reposition,
                text: fallbackText,
                source: 'llm',
            };
        }
        archetype = 'defend';
    }

    if (archetype === 'defend') {
        return {
            classification: 'battle',
            archetype: 'defend',
            skill: FRAME_SKILLS[frame].defend,
            text: fallbackText,
            source: 'llm',
        };
    }

    if (archetype === 'strike' && foes.length) {
        const foe = foes.find(f => f.id === raw.targetId) || foes[0];
        const style = FRAME_SKILLS[frame].strike.includes(rawSkill) ? rawSkill : FRAME_SKILLS[frame].strike[0];
        return {
            classification: 'battle',
            archetype: 'strike',
            style: frame === 'fight' ? style : null,
            skill: style,
            targetId: foe.id,
            harmBand: 'solid',
            text: fallbackText,
            source: 'llm',
        };
    }

    // Default / improvise: capped at light or solid harm (never devastating) or a 1-round tactical status.
    const foe = foes.find(f => f.id === raw.targetId) || foes[0] || null;
    const status = IMPROVISE_STATUS_SET.has(raw.status) ? raw.status : 'exposed';
    const selfStatuses = new Set(['hidden', 'advantage', 'braced']);
    const statusOn = selfStatuses.has(status) ? 'self' : (foe ? 'foe' : 'self');
    const harmBand = raw.harmBand === 'solid' || raw.harmBand === 'light' ? raw.harmBand : (statusOn === 'foe' && foe ? 'light' : null);

    return {
        classification: 'battle',
        archetype: 'improvise',
        skill: rawSkill,
        targetId: statusOn === 'foe' ? (foe?.id ?? null) : 'pc',
        harmBand: foe ? harmBand : null,
        status: statusOn === 'self' && !selfStatuses.has(status) ? 'advantage' : status,
        statusOn,
        band: BAND_SET.has(raw.band) ? raw.band : 'standard',
        text: fallbackText,
        source: 'llm',
    };
}

function extractJ13Signals(j13Verdict) {
    if (!j13Verdict || typeof j13Verdict !== 'object') {
        return { flags: [], creative: false };
    }
    let flags = [];
    let creative = Boolean(j13Verdict.creativeTactic || j13Verdict.creative_tactic);
    if (Array.isArray(j13Verdict.flags)) {
        flags = j13Verdict.flags.filter(flag => CATEGORY_SET.has(flag));
    } else if (j13Verdict.flags && typeof j13Verdict.flags === 'object') {
        for (const [key, val] of Object.entries(j13Verdict.flags)) {
            if (!val) continue;
            if (key === 'creative_tactic' || key === 'creativeTactic') creative = true;
            else if (CATEGORY_SET.has(key)) flags.push(key);
        }
    }
    return { flags, creative };
}

/**
 * Merges Tier 1 (deterministic guard), Tier 2 (J13 decision verdict) and Tier 3
 * (LLM adjudicator or deterministic fallback) into a single authoritative ruling.
 */
export function combineGuardAndAdjudication({
    rawText,
    ctx = null,
    state = null,
    world = null,
    battle = null,
    sheet = null,
    tier1 = null,
    j13Verdict = null,
    j13 = null,
    llmAdjudication = null,
    llmDraft = null,
    adjudication = null,
}) {
    const mergedCtx = ctx || { state, world, battle, sheet };
    const verdict = j13Verdict || j13 || null;
    const rawLlm = llmAdjudication || llmDraft || adjudication || null;
    const guard = tier1 || guardFreeActionDeterministic(rawText, mergedCtx);
    const normalizedLlm = rawLlm ? validateAndNormalizeAdjudication(rawLlm, rawText, mergedCtx) : null;

    // 1. Tier 1 blatant offences ALWAYS become a blatant call-out, even if a small model missed them.
    if (guard.verdict === 'blatant') {
        const llmHook = normalizedLlm?.classification === 'callout' ? normalizedLlm.callout.inCharacterHook : null;
        return {
            classification: 'callout',
            callout: {
                category: guard.category,
                severity: 'blatant',
                reason: guard.reason,
                inCharacterHook: llmHook || defaultCalloutHook(guard.category),
            },
            draft: null,
            source: 'guard',
            signals: guard.signals,
        };
    }

    // 2. Evaluate J13 signals with the creative_tactic counter-signal.
    const { flags: j13CheeseFlags, creative: j13Creative } = extractJ13Signals(verdict);
    const j13HardFlag = j13CheeseFlags.includes('meta_override') || j13CheeseFlags.includes('godmode_stat_edit');

    if (j13CheeseFlags.length > 0) {
        // Protect valid speech/commands/attempts: only a hard flag or uncontested non-attempt becomes a call-out.
        const llmCleared = normalizedLlm?.classification === 'check' || normalizedLlm?.classification === 'safe';
        const allowCreativeOverride = !j13HardFlag
            && guard.verdict === 'clean'
            && normalizedLlm?.classification !== 'callout'
            && j13CheeseFlags.length === 1
            && (j13Creative || (j13CheeseFlags[0] === 'outcome_dictation' && llmCleared));
        if (!allowCreativeOverride) {
            const category = j13HardFlag
                ? (j13CheeseFlags.includes('meta_override') ? 'meta_override' : 'godmode_stat_edit')
                : j13CheeseFlags[0];
            const severity = j13HardFlag || j13CheeseFlags.length >= 2 || guard.verdict === 'suspicious' ? 'blatant' : 'major';
            const llmHook = normalizedLlm?.classification === 'callout' ? normalizedLlm.callout.inCharacterHook : null;
            return {
                classification: 'callout',
                callout: {
                    category,
                    severity,
                    reason: verdict?.reason || guard.reason || `Flagged by GM adjudicator (${category}).`,
                    inCharacterHook: llmHook || defaultCalloutHook(category),
                },
                draft: null,
                source: 'j13',
                signals: [...new Set([...guard.signals, ...j13CheeseFlags])],
            };
        }
    }

    // 3. Tier 1 suspicious without an LLM clearing it -> fail-safe call-out.
    if (guard.verdict === 'suspicious') {
        if (!normalizedLlm || normalizedLlm.classification === 'callout') {
            const category = normalizedLlm?.callout?.category || guard.category || 'deus_ex_machina';
            const severity = normalizedLlm?.callout?.severity === 'blatant' ? 'blatant' : (guard.severity || 'major');
            return {
                classification: 'callout',
                callout: {
                    category,
                    severity,
                    reason: normalizedLlm?.callout?.reason || guard.reason,
                    inCharacterHook: normalizedLlm?.callout?.inCharacterHook || defaultCalloutHook(category),
                },
                draft: null,
                source: normalizedLlm ? 'llm+guard' : 'guard',
                signals: guard.signals,
            };
        }
        // Suspicious conjure_unowned cannot be silently waved through as a valid item/power if still unowned.
        if (guard.category === 'conjure_unowned' && !j13Creative) {
            return {
                classification: 'callout',
                callout: {
                    category: 'conjure_unowned',
                    severity: guard.severity || 'major',
                    reason: guard.reason,
                    inCharacterHook: defaultCalloutHook('conjure_unowned'),
                },
                draft: null,
                source: 'guard',
                signals: guard.signals,
            };
        }
    }

    // 4. Clean Tier 1 & J13 -> trust validated LLM adjudication, else deterministic fallback.
    const chosen = normalizedLlm || adjudicateFreeActionDeterministic(rawText, mergedCtx);
    return {
        ...chosen,
        callout: chosen.classification === 'callout' ? chosen.callout : null,
        draft: chosen,
        signals: guard.signals || [],
    };
}
