import { buildDossierRequest } from './dossier.js';
import { creatorProposal, creatorTextValue, validCreatorProposalValue } from './model.js';
import { creatorTargetsSignature, creatorTargetValue } from './formats.js';
import { creatorGuidance } from './guidance.js';
import { resolveCreatorAnswers } from './questions.js';
import { parseCreatorJson } from './code-fence.js';
import { CREATOR_LORE_LOOKUP_FOCUS_CHARS, creatorLoreNeedsLookup, findCreatorLorebooks } from './lore-context.js';
import { uiText } from '../ui-text.js';

export function creatorWritingSteps(draft, fields, alternateCount = Number(creatorTargetValue(draft.writing?.targets, 'greetingCount')) - 1) {
    const steps = [];
    const labels = { name: 'Display name', nickname: 'Character name ({{char}})', description: 'Description', personality: 'Personality', scenario: 'Scenario', first_mes: 'First greeting', mes_example: 'Interviewer examples', depth_prompt: 'Character’s Note' };
    for (const field of fields) {
        if (field === 'alternate_greetings') {
            for (let start = 0; start < Math.max(1, alternateCount); start++) steps.push({ fields: [field], label: `Alternate greeting ${start + 1}`, start, count: 1 });
        } else steps.push({ fields: [field], label: labels[field] ?? field.replaceAll('_', ' ') });
    }
    return steps;
}

export function startCreatorConversion(draft, fields, { referenceBooks = [] } = {}) {
    const request = buildDossierRequest(draft, fields, { referenceBooks });
    return { ...startCreatorWriting(draft, request, 'Dossier conversion'), dossierBefore: draft.dossier ?? '' };
}

export function startCreatorWriting(draft, request, label) {
    const before = Object.fromEntries(request.fields.map(field => [field, structuredClone(field === 'alternate_greetings' ? draft.card.data[field] ?? [] : creatorTextValue(draft, field))]));
    const source = JSON.parse(request.messages[1].content);
    // The plan remembers whether its lorebooks were trimmed: the first step then pulls the entries the model
    // asks for, and later steps carry them inline.
    const lore = { focus: String(source.instruction ?? source.dossier ?? '').slice(0, CREATOR_LORE_LOOKUP_FOCUS_CHARS), lookup: creatorLoreNeedsLookup(findCreatorLorebooks(source)) ? 'pending' : 'none', pulled: [] };
    return { ...creatorProposal(draft, {}, label), formatBefore: draft.style, targetsBefore: creatorTargetsSignature(draft), questions: [], coverage: [], answers: {}, plan: { phase: draft.writing?.askQuestionsFirst === true ? 'questions' : 'writing', before, steps: creatorWritingSteps(draft, request.fields), next: 0, system: request.messages[0].content, source, lore } };
}

export function reviseCreatorConversion(draft, proposal, { field, note, regenerate = false } = {}) {
    const answered = Object.entries(proposal.answers ?? {}).filter(([, value]) => value.trim());
    if (!regenerate && !answered.length && !proposal.note?.trim()) throw new Error(uiText('Answer a question or describe a change first.'));
    const next = structuredClone(proposal);
    const pending = field || !next.changes.length ? [] : next.plan?.steps.slice(next.plan.next) ?? [];
    next.agentProcessing ||= next.plan?.steps.some(step => step.agent) ?? false;
    if (note !== undefined) next.note = note;
    resolveCreatorAnswers(next);
    const fields = field ? [field] : next.changes.length ? next.changes.map(change => change.field) : [...new Set(next.plan?.steps.flatMap(step => step.fields) ?? [])];
    if (field && !next.changes.some(change => change.field === field)) throw new Error(uiText('This field is no longer available to regenerate.'));
    next.plan = { before: next.plan?.before, accepted: next.plan?.accepted, source: next.plan?.source, lore: next.plan?.lore, steps: creatorWritingSteps(draft, fields, next.changes.find(change => change.field === 'alternate_greetings')?.after.length), next: 0, system: `Revise the proposed character fields using the author's answers and revision note. Preserve unaffected facts and prose. Answers settle earlier questions; do not ask them again. Return JSON with fields, questions and coverage. Only write requested fields.\n${creatorGuidance(draft)}` };
    if (!next.plan.steps.length) throw new Error(uiText('There are no proposed fields left to revise.'));
    next.plan.steps.push(...pending);
    for (const change of next.changes.filter(change => fields.includes(change.field))) {
        delete change.acceptedGreetings;
        delete change.greetingBase;
    }
    return next;
}

