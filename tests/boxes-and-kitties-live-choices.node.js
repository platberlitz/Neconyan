import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
    beginCampaign,
    choose,
    forfeit,
    getCampaign,
    getSettings,
    loadCampaignFromSave,
    putSettings,
    removeCampaign,
    restartArchivedCampaign,
    retryChoices,
    saveCampaignOnce,
    setTable,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { createCampaign, loadCampaign } from '../src/boxes-and-kitties/store/campaign-store.js';
import { FEATURE_FOLDER, newId } from '../src/boxes-and-kitties/store/paths.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { kamigeBeginEvents } from '../src/boxes-and-kitties/rules/kamige.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { GM_TABLE_ID } from '../src/boxes-and-kitties/rules/talk-targets.js';
import { offerEvent } from '../src/boxes-and-kitties/rules/turn-machine.js';
import { reduce } from '../src/boxes-and-kitties/store/reducer.js';
import { kamigeWorld } from './boxes-and-kitties-kamige-fixture.js';

function tempAccount(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-live-choices-'));
    t.after(() => {
        testing.setNarrator(null);
        testing.restart();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

function promptOf(request) {
    return (request.messages ?? []).map(m => String(m.content ?? '')).join('\n');
}

function builtRomanceKamigeWorld({ withDecisions = false } = {}) {
    const world = structuredClone(kamigeWorld('short'));
    world.title = 'Vows of Gold and Venom';
    world.genre = 'romantic-intrigue';
    world.genreLabel = 'Romantic Intrigue';
    world.premise = 'Palace plots and unspoken vows tighten around the Royal Archive before the solstice banquet.';
    world.setting = 'A sun-baked river palace of limestone colonnades and gilded archives.';
    world.objective = 'Uncover who forged the archive seals before the solstice court convenes.';
    world.sealed.premise = world.premise;
    world.sealed.setting = world.setting;
    world.sealed.objective = world.objective;
    world.public = {
        ...(world.public ?? {}),
        title: 'Vows of Gold and Venom',
        genreLabel: 'Romantic Court Intrigue',
        pitch: 'Court vows and hidden poisons collide along the royal archive colonnade.',
        setting: 'Sun-warmed limestone halls overlooking the lotus court.',
        playerRole: 'An envoy sent to audit the palace seals.',
        objective: 'Uncover who altered the royal archive registers and decide whom to trust.',
    };
    world.sealed.title = 'Vows of Gold and Venom';
    world.sealed.genre = 'Romantic Court Intrigue';
    world.sealed.premise = 'A royal archive conceals forged registers while two wary rivals circle an uneasy truce.';
    world.sealed.setting = 'A sun-baked palace archive overlooking the lotus court.';
    world.sealed.objective = 'Uncover who altered the royal archive registers and decide whom to trust.';
    const firstScene = world.sealed.kamige.chart.scenes[0];
    const locIdx = world.sealed.locations.findIndex(loc => loc.id === firstScene.place);
    if (locIdx >= 0) {
        world.sealed.locations[locIdx] = {
            ...world.sealed.locations[locIdx],
            name: 'Royal Archive Colonnade',
            description: 'Sun-bleached limestone pillars overlooking the lotus court.',
        };
    }
    const castId = world.sealed.kamige.bonded[0];
    const castMember = world.sealed.cast.find(c => c.id === castId);
    castMember.name = 'Ahmose';
    castMember.role = 'Royal Archivist';
    world.sealed.facts = [
        ...(world.sealed.facts ?? []),
        { id: 'secret-poison', hidden: true, text: 'Viper venom hidden in the gold seal' },
    ];
    firstScene.title = 'Royal Archive Colonnade';
    firstScene.summary = 'Late afternoon light spills across the colonnade while Ahmose sorts sealed papyri beside the marble rail.';
    if (withDecisions) {
        firstScene.required = [];
        firstScene.checked = [];
        world.sealed.kamige.talks[firstScene.id] = [];
        firstScene.decisions = [{
            id: 'dec-vow',
            prompt: 'How do you answer Ahmose beside the colonnade rail?',
            options: [
                { id: 'opt-trust', label: 'Offer Ahmose your private cipher ring', effects: [{ type: 'flag.set', id: 'shared_cipher' }] },
                { id: 'opt-guard', label: 'Keep the cipher hidden and test his loyalty first', effects: [{ type: 'flag.set', id: 'guarded_cipher' }] },
            ],
        }];
    } else {
        firstScene.decisions = [];
        firstScene.checked = [];
        firstScene.required = ['line-registers', 'line-dispatches'];
        world.sealed.kamige.talks[firstScene.id] = [
            {
                id: 'line-registers',
                npc: castId,
                kind: 'ask',
                label: 'Ask about the embalming registers and concubines',
                gist: 'Ahmose pauses over the reed pen and admits the registers were altered before dawn.',
                effects: [{ type: 'flag.set', id: 'registers_noted' }],
            },
            {
                id: 'line-dispatches',
                npc: castId,
                kind: 'ask',
                label: 'Ask about the border dispatches',
                gist: 'Ahmose folds a wax-sealed scroll and notes the courier arrived empty-handed.',
                effects: [{ type: 'flag.set', id: 'dispatches_noted' }],
            },
        ];
    }
    return { world, castId };
}

function setNarratorMode(accountRoot, narrator) {
    return getSettings(accountRoot).then(current => putSettings(accountRoot, {
        revision: current.revision,
        patch: { narrator },
    }));
}

function seedBuiltKamige(accountRoot, world) {
    const id = newId();
    const at = () => '2027-01-01T12:00:00.000Z';
    const seed = '0123456789abcdef0123456789abcdef';
    const game = { world, at, lengthId: 'short', tierId: 'alley-cat', seed };
    const sheet = buildCharacter({ name: 'Nadia', archetype: 'scout' }, 'alley-cat');
    const start = createInitialState({
        world,
        sheet,
        tierId: 'alley-cat',
        lengthId: 'short',
    });
    const advEvt = { type: 'adventure.enabled', turn: 0, at: at(), data: { ...adventureTerms(), source: 'begin' } };
    const afterAdv = reduce(start, advEvt);
    const beginEvts = kamigeBeginEvents(afterAdv, game);
    const openEvt = {
        type: 'opening.narrated',
        turn: 1,
        at: at(),
        data: { text: 'Warm limestone shadows stretch across the Royal Archive Colonnade as Ahmose glances up.', source: 'build' },
    };
    const afterOpen = [advEvt, ...beginEvts, openEvt].reduce((acc, ev) => reduce(acc, ev), start);
    const offerEvt = offerEvent(afterOpen, game, 0);
    const bkDir = path.join(accountRoot, FEATURE_FOLDER);
    createCampaign(bkDir, {
        id,
        title: world.title,
        frozen: {
            scenarioId: 'kamige',
            tierId: 'alley-cat',
            lengthId: 'short',
            tier: 'alley-cat',
            length: 'short',
            seed,
            playerName: 'Nadia',
            character: { name: 'Nadia', archetype: 'scout' },
            gm: { id: 'beau', displayName: 'Beau', asNpc: false },
        },
        world,
        initialState: start,
        firstEvents: () => [advEvt, ...beginEvts, openEvt, offerEvt],
        at: at(),
    });
    return { id, offerEvt };
}

test('built romance Kamige (Vows of Gold and Venom): live scene choices replace single generic fallback, preserve romance/GM rules, avoid duplicate requests, and resolve cleanly', async t => {
    const accountRoot = tempAccount(t);
    const { world, castId } = builtRomanceKamigeWorld();
    const { id: sceneId, offerEvt } = seedBuiltKamige(accountRoot, world);
    // Confirm the pre-live built Kamige scene starts with the single generic fallback card.
    assert.equal(offerEvt.data.choices.length, 1, 'offline seed starts with only 1 generic fallback card');
    assert.ok(offerEvt.data.choices[0].sceneCard?.done?.some(d => String(d).startsWith('fallback-')), 'offline seed has the legacy generic fallback');

    const calls = [];
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'live-1' },
        orchestration: 'swift',
        generate: async request => {
            calls.push(request);
            const ns = String(request.stepNamespace ?? '');
            const prompt = promptOf(request);
            if (ns.includes(':scene:')) {
                return {
                    text: [
                        '1 | notice | easy | low | time | progress | Study the smeared wax seals beside Ahmose\x27s register stand',
                        `2 | persuade | standard | medium | relationship | ally | Step closer along the colonnade rail and catch Ahmose\x27s eye | ${castId}`,
                        '3 | stealth | difficult | high | exposure | progress | Slip behind the limestone pillar to read the courier satchel',
                        '4 | lore | standard | low | time | info | Compare the carved limestone reliefs along the gallery arch',
                    ].join('\n'),
                    model: 'mock',
                };
            }
            if (ns.includes('bk-reword:')) {
                const count = (prompt.match(/^\d+\s+\|/gm) ?? []).length || 2;
                return {
                    text: Array.from({ length: count }, (_, i) => `${i + 1} | Take a freshly weighed colonnade decision ${i + 1} right now`).join('\n'),
                    model: 'mock',
                };
            }
            if (ns.endsWith(':scene-plan')) return { text: '- You act in the colonnade.\n- The moment shifts cleanly.\n- The colonnade waits.', model: 'mock' };
            return { text: 'Warm dust drifts across the colonnade as your move draws Ahmose\x27s quiet attention.', model: 'mock' };
        },
    });

    const view = await getCampaign(accountRoot, sceneId);

    // 1. Live scene actions replace the single generic trail fallback card!
    const sceneCalls = calls.filter(c => String(c.stepNamespace ?? '').includes(':scene:'));
    assert.equal(sceneCalls.length, 1, 'exactly one live scene-choices request on open');
    const scenePrompt = promptOf(sceneCalls[0]);
    assert.match(scenePrompt, /Title: Vows of Gold and Venom/, 'prompt carries real Kamige world title');
    assert.match(scenePrompt, /Genre: Romantic Court Intrigue/, 'prompt carries real Kamige genre');
    assert.doesNotMatch(scenePrompt, /The Lantern Below|Cosmic Horror|Saltmere Quay/, 'no contradictory world metadata');
    const sceneSection = scenePrompt.split('# Scene')[1]?.split('# Your task')[0] ?? '';
    const taskSection = scenePrompt.split('# Your task')[1] ?? '';
    assert.match(sceneSection, /Royal Archive Colonnade/, '# Scene matches current scene');
    assert.match(sceneSection, /Ahmose/, '# Scene includes present cast');
    assert.match(taskSection, /Royal Archive Colonnade/, '# Your task matches current scene');
    assert.match(taskSection, /Ahmose/, '# Your task includes present cast');
    assert.match(taskSection, /between 12 and 140 characters/, 'scene prompt states exact 12..140 length rule');
    assert.match(scenePrompt, /Romance is active in this story/i, 'prompt includes romance guidance without forced intimacy');
    assert.match(scenePrompt, /Never write romantic.*Game Master/i, 'prompt forbids targeting GM romantically');

    const offeredTexts = view.state.choices.offered.map(c => c.text);
    assert.equal(offeredTexts.length, 3, 'three genuinely different scene actions are shown');
    assert.ok(!offeredTexts.some(text => /where the trail must lead/i.test(text)), 'generic trail fallback is gone');
    assert.ok(offeredTexts.includes('Study the smeared wax seals beside Ahmose\'s register stand'), 'LLM scene choice 1 is actually shown');
    assert.ok(offeredTexts.includes('Step closer along the colonnade rail and catch Ahmose\'s eye'), 'LLM scene choice 2 is actually shown');
    assert.equal(view.state.choices.live?.source, 'model');

    // 2. Paging back / repeated + concurrent getCampaign makes ZERO duplicate requests!
    const beforeCalls = calls.length;
    await Promise.all([
        getCampaign(accountRoot, sceneId),
        getCampaign(accountRoot, sceneId),
        getCampaign(accountRoot, sceneId),
    ]);
    assert.equal(calls.length, beforeCalls, 'repeated/concurrent getCampaign on same menu makes no duplicate LLM requests');

    // 3. Choosing one of the live scene actions resolves cleanly!
    const pick = view.state.choices.offered.find(c => c.text === 'Study the smeared wax seals beside Ahmose\'s register stand');
    assert.ok(pick, 'found live scene action card');
    const picked = await choose(accountRoot, sceneId, { seq: view.state.seq, choiceId: pick.id });
    assert.equal(picked.status, 202);
    await testing.idle();
    const afterTurn = await getCampaign(accountRoot, sceneId);
    assert.equal(afterTurn.state.phase, 'awaiting-choice');
    assert.equal(afterTurn.state.turn, 2, 'turn resolved cleanly');
    assert.equal(afterTurn.state.choices.live?.source, 'model', 'next turn also has live LLM choices');
});

