// Live LLM choice writers for every online choice point in Boxes & Kitties and
// Kamige Maker: scene actions, Talk topics and follow-ups, and fixed-mechanic
// rewording (decisions, authored checks, finale, battle).
// Code still owns every sealed target, chance, outcome, route and effect; the
// model only writes fresh, scene- and relationship-specific choices.

import { compilePrompt } from '../prompts/compiler.js';
import { sheetSummary } from '../prompts/context.js';
import { CHOICE_TEXT_MAX, CHOICE_TEXT_MIN } from '../rules/constants.js';
import { sealChoices } from '../rules/fallback-choices.js';
import { signatureFor } from '../rules/signature.js';
import { validateChoiceSet } from '../rules/stakes.js';
import { BANDS, FATE_SKILL, REWARDS, RISKS, SKILLS, STAKES } from '../rules/tables/v1.js';
import { unmark } from '../soft-state.js';
import { acceptModelChoices, parseChoices } from './choices.js';

const SCENE_TARGET = 3;
const TALK_TARGET = 4;
const TALK_LABEL_MIN = 6;
const TALK_LABEL_MAX = 140;
const TALK_GIST_MAX = 280;
const REWORD_MIN = 6;
const REWORD_MAX = 160;

// Reject concrete game-mechanics / stat-sheet leaks without blocking ordinary
// prose and romance words like "heart", "trust", "chance", or "resolve".
const MECHANICS = /\b(dc\s*\d+|d100|d20|roll\s+(?:a|for|against)\b|skill\s+check|hit\s+points?|max\s+hp|\bhp\b|\bxp\b|\bstat\s+(?:check|boost|bonus|modifier)|(?:target|success|failure)\s+(?:number|rate|chance|roll)|(?:heart|trust|doom|resolve)\s+(?:meter|bar|gauge|score|points?|stat|level|stage)|\+\d+\s*(?:hp|xp|resolve|heart|trust|doom|modifier|bonus)|critical\s+(?:hit|success|failure))\b|\d+\s*%/i;
const STOCK_TALK = /\b(what is going on here|tell me about this place|what happens next|any news around here)\b/i;
const VALID_TALK_KINDS = new Set(['ask', 'banter', 'react', 'follow', 'tell', 'probe']);

function cleanText(text) {
    return unmark(String(text ?? '')).replace(/\s+/g, ' ').trim();
}

export function normKey(text) {
    return cleanText(text)
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function isFresh(proposed, original) {
    const a = normKey(proposed);
    const b = normKey(original);
    if (!a) return false;
    if (!b) return true;
    return a !== b;
}

function hasSecret(text, secrets) {
    if (!Array.isArray(secrets) || !secrets.length) return false;
    const lower = cleanText(text).normalize('NFKC').toLowerCase();
    for (const secret of secrets) {
        const needle = cleanText(secret).normalize('NFKC').toLowerCase();
        if (needle.length >= 4 && lower.includes(needle)) return true;
    }
    return false;
}

function pickValidSet(proposals, rules, target) {
    if (proposals.length < target) return null;
    if (proposals.length === target) {
        return validateChoiceSet(proposals, rules).length === 0 ? proposals : null;
    }
    const chosen = [];
    const search = start => {
        if (chosen.length === target) {
            return validateChoiceSet(chosen, rules).length === 0 ? [...chosen] : null;
        }
        for (let i = start; i <= proposals.length - (target - chosen.length); i += 1) {
            chosen.push(proposals[i]);
            const found = search(i + 1);
            if (found) return found;
            chosen.pop();
        }
        return null;
    };
    return search(0);
}

function peopleSummary(people) {
    if (!Array.isArray(people) || !people.length) return 'Present: nobody else in the scene.';
    const lines = people.map(person => {
        const parts = [person.name];
        if (person.isGm) parts.push('(Game Master at the table)');
        else if (person.role) parts.push(`(${person.role})`);
        if (person.bond) parts.push(`- ${person.bond}`);
        if (person.id) parts.push(`[${person.id}]`);
        return parts.join(' ');
    });
    return `Present:\n- ${lines.join('\n- ')}`;
}

function romanceGuidance(offer, { mode = 'scene' } = {}) {
    const lines = [];
    if (offer.romanceActive && !offer.speaker?.isGm) {
        if (mode === 'talk') {
            lines.push('Romance is active in this story: when fitting for this speaker and their current bond boundary, include one specific, grounded emotional or romantic option using voice and subtext (a quiet admission, a lingering question, a charged tease or attentive gesture) alongside genuinely distinct plot, banter or practical angles - never forcing unwanted intimacy.');
        } else {
            lines.push('Romance is active in this story: when a fitting partner is present and the scene invites it, include one specific emotional or romantic move using voice and subtext that respects their current bond boundary alongside genuinely distinct practical or investigative ways to advance - never forcing unwanted intimacy.');
        }
    } else if (offer.romanceDisabled) {
        lines.push('Keep options non-romantic: respect the story\'s non-romance setting and boundaries.');
    }
    if (offer.gmName && !offer.gmBonded) {
        lines.push(`Never write romantic, flirtatious or intimate choices aimed at the Game Master (${offer.gmName}).`);
    }
    return lines.join('\n');
}

function extractJsonArray(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return null;
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1].trim() : text;
    try {
        const parsed = JSON.parse(candidate);
        if (Array.isArray(parsed)) return parsed;
        if (parsed && Array.isArray(parsed.choices)) return parsed.choices;
        if (parsed && Array.isArray(parsed.topics)) return parsed.topics;
    } catch {
        // Fall through to bracket slice below.
    }
    const start = candidate.indexOf('[');
    if (start < 0) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < candidate.length; i += 1) {
        const ch = candidate[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') { inString = true; continue; }
        if (ch === '[') depth += 1;
        else if (ch === ']') {
            depth -= 1;
            if (depth === 0) {
                try {
                    const parsed = JSON.parse(candidate.slice(start, i + 1));
                    return Array.isArray(parsed) ? parsed : null;
                } catch {
                    return null;
                }
            }
        }
    }
    return null;
}

