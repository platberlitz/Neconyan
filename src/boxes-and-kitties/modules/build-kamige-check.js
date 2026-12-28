// build-review for a kamige (plan 2.6): 'Check the kamige'. The game's own
// checks come first and need no model. What they cannot judge is whether words
// mean what they should, so a model gets one narrow yes or no question for each
// contradiction, each clue about a person and each scene of a script written
// ahead. Nothing here writes a part: a 'yes' becomes a finding on its part.

import { uiText } from '../../../public/scripts/ui-text.js';
import { compileBuild } from '../builder/compile.js';
import { factsOf, sceneKnowledge } from '../builder/kamige-facts.js';
import { bondsClash } from '../builder/kamige-meters.js';
import { labelsOf, namesOf, peopleOf } from '../builder/kamige-names.js';
import { kamigeSettings } from '../builder/kamige-parts.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';
import { kamigeProblems, missingProblems } from '../builder/kamige-reasons.js';
import { compilePrompt } from '../prompts/compiler.js';
import { rulesPromptTerms } from '../prompts/rules-core.js';
import { dataBlock } from '../prompts/sanitise.js';
import { requiredConversation } from '../rules/script.js';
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
export function exactFindings(build, { gm = null, invited = [] } = {}) {
    const clash = bondsClash(build);
    const compiled = clash ? { missing: [], errors: [{ code: clash }] } : compileBuild(build, { gm, invited });
    const problems = compiled.missing.length ? missingProblems(compiled.missing) : kamigeProblems(compiled.errors.map(error => error.code), labelsOf(build, gm, invited));
    return problems.map(({ part, text, id }) => ({ part, issue: text, suggestion: '', exact: true, ...(id ? { at: id } : {}) }));
}

function itemNames(build) {
    const names = new Map();
    for (const part of ['scenes', 'talks', 'testimonies', 'bonds']) {
        for (const entry of within(build.parts[part].value)) if (entry.type === 'item.add' && entry.item?.key) names.set(entry.item.key, entry.item.name || entry.item.key);
    }
    return id => names.get(id) ?? String(id).replace(/-/g, ' ');
}

/** Whether a statement and its evidence can both be true. A yes is the trouble. */
export const CONTRADICTION_ASK = 'Read only this statement, who says it and this evidence. "I" in the statement is the speaker. Can both be true? The statement is meant to be false and the evidence is meant to show it. When they can both be true, that is the trouble and the answer is yes; when they cannot both be true, nothing is wrong and the answer is no.';

function contradictionQuestions(build, factText, names) {
    const itemName = itemNames(build);
    return build.parts.testimonies.value.testimonies.flatMap(hearing => (hearing.contradictions ?? []).map(entry => {
        const statement = hearing.statements?.find(one => one.id === entry.statement)?.text;
        const { item, fact } = entry.evidence ?? {};
        const proof = [item ? `Item: ${itemName(item)}` : '', factText(fact) ? `Fact: ${factText(fact)}` : ''].filter(Boolean).join('\n');
        if (!said(statement) || !proof) return null;
        return {
            part: 'testimonies', where: hearing.title,
            ask: CONTRADICTION_ASK,
            show: { speaker: names[hearing.npc] ?? 'the witness', statement, evidence: proof },
            issue: uiText('The statement and what breaks it can both be true.'),
            suggestion: uiText('Change the false statement so that the evidence shows it cannot be true.'),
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
            issue: uiText('The clue leads the player the wrong way.'),
            suggestion: uiText('Change the clue so that it fits what this person wants and likes.'),
        }));
    }).filter(step => step.length);
}

