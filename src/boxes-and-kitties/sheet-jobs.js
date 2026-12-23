// Drafting and reviewing a character sheet in Setup (plan 8.4). The model
// proposes once, as a durable draft beside the powers draft; the player edits
// inside the budget; Begin checks the sheet again and never waits for it:
// with no connection, no persona, or a draft that failed or is still running,
// Begin takes the archetype route. service.js only wires this in.

import sheetDraftModule from './modules/sheet-draft.js';
import { skillRating } from './rules/character.js';
import { archetypeSheet, effectPoints, normaliseSheet, ruleText, sheetBudgetUse, sheetFields } from './rules/persona-sheet.js';
import { ARCHETYPES, SKILLS, STAKES, STATUSES, TIERS } from './rules/tables/v1.js';
import {
    SHEET_BUDGET,
    SHEET_CONDITION_STATUSES,
    SHEET_COUNTS,
    SHEET_EFFECTS,
    SHEET_TEXT,
    SHEET_TIMED_STATUSES,
    SPECIALITY_RULES,
} from './rules/tables/sheet-v1.js';
import { fallbackReason, runBkModelStep } from './run-step.js';
import { readDraftSheet, writeDraftSheet } from './store/sheet-drafts.js';
import { StoreError } from './store/paths.js';
import { canonicalJson, sha256Hex } from './rules/canonical.js';

export const SHEET_SECTIONS = Object.freeze(['attributes', 'skills', 'specialities', 'traits', 'perks', 'weaknesses']);
export const SHEET_DRAFT_LIMIT = 8;

const SECTION_FIELDS = {
    attributes: ['attributes'],
    skills: ['training', 'skillLabels'],
    specialities: ['specialities'],
    traits: ['traits'],
    perks: ['perks'],
    weaknesses: ['weaknesses'],
};
const GROUP_WORDS = { combat: 'Combat', utility: 'Utility', social: 'Social' };
const STAKE_WORDS = { harm: 'harm', nerve: 'nerve', resource: 'supplies', time: 'time', exposure: 'exposure', relationship: 'a relationship', gear: 'gear', position: 'position' };

function paramsFor(entry) {
    switch (entry.param) {
        case 'skill': return Object.keys(SKILLS).map(id => ({ id, label: SKILLS[id].label }));
        case 'group': return Object.keys(GROUP_WORDS).map(id => ({ id, label: GROUP_WORDS[id] }));
        case 'stake': return STAKES.map(id => ({ id, label: STAKE_WORDS[id] }));
        case 'status': return (entry.effect === 'status-length' ? SHEET_TIMED_STATUSES : SHEET_CONDITION_STATUSES)
            .map(id => ({ id, label: entry.effect === 'status-length' ? STATUSES[id].label : STATUSES[id].label.toLowerCase() }));
        default: return [];
    }
}

/** What the editor may swap an entry for: each catalogue entry with its price and its rule in words. */
export function sheetCatalogue(tierId) {
    return Object.entries(SHEET_EFFECTS).map(([id, entry]) => ({
        id,
        points: entry.points,
        params: paramsFor(entry).map(param => ({
            ...param,
            strength: ruleText(id, param.id, 1),
            cost: ruleText(id, param.id, -1),
        })),
        strength: entry.param ? '' : ruleText(id, null, 1),
        cost: entry.param ? '' : ruleText(id, null, -1),
        strengthAllowed: !(entry.recovery && tierId === 'ironcat'),
    }));
}