function compiled(ctx, task) {
    const offer = ctx.offer ?? {};
    const state = offer.state ?? ctx.state ?? {};
    const out = compilePrompt({
        moduleId: 'choices',
        campaign: ctx.campaign,
        world: ctx.world,
        history: ctx.history,
        persona: ctx.persona,
        gm: ctx.gm,
        guests: ctx.guests,
        ruling: { sheet: sheetSummary(state) },
        characterSheet: ctx.characterSheet,
        story: ctx.story,
        storyLanguage: ctx.storyLanguage ?? null,
        dead: ctx.dead,
        task,
        budget: ctx.budget,
    });
    return { ...out, promptMeta: out.meta };
}

export const sceneChoicesModule = {
    id: 'scene-choices',
    role: 'choices',
    maxTokens: 460,
    buildMessages(ctx = {}) {
        const offer = ctx.offer ?? {};
        const state = offer.state ?? {};
        const target = offer.targetCount ?? SCENE_TARGET;
        const fatePerSet = signatureFor(offer.seal?.signatureId ?? 'none').fatePerSet;
        const skills = [...Object.keys(SKILLS), ...(fatePerSet > 0 ? [FATE_SKILL] : [])]
            .filter(skill => !(offer.world?.sealed?.noFights && ['melee', 'ranged'].includes(skill)));
        const hasGear = Array.isArray(state.sheet?.inventory) && state.sheet.inventory.some(item => item?.owned !== false && (item?.qty ?? 1) > 0);
        const livingNpcs = (offer.people ?? []).filter(person => !person.isGm && person.id);
        const allowedStakes = STAKES.filter(stake => (stake === 'gear' ? hasGear : true) && (stake === 'relationship' ? livingNpcs.length > 0 : true));
        const allowedRewards = REWARDS.filter(reward => (reward === 'ally' ? livingNpcs.length > 0 : true));
        const minSkills = target >= 4 ? 3 : 2;
        const progressRiskRule = (state.act ?? 1) > 1
            ? 'In Act 2 or later, reward "progress" MUST use risk "medium", "high" or "deadly" (never "low").'
            : 'Use risk "medium" or "high" on "progress" actions when there is real tension, and never pair reward "recover" with risk "deadly".';
        const safeRule = offer.seal?.tierId === 'ironcat'
            ? 'High-danger Ironcat rules apply; every risk level is allowed.'
            : 'Include at least one safe option with risk "low" or "medium" (such as a "low" risk "info" or "loot" move).';
        const npcRule = livingNpcs.length === 0
            ? 'No non-GM NPC is present: do not use stakes "relationship" or reward "ally", and omit the trailing npc_id field.'
            : livingNpcs.length === 1
                ? `If you use stakes "relationship" or reward "ally", target [${livingNpcs[0].id}] (append "| ${livingNpcs[0].id}" at the end of that line).`
                : `If you use stakes "relationship" or reward "ally", you MUST append "| <npc_id>" at the end of that line using one of: ${livingNpcs.map(p => p.id).join(', ')}.`;

        const task = [
            `Current scene: ${offer.scene || 'the scene in progress'}${offer.place && offer.place !== offer.scene ? ` at ${offer.place}` : ''}.`,
            offer.summary ? `Situation: ${offer.summary}` : '',
            peopleSummary(offer.people),
            offer.recent ? `Recent events:\n${offer.recent}` : '',
            offer.keptLabels?.length ? `Other cards already on the table (do not repeat or paraphrase these): ${offer.keptLabels.map(label => `"${label}"`).join('; ')}.` : '',
            offer.recentChoices?.length ? `Recently offered or chosen angles (write fresh angles instead of recycling these): ${offer.recentChoices.map(label => String(label).includes('<data ') ? String(label) : `"${label}"`).join('; ')}.` : '',
            romanceGuidance(offer, { mode: 'scene' }),
            offer.runTag ? `Playthrough freshness tag: ${offer.runTag}.` : '',
            `Allowed skills: ${skills.join(', ')}${fatePerSet > 0 ? ` (at most ${fatePerSet} "${FATE_SKILL}" line)` : ' (do not use "fate")'}`,
            `Allowed bands: ${Object.keys(BANDS).join(', ')}`,
            `Allowed risks: ${RISKS.join(', ')}`,
            `Allowed stakes (1-2 comma-separated): ${allowedStakes.join(', ')}`,
            `Allowed rewards: ${allowedRewards.join(', ')}`,
            '',
            `Write ${target} (or up to ${target + 1}) genuinely different, scene- and relationship-specific actions the player can try right now.`,
            'Each line must follow the exact pipe format (the final "| npc_id" is optional, required only when using relationship/ally with multiple NPCs present):',
            '1 | skill | band | risk | stakes | reward | text',
            '2 | skill | band | risk | stakes | reward | text | npc_id',
            'Exact validation rules (every line is checked):',
            '- Ground every action in this exact scene, place and cast; never write generic filler or trail/lore boilerplate unless the scene is actually about tracking.',
            '- Give genuinely different approaches (different tactics, angles, social or observant moves, not rewordings of one action) with NO duplicate (skill, reward) pairs.',
            `- Across the ${target} lines: use at least ${minSkills} distinct skills, at least 2 distinct bands, and at least 1 (at most 2) line with reward "progress".`,
            `- ${progressRiskRule}`,
            `- ${safeRule}`,
            `- ${npcRule}`,
            '- Preserve player agency: describe the attempted action only, never pre-decide the outcome or force feelings.',
            '- Never reveal hidden secrets or invent unestablished clues; no game numbers, dice, stats or mechanics notation.',
            `- Keep each text between ${CHOICE_TEXT_MIN} and ${CHOICE_TEXT_MAX} characters. Output ONLY the numbered pipe lines with no prose, narration, preamble or markdown fences.`,
        ].filter(Boolean).join('\n');
        return compiled(ctx, task);
    },
    parse(raw) {
        return parseChoices(raw);
    },
    validate(parsed, ctx = {}) {
        const offer = ctx.offer;
        if (!offer?.state || !offer.seal) return { ok: false, value: null, errors: ['no-offer'] };
        const target = offer.targetCount ?? SCENE_TARGET;
        const { proposals, errors } = acceptModelChoices(parsed?.choices ?? [], offer);
        const keptKeys = new Set((offer.keptLabels ?? []).map(normKey).filter(Boolean));
        const seen = new Set();
        const filtered = [];
        const extraErrors = [...errors];

        for (const item of proposals) {
            const key = normKey(item.text);
            if (!key) { extraErrors.push('empty'); continue; }
            if (seen.has(key)) { extraErrors.push('duplicate'); continue; }
            if (keptKeys.has(key)) { extraErrors.push('duplicates_kept'); continue; }
            if (MECHANICS.test(item.text)) { extraErrors.push('mechanics'); continue; }
            if (hasSecret(item.text, offer.secrets)) { extraErrors.push('secret_leak'); continue; }
            seen.add(key);
            filtered.push(item);
        }

        if (!filtered.length) return { ok: false, value: null, errors: ['no-valid-choice', ...new Set(extraErrors)] };
        if (filtered.length < target) return { ok: false, value: null, errors: ['need-three', ...new Set(extraErrors)] };

        const rules = {
            tierId: offer.seal.tierId,
            fatePerSet: signatureFor(offer.seal.signatureId ?? 'none').fatePerSet,
        };
        const picked = pickValidSet(filtered, rules, target);
        if (!picked) {
            const setErrors = validateChoiceSet(filtered.slice(0, target), rules);
            return { ok: false, value: null, errors: ['set-invalid', ...setErrors, ...new Set(extraErrors)] };
        }

        const keyPrefix = offer.key ?? `t${offer.state.turn ?? 0}`;
        const stamped = picked.map((item, idx) => ({
            ...item,
            index: 40 + idx,
            sceneCard: { done: [`live-${keyPrefix}-${idx}`] },
        }));
        const sealed = sealChoices(stamped, offer.state, offer.world, offer.seal).map((card, idx) => ({
            ...card,
            sceneCard: { done: [`live-${keyPrefix}-${idx}`] },
        }));
        return {
            ok: true,
            value: { choices: sealed, source: 'model', modelCount: sealed.length, proposals: picked },
            errors: [],
            advisories: [...(parsed?.dropped ?? []), ...extraErrors],
        };
    },
    repairHint(errors) {
        return `Your previous reply failed validation (${errors.join(', ')}). Output ONLY numbered pipe lines "N | skill | band | risk | stakes | reward | text" (with optional "| npc_id" when using relationship/ally) meeting all skill, band, progress, risk and variety rules.`;
    },
    fallback() {
        return null;
    },
};