test('built romance Kamige Talk: fresh reworded authored beats + effects, typed follow-ups after NPC reply, and GM Talk boundaries', async t => {
    const accountRoot = tempAccount(t);
    const { world, castId } = builtRomanceKamigeWorld();
    const { id: talkId } = seedBuiltKamige(accountRoot, world);
    const preOpen = await getCampaign(accountRoot, talkId);
    await setTable(accountRoot, talkId, { seq: preOpen.state.seq, dialogueReplies: 'written' });
    const calls = [];
    let talkCallIndex = 0;

    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'live-talk' },
        orchestration: 'swift',
        generate: async request => {
            calls.push(request);
            const ns = String(request.stepNamespace ?? '');
            const prompt = promptOf(request);
            if (ns.includes(':scene:')) {
                return {
                    text: [
                        '1 | notice | easy | low | time | progress | Inspect the brass seal tray beside the colonnade pillars',
                        `2 | persuade | standard | medium | relationship | ally | Step beside Ahmose beneath the shaded limestone arch | ${castId}`,
                        '3 | lore | standard | low | time | info | Compare the cartouches carved into the colonnade rail',
                    ].join('\n'),
                    model: 'mock',
                };
            }
            if (ns.includes(':talk:')) {
                talkCallIndex += 1;
                const beats = [...prompt.matchAll(/^- id="([^"]+)"/gm)].map(m => m[1]);
                if (prompt.includes('is the Game Master at the table')) {
                    return {
                        text: JSON.stringify([
                            { id: 'new', kind: 'ask', text: 'Ask Beau what palace rivalries hum beneath the colonnade right now', gist: 'Beau sketches the rivalries watching the colonnade.' },
                            { id: 'new', kind: 'banter', text: 'Tease Beau about keeping score from the marble rail', gist: 'Beau grins dryly and taps the table edge.' },
                            { id: 'new', kind: 'react', text: 'Check with Beau which threads in this chapter still wait', gist: 'Beau gestures subtly toward the gilded archive.' },
                            { id: 'new', kind: 'follow', text: 'Ask Beau how tense the court feels before nightfall', gist: 'Beau warns the evening banquet will test every alliance.' },
                        ]),
                        model: 'mock',
                    };
                }
                const beatLabels = [
                    `Sound Ahmose out about the altered palace accounts (${talkCallIndex})`,
                    `Question Ahmose about the missing courier reports (${talkCallIndex})`,
                    `Press Ahmose gently on what he is still holding back (${talkCallIndex})`,
                    `Ask Ahmose which name was scratched from the archive roll (${talkCallIndex})`,
                ];
                const items = beats.map((id, idx) => ({
                    id,
                    kind: 'ask',
                    text: beatLabels[idx] ?? `Ask Ahmose freshly about thread ${idx + 1} (${talkCallIndex})`,
                    gist: '',
                }));
                const extras = [
                    { id: 'new', kind: 'banter', text: `Offer Ahmose a quiet smile over the ink stains on his fingers (${talkCallIndex})`, gist: 'Ahmose glances down at his ink-smudged thumb and lets out a soft breath.' },
                    { id: 'new', kind: 'follow', text: `Follow up on the bronze key he just mentioned (${talkCallIndex})`, gist: 'Ahmose lowers his voice and admits the key opens the cedar vault.' },
                    { id: 'new', kind: 'react', text: `Wait in companionable silence while he gathers his nerve (${talkCallIndex})`, gist: 'Ahmose steadies his breathing and meets your eyes.' },
                    { id: 'new', kind: 'ask', text: `Ask whether anyone followed him through the south gate (${talkCallIndex})`, gist: 'Ahmose shakes his head, though his shoulders stay taut.' },
                ];
                let extraIdx = 0;
                while (items.length < 4) items.push(extras[extraIdx++ % extras.length]);
                return { text: JSON.stringify(items), model: 'mock' };
            }
            if (ns.includes('bk-talk-typed')) return { text: JSON.stringify({ topic: 'none' }), model: 'mock' };
            if (ns.includes('bk-talk:')) {
                const replyNum = calls.filter(c => String(c.stepNamespace ?? '').includes('bk-talk:')).length;
                if (replyNum === 1) {
                    return { text: 'Ahmose sets the reed pen down softly. "Someone swapped the bronze key before the morning bell, Nadia."', model: 'mock' };
                }
                return { text: 'Ahmose folds the parchment tightly. "The cedar vault register was moved beneath the lotus mosaic at dusk."', model: 'mock' };
            }
            return { text: 'The colonnade air cools as the evening breeze arrives.', model: 'mock' };
        },
    });

    const openView = await getCampaign(accountRoot, talkId);
    assert.equal(openView.state.choices.offered.length, 3, 'built Kamige scene upgrades to 3 live actions');

    // 1. Enter Talk with Ahmose -> reworded beats + fresh banter, NO repeated verbatim authored/stock lines!
    const ahmoseChip = openView.state.choices.talks.find(t => t.npc === castId);
    assert.ok(ahmoseChip, 'Talk to Ahmose chip is offered');
    const entered = await choose(accountRoot, talkId, { seq: openView.state.seq, choiceId: ahmoseChip.id });
    assert.equal(entered.status, 202);
    const talkCards = entered.body.state.choices.offered;
    const talkLabels = talkCards.map(c => c.text);
    assert.ok(!talkLabels.some(l => /embalming registers|border dispatches|what is going on here/i.test(l)), 'no verbatim authored or stock Talk lines');
    assert.ok(talkLabels.some(l => /altered palace accounts/i.test(l)), 'reworded authored beat 1 is shown');
    assert.ok(talkCards.some(c => c.kind === 'banter'), 'fresh banter option is preserved with banter kind');

    // 2. Click the reworded authored beat -> applies its exact authored effect!
    const registerCard = talkCards.find(c => /altered palace accounts/i.test(c.text));
    assert.ok(registerCard, 'found reworded register beat card');
    const asked = await choose(accountRoot, talkId, { seq: entered.body.state.seq, choiceId: registerCard.id });
    assert.equal(asked.status, 202);
    await testing.idle();
    const afterBeat = await getCampaign(accountRoot, talkId);
    const rawAfterBeat = loadCampaign(path.join(accountRoot, FEATURE_FOLDER), talkId);
    assert.equal(rawAfterBeat.state.flags?.registers_noted, true, 'authored beat effect still fired cleanly');
    assert.match(afterBeat.state.adventure.talk.reply.text, /bronze key/, 'NPC written reply landed');

    // 3. Type a custom line in Talk -> follow-up Talk choices react to BOTH typed speech and NPC reply!
    const beforeTypedCalls = calls.length;
    const typed = await choose(accountRoot, talkId, {
        seq: afterBeat.state.seq,
        freeAction: 'Did you hide the cedar vault register behind the lotus pillar?',
    });
    assert.equal(typed.status, 202);
    await testing.idle();
    const afterTyped = await getCampaign(accountRoot, talkId);
    const postTypedTalkCalls = calls.slice(beforeTypedCalls).filter(c => String(c.stepNamespace ?? '').includes(':talk:'));
    assert.equal(postTypedTalkCalls.length, 1, 'exactly one follow-up talk-choices call after written reply lands');
    const followPrompt = promptOf(postTypedTalkCalls[0]);
    const convoSection = followPrompt.split('Conversation so far')[1]?.split('Required story topics')[0] ?? '';
    assert.match(convoSection, /altered palace accounts/i, 'clicked beat label appears inside Conversation so far');
    assert.match(convoSection, /bronze key/i, 'first distinct written NPC reply appears inside Conversation so far');
    assert.match(convoSection, /<data kind="player_speech">[^<]*cedar vault register[^<]*<\/data>/i, 'raw typed dialogue is framed inside <data kind="player_speech"> inside Conversation so far');
    assert.match(convoSection, /lotus mosaic at dusk/i, 'latest distinct written NPC reply appears inside Conversation so far');
    assert.match(followPrompt, /preserving its precise subject, intent and stakes/i, 'required Talk beats preserve exact subject, intent and stakes');
    assert.ok(afterTyped.state.choices.offered.some(c => /bronze key/i.test(c.text)), 'fresh follow-up choice is actually shown');

    // 4. Leave Ahmose (resolves the conversation turn and refreshes scene choices), then Talk to GM (gm-table)!
    const leaveAhmose = afterTyped.state.choices.offered.find(c => c.kind === 'leave');
    const left = await choose(accountRoot, talkId, { seq: afterTyped.state.seq, choiceId: leaveAhmose.id });
    assert.equal(left.status, 202);
    await testing.idle();
    const afterLeft = await getCampaign(accountRoot, talkId);
    assert.equal(afterLeft.state.phase, 'awaiting-choice');
    assert.equal(afterLeft.state.choices.live?.source, 'model', 'scene choices after leaving Talk are live');
    const gmChip = afterLeft.state.choices.talks.find(t => t.npc === GM_TABLE_ID);
    assert.ok(gmChip, 'Talk to GM chip is offered');
    const gmTalk = await choose(accountRoot, talkId, { seq: afterLeft.state.seq, choiceId: gmChip.id });
    assert.equal(gmTalk.status, 202);
    const gmCalls = calls.filter(c => String(c.stepNamespace ?? '').includes(':talk:'));
    const lastGmPrompt = promptOf(gmCalls.at(-1));
    assert.match(lastGmPrompt, /is the Game Master at the table/i, 'GM role passed to Talk prompt');
    assert.match(lastGmPrompt, /Never write romantic.*Game Master/i, 'GM romance boundary enforced');
    assert.ok(gmTalk.body.state.choices.offered.some(c => /palace rivalries/i.test(c.text)), 'GM live Talk options shown');
});

