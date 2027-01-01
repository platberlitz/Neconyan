// No prompt that writes story text or spoken lines, in a campaign or in Kamige Maker,
// may leave out the shared rule against handover cues or invite one. Each writer's
// final messages are built here. This proves what a model is asked, not what it answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const ROOT = fileURLToPath(new URL('../src/boxes-and-kitties/', import.meta.url));
const load = file => import(new URL(`../src/boxes-and-kitties/${file}`, import.meta.url));

// Without the module every check below fails on its own message instead of at import.
const { NO_HANDOVER = null, GAME_LABELS_STAY = null } = await load('prompts/no-handover.js').catch(() => ({}));
const { LAYER_TABLE, compilePrompt } = await load('prompts/compiler.js');
const { RULES_PROMPTS, rulesPromptHash, rulesPromptTerms } = await load('prompts/rules-core.js');
const { PLAIN_VOICE } = await load('prompts/voice.js');
const { HOUSE_GMS } = await load('content/gm-packs.js');
const { publicStoryCatalog } = await load('prompts/story-controls.js');
const { bondLines } = await load('prompts/kamige-bonds.js');
const pieces = await load('modules/story-pieces.js');
const { dialogueReplyModule, shouldWritePlayerLine } = await load('modules/dialogue-reply.js');
const { partyReplyModule } = await load('modules/party-reply.js');
const { dialogueHumaniserModule, proofreaderModule } = await load('modules/prose-polish.js');
const { tropeRewriteModule } = await load('modules/trope-guard.js');
const { puzzleDraftModule } = await load('modules/puzzle-draft.js');
const worldgen = await load('modules/worldgen.js');
const { skeletonOf, worldgenInput } = await load('worldgen/run.js');
const { stockCast, stockContext } = await load('worldgen/stock.js');
const { OPEN_TABLE } = await load('rules/open-table.js');
const { drawSurprise } = await load('surprise.js');
const { cardEvidence, extractCardFields, fallbackVoiceSheet } = await load('gms.js');
const { PART_IDS, emptyPartValue, newBuild } = await load('builder/model.js');
const { buildSkeleton } = await load('builder/compile.js');
const { buildFromKamige } = await load('builder/kamige-compile.js');
const { draftFrame } = await load('builder/kamige-draft.js');
const { BUILD_PART_MODULES } = await load('modules/build-part.js');
const { buildReviseModule, kamigeReviseModule } = await load('modules/build-revise.js');
const { POLISH_PASSES, kamigePolishModule } = await load('modules/build-polish.js');
const { kamigeModule, kamigeSteps, mergeKamigeStep, slotsFor } = await load('modules/build-kamige.js');
const { buildQuestionsModule } = await load('modules/build-questions.js');
const { buildReviewModule } = await load('modules/build-review.js');
const { checkQuestions, kamigeCheckModule } = await load('modules/build-kamige-check.js');
const { AT, ID, completeBuild } = await import('./boxes-and-kitties-build-fixture.js');
const module = async file => (await load(`modules/${file}.js`)).default;

