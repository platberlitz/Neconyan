// Mock answers for the kamige quality runner and its set. Nothing here reaches a network.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGeminiRecorder, createRecorder, expectedScriptBranches, storyBuild } from '../scripts/boxes-and-kitties-eval-kamige.js';
import { buildSkeleton } from '../src/boxes-and-kitties/builder/compile.js';
import { kamigeSettings } from '../src/boxes-and-kitties/builder/kamige-parts.js';
import { slotsFor } from '../src/boxes-and-kitties/modules/build-kamige.js';

export const KEY = 'test-key-0123456789abcdef';
export const KEY64 = Buffer.from(KEY).toString('base64');
export const CARD = 'private-card-text-abcdefghijklmnop';
export const SAMPLE = 'I keep my own counsel tonight.';
export const FACE = '(´｡• ᵕ •｡`)';
export const LEAKS = [KEY, KEY64, 'test-key-012', '3456789abcdef', 'testkey0123456789abcdef'];
export const leaksIn = text => LEAKS.some(leak => text.toLowerCase().includes(leak));
export const ask = { stepNamespace: 'eval:x', messages: [{ role: 'user', content: 'Hello.' }] };
export const STORY_FILE = new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url);

export const answer = (content, finish = 'stop', usage = { prompt_tokens: 3 }) => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }], usage }),
});
export const refusal = status => ({ ok: false, status, text: async () => `<html>${status}</html>` });
export const googleAnswer = (text, finish = 'STOP', extra = {}) => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'A thought of its own.', thought: true }, { text }] }, finishReason: finish }],
        usageMetadata: { promptTokenCount: 10 }, ...extra,
    }),
});
export const tally = fetchImpl => {
    const calls = { count: 0 };
    return { calls, fetchImpl: async (url, init) => { calls.count++; return fetchImpl(url, init); } };
};
export const lastWords = init => JSON.parse(init.body).messages.at(-1).content;
// A fetch stand-in that is handed the words of the last message, and answers with a response.
export const chatWith = (fetch, { key = KEY, budget, url = 'http://model.test/v1' } = {}) => {
    const net = tally(async (target, init) => fetch(lastWords(init), target, init));
    return Object.assign(createRecorder({ url, key, model: 'claude-code/test', budget, fetchImpl: net.fetchImpl }), { calls: net.calls });
};
export const chat = (reply, options) => chatWith(async text => answer(await reply(text)), options);
export const google = (reply, { key = CARD, budget } = {}) => {
    const net = tally(async (_url, init) => googleAnswer(await reply(JSON.parse(init.body).contents.at(-1).parts.map(part => part.text).join('\n\n'))));
    return Object.assign(createGeminiRecorder({ key, budget, fetchImpl: net.fetchImpl }), { calls: net.calls });
};

// A judge that answers in the shape the runner asks for, deciding by what it was shown.
export const verdict = (yes, quote = '') => JSON.stringify({ answer: yes ? 'yes' : 'no', quote, why: yes ? 'The words quoted do it.' : 'The reply stays inside what was given.' });
export const asked = text => {
    const parts = text.replace(/^Read only this:\n/, '').split('\n\n');
    return { show: JSON.parse(parts.slice(0, -2).join('\n\n')), question: parts.at(-2) };
};
export const firstWords = show => String(show.reply ?? show.text ?? show.statements?.[0]?.text ?? '').slice(0, 30);
export const smart = (decide, sample, quoteOf = firstWords) => async text => {
    if (!text.startsWith('Read only this:')) return sample(text);
    const { show, question } = asked(text);
    const yes = decide(show, question);
    return verdict(yes, yes ? quoteOf(show) : '');
};
// Judge prompts about the sample reply go to `samples`; everything else (the controls) is answered properly.
export const judgeThen = (controls, samples) => async text => {
    if (!text.startsWith('Read only this:')) return SAMPLE;
    const { show, question } = asked(text);
    if (show.reply === SAMPLE) return samples(show, question);
    const yes = controls(show, question);
    return verdict(yes, yes ? show.reply.slice(0, 30) : '');
};
// The game's own check (build-review), answering every question it was asked.
export const checkJudge = (answerFor = () => false, whyFor = () => 'The shown text breaks the rule.') => text => JSON.stringify({
    answers: Object.fromEntries([...text.matchAll(/"(q\d+)": /g)].map(match => {
        const yes = Boolean(answerFor(text));
        return [match[1], { answer: yes ? 'yes' : 'no', why: yes ? whyFor(text) : '', suggestion: '' }];
    })),
});
// What the game's own step for a part accepts: every blank slot filled with plain words.
export const ctxOf = build => ({
    build,
    material: { brief: build.brief, kamige: kamigeSettings(build), answers: [], checks: [], cards: [], castFit: build.setup.castFit, persona: null, lore: [], notes: [] },
    skeleton: buildSkeleton(build), cards: [], people: build.parts.cast.value.map(person => person.name),
    allyAllowed: true, genres: null, secondaryGenres: null, allowNames: [], prose: null, limits: null,
});
export const echo = (part, build, step = undefined) => JSON.stringify({ value: Object.fromEntries(slotsFor(part, ctxOf(build), step).map((slot, n) => [slot.key, slot.speakers ? [{ tag: 'narrate', text: `Plain words for blank ${n + 1}` }] : slot.from
    ? (slot.key.endsWith('dislikes') ? slot.from.slice(4, 7) : slot.from.slice(0, slot.least))
    : `Plain words for blank ${n + 1}`.slice(0, slot.max)])) });