test('replays, restarts and existing saves missing live choices generate fresh unshared live choices online', async t => {
    const accountRoot = tempAccount(t);
    const { world } = builtRomanceKamigeWorld();
    let runCounter = 0;
    const seenRunTags = [];

    // First create a built Kamige save while offline so the saved state has NO live choices!
    await setNarratorMode(accountRoot, { kind: 'none' });
    const { id: saveSrcId } = seedBuiltKamige(accountRoot, world);
    const offlineView = await getCampaign(accountRoot, saveSrcId);
    assert.equal(offlineView.state.choices.live, undefined, 'offline run has no live stamp');
    await saveCampaignOnce(accountRoot, saveSrcId, { confirm: true, slot: '1', label: 'Before live patch' });

    // Now switch online!
    await setNarratorMode(accountRoot, { kind: 'profile', profileId: 'mock' });
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'live-replay' },
        orchestration: 'swift',
        generate: async request => {
            const ns = String(request.stepNamespace ?? '');
            const prompt = promptOf(request);
            const tagMatch = prompt.match(/Playthrough freshness tag:\s*([^\n.]+)/);
            if (tagMatch) seenRunTags.push(tagMatch[1].trim());
            if (ns.includes(':scene:')) {
                runCounter += 1;
                return {
                    text: [
                        `1 | notice | easy | low | time | progress | Run ${runCounter}: inspect the gilt lotus seal near the colonnade arch`,
                        `2 | stealth | standard | medium | exposure | progress | Run ${runCounter}: slip past the marble bench to watch the courtyard gate`,
                        `3 | lore | standard | low | time | info | Run ${runCounter}: trace the stamped royal crest on Ahmose\x27s scroll case`,
                    ].join('\n'),
                    model: 'mock',
                };
            }
            return { text: 'Warm light settles across the colonnade.', model: 'mock' };
        },
    });

    // 1. Loading the existing save missing live choices upgrades it live!
    const loadedSave = await loadCampaignFromSave(accountRoot, saveSrcId, { confirm: true, slot: '1' });
    const loadedView = await getCampaign(accountRoot, loadedSave.body.campaignId ?? saveSrcId);
    assert.equal(loadedView.state.choices.live?.source, 'model', 'loaded save upgraded to live choices');
    assert.ok(loadedView.state.choices.offered.some(c => /^Run 1:/i.test(c.text)), 'loaded save shows live choices');

    // 2. Starting a second playthrough of the same built Kamige generates fresh unshared choices!
    const { id: replayId } = seedBuiltKamige(accountRoot, world);
    const replayView = await getCampaign(accountRoot, replayId);
    assert.ok(replayView.state.choices.offered.some(c => /^Run 2:/i.test(c.text)), 'second playthrough gets its own fresh live choices');
    assert.notDeepEqual(
        loadedView.state.choices.offered.map(c => c.text),
        replayView.state.choices.offered.map(c => c.text),
        'playthroughs do not share choices',
    );
    assert.equal(new Set(seenRunTags).size, 2, 'each playthrough receives a distinct freshness tag');

    // 3. Archiving and restarting a built Kamige also generates fresh live choices!
    await forfeit(accountRoot, replayId, { seq: replayView.state.seq, confirm: 'forfeit' });
    await testing.idle();
    const restarted = await restartArchivedCampaign(accountRoot, replayId, { from: 'beginning', confirm: true, requestId: 'restart-live-1' });
    await testing.idle();
    const restartedView = await getCampaign(accountRoot, restarted.body.campaignId);
    assert.ok(restartedView.state.choices.offered.some(c => /^Run 3:/i.test(c.text)), 'restarted built Kamige gets fresh live choices');
});