export function creatorStepMessages(draft, proposal) {
    if (['questions', 'answers'].includes(proposal.plan.phase)) throw new Error(uiText('Choose Generate after reviewing the questions.'));
    const step = proposal.plan.steps[proposal.plan.next];
    const existingFields = Object.fromEntries(step.fields.map(field => [field, field === 'alternate_greetings' ? draft.card.data[field] ?? [] : creatorTextValue(draft, field)]));
    return [
        { role: 'system', content: `${proposal.plan.system}\nWrite only this small step: ${step.label}. Other fields are written separately. Return a JSON object with fields, questions and coverage; questions and coverage must be arrays of strings, using [] when empty. Leave unsupported fields absent. Do not repeat questions already asked or answered.${step.count ? ` Return "alternate_greetings" as an array holding exactly one new greeting: alternative ${step.start + 1}. Make it distinct from the first greeting and every greeting in writtenFields.` : ''}` },
        { role: 'user', content: JSON.stringify({ ...proposal.plan.source, requestedFields: step.fields, dossier: proposal.dossierBefore, existingFields, writtenFields: { ...proposal.plan.accepted, ...Object.fromEntries(proposal.changes.map(change => [change.field, change.after])) }, alreadyAsked: proposal.questions, answers: [...(proposal.resolved ?? []), ...Object.entries(proposal.answers ?? {}).map(([question, answer]) => ({ question, answer }))], revisionNote: proposal.note ?? '', step }) },
    ];
}

export function mergeCreatorStep(draft, proposal, output) {
    if (['questions', 'answers'].includes(proposal.plan.phase)) throw new Error('Choose Generate after reviewing the questions.');
    let result;
    try { result = parseCreatorJson(output); } catch { throw new Error(uiText('This step returned incomplete text. Continue writing to retry it; finished steps are saved.')); }
    if (!result?.fields || typeof result.fields !== 'object' || Array.isArray(result.fields)) throw new Error(uiText('This step returned no fields. Continue writing to retry it.'));
    const next = structuredClone(proposal);
    const step = next.plan.steps[next.plan.next];
    for (const field of step.fields) {
        if (!Object.hasOwn(result.fields, field)) continue;
        const value = result.fields[field];
        if (draft.locks.includes(field) || !validCreatorProposalValue(field, value)) throw new Error(uiText('This step returned a locked or invalid field. Finished steps are saved.'));
        let change = next.changes.find(change => change.field === field);
        if (!change) {
            change = creatorProposal(draft, { [field]: field === 'alternate_greetings' ? (step.agent || step.start ? next.plan.before?.[field] ?? [] : []) : value }, '').changes[0];
            if (Object.hasOwn(next.plan.before ?? {}, field)) change.before = structuredClone(next.plan.before[field]);
            next.changes.push(change);
        }
        if (field === 'alternate_greetings') change.after.splice(step.start, step.count, ...(value.length > step.count && value.length >= step.start + step.count ? value.slice(step.start, step.start + step.count) : value.slice(0, step.count)));
        else change.after = value;
    }
    for (const key of ['questions', 'coverage']) {
        // A single coverage paragraph is still a complete, readable change summary.
        const items = key === 'coverage' && typeof result[key] === 'string' ? [result[key]] : result[key] ?? [];
        if (!Array.isArray(items) || items.length > 100 || items.some(item => typeof item !== 'string' || item.length > 10000)) throw new Error(uiText('This step returned invalid questions or coverage. Retry this step.'));
        next[key] = [...new Set([...(next[key] ?? []), ...items])].filter(item => key !== 'questions' || !next.resolved?.some(answer => answer.question === item));
    }
    next.plan.next++;
    return next;
}

/** A regenerated field also keeps the answers it settled and the questions and notes it raised. */
export function mergeCreatorFieldRevision(proposal, revised, field) {
    const next = structuredClone(proposal);
    const change = revised.changes.find(item => item.field === field);
    next.changes = next.changes.map(item => item.field === field && change ? structuredClone(change) : item);
    const resolved = [...(next.resolved ?? [])];
    for (const answer of revised.resolved ?? []) {
        if (!resolved.some(item => item.question === answer.question && item.answer === answer.answer)) resolved.push(structuredClone(answer));
    }
    if (resolved.length) next.resolved = resolved;
    if (next.answers) next.answers = Object.fromEntries(Object.entries(next.answers).filter(([question, answer]) => !resolved.some(item => item.question === question && item.answer === answer)));
    const questions = [...new Set([...(next.questions ?? []), ...(revised.questions ?? [])])].filter(question => !resolved.some(item => item.question === question));
    if (questions.length || next.questions) next.questions = questions;
    const coverage = [...new Set([...(next.coverage ?? []), ...(revised.coverage ?? [])])];
    if (coverage.length || next.coverage) next.coverage = coverage;
    return next;
}
