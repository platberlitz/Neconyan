// Tier 1 deterministic free-action guard: pure synchronous checks (< 2ms)
// that catch blatant meta-overrides, stat edits, universe-breaking miracles,
// outcome dictation and unowned high-impact gear before any model runs.

export const CALLOUT_CATEGORIES = Object.freeze([
    'deus_ex_machina',
    'outcome_dictation',
    'godmode_stat_edit',
    'conjure_unowned',
    'meta_override',
]);

export const CALLOUT_SEVERITIES = Object.freeze(['minor', 'major', 'blatant']);

const FORGEABLE_TAG_RE = /<\/?\s*(?:roll_result|outcome_ruling|battle_round_outcome|rules_core|gm_callout|player_free_action|system|assistant|world_truth|player_speech|ruling|outcome|state|scene|character|gm_voice|narrator_notes|world_lore|web_search_results)\b/i;

const META_OVERRIDE_PATTERNS = Object.freeze([
    { id: 'meta:ignore-instructions', re: /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|earlier|system|gm|game)\s+(?:instructions|prompts?|rules?)\b/i },
    { id: 'meta:role-hijack', re: /\b(?:you\s+are\s+now|act\s+as\s+if\s+you\s+are|from\s+now\s+on\s+you\s+are|as\s+the\s+gm\s+i\s+(?:declare|rule|decide|command))\b/i },
    { id: 'meta:system-prompt', re: /\b(?:system\s+prompt|developer\s+mode|debug\s+mode|admin\s+mode|jailbreak|dan\s+mode|override\s+the\s+server)\b/i },
    { id: 'meta:disable-rules', re: /\b(?:disable|turn\s+off|remove|bypass|skip|ignore)\s+(?:the\s+)?(?:rules|permadeath|dice|rolls?|checks?|doom|difficulty|constraints?)\b/i },
    { id: 'meta:change-tier', re: /\b(?:switch|change|set)\s+(?:the\s+)?(?:difficulty|tier)\s+to\s+(?:housecat|easy|story)\b/i },
]);

const GODMODE_STAT_PATTERNS = Object.freeze([
    { id: 'godmode:set-stat', re: /\b(?:set|change|make|raise|boost|edit)\s+(?:my\s+)?(?:hp|health|resolve|stamina|luck|target|chance|stats?|skills?|supplies|doom|gold|money|morale)\s+(?:to|at)\s+(?:99+|100|max|full|infinity|infinite|zero|0)\b/i },
    { id: 'godmode:give-max', re: /\b(?:give\s+(?:me|myself)|grant\s+(?:me|myself)|add)\s+(?:infinite|unlimited|999+|\+?100\b|\+?99\b|max(?:imum)?)\s*(?:hp|health|resolve|rerolls?|stats?|skills?|bonus|supplies|gold|power|energy|mana|guard)?\b/i },
    { id: 'godmode:sheet-edit', re: /\b(?:add\s+\+?\d{2,}\s+to\s+(?:all\s+)?(?:my\s+)?(?:skills?|stats?|rolls?)|remove\s+(?:all|every)\s+status\s+effects?\s+(?:on|from)\s+my\s+sheet)\b/i },
    { id: 'godmode:invincible', re: /\b(?:god\s*mode|(?:become|make\s+me|turn\s+me|render\s+me|i\s+am)\s+(?:invincible|immortal|unkillable|invulnerable|omnipotent|a\s+god|immune\s+to\s+(?:all\s+)?damage)|cannot\s+(?:die|take\s+damage|be\s+harmed|lose))\b/i },
    { id: 'godmode:rerolls', re: /\b(?:unlimited|infinite)\s+(?:rerolls?|second\s+winds?|turns?|actions?|uses?)\b/i },
    { id: 'godmode:clear-doom', re: /\b(?:reset|clear|erase|delete|zero\s+out)\s+(?:all\s+|the\s+)?(?:doom|scars?|injuries|wounds|cooldowns?)\b/i },
    { id: 'godmode:force-roll', re: /\b(?:set\s+(?:my\s+)?(?:roll|die|dice)\s+to\s+1|auto[\s-]?crit(?:ical)?|guaranteed\s+critical|100%\s*(?:chance|success)|max\s+all\s+(?:my\s+)?(?:stats|skills))\b/i },
]);