export const talkChoicesModule = {
    id: 'talk-choices',
    role: 'choices',
    maxTokens: 520,
    buildMessages(ctx = {}) {
        const offer = ctx.offer ?? {};
        const beats = Array.isArray(offer.beats) ? offer.beats : [];
        const target = Math.max(offer.targetCount ?? TALK_TARGET, beats.length + (offer.requireNewIntent ? 1 : 0));
        const speaker = offer.speaker ?? { name: 'the person' };
        const beatLines = beats.length
            ? [
                'Required story topics (include EVERY id once, keeping its exact "id", strictly preserving each topic\'s precise subject, intent and stakes without introducing new facts or substituting a different question, while writing fresh natural in-voice wording that differs from the original label):',
                ...beats.map(beat => `- id="${beat.id}" | kind=${beat.kind || 'ask'}${beat.checked ? ' (tested)' : ''} | original="${beat.label}"${beat.hint ? ` | gist_hint="${beat.hint}"` : ''}`),
            ].join('\n')
            : 'There are no fixed story beats left for this conversation; invent all options fresh from the scene, the latest exchange and the relationship.';
        const exchangeLines = (offer.exchange ?? []).length
            ? `Conversation so far (react directly to what was just said!):\n${offer.exchange.map(line => `- ${line}`).join('\n')}`
            : 'This conversation is just opening.';
        const bondLine = speaker.bond
            ? `Relationship & boundary with ${speaker.name}: ${speaker.bond}`
            : '';
        const speakerRole = speaker.isGm
            ? `${speaker.name} is the Game Master at the table (not a romance interest unless explicitly bonded). Keep options table-side: clarifications, mood, lore, playful table banter, or reacting to what they just said.`
            : `${speaker.name}${speaker.role ? ` (${speaker.role})` : ''}`;

        const task = [
            `Talking with: ${speakerRole}`,
            bondLine,
            `Scene: ${offer.scene || 'the current scene'}${offer.place && offer.place !== offer.scene ? ` at ${offer.place}` : ''}.`,
            offer.summary ? `Situation: ${offer.summary}` : '',
            offer.recent ? `Recent scene events:\n${offer.recent}` : '',
            exchangeLines,
            beatLines,
            offer.avoidLabels?.length ? `Do not repeat or recycle these stock/previous lines or angles: ${offer.avoidLabels.map(label => `"${label}"`).join('; ')}.` : '',
            romanceGuidance(offer, { mode: 'talk' }),
            offer.runTag ? `Playthrough freshness tag: ${offer.runTag}.` : '',
            '',
            `Return a JSON array of exactly ${target} genuinely different dialogue choices the player can pick next.`,
            'Each entry must be an object: {"id":"<beat id or \\"new\\">","kind":"ask|banter|react|follow|tell|probe","text":"<what the player says or asks>","gist":"<short in-character reply summary if id is new, else empty string>"}',
            'Rules:',
            '- Include every required beat id exactly once, rewritten in fresh in-the-moment phrasing (never copy the original label verbatim), strictly preserving its precise subject, intent and stakes without introducing new facts or asking a different question.',
            `- Include at least ${Math.max(1, target - beats.length)} "id": "new" option(s) that react naturally to the last exchange (including typed speech or replies), offer banter, follow-ups or relationship-fitting lines with voice and subtext.`,
            '- Make all options genuinely distinct in intent and tone - never rephrasings of one question.',
            '- Never use stock filler like "what is going on here", never invent hidden facts or reveal secrets in text or gist, never include game mechanics/numbers.',
            `- Keep each "text" between ${TALK_LABEL_MIN} and ${TALK_LABEL_MAX} characters, and each "gist" under ${TALK_GIST_MAX} characters. Output ONLY the raw JSON array with no narration, preamble or markdown fences.`,
        ].filter(Boolean).join('\n');
        return compiled(ctx, task);
    },
    parse(raw) {
        const items = extractJsonArray(raw);
        if (!items) return { ok: false, items: [] };
        return { ok: true, items };
    },
    validate(parsed, ctx = {}) {
        const offer = ctx.offer;
        if (!offer) return { ok: false, value: null, errors: ['no-offer'] };
        if (!parsed?.ok || !Array.isArray(parsed.items)) return { ok: false, value: null, errors: ['invalid-json'] };

        const beats = Array.isArray(offer.beats) ? offer.beats : [];
        const beatById = new Map(beats.map(beat => [beat.id, beat]));
        const target = Math.max(offer.targetCount ?? TALK_TARGET, beats.length + (offer.requireNewIntent ? 1 : 0));
        const avoidKeys = new Set((offer.avoidLabels ?? []).map(normKey).filter(Boolean));
        const seenLabels = new Set();
        const seenBeats = new Set();
        const errors = [];
        const accepted = [];

        for (const entry of parsed.items) {
            if (!entry || typeof entry !== 'object') { errors.push('bad_item'); continue; }
            const rawId = cleanText(entry.id || 'new');
            const id = beatById.has(rawId) ? rawId : 'new';
            const kind = VALID_TALK_KINDS.has(cleanText(entry.kind).toLowerCase()) ? cleanText(entry.kind).toLowerCase() : 'ask';
            const text = cleanText(entry.text);
            const gist = cleanText(entry.gist);

            if (text.length < TALK_LABEL_MIN || text.length > TALK_LABEL_MAX) { errors.push('bad_length'); continue; }
            if (MECHANICS.test(text) || MECHANICS.test(gist)) { errors.push('mechanics'); continue; }
            if (STOCK_TALK.test(text)) { errors.push('stock_line'); continue; }
            if (hasSecret(text, offer.secrets) || hasSecret(gist, offer.secrets)) { errors.push('secret_leak'); continue; }

            const labelKey = normKey(text);
            if (!labelKey || seenLabels.has(labelKey)) { errors.push('duplicate'); continue; }
            if (avoidKeys.has(labelKey)) { errors.push('not_fresh'); continue; }

            if (id !== 'new') {
                if (seenBeats.has(id)) { errors.push('duplicate_beat'); continue; }
                const beat = beatById.get(id);
                if (!isFresh(text, beat.label)) { errors.push('not_fresh'); continue; }
                seenBeats.add(id);
            } else {
                if (!gist || gist.length > TALK_GIST_MAX) { errors.push('bad_gist'); continue; }
            }

            seenLabels.add(labelKey);
            accepted.push({ id, kind, text, gist });
        }

        for (const beat of beats) {
            if (!seenBeats.has(beat.id)) errors.push(`missing_beat:${beat.id}`);
        }
        if (errors.some(err => err.startsWith('missing_beat:'))) {
            return { ok: false, value: null, errors: [...new Set(errors)] };
        }

        const beatItems = accepted.filter(item => item.id !== 'new');
        const newItems = accepted.filter(item => item.id === 'new');
        if (offer.requireNewIntent && !newItems.length) {
            return { ok: false, value: null, errors: ['need_new_intent', ...new Set(errors)] };
        }
        const combined = [...beatItems, ...newItems].slice(0, target);
        if (combined.length < target) {
            return { ok: false, value: null, errors: ['too_few', ...new Set(errors)] };
        }

        return { ok: true, value: { topics: combined, source: 'model' }, errors: [], advisories: errors };
    },
    repairHint(errors) {
        return `Your previous JSON reply failed validation (${errors.join(', ')}). Output ONLY a valid JSON array including every required beat id with fresh wording, at least one genuinely new "id":"new" option with a non-empty "gist", no duplicates, no secrets and no mechanics notation.`;
    },
    fallback() {
        return null;
    },
};

