// build-review for a kamige (plan 2.6): 'Check the kamige'. The game's own
// checks come first and need no model. What they cannot judge is whether words
// mean what they should, so a model gets one narrow yes or no question for each
// contradiction, each clue about a person and each scene of a script written
// ahead. Nothing here writes a part: a 'yes' becomes a finding on its part.

import { compileBuild } from '../builder/compile.js';
import { bondsClash } from '../builder/kamige-meters.js';
import { labelsOf } from '../builder/kamige-names.js';
import { kamigeSettings } from '../builder/kamige-parts.js';
import { kamigeProblems, missingProblems } from '../builder/kamige-reasons.js';
import { compilePrompt } from '../prompts/compiler.js';
import { rulesPromptTerms } from '../prompts/rules-core.js';
import { dataBlock } from '../prompts/sanitise.js';
import { KAMIGE_TABLES } from '../rules/tables/kamige-v1.js';
import { FINDING_MAX } from './build-review.js';
import { cleanLine, firstObject } from './json-reply.js';

const said = value => typeof value === 'string' && value.trim() !== '';

/** Every object inside a value, however deep. */
function* within(value) {
    if (!value || typeof value !== 'object') return;
    if (!Array.isArray(value)) yield value;
    for (const entry of Object.values(value)) yield* within(entry);
}

/** What the game can prove by itself, in the words Play uses. */
export function exactFindings(build) {
    const clash = bondsClash(build);
    const compiled = clash ? { missing: [], errors: [{ code: clash }] } : compileBuild(build);
    const problems = compiled.missing.length ? missingProblems(compiled.missing) : kamigeProblems(compiled.errors.map(error => error.code), labelsOf(build));
    return problems.map(({ part, text, id }) => ({ part, issue: text, suggestion: '', exact: true, ...(id ? { at: id } : {}) }));
}

function itemNames(build) {
    const names = new Map();
    for (const part of ['scenes', 'talks', 'testimonies', 'bonds']) {
        for (const entry of within(build.parts[part].value)) if (entry.type === 'item.add' && entry.item?.key) names.set(entry.item.key, entry.item.name || entry.item.key);
    }
    return id => names.get(id) ?? String(id).replace(/-/g, ' ');
}

function contradictionQuestions(build, factText) {
    const itemName = itemNames(build);
    return build.parts.testimonies.value.testimonies.flatMap(hearing => (hearing.contradictions ?? []).map(entry => {
        const statement = hearing.statements?.find(one => one.id === entry.statement)?.text;
        const { item, fact } = entry.evidence ?? {};
        const proof = [item ? `Item: ${itemName(item)}` : '', factText(fact) ? `Fact: ${factText(fact)}` : ''].filter(Boolean).join('\n');
        if (!said(statement) || !proof) return null;
        return {
            part: 'testimonies', where: hearing.title,
            ask: 'Read only this statement and this evidence. Can both be true? The statement is meant to be false and the evidence is meant to show it: when they cannot both be true, nothing is wrong and the answer is no.',
            show: { statement, evidence: proof },
            issue: 'The statement and what breaks it can both be true.',
            suggestion: 'Change the false statement so that the evidence shows it cannot be true.',
        };
    }).filter(Boolean)).map(question => [question]);
}

function clueQuestions(build, settings, names) {
    if (!settings.bonds) return [];
    const stageName = id => KAMIGE_TABLES.stages.find(stage => stage.id === id)?.label ?? id;
    return settings.bonded.map(id => {
        const sheet = build.parts.bonds.value.people?.[id] ?? {};
        const about = { want: sheet.words?.want, guard: sheet.words?.guard, likes: sheet.likes, dislikes: sheet.dislikes };
        return Object.entries(sheet.clues ?? {}).filter(([, clue]) => said(clue)).map(([stage, clue]) => ({
            part: 'bonds', where: `${names[id] ?? id}, ${stageName(stage)}`,
            ask: 'Read only this clue and this person. Does the clue lead the player the wrong way: towards something the person dislikes, or against what they want?',
            show: { clue, person: about },
            issue: 'The clue leads the player the wrong way.',
            suggestion: 'Change the clue so that it fits what this person wants and likes.',
        }));
    }).filter(step => step.length);
}