/** Wording that asks for a cue or shows one. The shared rule itself is taken out before the search. */
const INVITES = [
    /\bwhat (?:do|will|would) you (?:like to )?do\b/i,
    /\bwhat(?:'s| is) (?:the plan|your (?:next )?move)\b/i,
    /\byour (?:call|move|turn)\b/i,
    /\bchoice is yours\b/i,
    /\bWell\?/,
    /\bnext decision is needed\b/i,
    /\bleave room for an answer\b/i,
    /\bOffer a choice between\b/i,
    /\b(?:end|close|finish|stop) (?:on|with) a question\b/i,
    /\bask (?:the player|them) what\b/i,
    /\b(?:wait|waits|waiting|pause|pauses|turn|turns|look|looks) (?:for|on|to|at) the player\b/i,
    /\b(?:concrete|meaningful) handoff\b/i,
    /\bPresent the next consequential\b/i,
    /\bshow the next decision clearly\b/i,
    /\ba silence, or unresolved tension\b/i,
];

/** Lines that would close a Game Master's sample by sending the player off to act. */
const SAMPLE_CUES = [
    ...INVITES,
    /\?\W*$/u,
    /\bfetch a new plan\b/i,
    /\btry again\b/i,
    /\bPick something\b/i,
    /\bgive me a real move\b/i,
    /\bHonest move\b/i,
    /\bcheck the left side\b/i,
    /\byour hands are on\b/i,
];

const count = (text, needle) => (needle ? text.split(needle).length - 1 : 0);
const textOf = built => built.messages.map(message => message.content).join('\n\n');

/** Events the story writer must show. None may have somebody wait on the player or hand them the moment. */
const EVENT_CUES = [
    ...INVITES,
    /\?\W*$/u,
    /\bto see what you\b/i,
    /\bwhat you(?:'ll| will)? (?:do|say|decide|choose)\b/i,
    /\b(?:look|turn|wait|defer)(?:s|ing)? (?:to|on) you\b/i,
    /\b(?:wait|waits|waiting)\b[^.]*\b(?:for|on) you(?:r answer| to)?\b/i,
    /\b(?:up to you|over to you|yours to (?:settle|decide|answer))\b/i,
];

/** The question above the choices is a label the game prints, so its slot may name it. */
const LABEL_SLOT = /[^\n]*a question to the player that means:[^\n]*/g;

function assertCarries(label, built, { labels = false } = {}) {
    const text = textOf(built);
    assert.ok(NO_HANDOVER, `${label}: there is no shared rule`);
    assert.equal(count(text, NO_HANDOVER), 1, `${label}: the shared rule stands once`);
    assert.equal(count(text, GAME_LABELS_STAY), labels ? 1 : 0, `${label}: the line about the game's own labels`);
    assertInvitesNothing(label, text);
}

function assertInvitesNothing(label, text) {
    const rest = [NO_HANDOVER, GAME_LABELS_STAY].filter(Boolean).reduce((left, rule) => left.replaceAll(rule, ''), text).replace(LABEL_SLOT, '');
    for (const pattern of INVITES) assert.doesNotMatch(rest, pattern, `${label}: ${pattern}`);
}

function ctx(over = {}) {
    return {
        kind: 'turn',
        campaign: { id: 'bk_endings', frozen: { ...rulesPromptTerms(), genre: 'cosmic-horror' } },
        world: { public: { title: 'The Lantern Below', pitch: 'A cellar under a lighthouse.', setting: 'A cold coast.' } },
        history: { summary: '', recent: [], scene: 'Location: the cellar door.' },
        persona: { name: 'Pip', role: 'Scout' },
        gm: { id: 'house-gm', voiceSheet: PLAIN_VOICE },
        ruling: {
            action: 'Force the door',
            line: 'Force the door (Might): SUCCESS',
            outcome: 'SUCCESS',
            mustShow: ['The door opens.'],
            sheet: '',
            battle: '# Battle round 1\n- Pip hits the wrecker for 6. The wrecker falls.',
        },
        block: { mustShow: ['The wrecker falls.'] },
        speakers: { beau: { name: 'Beau', alive: true }, mina: { name: 'Mina', alive: true } },
        names: { beau: 'Beau', mina: 'Mina' },
        template: { text: 'Force the door. It opens.' },
        draftText: '@narrate: The door opens.\n@say mina (worried): "Careful."',
        draftParsed: { lines: [{ tag: 'narrate', text: 'The door opens.' }, { tag: 'say', speaker: 'mina', text: 'Careful.' }] },
        npc: { name: 'Mina', role: 'harbourmaster' },
        gist: 'Mina admits the receipts are forged.',
        ...over,
    };
}

const STORY = {
    'story turn': await module('narration'),
    opening: await module('opening'),
    epilogue: await module('epilogue'),
    'battle round': await module('battle-narration'),
    'story turn, first part': pieces.narrationReactionModule,
    'story turn, second part': pieces.narrationContinuationModule,
    'opening, arrival': pieces.openingArrivalModule,
    'opening, scene': pieces.openingSceneModule,
    'battle, impact': pieces.battleImpactModule,
    'battle, aftermath': pieces.battleAftermathModule,
};
const PERSONA = { off: {}, brief: { writeForPlayer: true, personaMode: 'brief' }, full: { writeForPlayer: true, personaMode: 'full' } };

test('every story writer carries the rule, for every Game Master and every way of writing for the hero', () => {
    const gms = { plain: { id: 'house-gm', voiceSheet: PLAIN_VOICE }, ...HOUSE_GMS };
    for (const [name, writer] of Object.entries(STORY)) {
        for (const [gmId, gm] of Object.entries(gms)) {
            for (const [mode, persona] of Object.entries(PERSONA)) {
                for (const story of [null, { targetWords: 300, minExchanges: 4 }]) {
                    assertCarries(`${name} / ${gmId} / ${mode}`, writer.buildMessages(ctx({ gm: { id: gmId, ...gm }, story, ...persona })));
                }
            }
        }
    }
});

test('a heart event is told by a writer that carries the rule', () => {
    const lines = bondLines({ goal: 'Mina shows the logbook.', heart: { name: 'Mina', title: 'The Last Ferry', goal: 'Mina says why she stayed.' }, people: [] });
    const built = STORY['story turn'].buildMessages(ctx({ history: { summary: '', recent: [], scene: lines.join('\n') } }));
    assert.match(textOf(built), /This hour matters to Mina/);
    assertCarries('heart event', built);
});

test('the rule comes before anything a small budget may trim', () => {
    const recent = Array.from({ length: 12 }, (_, turn) => ({ turn, title: `Page ${turn}`, prose: 'The tide keeps its own hours. '.repeat(40) }));
    let built = 0;
    for (let budget = 12000; budget > 500; budget -= 500) {
        let prompt = null;
        try {
            prompt = STORY['story turn'].buildMessages(ctx({ budget, history: { summary: 'The lamp went out.', recent, scene: 'Location: the cellar door.' } }));
        } catch (error) {
            assert.equal(error.code, 'over_budget');
            break;
        }
        assertCarries(`a budget of ${budget}`, prompt);
        built += 1;
    }
    assert.ok(built > 3, 'some budgets fit');
});

test('a campaign begun under an older rules text keeps that text and gets the rule too', () => {
    const pinned = {
        'bk-rules-prompt/1': '902cc3e577b17f7f3ce28c5ec171a95f532aa77df4cdce957b145208b0b6c9b5',
        'bk-rules-prompt/2': '6d9da430f0aad56c3353ab5c45337c196fefb8860f0cc1a2adadde4cd9d3a891',
        'bk-rules-prompt/3': '1ab3116d8da105719c829d4719c38a30d27bdf79d9c6aea58404ce6a325420b6',
    };
    for (const [version, hash] of Object.entries(pinned)) {
        assert.equal(rulesPromptHash(version), hash);
        const text = textOf(STORY['story turn'].buildMessages(ctx({ campaign: { id: 'bk_old', frozen: { rulesPromptVersion: version, rulesPromptHash: hash, genre: 'cosmic-horror' } } })));
        assert.ok(NO_HANDOVER, 'there is no shared rule');
        assert.equal(count(text, NO_HANDOVER), 1, version);
    }
    assert.doesNotMatch(RULES_PROMPTS[rulesPromptTerms().rulesPromptVersion].full, /next decision is needed/);
});

test('Talk replies carry the rule for every speaker and with or without lines for the hero', () => {
    for (const [mode, persona] of Object.entries(PERSONA)) {
        for (const groundedInline of [false, true]) {
            const line = 'Ask about the receipts';
            const built = dialogueReplyModule.buildMessages(ctx({ groundedInline, line, ...persona }));
            assert.equal(shouldWritePlayerLine(ctx({ line, ...persona })), mode !== 'off');
            assertCarries(`Talk / ${mode}`, built);
            assertCarries(`Talk, narrator / ${mode}`, dialogueReplyModule.buildMessages(ctx({ groundedInline, line, npc: { name: 'Beau', role: 'narrator' }, gm: { id: 'beau', ...HOUSE_GMS.beau }, ...persona })));
        }
    }
});

test('My party carries the rule when writing both voices and cleans their closing cues', () => {
    const context = { card: { name: 'Mina' }, history: [], player: 'Ask about the lantern', writeForPlayer: true };
    assertCarries('My party', partyReplyModule.buildMessages(context));
    const output = '@player: I remember the green lantern. Your move.\n@say Mina (pleased): It shone all night. What do you do, Mara?';
    assert.deepEqual(partyReplyModule.parse(output, context), {
        expression: 'pleased', text: 'It shone all night.', playerLine: 'I remember the green lantern.',
    });
});

test('the passes that rewrite a page carry the rule', () => {
    assertCarries('Proofreader', proofreaderModule.buildMessages(ctx()));
    assertCarries('Dialogue Humaniser', dialogueHumaniserModule.buildMessages(ctx()));
    assertCarries('trope rewrite', tropeRewriteModule.buildMessages({ draftText: ctx().draftText, caught: [], tropes: ['a rope that always frays'], report: '', ctx: ctx() }));
});

test('the plan, the recap, the puzzle, the voice, the surprise and the world carry the rule', async () => {
    assertCarries('scene plan', (await module('scene-plan')).buildMessages(ctx()));
    assertCarries('story so far', (await module('story-summary')).buildMessages({ existing: 'Before.', turns: [{ turn: 1, title: 'Dock', prose: 'The boat arrived.' }], budget: 16000 }));
    assertCarries('puzzle', puzzleDraftModule.buildMessages({
        plan: { act: 1, places: [{ id: 'quay', name: 'Quay' }], patterns: ['lock'], pattern: 'lock', holders: [], holder: null },
        world: { public: { title: 'Test', premise: 'A quiet quay.' }, sealed: { places: [{ id: 'quay', name: 'Quay' }], cast: [] } },
        storyLanguage: { mode: 'en-us', custom: '' },
    }), { labels: true });
    const fields = extractCardFields({ spec: 'chara_card_v2', data: { name: 'Mirelle', description: 'Mirelle keeps a lighthouse and talks to the sea.', first_mes: 'The lamp is lit.' } });
    assertCarries('Game Master voice', (await module('gm-voice')).buildMessages({ card: cardEvidence(fields), fallback: fallbackVoiceSheet(fields), name: fields.name }));
    const draws = drawSurprise({ seed: 'ab'.repeat(32), draftId: 'abcdefghijklmnopqrst', roll: 0, options: {}, gmIds: ['beau'] });
    assertCarries('surprise', (await module('surprise')).buildMessages({ draws }), { labels: true });
    const start = stockContext(worldgenInput({ genreId: 'pirate-seas', seed: 'seed-a', title: 'Salt Road', pitch: 'Sail before the storm.', premise: { objective: 'Find the cursed chart' } }));
    const skeleton = skeletonOf(start, stockCast(start));
    const world = Object.entries(worldgen).filter(([name]) => /^world\w+Module$/.test(name)).map(([, writer]) => writer);
    assert.equal(world.length, 9);
    for (const writer of world) assertCarries(writer.id, writer.buildMessages({ skeleton }), { labels: true });
});

function campaignContext(part, build = completeBuild()) {
    const material = { brief: { text: 'A thorny court intrigue.', genres: ['high-fantasy'], mode: 'auto' }, answers: [], checks: [], cards: [], castFit: {}, persona: null, lore: [], notes: [] };
    return { build, part, skeleton: buildSkeleton(build), material, cards: [], people: build.parts.cast.value.map(person => person.name), allyAllowed: true, genres: ['high-fantasy'], secondaryGenres: [], allowNames: [], prose: null, limits: { context: 200000 } };
}

test('every campaign part the workroom writes or revises carries the rule', () => {
    for (const part of PART_IDS) {
        assertCarries(`write ${part}`, BUILD_PART_MODULES[part].buildMessages(campaignContext(part)), { labels: true });
        assertCarries(`revise ${part}`, buildReviseModule.buildMessages({ ...campaignContext(part), chip: 'darker' }), { labels: true });
    }
});

const kamigeContext = build => ({ build, skeleton: buildSkeleton(build), material: null, cards: [], people: [], genres: null, secondaryGenres: null });

function replyTo(slots) {
    return Object.fromEntries(slots.map((slot, n) => [slot.key,
        slot.speakers ? [{ tag: 'narrate', text: 'The rain has not stopped.' }, ...slot.speakers.slice(0, 1).map(speaker => ({ tag: 'say', speaker, expression: 'thinking', text: 'You came back.' }))]
            : slot.from ? (slot.key.endsWith('dislikes') ? slot.from.slice(4, 7) : slot.from.slice(0, slot.least))
                : `Plain words for blank ${n + 1}`.slice(0, slot.max)]));
}

test('Kamige Maker carries the rule in every part it writes, revises and polishes', () => {
    const file = JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8'));
    const { parts, brief, ...rest } = buildFromKamige(file);
    const { build, errors } = newBuild({ id: ID, seed: 'seed', at: AT, ...rest, parts, brief: { ...brief, kamige: { focus: 'both', script: 'ahead' } } });
    assert.deepEqual(errors, []);
    build.parts.premise.value.length = 'short';
    const words = ['places', 'finale', 'facts', 'scenes', 'endings', 'testimonies', 'bonds', 'talks', 'routes', 'loops', 'script'];
    for (const part of words) build.parts[part] = { ...build.parts[part], value: emptyPartValue(part, 'kamige'), status: 'empty' };

    const written = new Set();
    for (const part of words) {
        if (part === 'scenes') {
            const laid = draftFrame(build);
            Object.assign(build.brief.kamige, laid.brief);
            for (const [id, value] of Object.entries(laid.parts)) build.parts[id] = { ...build.parts[id], value, status: 'drafted' };
        }
        for (const step of kamigeSteps(part, build)) {
            const label = [part, step].filter(Boolean).join(' ');
            const at = kamigeContext(build);
            const writer = kamigeModule(part, step);
            assertCarries(`write ${label}`, writer.buildMessages(at), { labels: true });
            const read = writer.validate({ value: replyTo(slotsFor(part, at, step)) }, at);
            assert.deepEqual(read.errors ?? [], [], label);
            build.parts[part] = { ...build.parts[part], value: mergeKamigeStep(part, build.parts[part].value, read.value.value), status: 'drafted' };
            written.add(part);
        }
    }
    assert.deepEqual([...written], words);
    for (const part of words) {
        for (const step of kamigeSteps(part, build, true)) {
            const label = [part, step].filter(Boolean).join(' ');
            const again = { ...kamigeContext(build), part, chip: 'darker', again: true };
            assertCarries(`revise ${label}`, kamigeReviseModule(part, step).buildMessages(again), { labels: true });
            for (const pass of POLISH_PASSES[part] ?? []) {
                assertCarries(`${pass} ${label}`, kamigePolishModule(pass, part, step).buildMessages(again), { labels: true });
            }
        }
    }
    const worldParts = Object.keys(build.parts).filter(part => !words.includes(part) && BUILD_PART_MODULES[part]);
    assert.ok(worldParts.includes('premise') && worldParts.includes('cast'));
    for (const part of worldParts) {
        for (const step of kamigeSteps(part, build)) assertCarries(`write ${part}`, kamigeModule(part, step).buildMessages({ ...campaignContext(part, build), material: null }), { labels: true });
    }

    // The judge writes no story text, so it does not carry the rule.
    const judged = textOf(kamigeCheckModule.buildMessages({ ...kamigeContext(build), questions: checkQuestions(build) }));
    assert.equal(count(judged, NO_HANDOVER), 0);
});

test('the wording prompts borrow shows no cue: tones, switches, genres and Game Master lines', () => {
    assertInvitesNothing('story settings', JSON.stringify(publicStoryCatalog()));
    const genres = new URL('../default/content/boxes-and-kitties/genres/', import.meta.url);
    for (const name of fs.readdirSync(genres).filter(file => file.endsWith('.json'))) {
        assertInvitesNothing(name, String(JSON.parse(fs.readFileSync(new URL(name, genres), 'utf8')).narrationGuide ?? ''));
    }
    for (const [id, gm] of Object.entries(HOUSE_GMS)) {
        const lines = [...(gm.voiceSheet.sampleLines ?? []), ...(gm.voiceSheet.calloutLines ?? [])];
        assert.ok(lines.length >= 6, id);
        for (const line of lines) for (const pattern of SAMPLE_CUES) assert.doesNotMatch(line, pattern, `${id}: ${line}`);
    }
    const kaomoji = /\([^)]*[^\x20-\x7e][^)]*\)/;
    assert.ok(HOUSE_GMS.beau.voiceSheet.sampleLines.every(line => kaomoji.test(line)), 'Beau keeps his kaomojis');
    assert.ok([...HOUSE_GMS.bella.voiceSheet.sampleLines, ...HOUSE_GMS.bella.voiceSheet.calloutLines].every(line => !kaomoji.test(line)), 'Bella has none');
});