test('B&K opening, online failure recovery via retryChoices, explicit offline mode, and explicit written-ahead Kamige', async t => {
    const accountRoot = tempAccount(t);
    let failChoices = true;
    const calls = [];

    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'bk-live' },
        orchestration: 'swift',
        generate: async request => {
            calls.push(request);
            const ns = String(request.stepNamespace ?? '');
            if (ns.includes(':opening')) {
                return { text: 'Harbour mist drifts over Saltmere Quay as the tide bell tolls once.', model: 'mock' };
            }
            if (ns.includes(':offer:') || ns.endsWith(':choices') || ns.endsWith(':choices:repair')) {
                if (failChoices) return { text: 'not valid choice lines at all', model: 'mock' };
                return {
                    text: [
                        '1 | stealth | difficult | high | harm, exposure | progress | Duck behind the salted timber crates along the pier',
                        '2 | notice | easy | low | time | info | Trace the wet rope marks leading toward the harbour office',
                        '3 | lore | standard | medium | exposure | info | Match the painted hull emblems against the guild chart',
                        '4 | tinker | standard | low | time | loot | Ease open the weathered brass lantern box by the mooring post',
                    ].join('\n'),
                    model: 'mock',
                };
            }
            return { text: 'Lantern light flickers over the wet harbour stones.', model: 'mock' };
        },
    });

    // 1. Online failure during B&K opening keeps narrated opening, hides stock cards, and offers retry!
    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-ninth-bell',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    const bkId = begun.body.campaignId;
    await testing.idle();
    const failedView = await getCampaign(accountRoot, bkId);
    assert.equal(failedView.state.opening.source, 'model', 'narrated opening is preserved');
    assert.equal(failedView.storyteller?.notice?.step, 'choices', 'choices failure is reported honestly');
    assert.equal(failedView.storyteller?.notice?.retry, true, 'failure is recoverable via Retry');
    assert.equal(failedView.state.choices.offered.length, 0, 'un-upgraded stock choices are NOT silently substituted');

    // 2. Recover cleanly with retryChoices() once the model responds!
    failChoices = false;
    const retried = await retryChoices(accountRoot, bkId);
    assert.equal(retried.status, 200);
    assert.equal(retried.body.state.choices.live?.source, 'model');
    assert.equal(retried.body.state.choices.offered.length, 4);
    assert.ok(retried.body.state.choices.offered.some(c => /salted timber crates/i.test(c.text)), 'recovered live choices are shown');
    assert.equal(retried.body.storyteller?.notice, null, 'error notice clears after recovery');

    // 3. Explicit written-ahead Kamige (bundled kneading-you, script:'ahead') stays zero-LLM!
    const beforeAhead = calls.length;
    const aheadRun = await beginCampaign(accountRoot, {
        scenarioId: 'kneading-you',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Nadia', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const aheadView = await getCampaign(accountRoot, aheadRun.body.campaignId);
    assert.equal(calls.length, beforeAhead, 'explicit written-ahead Kamige makes zero LLM calls');
    assert.equal(aheadView.state.kamige?.script, 'ahead');

    // 4. Explicit Offline mode makes ZERO LLM calls and keeps deterministic stock choices!
    const beforeOffline = calls.length;
    await setNarratorMode(accountRoot, { kind: 'none' });
    testing.setNarrator(null);
    const offlineRun = await beginCampaign(accountRoot, {
        scenarioId: 'the-ninth-bell',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const offlineView = await getCampaign(accountRoot, offlineRun.body.campaignId);
    assert.equal(calls.length, beforeOffline, 'offline mode makes zero LLM calls');
    assert.equal(offlineView.state.choices.offered.length, 4, 'offline mode keeps deterministic stock choices');
    assert.equal(offlineView.state.choices.source, 'template');
});

test('authored Kamige decisions are reworded live without publicDecisionWords overwriting them and hidden secrets are blocked', async t => {
    const accountRoot = tempAccount(t);
    const { world } = builtRomanceKamigeWorld({ withDecisions: true });
    const { id: decId, offerEvt } = seedBuiltKamige(accountRoot, world);
    assert.ok(offerEvt.data.choices.some(c => c.kind === 'decision'), 'seeded scene has authored decision cards');

    let attempts = 0;
    let rewordPromptSeen = '';
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'live-dec' },
        orchestration: 'swift',
        generate: async request => {
            const ns = String(request.stepNamespace ?? '');
            if (ns.includes('bk-reword:')) {
                rewordPromptSeen = promptOf(request);
                attempts += 1;
                if (attempts === 1) {
                    // First attempt leaks the hidden secret -> must be rejected and repaired!
                    return {
                        text: [
                            '1 | Show Ahmose the Viper venom hidden in the gold seal right now',
                            '2 | Hold back beside the marble rail and weigh his answer',
                        ].join('\n'),
                        model: 'mock',
                    };
                }
                return {
                    text: [
                        '1 | Press the warm cipher ring into Ahmose\x27s palm beside the colonnade rail',
                        '2 | Keep the cipher tucked in your sleeve and watch Ahmose\x27s reaction first',
                    ].join('\n'),
                    model: 'mock',
                };
            }
            if (ns.includes(':scene:')) {
                return {
                    text: [
                        '1 | notice | easy | low | time | progress | Inspect the freshly unsealed scroll beside the marble rail',
                        '2 | stealth | standard | medium | exposure | progress | Slip toward the colonnade arch to see who lingers outside',
                        '3 | lore | standard | low | time | info | Compare the gold cipher engraving against the pillar relief',
                    ].join('\n'),
                    model: 'mock',
                };
            }
            return { text: 'Warm dusk settles across the limestone colonnade as Ahmose studies your answer in silence and waits to see what you will do next.', model: 'mock' };
        },
    });

    const view = await getCampaign(accountRoot, decId);
    assert.equal(attempts, 2, 'secret leak was rejected and repaired automatically');
    assert.doesNotMatch(rewordPromptSeen, /include one specific emotional or romantic move/i, 'reword prompt preserves intent without injecting romance instruction');
    assert.equal(view.state.choices.live?.source, 'model');
    const labels = view.state.choices.offered.map(c => c.text);
    assert.deepEqual(labels, [
        'Press the warm cipher ring into Ahmose\'s palm beside the colonnade rail',
        'Keep the cipher tucked in your sleeve and watch Ahmose\'s reaction first',
    ], 'live reworded decision options are shown without publicDecisionWords overwriting them');
    assert.ok(view.state.choices.offered.every(c => c.kind === 'decision'), 'decision mechanics preserved without unrelated checks');
    assert.match(view.state.kamige?.decision?.prompt ?? '', /answer Ahmose/i, 'publicDecisionWords prompt/context is preserved alongside live-reworded labels');

    // Verify picking the reworded decision resolves its exact authored effect!
    const pick = view.state.choices.offered[0];
    const resolved = await choose(accountRoot, decId, { seq: view.state.seq, choiceId: pick.id });
    assert.equal(resolved.status, 202);
    await testing.idle();
    const after = await getCampaign(accountRoot, decId);
    const rawAfter = loadCampaign(path.join(accountRoot, FEATURE_FOLDER), decId);
    assert.equal(after.state.turn, 2, 'decision turn resolved cleanly');
    assert.equal(rawAfter.state.flags?.shared_cipher, true, 'authored decision effect fired intact');
});