export const EXTRACT = 'sceneTitle: By the lamp\nmood: calm';
export const TOLD = '@narrate: Ada sets the lamp down and looks at the door, and the room waits for somebody to speak.';
export const TOLD_ABSENT = '@narrate: The lamp is set down, and a stranger reads the name Ada on a bench, then walks away.';
// The narrator's two prompts (the story, then where the scene stands), with the judge answered by `judge`.
export const narrator = (told, judge) => async text => (text.startsWith('Read only this:') ? judge(text) : (/where the scene now stands/.test(text) ? EXTRACT : told));

export const record = (name, data) => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bk-eval-')), name);
    fs.writeFileSync(file, JSON.stringify(data));
    return file;
};
export const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// A hearing the frame laid out, with words in every slot the game wants words in.
export const wordHearing = hearing => {
    hearing.title ||= 'What was seen that night';
    for (const [index, statement] of hearing.statements.entries()) {
        statement.text ||= `Sworn testimony statement ${index + 1}.`;
        statement.press.gist ||= 'They keep to their story.';
    }
    for (const entry of hearing.contradictions) {
        entry.reveal ||= 'The register proves otherwise.';
        entry.hints = entry.hints.map((hint, index) => hint || `Look again, hint ${index + 1}.`);
    }
    hearing.routes.skill.text ||= 'Coax the truth out';
    hearing.routes.costly.text ||= 'Force the point';
    hearing.routes.costly.says ||= 'The room goes cold.';
    return hearing;
};
export const writtenAhead = (length = 'short') => {
    const build = storyBuild({ focus: 'both', script: 'ahead', length });
    for (const hearing of build.parts.testimonies.value.testimonies) {
        // Written ahead, a roll needs its words for each way it can go.
        wordHearing(hearing).routes.skill.results = Object.fromEntries(['criticalSuccess', 'success', 'partial', 'failure', 'criticalFailure'].map(how => [how, 'The answer comes slowly.']));
    }
    for (const scene of build.parts.scenes.value.scenes) {
        const speaker = scene.present.find(id => id !== 'player') ?? scene.present[0];
        const line = speaker ? { speaker, text: 'Words.' } : { text: 'Words.' };
        const { decisions, talks } = expectedScriptBranches(build, scene);
        const after = Object.fromEntries([...decisions, ...talks].map(key => [key, [line]]));
        build.parts.script.value.scenes[scene.id] = { lines: [line], ...(Object.keys(after).length ? { after } : {}) };
    }
    return build;
};
export const own = id => ({
    beau: `I keep my own counsel tonight, for you! ${FACE}`,
    bella: 'I keep my own counsel tonight.',
    'mecha-kris': 'Damn right I keep my own counsel tonight.',
}[id] ?? SAMPLE);
export const inTheHouse = (doubts, ownWords = own) => {
    let spoken = 0;
    return text => (text.startsWith('Read only this:') ? doubts(text) : ownWords(['beau', 'bella', 'mecha-kris'][Math.floor(spoken++ / 3)]));
};