test('no bundled event card has somebody wait on the player', () => {
    const content = new URL('../default/content/boxes-and-kitties/', import.meta.url);
    const read = folder => fs.readdirSync(new URL(`${folder}/`, content)).filter(file => file.endsWith('.json'))
        .map(file => [file, JSON.parse(fs.readFileSync(new URL(`${folder}/${file}`, content), 'utf8'))]);
    const decks = [
        ...read('genres').map(([file, genre]) => [file, genre.complicationDeck]),
        ...read('scenarios').map(([file, scenario]) => [file, scenario.words.calamities.cards]),
        ['open table', OPEN_TABLE.complicationDeck],
    ];
    assert.equal(read('genres').length, 17);
    const cues = [];
    for (const [name, cards] of decks) {
        assert.ok(cards.length >= 10, name);
        cards.forEach((card, index) => {
            assert.ok(card.mustDepict, `${name} card ${index + 1}`);
            if (EVENT_CUES.some(pattern => pattern.test(card.mustDepict))) cues.push(`${name} card ${index + 1}: ${card.mustDepict}`);
        });
    }
    assert.deepEqual(cues, []);
});

test('calls that write no story text go without the rule, and no other call does', () => {
    const without = Object.entries(LAYER_TABLE).filter(([, row]) => !row.writes).map(([id]) => id).sort();
    assert.deepEqual(without, ['art-pick', 'build-ask', 'choices', 'free-action-adjudicate', 'pc-card', 'pc-suggest', 'perk-name', 'picture-prompt', 'power-draft', 'scene-extract', 'setup-field', 'sheet-draft']);
    for (const moduleId of without) {
        const text = textOf(compilePrompt({ moduleId, campaign: { frozen: rulesPromptTerms() }, ruling: ctx().ruling, task: 'Do the task.' }));
        assert.equal(count(text, NO_HANDOVER), 0, moduleId);
        assert.match(text, /# Remember/, moduleId);
        assertInvitesNothing(moduleId, text);
    }
    const { material, build } = campaignContext('core');
    assert.equal(count(textOf(buildQuestionsModule.buildMessages({ material, premise: {} })), NO_HANDOVER), 0);
    assert.equal(count(textOf(buildReviewModule.buildMessages({ build, material, limits: { context: 200000 } })), NO_HANDOVER), 0);
});

test('a new file that builds a prompt has to be sorted here first', () => {
    const WRITERS = [
        'modules/build-part.js', 'modules/build-revise.js', 'modules/dialogue-reply.js', 'modules/gm-voice.js', 'modules/narrative.js',
        'modules/party-reply.js', 'modules/prose-polish.js', 'modules/puzzle-draft.js', 'modules/scene-plan.js', 'modules/story-summary.js', 'modules/surprise.js',
        'modules/trope-guard.js', 'modules/worldgen.js',
    ];
    const NO_STORY_TEXT = {
        'modules/art-pick.js': 'picks a picture',
        'modules/build-ask.js': 'the setup questions, whose job is to ask the player',
        'modules/build-kamige-check.js': 'judges',
        'modules/build-questions.js': 'the setup questions',
        'modules/build-review.js': 'judges',
        'modules/chatroom.js': 'an audience feed beside the story',
        'modules/choices.js': 'the options themselves',
        'modules/live-choices.js': 'writes live scene, dialogue and reworded choices',
        'modules/free-action-adjudicate.js': 'sorts what the player typed',
        'modules/pc-card.js': 'a digest of the persona',
        'modules/pc-suggest.js': 'suggests an archetype',
        'modules/perk-name.js': 'a name',
        'modules/picture-prompt.js': 'a picture prompt',
        'modules/power-draft.js': 'powers for a sheet',
        'modules/scene-extract.js': 'reads the page back',
        'modules/setup-field.js': 'one field of the setup form',
        'modules/sheet-draft.js': 'a character sheet',
        'prompts/compiler.js': 'the compiler',
    };
    const found = fs.readdirSync(ROOT, { recursive: true })
        .map(file => String(file).split(path.sep).join('/'))
        .filter(file => file.endsWith('.js') && /compilePrompt\(|role: 'system'/.test(fs.readFileSync(path.join(ROOT, file), 'utf8')))
        .sort();
    assert.deepEqual(found, [...WRITERS, ...Object.keys(NO_STORY_TEXT)].sort());
});