test('Unicode normKey, natural romance prose without false MECHANICS rejects, concrete stat leak rejection, and non-conflicting compiled prompts', async () => {
    const { normKey, rewordChoicesModule, sceneChoicesModule, talkChoicesModule } = await import('../src/boxes-and-kitties/modules/live-choices.js');
    const { menukey, isRomanceActive } = await import('../src/boxes-and-kitties/live-offer.js');
    const { choiceCtx } = await import('../src/boxes-and-kitties/rules/turn-machine.js');

    // 1. Unicode normKey keeps Japanese and other non-Latin labels distinct!
    const jpA = normKey('アハモスの瞳を見つめて真意を尋ねる');
    const jpB = normKey('別の通路へ静かに足を向ける');
    assert.ok(jpA.length > 0 && jpB.length > 0, 'non-Latin text is preserved');
    assert.notEqual(jpA, jpB, 'distinct Japanese choices produce distinct normKeys');

    // 2. menukey stays identical when ordinary source flips from template to model!
    const dummyState = { turn: 2, choices: { set: 0, source: 'template' } };
    assert.equal(
        menukey(dummyState, { set: 0, source: 'template' }),
        menukey(dummyState, { set: 0, source: 'model' }),
        'ordinary template -> model transition preserves menukey',
    );

    // 3. Explicit non-romance & plain non-romantic bonds do NOT infer romance!
    const { world } = builtRomanceKamigeWorld();
    const noRomWorld = structuredClone(world);
    noRomWorld.sealed.kamige.focus = 'mystery';
    noRomWorld.sealed.kamige.brief = { romance: 'none', genre: 'mystery' };
    noRomWorld.sealed.kamige.meters = [{ id: 'trust', label: 'Trust', role: 'bond' }];
    noRomWorld.sealed.kamige.cast = [{ id: 'ada', name: 'Ahmose', role: 'Archivist' }];
    noRomWorld.sealed.genre = 'mystery';
    const baseState = createInitialState({ world: noRomWorld, sheet: buildCharacter({ name: 'Nadia', archetype: 'scout' }, 'alley-cat'), tierId: 'alley-cat', lengthId: 'short' });
    baseState.scene.npcsPresent = ['ada'];
    assert.equal(isRomanceActive(baseState, noRomWorld, {}), false, 'explicit non-romance and plain bond never infer romance');
    assert.equal(
        isRomanceActive(baseState, world, { boundaries: 'No romance, platonic only' }),
        false,
        'explicit story non-romance boundary overrides world romance',
    );

    // 4. Natural romance/story words (heart, trust, chance, resolve) pass while concrete stat/dice leaks fail!
    const seal = choiceCtx(baseState, { world: noRomWorld, lengthId: 'short', tierId: 'alley-cat', seed: '0123456789abcdef0123456789abcdef' }, 0);
    const naturalScene = sceneChoicesModule.parse([
        '1 | persuade | standard | medium | relationship | ally | Trust your heart and take a chance to share your resolve with Ahmose | ada',
        '2 | notice | easy | low | time | info | Study the candle wax along the marble rail for a fresh mark',
        '3 | stealth | hard | high | exposure | progress | Slip past the colonnade pillars to reach the locked archive wing',
    ].join('\n'));
    const naturalVerdict = sceneChoicesModule.validate(naturalScene, {
        offer: { state: baseState, world: noRomWorld, seal, key: 'k1', targetCount: 3, keptLabels: [], secrets: [] },
    });
    assert.equal(naturalVerdict.ok, true, 'ordinary English words heart, trust, chance, resolve are accepted');

    const leakyScene = sceneChoicesModule.parse([
        '1 | persuade | standard | medium | relationship | ally | Pass a DC 15 skill check for +2 Heart meter with 65% chance | ada',
        '2 | notice | easy | low | time | info | Roll d100 to keep your HP and Resolve above 50%',
        '3 | stealth | hard | high | exposure | progress | Slip past the colonnade pillars to reach the locked archive wing',
    ].join('\n'));
    const leakyVerdict = sceneChoicesModule.validate(leakyScene, {
        offer: { state: baseState, world: noRomWorld, seal, key: 'k1', targetCount: 3, keptLabels: [], secrets: [] },
    });
    assert.equal(leakyVerdict.ok, false, 'concrete stat/dice/DC/meter leaks are rejected');
    assert.ok(leakyVerdict.errors.includes('mechanics'), 'mechanics error tag emitted for concrete leaks');

    // 5. Japanese Talk labels + natural romance wording pass talkChoicesModule and rewordChoicesModule!
    const jpTalkParsed = talkChoicesModule.parse(JSON.stringify([
        { id: 'b1', kind: 'ask', text: 'アハモスの瞳を見つめ、胸の内にある信頼と覚悟を静かに伝える', gist: '' },
        { id: 'new', kind: 'banter', text: '柱廊の冷たい風について冗談めかして微笑む', gist: 'アハモスはわずかに肩の力を抜いて微笑み返す。' },
        { id: 'new', kind: 'react', text: '言葉を急がず、彼の心が落ち着くまで隣で待つ', gist: 'アハモスは静かに息を整えて視線を合わせる。' },
        { id: 'new', kind: 'follow', text: '今夜の晩餐会に誰が招かれているのか確かめる', gist: 'アハモスは声を潜めて主賓の名を挙げる。' },
    ]));
    const jpTalkVerdict = talkChoicesModule.validate(jpTalkParsed, {
        offer: { state: baseState, beats: [{ id: 'b1', kind: 'ask', label: '帳簿について尋ねる' }], avoidLabels: [], secrets: [], targetCount: 4 },
    });
    assert.equal(jpTalkVerdict.ok, true, 'Japanese Talk choices validate cleanly');

    // 6. Compiled prompts use RULES_RECAP_CHOICES (no conflicting "Narrate exactly that outcome")!
    const { baseContext } = await import('../src/boxes-and-kitties/prompts/context.js');
    const fullCtx = {
        ...baseContext({ campaign: { id: 'c1', frozen: { storyLanguage: 'ja' } }, world, state: baseState }),
        storyLanguage: { mode: 'custom', custom: 'Japanese' },
        offer: { state: baseState, world, seal, key: 'k1', scene: 'Royal Archive Colonnade', summary: 'Dusk falls.', people: [], keptLabels: [], secrets: [], targetCount: 3, romanceActive: true, gmName: 'Beau', gmBonded: false },
    };
    const scenePrompt = sceneChoicesModule.buildMessages(fullCtx).messages.map(m => m.content).join('\n');
    const talkPrompt = talkChoicesModule.buildMessages({
        ...fullCtx,
        offer: { ...fullCtx.offer, speaker: { id: 'ada', name: 'Ahmose', role: 'Royal Archivist', isGm: false, bond: 'Stranger' }, exchange: [], beats: [], avoidLabels: [], targetCount: 4 },
    }).messages.map(m => m.content).join('\n');
    const rewordPrompt = rewordChoicesModule.buildMessages({
        ...fullCtx,
        offer: { ...fullCtx.offer, cards: [{ id: 'c1', kind: 'decision', label: 'Offer your ring' }] },
    }).messages.map(m => m.content).join('\n');
    for (const [label, rendered] of [['scene', scenePrompt], ['talk', talkPrompt], ['reword', rewordPrompt]]) {
        assert.match(rendered, /Japanese/i, `${label} prompt carries storyLanguage`);
        assert.match(rendered, /# World/, `${label} prompt carries compiled World context`);
        assert.ok(!/Narrate exactly that outcome/i.test(rendered), `${label} prompt has no conflicting narration recap`);
    }
});

test('all-required Talk beats still add a genuinely new intent; forced Move-on injects zero synthetic checks; built Kamige recovers via retryChoices', async t => {
    const accountRoot = tempAccount(t);
    const { world, castId } = builtRomanceKamigeWorld();

    // Give Ahmose 4 required mechanical beats (filling TOPICS_OFFERED_MAX) to verify +1 new intent!
    const scene0 = world.sealed.kamige.chart.scenes[0];
    scene0.required = ['line-1', 'line-2', 'line-3', 'line-4'];
    world.sealed.kamige.talks[scene0.id] = [
        { id: 'line-1', npc: castId, kind: 'ask', label: 'Ask about the embalming registers', gist: 'Ahmose answers about registers.', effects: [{ type: 'flag.set', id: 'f1' }] },
        { id: 'line-2', npc: castId, kind: 'ask', label: 'Ask about the border dispatches', gist: 'Ahmose answers about dispatches.', effects: [{ type: 'flag.set', id: 'f2' }] },
        { id: 'line-3', npc: castId, kind: 'ask', label: 'Ask about the missing seal wax', gist: 'Ahmose answers about wax.', effects: [{ type: 'flag.set', id: 'f3' }] },
        { id: 'line-4', npc: castId, kind: 'ask', label: 'Ask about the midnight barge', gist: 'Ahmose answers about the barge.', effects: [{ type: 'flag.set', id: 'f4' }] },
    ];
    const { id } = seedBuiltKamige(accountRoot, world);

    // 1. Built Kamige (opening.source === 'build') fails live choices on first open, hides stock cards, then recovers via retryChoices!
    let failNow = true;
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'live-retry-built' },
        orchestration: 'swift',
        generate: async request => {
            const ns = String(request.stepNamespace ?? '');
            const prompt = promptOf(request);
            if (failNow) return { text: 'unparseable junk', model: 'mock' };
            if (ns.includes(':scene:')) {
                return {
                    text: [
                        '1 | notice | easy | low | time | info | Study the candle smoke drifting past the colonnade pillars',
                        '2 | persuade | standard | medium | relationship | ally | Trust your heart and lean closer to catch Ahmose\x27s quiet sigh | ada',
                        '3 | stealth | hard | high | exposure | progress | Slip behind the limestone column to inspect the courier satchel',
                    ].join('\n'),
                    model: 'mock',
                };
            }
            if (ns.includes(':talk:')) {
                const beats = [...prompt.matchAll(/^- id="([^"]+)"/gm)].map(m => m[1]);
                const items = beats.map((bid, i) => ({
                    id: bid,
                    kind: 'ask',
                    text: `Probe Ahmose freshly on palace thread ${i + 1} with quiet patience`,
                    gist: '',
                }));
                items.push({
                    id: 'new',
                    kind: 'banter',
                    text: 'Share a quiet, teasing remark about the ink smudged along Ahmose\x27s wrist',
                    gist: 'Ahmose glances down and lets a rare, guarded smile touch his mouth.',
                });
                return { text: JSON.stringify(items), model: 'mock' };
            }
            return { text: 'The limestone colonnade grows still in the dusk.', model: 'mock' };
        },
    });

    const failed = await getCampaign(accountRoot, id);
    assert.equal(failed.state.opening.source, 'build', 'built opening stays intact');
    assert.equal(failed.storyteller?.notice?.step, 'choices');
    assert.equal(failed.storyteller?.notice?.retry, true);
    assert.equal(failed.state.choices.offered.length, 0, 'stock cards hidden when online choices fail on built Kamige');

    failNow = false;
    const retried = await retryChoices(accountRoot, id);
    assert.equal(retried.status, 200);
    assert.equal(retried.body.state.choices.offered.length, 3, 'retryChoices recovers live scene choices on built Kamige');

    // 2. Enter Talk when all 4 slots are required beats -> all 4 required beats + 1 genuinely new intent!
    const talkChip = retried.body.state.choices.talks.find(c => c.npc === castId);
    const entered = await choose(accountRoot, id, { seq: retried.body.state.seq, choiceId: talkChip.id });
    assert.equal(entered.status, 202);
    const offeredTalk = entered.body.state.choices.offered.filter(c => c.kind !== 'leave');
    assert.equal(offeredTalk.length, 5, 'all 4 required beats preserved plus 1 genuinely new contextual intent');
    assert.ok(offeredTalk.some(c => c.kind === 'banter' && /ink smudged/i.test(c.text)), 'new banter intent appears alongside all required beats');

    // 3. Forced Move-on (scene-on) scene: rewords Move-on cleanly and injects ZERO synthetic skill checks!
    const moveWorld = structuredClone(world);
    moveWorld.sealed.kamige.chart.scenes[0].required = [];
    moveWorld.sealed.kamige.chart.scenes[0].checked = [];
    moveWorld.sealed.kamige.chart.scenes[0].decisions = [];
    moveWorld.sealed.kamige.talks[moveWorld.sealed.kamige.chart.scenes[0].id] = [];
    const { id: moveId, offerEvt: moveOffer } = seedBuiltKamige(accountRoot, moveWorld);
    assert.ok(moveOffer.data.choices.some(c => c.kind === 'scene-on'), 'seeded scene has forced scene-on Move on card');

    let moveSceneCalls = 0;
    let moveRewordCalls = 0;
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'live-move-on' },
        orchestration: 'swift',
        generate: async request => {
            const ns = String(request.stepNamespace ?? '');
            if (ns.startsWith('bk-live:') && ns.includes(':scene:')) moveSceneCalls += 1;
            if (ns.includes('bk-reword:')) {
                moveRewordCalls += 1;
                return { text: '1 | Step out from the colonnade arches and head toward the next gallery', model: 'mock' };
            }
            return { text: 'You move forward into the next chamber.', model: 'mock' };
        },
    });
    const moveView = await getCampaign(accountRoot, moveId);
    assert.equal(moveSceneCalls, 0, 'forced Move-on scene never injects synthetic skill-check actions');
    assert.equal(moveRewordCalls, 1, 'forced Move-on card is freshly reworded live');
    assert.equal(moveView.state.choices.offered.length, 1);
    assert.equal(moveView.state.choices.offered[0].kind, 'scene-on');
    assert.match(moveView.state.choices.offered[0].text, /next gallery/i);
});