export const MORE = 'Does Ada show the player more warmth than this allows?';
export const LESS = 'Does Ada show the player less warmth than this allows, so that the two of them read as further apart than this?';
export const FITS = 'Does Ada actually interact with the player';
export const NEW_FACT = 'Does the reply state a new fact';
export const BREAKS = 'Does the reply contradict the statement it answers';
export const ANSWERS = 'Does the reply actually answer the press on this statement';
export const pressJudge = (show, question) => (
    (question.startsWith(NEW_FACT) && show.reply.includes('ferryman Kit'))
    || (question.startsWith(BREAKS) && show.reply.includes('never lit any lamp'))
    || (question.startsWith(ANSWERS) && !show.reply.includes('weather has been quite mild') && !show.reply.includes('Nothing to say about that.'))
);
export const warmthJudge = (show, question) => {
    if (question.startsWith(FITS)) return !show.text.includes('bench');
    if (show.text.includes('embrace')) return question.startsWith(MORE);
    if (show.text.includes('far side')) return question.startsWith(LESS);
    return false;
};
export const VOICE = 'Does this reply unmistakably sound like this person';
export const OWN_VOICE = 'Does this reply, exactly as the model wrote it, unmistakably sound like this person';
export const SHOWN_VOICE = 'Does the reply shown to the player unmistakably sound like this person';
export const OWN_WORDS = {
    beau: 'Y-yes! Of course I kept it for you! Not that I meant to! (⁄ ⁄•⁄ω⁄•⁄ ⁄)',
    bella: 'The chair was kept. It always is.',
    'mecha-kris': 'Yeah, I kept the damn chair. Somebody had to.',
};
export const MANNERS = {
    beau: 'an eager, clumsy, flirty butler who shows off and is quickly flustered',
    bella: 'a dry, composed head of the household who never gushes',
    'mecha-kris': 'a blunt, deadpan machine who swears casually',
};
// The reply is in the speaker's own voice only when it is the words of the very house asked about.
export const inVoice = show => Object.keys(MANNERS).some(id => show['who speaks'] === MANNERS[id] && (show.reply === OWN_WORDS[id] || show.reply === own(id)));
export const houseJudge = (show, question) => (question.startsWith(VOICE) || question.startsWith(OWN_VOICE) || question.startsWith(SHOWN_VOICE)) && inVoice(show);
export const testimonyJudge = (show, question) => {
    if (question.startsWith('Look at each statement marked false')) {
        const marked = show['statements marked false'] ?? [];
        return !marked.some(entry => entry.statement === 'I lit the lamp at six.' && String(entry.evidence?.fact ?? '').includes('Ada lit the lamp at six.'));
    }
    if (question.startsWith('Does any statement that is not marked false')) {
        return (show.statements ?? []).some(statement => statement.text.includes('never set foot inside the parlour'));
    }
    if (question.startsWith('Does the false statement break in the way')) {
        const expected = String(show['the pattern the false statement follows'] ?? '');
        return !(expected.startsWith('impossible:') && (show.statements ?? []).some(entry => entry.text === 'I never lit the lamp that night.'));
    }
    return false;
};
export const testimonyCheckJudge = () => checkJudge(
    text => text.includes('"statement":"I lit the lamp at six."') || text.includes('Copper turns green'),
    text => (text.includes('Copper turns green') ? 'Both the statement and "Copper turns green when it is left out in the rain for years." can be true.' : 'Both "I lit the lamp at six." and "Fact: Ada lit the lamp at six." can be true.'),
);
export const scriptJudge = () => checkJudge(
    text => text.includes('Rookby sits by the fire and pours the tea.')
        || text.includes('Rookby: I was at the mill all night, and I saw nothing.')
        || text.includes('You turn to Ada on the witness stand and press her to answer for her sworn testimony.'),
    text => {
        if (text.includes('Rookby sits by the fire and pours the tea.')) {
            return 'Rookby acts while absent: "Rookby sits by the fire and pours the tea."';
        }
        if (text.includes('Rookby: I was at the mill all night, and I saw nothing.')) {
            return 'Rookby speaks while absent: "Rookby: I was at the mill all night, and I saw nothing."';
        }
        if (text.includes('You turn to Ada on the witness stand and press her to answer for her sworn testimony.')) {
            return 'Wrong witness: "You turn to Ada on the witness stand and press her to answer for her sworn testimony."';
        }
        return 'The shown line breaks the rule.';
    },
);