function sceneQuestions(build, settings, names, facts) {
    if (settings.script !== 'ahead') return [];
    const written = build.parts.script.value.scenes ?? {};
    const { testimonies, deductions } = build.parts.testimonies.value;
    const { scenes } = build.parts.scenes.value;
    const reveals = scene => {
        const found = new Set();
        const holds = [scene, build.parts.talks.value[scene.id], testimonies.find(one => one.id === scene.testimony), deductions.find(one => one.id === scene.deduction)];
        for (const entry of within(holds)) {
            if (entry.type === 'fact.reveal') found.add(entry.id);
            if (typeof entry.reveals === 'string') found.add(entry.reveals);
        }
        return found;
    };
    const shared = route => !route || route === 'common';
    const known = scene => new Set(scenes.slice(0, scenes.indexOf(scene) + 1).filter(one => shared(one.route) || one.route === scene.route).flatMap(one => [...reveals(one)]));
    const lineOf = line => (line.speaker ? `${names[line.speaker] ?? line.speaker}: ${line.text}` : line.text);
    const questions = scenes.filter(scene => written[scene.id]?.lines?.length).map(scene => {
        const { lines, closing = [], after = {} } = written[scene.id];
        const heard = known(scene);
        return {
            part: 'script', where: scene.title,
            ask: 'Does this scene say anything the facts so far do not allow: something that cannot be true beside them, or something that gives away a fact still hidden?',
            show: {
                people: (scene.present ?? []).map(id => names[id] ?? id),
                factsSoFar: facts.filter(fact => heard.has(fact.id)).map(fact => fact.text),
                factsStillHidden: facts.filter(fact => fact.id && !heard.has(fact.id)).map(fact => fact.text),
                lines: lines.map(lineOf),
                closing: closing.map(lineOf),
                answers: Object.values(after).map(list => list.map(lineOf)),
            },
            issue: 'The scene says something the facts so far do not allow.',
            suggestion: 'Take out what the player cannot know yet, or what the facts contradict.',
        };
    });
    const size = KAMIGE_TABLES.script.scenesAtOnce;
    return Array.from({ length: Math.ceil(questions.length / size) }, (_, at) => questions.slice(at * size, (at + 1) * size));
}

/** The model's questions, step by step; every one is asked so that 'yes' means trouble. */
export function checkQuestions(build) {
    const settings = kamigeSettings(build);
    const names = labelsOf(build);
    const facts = build.parts.facts.value.map(fact => (typeof fact === 'string' ? { text: fact } : fact)).filter(fact => said(fact?.text));
    const factText = id => facts.find(fact => id && fact.id === id)?.text ?? '';
    return [
        ...(settings.focus === 'romance' ? [] : contradictionQuestions(build, factText)),
        ...clueQuestions(build, settings, names),
        ...sceneQuestions(build, settings, names, facts),
    ].map(step => step.map((question, at) => ({ key: `q${at + 1}`, ...question })));
}

function task({ questions }) {
    return [
        'You are checking words of a Boxes & Kitties kamige build before it is played. Answer each question below with yes or no, from its own data block and nothing else.',
        questions.map(({ key, ask }) => `- "${key}": ${ask}`).join('\n'),
        questions.map(({ key, show }) => dataBlock('question', JSON.stringify(show), { key })).join('\n'),
        'Answer yes only when you can name the trouble. A matter of taste is a no.',
        'Reply with one JSON object and nothing else. For a yes, "why" says in one sentence what is wrong and "suggestion" says in one sentence what to change; for a no, both stay empty:',
        `{ "answers": { ${questions.map(({ key }) => `"${key}": { "answer": "no", "why": "", "suggestion": "" }`).join(', ')} } }`,
    ].join('\n\n');
}

export const kamigeCheckModule = Object.freeze({
    id: 'build-review',
    sourceTemplateId: 'bk-build-review-kamige',
    sourceTemplateVersion: 1,
    role: 'architect',
    maxTokens: 4000,
    buildMessages(ctx) {
        return compilePrompt({
            moduleId: 'build',
            campaign: { frozen: rulesPromptTerms() },
            persona: null,
            guests: '',
            evidence: null,
            prose: ctx.prose ?? null,
            allowNames: ctx.allowNames ?? [],
            limits: ctx.limits ?? null,
            task: task(ctx),
            prefill: '{',
            budget: ctx.budget,
        });
    },
    parse(text) {
        return firstObject(text);
    },
    validate(parsed, { questions }) {
        const errors = [];
        const findings = [];
        for (const { key, part, where, issue, suggestion } of questions) {
            const reply = parsed?.answers?.[key];
            const answer = String(reply?.answer ?? '').trim().toLowerCase();
            if (answer !== 'yes' && answer !== 'no') errors.push(`${key}:yes-or-no`);
            if (answer !== 'yes') continue;
            const named = text => cleanLine([where, text].filter(said).join(': '), FINDING_MAX);
            findings.push({ part, issue: named(cleanLine(reply.why, FINDING_MAX) || issue), suggestion: named(cleanLine(reply.suggestion, FINDING_MAX) || suggestion) });
        }
        return errors.length ? { ok: false, errors } : { ok: true, value: { findings }, advisories: [] };
    },
    repairHint(errors) {
        return [
            'Reply again with one JSON object only, starting with "{" and ending with "}".',
            '"answers" holds every question key once, each with { "answer": "yes" or "no", "why", "suggestion" }.',
            errors.length ? `Problems: ${errors.slice(0, 6).join(', ')}.` : '',
        ].filter(Boolean).join('\n');
    },
    fallback() {
        return null;
    },
    toDiff(value) {
        return value;
    },
});