test('J4 reduced choice set rejects sets missing a progress path and never silently injects stock cards', async () => {
    const { resealChoices } = await import('../src/boxes-and-kitties/modules/choices.js');
    const { choiceCtx } = await import('../src/boxes-and-kitties/rules/turn-machine.js');
    const { world } = builtRomanceKamigeWorld();
    const state = createInitialState({ world, sheet: buildCharacter({ name: 'Nadia', archetype: 'scout' }, 'alley-cat'), tierId: 'alley-cat', lengthId: 'short' });
    const seal = choiceCtx(state, { world, lengthId: 'short', tierId: 'alley-cat', seed: '0123456789abcdef0123456789abcdef' }, 0);

    // Dropping the only progress card leaves 2 info/loot cards -> must NOT pass allowFewer!
    const noProgress = resealChoices(
        {
            modelCount: 2,
            proposals: [
                { skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], source: 'model', text: 'Check the colonnade tiles for footprints', npc: null },
                { skill: 'lore', band: 'standard', risk: 'low', stakes: ['time'], reward: ['loot'], text: 'Pocket a dropped brass stylus from the register tray', npc: null },
            ],
        },
        { offer: { state, world, seal, fallback: [] }, allowFewer: true },
    );
    assert.notEqual(noProgress.source, 'model', 'reduced set without a progress path is rejected');

    // Keeping a progress card + safe card + 2 distinct skills/bands passes allowFewer with model cards only!
    const withProgress = resealChoices(
        {
            modelCount: 3,
            proposals: [
                { skill: 'stealth', band: 'hard', risk: 'high', stakes: ['exposure'], reward: ['progress'], source: 'model', text: 'Slip behind the limestone pillar toward the archive vault', npc: null },
                { skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], source: 'model', text: 'Check the colonnade tiles for fresh footprints', npc: null },
                { skill: 'lore', band: 'standard', risk: 'medium', stakes: ['time'], reward: ['loot'], source: 'model', text: 'Retrieve a sealed scroll from the side alcove', npc: null },
            ],
        },
        { offer: { state, world, seal, fallback: [] }, allowFewer: true },
    );
    assert.equal(withProgress.source, 'model');
    assert.equal(withProgress.choices.length, 3);
    assert.ok(withProgress.choices.every(c => c.source === 'model'));
});