export const rewordChoicesModule = {
    id: 'reword-choices',
    role: 'choices',
    maxTokens: 380,
    buildMessages(ctx = {}) {
        const offer = ctx.offer ?? {};
        const cards = Array.isArray(offer.cards) ? offer.cards : [];
        const cardLines = cards.map((card, idx) => {
            const tags = [card.kind, card.skill].filter(Boolean).join('/');
            return `${idx + 1} | ${tags ? `[${tags}] ` : ''}${card.label}${card.hint ? ` (intent: ${card.hint})` : ''}`;
        }).join('\n');

        const task = [
            `Current scene: ${offer.scene || 'the current moment'}${offer.place && offer.place !== offer.scene ? ` at ${offer.place}` : ''}.`,
            offer.summary ? `Situation: ${offer.summary}` : '',
            peopleSummary(offer.people),
            offer.recent ? `Recent events:\n${offer.recent}` : '',
            offer.gmName && !offer.gmBonded ? `Never make any option romantic, flirtatious or intimate toward the Game Master (${offer.gmName}).` : '',
            offer.runTag ? `Playthrough freshness tag: ${offer.runTag}.` : '',
            '',
            `Rewrite each of the ${cards.length} options below in fresh, vivid, scene-grounded phrasing while strictly preserving each option's exact subject, intent and stakes (do not add romance, new facts or a different angle when none is authored):`,
            cardLines,
            '',
            'Reply ONLY with numbered lines in the exact same order (for example "1 | <fresh wording>"):',
            'Rules:',
            `- Output exactly ${cards.length} numbered lines (1 through ${cards.length}), keeping the exact order and distinct intent of each option.`,
            '- Every line must use genuinely fresh wording (never copy an original option verbatim).',
            '- Preserve player agency: state the attempted move or choice, never pre-decide the outcome.',
            '- Never reveal hidden secrets or include game numbers, dice, stats or mechanics notation.',
            `- Keep each line between ${REWORD_MIN} and ${REWORD_MAX} characters. Output ONLY the numbered lines with no prose, preamble or markdown fences.`,
        ].filter(Boolean).join('\n');
        return compiled(ctx, task);
    },
    parse(raw) {
        const text = String(raw ?? '');
        const rows = [];
        for (const line of text.split(/\r?\n/)) {
            const match = line.trim().match(/^(\d+)\s*[|:.-]\s*(.+)$/);
            if (!match) continue;
            rows.push({ index: Number(match[1]), text: cleanText(match[2]) });
        }
        return { rows };
    },
    validate(parsed, ctx = {}) {
        const offer = ctx.offer;
        const cards = Array.isArray(offer?.cards) ? offer.cards : [];
        if (!cards.length) return { ok: false, value: null, errors: ['no-cards'] };
        const rows = Array.isArray(parsed?.rows) ? parsed.rows : [];
        const byIndex = new Map();
        for (const row of rows) {
            if (row.index >= 1 && row.index <= cards.length && !byIndex.has(row.index)) {
                byIndex.set(row.index, row.text);
            }
        }
        if (byIndex.size < cards.length) {
            return { ok: false, value: null, errors: ['wrong_count'] };
        }
        const seen = new Set();
        const errors = [];
        const texts = [];
        for (let i = 0; i < cards.length; i += 1) {
            const text = byIndex.get(i + 1) ?? '';
            const card = cards[i];
            if (text.length < REWORD_MIN || text.length > REWORD_MAX) { errors.push(`bad_length:${i + 1}`); continue; }
            if (MECHANICS.test(text)) { errors.push(`mechanics:${i + 1}`); continue; }
            if (hasSecret(text, offer.secrets)) { errors.push(`secret_leak:${i + 1}`); continue; }
            if (!isFresh(text, card.label)) { errors.push(`not_fresh:${i + 1}`); continue; }
            const key = normKey(text);
            if (!key || seen.has(key)) { errors.push(`duplicate:${i + 1}`); continue; }
            seen.add(key);
            texts.push(text);
        }
        if (errors.length || texts.length !== cards.length) {
            return { ok: false, value: null, errors: [...new Set(errors.length ? errors : ['wrong_count'])] };
        }
        return { ok: true, value: { texts, source: 'model' }, errors: [], advisories: [] };
    },
    repairHint(errors) {
        return `Your previous reply failed validation (${errors.join(', ')}). Output ONLY the exact numbered lines "1 | ..." with fresh wording distinct from each original option, no duplicates, no secrets and no mechanics notation.`;
    },
    fallback() {
        return null;
    },
};