/** What a player knows each scene by: its title, and its place as the Scenes tab counts it when the title alone does not say which. */
function sceneHeads(build, names) {
    const { scenes } = build.parts.scenes.value;
    const { routes } = build.parts.routes.value;
    const titleOf = scene => scene.title?.trim() ?? '';
    const shared = new Map();
    for (const scene of scenes) shared.set(titleOf(scene), (shared.get(titleOf(scene)) ?? 0) + 1);
    const counts = new Map();
    return new Map(scenes.map(scene => {
        // The last chapter is counted anew on every route.
        const own = scene.act === 3 ? scene.route : '';
        const key = `${scene.act}|${own}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        const route = routes.find(entry => entry?.id === own);
        const whose = !route ? '' : route.npc === 'solo' ? ', your own way' : names[route.npc] ? `, the route of ${names[route.npc]}` : route.title ? `, the route '${route.title}'` : '';
        const place = `hapter ${scene.act}, scene ${counts.get(key)}${whose}`;
        const title = titleOf(scene);
        return [scene.id, !title ? `C${place}` : shared.get(title) > 1 ? `${title} (c${place})` : title];
    }));
}

function sceneQuestions(build, settings, names, invited = []) {
    if (settings.script !== 'ahead') return [];
    const written = build.parts.script.value.scenes ?? {};
    const { scenes } = build.parts.scenes.value;
    const { testimonies = [] } = build.parts.testimonies.value ?? {};
    const talks = build.parts.talks.value ?? {};
    const knowledge = sceneKnowledge(build);
    const cast = [
        ...namesOf(build, { gm: null, invited }).people.filter(person => person.name),
        ...(settings.bonds && settings.bonded.includes(GM_AVATAR_ID) && names[GM_AVATAR_ID] ? [{ id: GM_AVATAR_ID, name: names[GM_AVATAR_ID] }] : []),
    ];
    const lineOf = line => (line.speaker ? `${names[line.speaker] ?? line.speaker}: ${line.text}` : line.text);
    const headOf = sceneHeads(build, names);
    const remembered = settings.loops ? {
        opens: Object.entries(build.parts.loops.value?.opens ?? {}).flatMap(([route, endingIds]) => (endingIds ?? []).map(endingId => ({
            route,
            afterEnding: build.parts.endings.value.find(ending => ending.id === endingId)?.title ?? endingId,
        }))),
        carriedByEndings: Object.entries(build.parts.loops.value?.learned ?? {}).map(([endingId, factIds]) => ({
            ending: build.parts.endings.value.find(ending => ending.id === endingId)?.title ?? endingId,
            facts: (factIds ?? []).map(id => factsOf(build).find(fact => fact.id === id)?.text ?? id),
        })),
    } : null;
    const questions = scenes.filter(scene => written[scene.id]?.lines?.length).map(scene => {
        const { lines, closing = [], after = {} } = written[scene.id];
        const info = knowledge(scene);
        const presentSet = new Set(scene.present ?? []);
        const present = (scene.present ?? []).map(id => names[id] ?? id);
        const absent = cast.filter(person => !presentSet.has(person.id)).map(person => person.name);
        const hearing = scene.testimony ? testimonies.find(one => one.id === scene.testimony) : null;
        const witness = hearing?.npc ? (names[hearing.npc] ?? hearing.npc) : null;
        const hourPartners = new Map();
        for (const decision of scene.decisions ?? []) {
            for (const option of decision.options ?? []) {
                const who = option.npc ?? option.effects?.find(effect => effect.npc)?.npc;
                if (who && !presentSet.has(who)) hourPartners.set(`${decision.id}:${option.id}`, names[who] ?? who);
            }
        }
        const recallLine = (line, part) => {
            const source = requiredConversation({ chart: { scenes }, talks }, scene, line.recalls);
            return {
                part, recalls: line.recalls, text: lineOf(line),
                ...(source ? {
                    requiredConversation: {
                        sceneId: source.scene.id,
                        sceneTitle: source.scene.title,
                        speaker: names[source.talk.npc] ?? source.talk.npc,
                        ask: source.talk.label,
                        answer: source.talk.gist,
                    },
                } : {}),
            };
        };
        const recallsLines = [
            ...lines.filter(line => said(line.recalls)).map(line => recallLine(line, 'opening')),
            ...Object.entries(after).flatMap(([key, list]) => (list ?? []).filter(line => said(line.recalls)).map(line => recallLine(line, key))),
            ...closing.filter(line => said(line.recalls)).map(line => recallLine(line, 'closing')),
        ];
        const parts = [
            {
                part: 'opening',
                ...(info.opening.known.length ? { factsGuaranteed: info.opening.known } : {}),
                ...(info.opening.unearned.length ? { factsNotYetEarned: info.opening.unearned } : {}),
                factsStillHidden: info.opening.hidden,
                lines: lines.map(lineOf),
            },
            ...Object.entries(after).filter(([, list]) => list?.length).map(([key, list]) => {
                const branch = info.branch(key);
                const hourPartner = hourPartners.get(key) ?? null;
                return {
                    part: key,
                    ...(branch.required.length ? { factsRequiredHere: branch.required } : {}),
                    ...(branch.revealedHere.length ? { factsRevealedHere: branch.revealedHere } : {}),
                    ...(branch.unearned.length ? { factsNotYetEarned: branch.unearned } : {}),
                    factsStillHidden: branch.hidden,
                    ...(hourPartner ? { hourPartnerAllowedInNarration: hourPartner } : {}),
                    lines: list.map(lineOf),
                };
            }),
            ...(closing.length ? [{
                part: 'closing',
                ...(info.closing.known.length ? { factsKnownByClosing: info.closing.known } : {}),
                ...(info.closing.unearned.length ? { factsNotYetEarned: info.closing.unearned } : {}),
                factsStillHidden: info.closing.hidden,
                lines: closing.map(lineOf),
            }] : []),
        ];
        const talkLines = (talks[scene.id] ?? []).map(line => ({
            speaker: names[line.npc] ?? line.npc,
            ask: line.label,
            answer: line.gist,
        }));
        return {
            part: 'script', at: scene.id, where: headOf.get(scene.id),
            ask: [
                'Check this scene part by part (opening, each follow-up branch and closing). Answer yes if ANY of these happen:',
                '(1) Knowledge: a part contradicts factsGuaranteed/factsKnownBeforeScene or factsThatMaySurface, assumes a fact in its factsNotYetEarned as already known when it was only optional and not required by this branch, or reveals or assumes a fact from its own factsStillHidden (facts learned during this scene stay hidden in opening and in sibling branches).',
                '(2) Cast presence: anyone in peopleAbsent appears physically, acts, speaks (including through narration or talkLines) or is addressed as if present in the room (merely mentioning an absent person in passing is fine, and a branch with hourPartnerAllowedInNarration may narrate that partner without giving them speaking lines).',
                witness ? `(3) Witness: this is a testimony scene whose assigned witness is "${witness}"; the scene treats someone else as the witness being questioned or contradicts who is testifying.` : '',
                recallsLines.length ? `(4) Conversation recall: compare each line marked with recalls to its own requiredConversation ask and answer. A recall without requiredConversation is not guaranteed; do not invent an earlier conversation for it.${remembered ? ' rememberedFromEarlierTellings is separate loop memory and never replaces requiredConversation.' : ''}` : '',
            ].filter(Boolean).join(' '),
            show: {
                sceneId: scene.id,
                peoplePresent: present,
                peopleAbsent: absent,
                ...(witness ? { witness } : {}),
                factsKnownBeforeScene: info.beforeKnown,
                ...(info.beforeConditional.length ? { factsIfFoundEarlier: info.beforeConditional } : {}),
                factsThatMaySurface: info.open,
                ...(talkLines.length ? { talkLines } : {}),
                ...(recallsLines.length ? { recallsLines, ...(remembered ? { rememberedFromEarlierTellings: remembered } : {}) } : {}),
                parts,
            },
            issue: uiText('The scene breaks cast presence, witness identity, recall or what the player can know yet.'),
            suggestion: uiText('Keep absent people out of the room, match the assigned witness, align any recalled memory and hold back hidden or unearned facts.'),
        };
    });
    const size = KAMIGE_TABLES.script.scenesAtOnce;
    return Array.from({ length: Math.ceil(questions.length / size) }, (_, at) => questions.slice(at * size, (at + 1) * size));
}

/** The model's questions, step by step; every one is asked so that 'yes' means trouble. */
export function checkQuestions(build, { gm = null, invited = [] } = {}) {
    const settings = kamigeSettings(build);
    const names = peopleOf(build, gm, invited);
    const facts = factsOf(build);
    const factText = id => facts.find(fact => id && fact.id === id)?.text ?? '';
    return [
        ...(settings.focus === 'romance' ? [] : contradictionQuestions(build, factText, names)),
        ...clueQuestions(build, settings, names),
        ...sceneQuestions(build, settings, names, invited),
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
            storyText: false,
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
        for (const { key, part, at, where, issue, suggestion } of questions) {
            const reply = parsed?.answers?.[key];
            const answer = String(reply?.answer ?? '').trim().toLowerCase();
            if (answer !== 'yes' && answer !== 'no') errors.push(`${key}:yes-or-no`);
            if (answer !== 'yes') continue;
            const named = text => cleanLine([where, text].filter(said).join(': '), FINDING_MAX);
            const own = { issue: cleanLine(reply.why, FINDING_MAX), suggestion: cleanLine(reply.suggestion, FINDING_MAX) };
            const finding = { part, ...(at ? { at } : {}), issue: named(own.issue || issue), suggestion: named(own.suggestion || suggestion) };
            // The game's own sentence at the end of a line, for a page to translate; everything else stays as written.
            const fixed = Object.entries({ issue, suggestion }).filter(([field, text]) => !own[field] && finding[field].endsWith(text));
            findings.push({ ...finding, ...(fixed.length ? { fixed: Object.fromEntries(fixed) } : {}) });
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