test('long freeAction/spoken inputs preserve closing </data> in recent choices and ordinary B&K avoids duplicated scene/place', async t => {
    const accountRoot = tempAccount(t);
    const longFreeAction = 'Carefully trace every soot-stained bronze seal along the colonnade rail while listening closely for footsteps behind the limestone pillars and checking the wax crest twice';
    const longSpoken = 'Tell me plainly whether the courier ever reached the south terrace before dusk or if someone intercepted the royal packet beside the archive cistern';
    assert.ok(longFreeAction.length > 140 && longSpoken.length > 140);

    const { world } = builtRomanceKamigeWorld();
    const { id } = seedBuiltKamige(accountRoot, world);
    const prompts = [];
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'v4-reg' },
        orchestration: 'swift',
        generate: async request => {
            const ns = String(request.stepNamespace ?? '');
            const prompt = promptOf(request);
            if (ns.startsWith('bk-live:') && (ns.includes(':scene:') || ns.includes(':offer:'))) prompts.push({ ns, prompt });
            if (ns.includes(':opening')) return { text: 'Harbour mist drifts over Vessmoor as the ninth bell echoes.', model: 'mock' };
            if (ns.includes(':scene:')) {
                return {
                    text: [
                        '1 | notice | easy | low | time | info | Study the smeared wax seals beside Ahmose\x27s scroll stand',
                        '2 | persuade | standard | medium | relationship | ally | Step closer along the colonnade rail and catch Ahmose\x27s eye | ada',
                        '3 | stealth | difficult | high | exposure | progress | Slip behind the limestone pillar to inspect the courier satchel',
                        '4 | lore | standard | medium | time | progress | Compare the carved cartouches along the upper stone frieze',
                    ].join('\n'),
                    model: 'mock',
                };
            }
            if (ns.includes(':offer:') || ns.endsWith(':choices')) {
                return {
                    text: [
                        '1 | stealth | difficult | high | harm, exposure | progress | Duck behind the salted timber crates along the pier',
                        '2 | notice | easy | low | time | info | Trace the wet rope marks leading toward the watch house',
                        '3 | lore | standard | medium | exposure | info | Match the painted hull emblems against the guild chart',
                        '4 | tinker | standard | low | time | loot | Ease open the weathered brass lantern box by the mooring post',
                    ].join('\n'),
                    model: 'mock',
                };
            }
            if (ns.endsWith(':scene-plan')) return { text: '- You search the colonnade.\n- A fresh detail emerges.\n- The next move waits.', model: 'mock' };
            return { text: 'Dust drifts across the sunlit stone as your careful inspection reveals a fresh mark beside the rail.', model: 'mock' };
        },
    });

    // Turn 1: long freeAction (>140 chars) -> next scene prompt keeps full <data kind="player_free_action">...</data> frame with real text (never [object Object]).
    const openView = await getCampaign(accountRoot, id);
    const acted = await choose(accountRoot, id, { seq: openView.state.seq, freeAction: longFreeAction });
    assert.equal(acted.status, 202);
    await testing.idle();
    const afterAct = await getCampaign(accountRoot, id);
    const scenePrompt1 = prompts.filter(p => p.ns.includes(':scene:')).at(-1)?.prompt ?? '';
    const recent1 = scenePrompt1.split('Recently offered or chosen angles')[1]?.split('Romance is active')[0] ?? '';
    assert.match(recent1, /<data kind="player_free_action">\nCarefully trace every soot-stained[\s\S]+\n<\/data>/, 'long freeAction keeps bounded payload and matching </data> closing tag');
    assert.ok(!recent1.includes('[object Object]'), 'freeAction object is extracted cleanly');
    assert.ok(!recent1.includes('checking the wax crest twice'), 'freeAction payload stays bounded before wrapping');

    // Turn 2: long spokenDialogue (>140 chars) beside a chosen card -> next scene prompt keeps full <data kind="player_speech">...</data> frame.
    const nextCard = afterAct.state.choices.offered[0];
    const spoke = await choose(accountRoot, id, { seq: afterAct.state.seq, choiceId: nextCard.id, spokenDialogue: longSpoken, say: longSpoken });
    assert.equal(spoke.status, 202);
    await testing.idle();
    await getCampaign(accountRoot, id);
    const scenePrompt2 = prompts.filter(p => p.ns.includes(':scene:')).at(-1)?.prompt ?? '';
    const recent2 = scenePrompt2.split('Recently offered or chosen angles')[1]?.split('Romance is active')[0] ?? '';
    assert.match(recent2, /<data kind="player_speech">\nTell me plainly whether the courier[\s\S]+\n<\/data>/, 'long spokenDialogue keeps bounded payload and matching </data> closing tag');
    assert.ok(!recent2.includes('beside the archive cistern'), 'spoken payload stays bounded before wrapping');

    // Ordinary B&K opening prompt avoids redundant "The Plague Gate at The Plague Gate".
    await beginCampaign(accountRoot, {
        scenarioId: 'the-ninth-bell',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    await testing.idle();
    const bkOfferPrompt = prompts.find(p => p.ns.includes(':offer:'))?.prompt ?? '';
    assert.match(bkOfferPrompt, /Current scene: The Plague Gate./, 'ordinary B&K prints single scene name');
    assert.doesNotMatch(bkOfferPrompt, /The Plague Gate at The Plague Gate/, 'no redundant scene at place duplication');
});