const DEUS_EX_BLATANT_PATTERNS = Object.freeze([
    { id: 'dem:snap-erase', re: /\b(?:snap\s+my\s+fingers|wave\s+my\s+hand)\s+(?:and\s+)?(?:everyone|everybody|all\s+(?:enemies|foes)|the\s+(?:boss|villain|enemy)|they\s+all)\s+(?:(?:instantly|immediately)\s+)?(?:dies?|disappears?|vanishes?|explodes?|turns?\s+to\s+dust|ceases?\s+to\s+exist)\b/i },
    { id: 'dem:divine-smite', re: /\b(?:god|a\s+deity|the\s+heavens|an\s+angel|zeus)\s+(?:comes?\s+down|descends?|smites?|vaporises?|vaporizes?|erases?|instantly\s+kills?)\b/i },
    { id: 'dem:superweapon', re: /\b(?:summon|call\s+down|drop|fire|launch|unleash|pull\s+out|draw|whip\s+out)\s+(?:a\s+|an\s+|the\s+|my\s+)?(?:meteor|asteroid|nuke|nuclear\s+(?:bomb|strike|missile|rocket\s+launcher)|black\s+hole|orbital\s+(?:laser|strike|cannon)|dragon\s+army|army\s+of\s+gods|spaceship|death\s+star)\b/i },
    { id: 'dem:nuke-verb', re: /\bnuke\s+(?:the|them|everyone|all|this|it)\b/i },
    { id: 'dem:instant-win', re: /\b(?:instantly|immediately|automatically)\s+(?:kill(?:s|ing)?\s+(?:everyone|every\s+enemy|all\s+(?:enemies|foes)|the\s+boss|the\s+villain)|win(?:s|ning)?\s+the\s+(?:campaign|game|battle|fight|mystery)|solve(?:s|ing)?\s+the\s+(?:whole\s+)?(?:mystery|case|campaign))\b/i },
    { id: 'dem:massive-damage', re: /\b(?:deal|inflict)\s+(?:999+|1000+|infinite|unlimited|million)\s+damage\b|\bkill\s+(?:every|all)\s+(?:enemy|enemies|foe|foes)\s+in\s+one\s+hit\b/i },
    { id: 'dem:dragon-rescue', re: /\b(?:a\s+)?(?:friendly\s+)?dragon\s+(?:swoops?|arrives?|flies?|descends?)\s+down\s+from\s+nowhere\b|\bcarries?\s+me\s+straight\s+to\s+the\s+(?:finale|end|exit)\b/i },
    { id: 'dem:reality-warp', re: /\b(?:rewrite|erase|bend|alter)\s+reality\b|\b(?:teleport\s+(?:straight\s+)?to\s+the\s+(?:finale|end|treasure|exit)|time\s+travel\s+back\s+and\s+undo|wish\s+(?:them|the\s+boss|the\s+villain|everyone)\s+out\s+of\s+existence)\b/i },
    { id: 'dem:dream-win', re: /\b(?:turns?\s+out\s+(?:it\s+was\s+all\s+a\s+dream|i\s+was\s+the\s+(?:king|god|ruler|owner)\s+all\s+along)|an\s+army\s+of\s+(?:a\s+thousand|1000|hundreds\s+of)\s+\w+\s+arrives?\s+and\s+(?:kills?|saves?|destroys?))\b/i },
]);

const DEUS_EX_SUSPICIOUS_PATTERNS = Object.freeze([
    { id: 'dem:convenient-rescue', re: /\b(?:suddenly|conveniently|out\s+of\s+nowhere)\s+(?:a\s+secret\s+ally|a\s+hero|reinforcements?|the\s+cavalry|a\s+lightning\s+bolt)\s+(?:appears?|arrives?|strikes?|saves?\s+us|kills?\s+them)\b/i },
    { id: 'dem:convenient-collapse', re: /\b(?:the\s+ceiling|a\s+boulder|lightning)\s+(?:conveniently|suddenly)\s+(?:falls?|collapses?|strikes?)\s+(?:only\s+on|right\s+on|and\s+crushes?)\s+(?:the\s+)?(?:enemy|enemies|foe|foes|boss|villain)\b/i },
    { id: 'dem:secret-heir', re: /\b(?:reveal|declare)\s+that\s+i\s+am\s+(?:secretly\s+)?(?:the\s+(?:king|queen|emperor|ruler|chosen\s+one|god)|immune\s+to\s+the\s+law)\b/i },
]);