function withRules(checked) {
    const labels = checked.skillLabels ?? {};
    return {
        ...checked,
        traits: (checked.traits ?? []).map(trait => ({
            ...trait,
            points: effectPoints(trait.edgeId),
            edgeRule: ruleText(trait.edgeId, trait.edgeParam, 1, labels),
            flawRule: ruleText(trait.flawId, trait.flawParam, -1, labels),
        })),
        perks: (checked.perks ?? []).map(perk => ({ ...perk, points: effectPoints(perk.effectId), rule: ruleText(perk.effectId, perk.param, 1, labels) })),
        weaknesses: (checked.weaknesses ?? []).map(weak => ({ ...weak, points: effectPoints(weak.effectId), rule: ruleText(weak.effectId, weak.param, -1, labels) })),
        use: sheetBudgetUse(checked),
        // The number each roll is made against, for the summary's three strongest skills.
        ratings: Object.fromEntries(Object.keys(SKILLS).map(skill => [skill, skillRating({ attributes: checked.attributes, skills: checked.training, scars: [] }, skill)])),
    };
}

// Only what Begin and the editor need; the raw model reply is never kept.
function stored(checked) {
    const { kind, attributes, training, skillLabels, specialities, traits, perks, weaknesses } = checked;
    return { kind, attributes, training, skillLabels, specialities, traits, perks, weaknesses };
}

/**
 * A persona's fingerprint for a sheet kept in a campaign build (plan 3.4): the
 * name, the whole description and every selected note. A build's sheet is used
 * at Play only while the persona still has this fingerprint.
 */
export function personaFingerprint(persona) {
    return sha256Hex(canonicalJson({
        id: persona?.personaId ?? null,
        name: persona?.name ?? '',
        description: persona?.description ?? '',
        notes: (persona?.notes ?? []).map(note => [note.id ?? null, note.description ?? note.text ?? '']),
    }));
}

export function sheetDraftView(draft, saved, { catalogue = false } = {}) {
    const tier = saved?.tier ?? draft?.scenario?.recommendedTier ?? 'alley-cat';
    return {
        draftId: draft?.id ?? null,
        status: saved?.status ?? 'none',
        revision: saved?.revision ?? 0,
        tier,
        personaId: saved?.personaId ?? null,
        personaHash: saved?.personaHash ?? null,
        ...(draft?.sheetNotice ? { notice: draft.sheetNotice } : {}),
        ...(draft?.build ? { build: true } : {}),
        section: saved?.section ?? null,
        drafts: saved?.drafts ?? 0,
        draftLimit: SHEET_DRAFT_LIMIT,
        sheet: saved?.sheet ? withRules({ ...saved.sheet, clampNotes: saved.notes ?? [] }) : null,
        ...(saved?.reason ? { reason: saved.reason, ...(saved.reasonDetail ? { reasonDetail: saved.reasonDetail } : {}) } : {}),
        budget: {
            ...SHEET_BUDGET,
            ranksTotal: SPECIALITY_RULES.ranksTotal,
            rankMax: SPECIALITY_RULES.rankMax,
            rankCost: SPECIALITY_RULES.rankCost,
            specialitiesMin: SPECIALITY_RULES.min,
            specialitiesMax: SPECIALITY_RULES.max,
            text: SHEET_TEXT,
            counts: SHEET_COUNTS,
        },
        ...(catalogue ? { catalogue: sheetCatalogue(tier) } : {}),
    };
}

function checkRevision(saved, revision) {
    if (revision !== undefined && Number(revision) !== (saved?.revision ?? 0)) {
        throw new StoreError(409, 'sheet_changed', 'Your character sheet changed on another screen. Reload it and try again.');
    }
}

function tierOf(draft, saved, tier) {
    const tierId = tier ?? saved?.tier ?? draft.scenario?.recommendedTier ?? 'alley-cat';
    if (!TIERS[tierId]) throw new StoreError(400, 'bad_tier', 'Choose a difficulty from the list.');
    return tierId;
}

// A section redraft keeps every other section as it stands; the checker then
// settles the budget over the whole sheet again.
function merge(previous, next, section) {
    if (!previous || !section) return next;
    const out = { ...previous };
    for (const field of SECTION_FIELDS[section] ?? []) out[field] = next[field];
    return out;
}

/**
 * @param {object} deps service wiring: runner, ready, withLock, draftLockKey,
 * requireDraft, readDraft, draftJobKey, personaSnapshotFor, resolveNarrator,
 * stepContext, genreLabel, now
 */