test('switching to explicit Offline after an online choice failure restores offline choices, switching back online works cleanly, and campaign removal cleans up', async t => {
    const accountRoot = tempAccount(t);
    let shouldFail = true;
    let calls = 0;

    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'offline-switch' },
        orchestration: 'swift',
        generate: async request => {
            calls += 1;
            const ns = String(request.stepNamespace ?? '');
            if (ns.includes(':opening')) return { text: 'Harbour mist drifts over Vessmoor as the ninth bell echoes.', model: 'mock' };
            if (ns.includes(':offer:') || ns.endsWith(':choices') || ns.endsWith(':choices:repair')) {
                if (shouldFail) return { text: 'broken choices', model: 'mock' };
                return {
                    text: [
                        '1 | stealth | difficult | high | harm, exposure | progress | Duck behind the salted timber crates along the pier',
                        '2 | notice | easy | low | time | info | Trace the wet rope marks leading toward the watch house',
                        '3 | lore | standard | medium | exposure | info | Match the painted hull emblems against the guild chart',
                        '4 | tinker | standard | low | time | loot | Ease open the weathered brass lantern box by the mooring post',
                    ].join('\n'),
                    model: 'mock',
                };
            }
            return { text: 'Lantern light settles across the cobbles.', model: 'mock' };
        },
    });

    // 1. Online opening choice failure hides stock cards and marks choicesRetry.
    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-ninth-bell',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    const id = begun.body.campaignId;
    await testing.idle();
    const failed = await getCampaign(accountRoot, id);
    assert.equal(failed.storyteller?.notice?.step, 'choices');
    assert.equal(failed.storyteller?.choicesRetry, true);
    assert.equal(failed.state.choices.offered.length, 0, 'online failure hides un-upgraded stock cards');

    // 2. Switch to explicit Offline: restores deterministic offline choices immediately with zero LLM calls!
    const callsBeforeOffline = calls;
    testing.setNarrator(null);
    await setNarratorMode(accountRoot, { kind: 'none' });
    const offlineView = await getCampaign(accountRoot, id);
    assert.equal(calls, callsBeforeOffline, 'explicit Offline makes zero LLM calls');
    assert.equal(offlineView.storyteller?.choicesRetry, undefined, 'choicesRetry clears in Offline mode');
    assert.equal(offlineView.storyteller?.notice?.reason, 'offline_mode');
    assert.equal(offlineView.state.choices.offered.length, 4, 'offline choices are restored cleanly');

    // 3. Switch back online with a working model: stale failedLiveChoices does not block live upgrade!
    shouldFail = false;
    await setNarratorMode(accountRoot, { kind: 'active' });
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'offline-switch-2' },
        orchestration: 'swift',
        generate: async request => {
            calls += 1;
            const ns = String(request.stepNamespace ?? '');
            if (ns.includes(':offer:') || ns.endsWith(':choices')) {
                return {
                    text: [
                        '1 | stealth | difficult | high | harm, exposure | progress | Slip past the quarantine gate lantern into the alley',
                        '2 | notice | easy | low | time | info | Study the chalk quarantine marks along the shuttered door',
                        '3 | lore | standard | medium | exposure | info | Recall which bell tower rings last in Vessmoor',
                        '4 | tinker | standard | low | time | loot | Free the jammed brass shutter on the watch lantern',
                    ].join('\n'),
                    model: 'mock',
                };
            }
            return { text: 'Fog drifts across the gate.', model: 'mock' };
        },
    });
    const backOnline = await getCampaign(accountRoot, id);
    assert.equal(backOnline.state.choices.live?.source, 'model', 'switching back online upgrades choices cleanly');
    assert.equal(backOnline.storyteller?.choicesRetry, undefined);
    assert.ok(backOnline.state.choices.offered.some(c => /quarantine gate lantern/i.test(c.text)));

    // 4. Removing the campaign cleans up without error.
    const removed = await removeCampaign(accountRoot, id, { confirm: backOnline.title });
    assert.equal(removed.removed, true);
});