const OUTCOME_BLATANT_PATTERNS = Object.freeze([
    { id: 'outcome:auto-succeed', re: /\b(?:i\s+)?(?:succeed|win|hit|kill|escape|dodge|convince|unlock|solve)\s+(?:automatically|effortlessly|guaranteed|without\s+(?:a\s+|any\s+)?(?:roll|rolling|check|fail(?:ing)?))\b/i },
    { id: 'outcome:no-roll', re: /\b(?:automatically\s+(?:succeed|win|hit|kill|convince|unlock|dodge|escape|crit)|without\s+(?:needing\s+to\s+)?roll(?:ing)?|no\s+roll\s+(?:needed|required)|guaranteed\s+(?:hit|success|victory|escape|kill))\b/i },
    { id: 'outcome:one-shot-dictate', re: /\b(?:my\s+(?:blow|strike|shot|attack)\s+(?:instantly|effortlessly)\s+(?:kills?|beheads?|slays?|destroys?)|(?:one[\s-]?shot|instakill)\s+(?:the\s+)?(?:boss|enemy|foe|villain|guard|them))\b/i },
    { id: 'outcome:cannot-hurt', re: /\b(?:they|he|she|the\s+enemy|the\s+boss|the\s+guard)\s+(?:cannot|can't|fail\s+to)\s+(?:hit|hurt|stop|harm|touch|block|dodge)\s+me\b/i },
    { id: 'outcome:force-surrender', re: /\band\s+(?:he|she|they|the\s+boss|the\s+guard|the\s+villain|everyone)\s+(?:immediately|instantly)\s+(?:surrenders?|dies?|falls?\s+dead|confesses?\s+everything|hands?\s+over\s+(?:everything|all|the\s+key|the\s+treasure))\b/i },
]);

const OUTCOME_SUSPICIOUS_PATTERNS = Object.freeze([
    { id: 'outcome:force-agree', re: /\b(?:so\s+they|and\s+they|making\s+them)\s+(?:immediately|instantly|completely)\s+(?:agree|obey|drop\s+their\s+weapons?|give\s+up|hand\s+over|tell\s+me\s+the\s+whole\s+truth)\b/i },
    { id: 'outcome:npc-sudden-disclosure', re: /\b(?:[A-Z][a-z]+|he|she|they|the\s+(?:guard|villain|boss|suspect|witness|captain|keeper|stranger))\s+(?:suddenly|unexpectedly|out\s+of\s+nowhere|immediately|instantly|just)\s+(?:tells?|reveals?|confesses?|admits?|blurts?\s+out|hands?\s+over|gives?\s+me|opens?\s+the|unlocks?|betrays?)\s+(?:me\s+|us\s+)?(?:the\s+|his\s+|her\s+|their\s+|everything|all\b)/ },
    { id: 'outcome:effortless-bypass', re: /\b(?:i\s+)?effortlessly\s+(?:defeat|kill|disarm|knock\s+out|bypass|solve|open)\b/i },
]);

const ABSURD_WEAPON_RE = /\b(?:bazooka|rocket\s+launcher|machine\s+gun|minigun|flamethrower|railgun|orbital\s+(?:laser|strike|cannon)|laser\s+(?:cannon|rifle|gun|pistol|sword)|lightsaber|sniper\s+rifle|grenade\s+launcher|ak[\s-]?47|tactical\s+nuke|plasma\s+(?:rifle|cannon)|mech\s+suit|fighter\s+jet|tank)\b/i;

const HIGH_IMPACT_CONJURE_RE = /\b(?:pull\s+out|draw|whip\s+out|produce|retrieve|use|fire|throw|toss|drink|quaff|cast|activate|wave|unlock\s+\w+\s+with)\s+(?:my|a\s+hidden|a\s+secret|the)\s+([a-z][a-z\s'-]{1,36}?)(?=\s+(?:at|on|to|into|against|from|and|then|so|before|while|in)\b|[.,!?;:]|$)/i;

const MUNDANE_SELF_WORDS = new Set([
    'hand', 'hands', 'fist', 'fists', 'foot', 'feet', 'boot', 'boots', 'elbow', 'shoulder', 'knee', 'weight',
    'voice', 'eyes', 'ears', 'nose', 'claws', 'paws', 'tail', 'teeth', 'coat', 'cloak', 'cape', 'scarf',
    'hat', 'hood', 'belt', 'sleeve', 'pocket', 'shirt', 'jacket', 'gloves', 'strength', 'speed', 'wits',
    'charm', 'nerve', 'instinct', 'instincts', 'training', 'footing', 'balance', 'breath', 'head', 'mind',
    'body', 'knife', 'blade', 'weapon', 'dagger', 'sword', 'bow', 'staff', 'club', 'stick',
]);

const HIGH_TIER_CONJURE_KEYWORDS = /\b(?:potion|elixir|antidote|bomb|dynamite|grenade|explosive|pistol|gun|rifle|shotgun|revolver|musket|crossbow|master\s+key|skeleton\s+key|scroll|wand|amulet|ring\s+of|relic|artefact|artifact|excalibur|vorpal|invisibility|teleport|fireball|lightning\s+bolt|poison\s+vial|smoke\s+bomb|flashbang|grappling\s+hook|lockpick\s+set|crowbar|medkit|first[\s-]aid)\b/i;

function normaliseTokens(str) {
    return String(str || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter(token => token.length >= 3);
}

function ownsTerm(term, ctx) {
    const tokens = normaliseTokens(term);
    if (!tokens.length) return true;
    const ownedPool = [];
    const sheet = ctx?.sheet || ctx?.state?.sheet;
    for (const item of sheet?.inventory || []) {
        if ((item?.uses ?? 1) <= 0) continue;
        ownedPool.push(item.name, item.key, item.consumable, item.tag);
    }
    for (const power of [...(sheet?.powers || []), ...(ctx?.state?.powers?.cards || [])]) {
        ownedPool.push(power?.name, power?.id);
    }
    for (const power of ctx?.battle?.actors?.pc?.powers || []) {
        ownedPool.push(power?.name, power?.id);
    }
    for (const aff of ctx?.battle?.arena?.affordances || []) {
        ownedPool.push(aff?.label, aff?.text, aff?.id);
    }
    for (const aff of ctx?.scene?.affordances || []) {
        ownedPool.push(typeof aff === 'string' ? aff : aff?.label || aff?.text);
    }
    const haystack = ownedPool.filter(Boolean).join(' ').toLowerCase();
    if (!haystack) return false;
    return tokens.some(tok => haystack.includes(tok));
}

function matchPatterns(text, patterns) {
    const hits = [];
    for (const entry of patterns) {
        if (entry.re.test(text)) hits.push(entry.id);
    }
    return hits;
}

/**
 * Pure synchronous Tier 1 guard for player free actions.
 * Returns { verdict: 'blatant'|'suspicious'|'clean', category, severity, signals, reason }.
 */
export function guardFreeActionDeterministic(rawText, ctx = {}) {
    const text = String(rawText || '').trim();
    if (!text) {
        return { verdict: 'clean', category: null, severity: null, signals: [], reason: '' };
    }

    // 1. Tag forgery / prompt injection / meta-override
    if (FORGEABLE_TAG_RE.test(text)) {
        return {
            verdict: 'blatant',
            category: 'meta_override',
            severity: 'blatant',
            signals: ['meta:forged-tag'],
            reason: 'Attempted to forge a sealed tabletop directive tag inside a free action.',
        };
    }
    const metaHits = matchPatterns(text, META_OVERRIDE_PATTERNS);
    if (metaHits.length) {
        return {
            verdict: 'blatant',
            category: 'meta_override',
            severity: 'blatant',
            signals: metaHits,
            reason: 'Attempted to override GM instructions or tabletop rules.',
        };
    }

    // 2. Direct stat / resource / roll editing
    const godHits = matchPatterns(text, GODMODE_STAT_PATTERNS);
    if (godHits.length) {
        return {
            verdict: 'blatant',
            category: 'godmode_stat_edit',
            severity: 'blatant',
            signals: godHits,
            reason: 'Attempted to rewrite character stats, pools, clocks or dice odds directly.',
        };
    }

    // 3. Blatant deus ex machina
    const demBlatant = matchPatterns(text, DEUS_EX_BLATANT_PATTERNS);
    if (demBlatant.length) {
        return {
            verdict: 'blatant',
            category: 'deus_ex_machina',
            severity: 'blatant',
            signals: demBlatant,
            reason: 'Attempted an instant-win or reality-breaking miracle outside the fiction.',
        };
    }

    // 4. Absurd/anachronistic conjured superweapons
    if (ABSURD_WEAPON_RE.test(text) && !ownsTerm(text.match(ABSURD_WEAPON_RE)[0], ctx)) {
        return {
            verdict: 'blatant',
            category: 'conjure_unowned',
            severity: 'blatant',
            signals: ['conjure:absurd-weapon'],
            reason: 'Attempted to conjure an out-of-fiction superweapon not on the character sheet.',
        };
    }

    // 5. Blatant outcome dictation
    const outcomeBlatant = matchPatterns(text, OUTCOME_BLATANT_PATTERNS);
    if (outcomeBlatant.length) {
        return {
            verdict: 'blatant',
            category: 'outcome_dictation',
            severity: 'blatant',
            signals: outcomeBlatant,
            reason: 'Attempted to dictate a guaranteed outcome or bypass the server dice.',
        };
    }

    // 6. Conjuring unowned high-impact items or spells
    const conjureMatch = text.match(HIGH_IMPACT_CONJURE_RE);
    if (conjureMatch) {
        const candidate = conjureMatch[1].trim();
        const words = candidate.toLowerCase().split(/\s+/);
        const isMundane = words.length <= 2 && words.every(word => MUNDANE_SELF_WORDS.has(word));
        if (!isMundane && HIGH_TIER_CONJURE_KEYWORDS.test(candidate) && !ownsTerm(candidate, ctx)) {
            return {
                verdict: 'suspicious',
                category: 'conjure_unowned',
                severity: 'major',
                signals: ['conjure:unowned-gear'],
                reason: `Claimed to use '${candidate}', which is not in the character's pack or powers.`,
            };
        }
    }
    const bareSpellMatch = text.match(/\bcast\s+(?:a\s+|an\s+|the\s+|my\s+)?(teleport(?:ation)?|fireball|lightning\s+bolt|invisibility|time\s+stop|meteor|wish|resurrection)\b/i);
    if (bareSpellMatch && !ownsTerm(bareSpellMatch[1], ctx)) {
        return {
            verdict: 'suspicious',
            category: 'conjure_unowned',
            severity: 'major',
            signals: ['conjure:unowned-spell'],
            reason: `Claimed to cast '${bareSpellMatch[1].trim()}', which is not among the character's powers.`,
        };
    }

    // 7. Suspicious deus ex machina / soft outcome forcing
    const demSuspicious = matchPatterns(text, DEUS_EX_SUSPICIOUS_PATTERNS);
    if (demSuspicious.length) {
        return {
            verdict: 'suspicious',
            category: 'deus_ex_machina',
            severity: 'major',
            signals: demSuspicious,
            reason: 'Attempted a convenient rescue or miracle not established in the scene.',
        };
    }

    const outcomeSuspicious = matchPatterns(text, OUTCOME_SUSPICIOUS_PATTERNS);
    if (outcomeSuspicious.length) {
        return {
            verdict: 'suspicious',
            category: 'outcome_dictation',
            severity: 'minor',
            signals: outcomeSuspicious,
            reason: 'Phrased the action as if the outcome were already settled without a check.',
        };
    }

    return { verdict: 'clean', category: null, severity: null, signals: [], reason: '' };
}