export function createSheetJobs(deps) {
    const { runner, ready, withLock, draftLockKey, requireDraft, readDraft, draftJobKey, personaSnapshotFor, resolveNarrator, stepContext, genreLabel, now } = deps;
    const jobKey = (root, id) => `${draftJobKey(root, id)}:sheet`;

    async function start(accountRoot, id, body) {
        const root = await ready(accountRoot);
        if (!body?.persona?.id) throw new StoreError(409, 'no_persona', 'Pick a persona first: the sheet is drafted from its description.');
        const section = body.section ?? null;
        if (section !== null && !SHEET_SECTIONS.includes(section)) throw new StoreError(400, 'bad_section', 'Pick a part of the sheet to draft again.');
        const snapshot = await personaSnapshotFor(root, body.persona);
        return withLock(draftLockKey(root), () => {
            const draft = requireDraft(root, id);
            const saved = readDraftSheet(root, id);
            checkRevision(saved, body.revision);
            const drafts = saved?.drafts ?? 0;
            if (drafts >= SHEET_DRAFT_LIMIT) throw new StoreError(409, 'too_many_drafts', `A sheet can be drafted ${SHEET_DRAFT_LIMIT} times per setup. Edit it instead.`);
            // A sheet belongs to the persona it was drafted from; another persona starts from nothing.
            const own = saved?.personaId === snapshot.persona.personaId ? saved : null;
            if (section && !own?.sheet) throw new StoreError(409, 'no_sheet', 'Draft the whole sheet first.');
            const tierId = tierOf(draft, saved, body.tier);
            const live = runner.liveFor(jobKey(root, id));
            if (live) live.abandoned = true;
            const job = runner.accept({ key: jobKey(root, id), kind: 'sheet-draft', root, draftId: id, persona: snapshot.persona, tierId, section, powers: Array.isArray(body.powers) ? body.powers.slice(0, 8) : [] });
            const at = now();
            const next = writeDraftSheet(root, id, {
                revision: (saved?.revision ?? 0) + 1,
                status: 'drafting',
                jobId: job.id,
                tier: tierId,
                personaId: snapshot.persona.personaId,
                personaHash: personaFingerprint(snapshot.persona),
                section,
                drafts: drafts + 1,
                sheet: own?.sheet ?? null,
                notes: own?.notes ?? [],
                createdAt: saved?.createdAt ?? at,
                updatedAt: at,
            });
            return { status: 202, body: { jobId: job.id, sheet: sheetDraftView(draft, next) } };
        });
    }

    async function get(accountRoot, id, { catalogue = false } = {}) {
        const root = await ready(accountRoot);
        const draft = requireDraft(root, id);
        return sheetDraftView(draft, readDraftSheet(root, id), { catalogue });
    }

    // The player's edit, or a new difficulty: the checker settles it inside the budget.
    async function put(accountRoot, id, body) {
        const root = await ready(accountRoot);
        return withLock(draftLockKey(root), () => {
            const draft = requireDraft(root, id);
            const saved = readDraftSheet(root, id);
            checkRevision(saved, body?.revision);
            if (!saved?.sheet || saved.status === 'drafting') throw new StoreError(409, 'sheet_changed', 'Your sheet is still being drafted.');
            const tierId = tierOf(draft, saved, body.tier);
            const checked = normaliseSheet(body.sheet && typeof body.sheet === 'object' ? body.sheet : saved.sheet, { tierId });
            const next = writeDraftSheet(root, id, {
                ...saved,
                revision: saved.revision + 1,
                status: 'ready',
                tier: tierId,
                sheet: stored(checked),
                // The model's changes stay listed; an edit adds only what the checker changed in it.
                notes: [...new Set([...(saved.modelNotes ?? []), ...checked.clampNotes])],
                updatedAt: now(),
            });
            return { status: 200, body: sheetDraftView(draft, next) };
        });
    }

    async function settle(job, patch) {
        if (job.abandoned) return;
        await withLock(draftLockKey(job.root), () => {
            const saved = readDraft(job.root, job.draftId) ? readDraftSheet(job.root, job.draftId) : null;
            if (!saved || saved.jobId !== job.id) return;
            const kept = { ...saved };
            delete kept.reason;
            delete kept.reasonDetail;
            writeDraftSheet(job.root, job.draftId, { ...kept, ...patch, jobId: null, updatedAt: now() });
        });
    }

    async function execute(job) {
        if (job.abandoned) return;
        const draft = readDraft(job.root, job.draftId);
        if (!draft?.scenario) return;
        const { narrator, reason, detail } = await resolveNarrator(job.root, 'preparation');
        if (!narrator) {
            await settle(job, { status: 'failed', reason: reason ?? 'no_model', ...(detail ? { reasonDetail: detail } : {}) });
            return;
        }
        const jobContext = await stepContext(job.root, narrator, { signal: job.signal, attemptTimeoutMs: job.attemptTimeoutMs, deadlineAt: job.deadlineAt });
        const surprise = draft.surprise ?? null;
        const step = await runBkModelStep(jobContext, {
            module: sheetDraftModule,
            ctx: {
                persona: job.persona,
                tierId: job.tierId,
                powers: job.powers,
                scenario: draft.scenario,
                sealed: Boolean(surprise),
                brief: surprise?.options?.instructions ?? '',
                genreLabel: genreLabel(surprise ? (surprise.options?.genres?.[0] ?? surprise.draws?.genre) : draft.scenario.genre),
                limits: narrator.limits ?? null,
            },
            binding: narrator.binding ?? null,
            generate: narrator.generate ?? null,
            namespace: `bk-sheet:${job.draftId}:${job.id}`,
        });
        if (job.abandoned) return;
        if (step.source === 'fallback' || !step.value) {
            await settle(job, { status: 'failed', reason: fallbackReason(step.errors), ...(step.detail ? { reasonDetail: String(step.detail).slice(0, 300) } : {}) });
            return;
        }
        const saved = readDraftSheet(job.root, job.draftId);
        const proposal = merge(job.section ? saved?.sheet : null, step.value, job.section);
        const checked = normaliseSheet(proposal, { tierId: job.tierId });
        await settle(job, { status: 'ready', sheet: stored(checked), notes: checked.clampNotes, modelNotes: checked.clampNotes });
    }

    async function fail(job, error) {
        const detail = String(error?.message ?? '').slice(0, 300);
        await settle(job, { status: 'failed', reason: 'model_error', ...(detail ? { reasonDetail: detail } : {}) });
    }

    /**
     * The sheet a campaign begins with. A ready persona sheet for this persona
     * is checked again for the campaign's difficulty; anything else (no draft,
     * no persona, a failed or running draft) is the archetype route.
     * @returns {{checked: object, fields: object}}
     */
    function forBegin(root, body, tierId) {
        const draftId = typeof body?.sheetDraftId === 'string' ? body.sheetDraftId : null;
        const saved = draftId ? readDraftSheet(root, draftId) : null;
        if (saved && Number.isInteger(body.sheetRevision) && saved.revision !== body.sheetRevision) {
            throw new StoreError(409, 'sheet_changed', 'Your character sheet changed on another screen. Review it and try again.');
        }
        const usable = saved?.status === 'ready' && saved.sheet && body?.persona?.id && saved.personaId === body.persona.id;
        const checked = usable ? normaliseSheet(saved.sheet, { tierId }) : archetypeSheet(ARCHETYPES[body?.character?.archetype] ? body.character.archetype : 'scout');
        if (usable) checked.clampNotes = [...new Set([...(saved.notes ?? []), ...checked.clampNotes])];
        return { checked, fields: sheetFields(checked) };
    }

    return { start, get, put, execute, fail, forBegin, jobKey };
}
