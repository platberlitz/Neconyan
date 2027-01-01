// Saving and loading a kamige freely (milestone V7): twenty slots, automatic
// saves, 'Before your last load', and a server that stops between any two steps.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { choose, turnJob } from '../src/boxes-and-kitties/rules/turn-machine.js';
import { listLiveCampaignIds } from '../src/boxes-and-kitties/store/campaign-store.js';
import { armCrash, disarmCrashes } from '../src/boxes-and-kitties/store/crash-points.js';
import { archiveRoot, kamigeHeldDir, kamigeLoadDir, kamigeSlotsDir, readRecordPath } from '../src/boxes-and-kitties/store/paths.js';
import { publicCampaign, publicChoice } from '../src/boxes-and-kitties/store/public.js';
import { readReading } from '../src/boxes-and-kitties/store/reading.js';
import { recoverAccount } from '../src/boxes-and-kitties/store/recover.js';
import { readRegister } from '../src/boxes-and-kitties/store/register.js';
import { MANUAL_SLOTS, deleteSlot, keepAutomaticSave, loadFromSlot, publicSlots, saveToSlot, slotDirOf, slotsNotice, summarizeSlots } from '../src/boxes-and-kitties/store/save-slots.js';
import { sealCampaign } from '../src/boxes-and-kitties/store/seal.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { kamigeSkeleton } from '../src/boxes-and-kitties/worldgen/kamige.js';
import { kamigeWorld, playKamige, press } from './boxes-and-kitties-kamige-fixture.js';
import { player } from './boxes-and-kitties-kamige-reader.js';
import { beginStored, openRun } from './boxes-and-kitties-kamige-stored.js';
import { AT, makeAccount } from './boxes-and-kitties-store-fixture.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

const KEY = 'test-scenario';
const read = (run, { until, steps = 600 } = {}) => {
    let n = 0;
    return playKamige(run, player(run.world), { solve: true, tell: false, maxSteps: steps + 1, until: state => until?.(state) || n++ >= steps });
};
const kept = ({ sheet, meters, turn, scene, mode, talk, testimony }) => ({ sheet, meters, turn, scene, mode, talk, testimony });
/** What the player had: the place, the meters, the items and what was under way. */
const place = ({ state }) => structuredClone(kept({
    sheet: { ...state.sheet, portrait: null }, meters: state.kamige.meters, turn: state.turn, scene: state.kamige.scene,
    mode: state.mode, talk: state.adventure.talk ?? null, testimony: state.kamige.testimony ?? null,
}));
let asked = 0;
const load = (account, id, slot, options = {}) => loadFromSlot(account.root, { campaignId: id, slot, requestId: `load-${++asked}`, at: AT, shadowDir: account.shadowDir, ...options });
const save = (account, run, slot, options = {}) => saveToSlot(account.root, run, slot, { at: AT, ...options });
const folders = dir => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
const slotOf = (account, family, slot) => publicSlots(account.root, family).find(entry => entry.slot === slot).saved;

const indexOf = (account, family) => path.join(kamigeSlotsDir(account.root, family), 'index.json');
const dataOf = (account, family) => folders(path.join(kamigeSlotsDir(account.root, family), 'data')).sort();
const spoil = (account, family, change = text => text.slice(0, text.length / 2)) => {
    const file = indexOf(account, family);
    fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));
    return fs.readFileSync(file, 'utf8');
};

const lose = (account, family) => {
    fs.rmSync(indexOf(account, family));
    return null;
};
const listOf = (account, family) => (fs.existsSync(indexOf(account, family)) ? fs.readFileSync(indexOf(account, family), 'utf8') : null);

describe('A damaged save list', () => {
    it('is never taken for an empty one when it is gone and its folders are not', async t => {
        const account = makeAccount(t);
        const run = beginStored(account, 'kneading-you');
        await save(account, run, '1');
        await save(account, run, '2');
        const saves = dataOf(account, run.id);
        assert.equal(saves.length, 2);
        lose(account, run.id);
        assert.equal(keepAutomaticSave(account.root, run, { at: AT }), null);
        assert.match(slotsNotice(account.root, run.id), /cannot be read/);
        assert.equal(summarizeSlots(account.root, { familyId: run.id }, run.state).canLoad, true);
        await assert.rejects(async () => load(account, run.id, '1'), { status: 409, code: 'save_damaged' });
        await assert.rejects(async () => deleteSlot(account.root, run.id, '1'), { status: 409, code: 'save_damaged' });
        recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
        assert.deepEqual([dataOf(account, run.id), listOf(account, run.id)], [saves, null]);

        const stillThere = () => assert.deepEqual(saves.filter(name => !dataOf(account, run.id).includes(name)), []);
        for (const point of ['after-snapshot', 'after-aside']) {
            armCrash(`kamige-save:${point}`);
            await assert.rejects(async () => save(account, run, '5'));
            disarmCrashes();
            assert.equal(listOf(account, run.id), null, 'a stop in between starts no list');
            assert.match(slotsNotice(account.root, run.id), /cannot be read/);
            stillThere();
        }
        await save(account, run, '5');
        assert.equal(slotsNotice(account.root, run.id), null);
        assert.deepEqual(folders(kamigeSlotsDir(account.root, run.id)).filter(name => name.startsWith('index.damaged-')), [], 'there was no file to set aside');
        stillThere();
        keepAutomaticSave(account.root, run, { at: AT });
        await load(account, run.id, '5');
        stillThere();
    });

    for (const point of ['after-list', 'after-snapshot']) {
        it(`is not what a first save leaves when it stops at '${point}'`, async t => {
            const account = makeAccount(t);
            const run = beginStored(account, 'kneading-you');
            fs.rmSync(kamigeSlotsDir(account.root, run.id), { recursive: true, force: true });
            armCrash(`kamige-save:${point}`);
            await assert.rejects(async () => save(account, run, '1'));
            disarmCrashes();
            const strays = fs.existsSync(path.join(kamigeSlotsDir(account.root, run.id), 'data')) ? dataOf(account, run.id) : [];
            assert.equal(strays.length, point === 'after-snapshot' ? 1 : 0);
            for (const restart of [false, true]) {
                if (restart) recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
                assert.equal(slotsNotice(account.root, run.id), null);
                assert.equal(publicSlots(account.root, run.id).some(entry => entry.saved), false);
            }
            await save(account, run, '1');
            assert.deepEqual(dataOf(account, run.id), [JSON.parse(listOf(account, run.id)).slots['1'].dir], 'the half save is gone');
        });
    }

    for (const [what, change] of [
        ['cut short', undefined],
        ['empty', () => ''],
        ['without its slots', () => JSON.stringify({ schema: 'bk.slots/1' })],
        ['missing the name of a folder', text => text.replace('"dir"', '"dri"')],
        ['holding a slot nobody knows', text => text.replace('"1"', '"one"')],
    ]) {
        it(`is never taken for an empty one when it is ${what}`, async t => {
            const account = makeAccount(t);
            const run = beginStored(account, 'kneading-you');
            await save(account, run, '1');
            await save(account, run, '2');
            const saves = dataOf(account, run.id);
            const text = spoil(account, run.id, change);
            const untouched = () => {
                assert.deepEqual(dataOf(account, run.id), saves);
                assert.equal(fs.readFileSync(indexOf(account, run.id), 'utf8'), text);
            };

            assert.equal(keepAutomaticSave(account.root, run, { at: AT }), null, 'the turn goes on without its automatic save');
            assert.equal(publicSlots(account.root, run.id).some(entry => entry.saved), false);
            assert.equal(summarizeSlots(account.root, { familyId: run.id }, run.state).canLoad, true, 'the list can be opened to say so');
            await assert.rejects(async () => load(account, run.id, '1'), { status: 409, code: 'save_damaged' });
            await assert.rejects(async () => deleteSlot(account.root, run.id, '1'), { status: 409, code: 'save_damaged' });
            recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
            read(run, { steps: 3 });
            untouched();

            armCrash('kamige-save:after-aside');
            await assert.rejects(async () => save(account, run, '5'));
            disarmCrashes();
            assert.equal(fs.readFileSync(indexOf(account, run.id), 'utf8'), text, 'a stop in between leaves the damaged list in its place');

            await save(account, run, '5');
            assert.equal(slotOf(account, run.id, '5').turn, run.state.turn);
            const aside = folders(kamigeSlotsDir(account.root, run.id)).filter(name => name.startsWith('index.damaged-'));
            assert.ok(aside.length && aside.every(name => fs.readFileSync(path.join(kamigeSlotsDir(account.root, run.id), name), 'utf8') === text));
            const stillThere = () => assert.deepEqual(saves.filter(name => !dataOf(account, run.id).includes(name)), []);
            stillThere();
            await save(account, run, '6');
            await deleteSlot(account.root, run.id, '6');
            const { id } = await load(account, run.id, '5');
            recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
            assert.deepEqual(listLiveCampaignIds(account.root), [id]);
            stillThere();
        });
    }

    for (const [point, moved, spoilt] of [spoil, lose].flatMap(how => [['after-before', false, how], ['before-rename', false, how], ['after-rename', true, how], ['after-family', true, how]])) {
        it(`does not stop a restart from settling a load left at '${point}' (${spoilt === lose ? 'gone' : 'cut short'})`, async t => {
            const account = makeAccount(t);
            const run = beginStored(account, 'kneading-you');
            await save(account, run, '1');
            read(run, { steps: 4 });
            const here = place(run);
            armCrash(`kamige-load:${point}`);
            await assert.rejects(async () => load(account, run.id, '1'));
            disarmCrashes();
            const saves = dataOf(account, run.id);
            const text = spoilt(account, run.id);
            recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
            const [id, ...others] = listLiveCampaignIds(account.root);
            assert.deepEqual(others, []);
            assert.equal(id !== run.id, moved);
            if (!moved) assert.deepEqual(place(openRun(account, id)), here);
            assert.equal(fs.existsSync(kamigeLoadDir(account.root, run.id)), false);
            assert.deepEqual(dataOf(account, run.id), saves);
            assert.equal(listOf(account, run.id), text);
        });
    }
});

describe('Saving and loading a kamige', () => {
    it('keeps twenty saves, replaces one and removes one', async t => {
        const account = makeAccount(t);
        const run = beginStored(account, 'kneading-you');
        assert.equal(MANUAL_SLOTS.length, 20);
        for (const slot of MANUAL_SLOTS) await save(account, run, slot);
        const first = slotOf(account, run.id, '3');
        assert.equal(first.turn, run.state.turn);
        assert.ok(first.sceneTitle && first.place);
        read(run, { steps: 6 });
        await assert.rejects(save(account, run, '3'), { code: 'slot_taken' });
        await save(account, run, '3', { replace: true });
        assert.equal(slotOf(account, run.id, '3').turn, run.state.turn);
        assert.equal(folders(path.join(kamigeSlotsDir(account.root, run.id), 'data')).length, 20, 'a replaced save leaves nothing behind');
        await deleteSlot(account.root, run.id, '3');
        assert.equal(slotOf(account, run.id, '3'), null);
        assert.equal(folders(path.join(kamigeSlotsDir(account.root, run.id), 'data')).length, 19);
        await assert.rejects(async () => load(account, run.id, '3'), { code: 'slot_unknown' });
        await assert.rejects(async () => save(account, run, '21'), { code: 'slot_unknown' });
        await assert.rejects(async () => save(account, run, 'before'), { code: 'slot_unknown' });
    });

    it('is refused while a reply is being written, and changes nothing', async t => {
        const account = makeAccount(t);
        const run = beginStored(account, 'kneading-you');
        await save(account, run, '1');
        await assert.rejects(save(account, run, '2', { busy: true }), error => error.code === 'save_not_ready' && error.message === 'The next page is still being written. Wait for it, then save.');
        await assert.rejects(load(account, run.id, '1', { isJobActive: () => true }), { status: 409 });
        await assert.rejects(async () => deleteSlot(account.root, run.id, '1', { busy: true }), {
            status: 409, code: 'save_not_ready', message: 'The next page is still being written. Wait for it, then delete.',
        });
        assert.ok(slotOf(account, run.id, '1'));
        assert.equal(slotOf(account, run.id, '2'), null);
        assert.equal(slotOf(account, run.id, 'before'), null);
        assert.deepEqual(listLiveCampaignIds(account.root), [run.id]);
    });

    for (const [what, story, until] of [
        ['a conversation', 'kneading-you', state => Boolean(state.adventure.talk)],
        ['a testimony', 'twelve-for-supper', state => state.kamige.testimony && state.kamige.testimony.pressed?.length > 0],
    ]) {
        it(`comes back to the middle of ${what}`, async t => {
            const account = makeAccount(t);
            const run = read(beginStored(account, story), { until });
            assert.ok(until(run.state));
            const before = place(run);
            await save(account, run, '1');
            read(run, { steps: 3 });
            const { id } = await load(account, run.id, '1');
            const back = openRun(account, id);
            assert.deepEqual(place(back), before);
            read(back, { steps: 3 });
            assert.ok(back.state.seq > 1, 'the story goes on from there');
        });
    }

    it('holds one live run and one save of the last place after fifty loads', async t => {
        const account = makeAccount(t);
        const first = beginStored(account, 'kneading-you');
        read(first, { steps: 4 });
        await save(account, first, '1');
        let run = first;
        let left = null;
        for (let n = 0; n < 50; n++) {
            read(run, { steps: 1 + n % 4 });
            left = place(run);
            run = openRun(account, (await load(account, run.id, '1')).id);
        }
        assert.deepEqual(listLiveCampaignIds(account.root), [run.id]);
        assert.deepEqual(folders(archiveRoot(account.root)), []);
        assert.equal(publicSlots(account.root, first.id).filter(entry => entry.saved).length, 2);
        assert.equal(Object.values(readRegister(account.root).campaigns).filter(row => row.status !== 'removed').length, 1);
        assert.deepEqual(folders(kamigeHeldDir(account.root, first.id)), []);
        const returned = openRun(account, (await load(account, run.id, 'before')).id);
        assert.deepEqual(place(returned), left);
        const actions = recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
        assert.ok(actions, 'recovery finds nothing broken');
        assert.deepEqual(listLiveCampaignIds(account.root), [returned.id]);
    });

    it('swaps the two places when the last place itself is loaded', async t => {
        const account = makeAccount(t);
        const run = read(beginStored(account, 'kneading-you'), { steps: 3 });
        await save(account, run, '1');
        const saved = place(run);
        read(run, { steps: 5 });
        const later = place(run);
        const second = await load(account, run.id, '1');
        const third = await load(account, second.id, 'before');
        assert.deepEqual(place(openRun(account, third.id)), later);
        const fourth = await load(account, third.id, 'before');
        assert.deepEqual(place(openRun(account, fourth.id)), saved);
    });

    it('answers a repeated request with the same run', async t => {
        const account = makeAccount(t);
        const run = beginStored(account, 'kneading-you');
        await save(account, run, '1');
        const once = await load(account, run.id, '1', { requestId: 'same' });
        const again = await load(account, run.id, '1', { requestId: 'same' });
        assert.equal(again.id, once.id);
        assert.equal(again.idempotent, true);
        assert.deepEqual(listLiveCampaignIds(account.root), [once.id]);
    });

    async function playRepeatedChoices(t, script, picked) {
        const account = makeAccount(t);
        const world = kamigeWorld();
        world.checks = { ...world.checks, source: 'build' };
        const story = world.sealed.kamige;
        const { scenes } = story.chart;
        const path = ['c1s1', 'c1s2a', 'c1s3', 'c1s4'].map(id => scenes.find(scene => scene.id === id));
        const prompt = 'How do you respond?';
        const changedPrompt = script === 'ahead' ? 'What do you do now?' : prompt;
        const labels = ['Stay by the lantern', 'Tell the truth', 'Make a scene'];
        story.script = script;
        if (script === 'ahead') story.scripts = { scenes: {} };
        for (const [index, scene] of path.entries()) {
            scene.title = ['The torn letter', 'The empty desk', 'The locked window', 'The last lantern'][index];
            scene.place = path[0].place;
            scene.present = path[0].present;
            scene.required = [];
            scene.checked = [];
            story.talks[scene.id] = index === 1 ? [{
                id: 'lantern-talk', npc: scene.present[0], kind: 'ask', label: 'Ask about the lantern', gist: 'The lantern is warm.', effects: [],
            }] : [];
            const decision = scene.decisions[0] ?? structuredClone(path[0].decisions[0]);
            scene.decisions = [{ ...decision, id: `${scene.id}-ask`, prompt: index === 2 ? changedPrompt : prompt }];
            for (const [n, option] of decision.options.entries()) option.label = labels[n];
            if (script === 'ahead') {
                story.scripts.scenes[scene.id] = { lines: [{ tag: 'narrate', text: `The next page is '${scene.title}'.` }] };
            }
        }
        const visible = run => {
            const { kamige, choices } = publicCampaign(run.campaign, run.world, run.state).state;
            return { prompt: kamige.decision.prompt, cards: choices.offered };
        };
        let run = beginStored(account, 'test-live-story', { world });
        const made = {};
        const menus = [
            { prompt, labels },
            { prompt: script === 'live' ? `Last time you chose '${labels[0]}'. ${prompt}` : prompt, labels },
            script === 'live'
                ? { prompt: `You've chosen '${labels[0]}' more than once. ${prompt}`, labels }
                : { prompt: changedPrompt, labels },
        ];
        for (const [index, scene] of path.slice(0, 3).entries()) {
            if (index === 1) {
                const pending = visible(run);
                const talk = publicCampaign(run.campaign, run.world, run.state).state.choices.talks[0];
                press(run, talk);
                press(run, run.state.choices.offered.find(card => card.kind === 'leave'));
                const resumed = visible(run);
                assert.equal(resumed.prompt, pending.prompt);
                assert.deepEqual(resumed.cards.map(card => card.text), pending.cards.map(card => card.text));
                assert.equal(run.state.kamige.scene.id, scene.id);
                assert.deepEqual(run.state.kamige.chose, made);
            }
            const { state } = run;
            assert.equal(state.kamige.scene.id, scene.id);
            assert.deepEqual(state.choices.decision, { id: scene.decisions[0].id, prompt: scene.decisions[0].prompt });
            const cards = state.choices.offered;
            const offered = visible(run);
            assert.deepEqual(offered, {
                prompt: menus[index].prompt,
                cards: cards.map((card, n) => ({ ...publicChoice(card), text: menus[index].labels[n] })),
            });
            if (index === 1) {
                await save(account, run, '1');
                run = openRun(account, (await load(account, run.id, '1')).id);
                assert.deepEqual(run.state.choices, state.choices);
                assert.deepEqual(run.state.kamige.chose, made);
                assert.deepEqual(visible(run), offered);
            }
            const choice = offered.cards[picked[index]];
            const sealed = cards.find(card => card.id === choice.id);
            made[sealed.decision.decision] = sealed.decision.option;
            press(run, choice);
            assert.equal(run.state.turn, state.turn + 1);
            assert.deepEqual(run.state.kamige.chose, made);
            assert.equal(run.state.kamige.scene.id, path[index + 1].id);
            const turn = run.state.turns.at(-1);
            assert.equal(turn.chosen, choice.id);
            assert.deepEqual(turn.choiceSets.flatMap(set => set.choices.map(card => card.text)), labels);
            assert.equal(turn.roll, null);
            assert.deepEqual(turn.effects.filter(effect => effect.type === 'meter.add'), scene.decisions[0].options[picked[index]].effects);
            if (script === 'ahead') {
                assert.equal(turn.narrationSource, 'script');
                assert.ok(turn.narration.includes(`The next page is '${path[index + 1].title}'.`));
            } else {
                assert.ok(turn.narration.includes(sealed.text));
            }
        }
    }
    it('puts repeat selections in context in a live saved story', t => playRepeatedChoices(t, 'live', [0, 0, 1]));
    it('preserves deliberate repeats when alternating selections in a saved script', t => playRepeatedChoices(t, 'ahead', [0, 1, 0]));

    it('restores four copied Maker menus in an old save with just one invited person', async t => {
        const account = makeAccount(t);
        const world = structuredClone(kamigeWorld());
        world.checks = { ...world.checks, source: 'build' };
        const npc = world.sealed.cast.find(person => person.id === 'martin');
        npc.name = 'Makiri';
        const place = world.sealed.locations[0];
        place.name = 'The courtyard';
        const story = world.sealed.kamige;
        const stock = kamigeSkeleton({ lengthId: 'short', people: [npc], places: [place.id] });
        story.chart = stock.chart;
        story.talks = {};
        story.bonded = [npc.id];
        const scenes = stock.chart.scenes.slice(0, 4);
        const copied = ['Spend the hour with Makiri', 'Spend the hour alone'];
        for (const scene of scenes) {
            scene.decisions[0].prompt = 'How do you spend this hour?';
            for (const [index, option] of scene.decisions[0].options.entries()) option.label = copied[index];
        }
        const menus = [
            ['Whose side do you take?', 'Speak up for Makiri', 'Stay out of it'],
            ['Who would you like to spend this time with?', 'Ask Makiri to stay and talk', 'Take the time for yourself'],
            ['Who has your support?', 'Tell Makiri you are on their side', 'Tell them you are staying neutral'],
            ['How do you weigh in?', 'Make it clear you stand with Makiri', 'Decline to take sides'],
        ];
        const visible = run => publicCampaign(run.campaign, run.world, run.state).state;
        let run = beginStored(account, 'test-live-story', { world });
        for (const [index, scene] of scenes.entries()) {
            const decision = scene.decisions[0];
            const [ask, ...labels] = menus[index];
            assert.equal(run.state.kamige.scene.id, scene.id);
            assert.deepEqual(run.state.choices.offered.map(card => card.text), copied);
            const { choices, kamige } = visible(run);
            assert.equal(kamige.decision.prompt, `${place.name}. ${ask}`);
            assert.deepEqual(choices.offered, run.state.choices.offered.map((card, n) => ({ ...publicChoice(card), text: labels[n] })));
            if (index === 1) {
                await save(account, run, '1');
                run = openRun(account, (await load(account, run.id, '1')).id);
                assert.deepEqual(visible(run).choices.offered, choices.offered);
                assert.equal(visible(run).kamige.decision.prompt, kamige.decision.prompt);
            }
            run.state = run.step(run.state, choose(run.state, run.game, {
                seq: run.state.seq, choiceId: choices.offered[0].id,
            }).events);
            const { events } = turnJob(run.state, run.game);
            const prompts = [];
            await narrateJobEvents({
                loaded: run, events, game: run.game, at: AT, orchestration: 'swift',
                binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
                generate: async ({ stepNamespace, messages }) => {
                    const live = liveChoiceText({ stepNamespace, messages });
                    if (live !== null) return { text: live, model: 'mock' };
                    if (stepNamespace.endsWith(':narration')) {
                        prompts.push(messages.map(message => message.content).join('\n'));
                    }
                    return { text: '@narrate: Rain ticks against the stone as you weigh your words, then you speak. The gust that had been rattling the courtyard door drops and Makiri pauses to listen.', model: 'mock' };
                },
            });
            assert.deepEqual(prompts.map(prompt => prompt.match(/^# RULING\n([^\n]*)/m)?.[1]), [`The player chose: ${labels[0]}`]);
            run.state = run.step(run.state, events);
            assert.equal(run.state.kamige.chose[decision.id], npc.id);
            const turn = run.state.turns.at(-1);
            assert.equal(turn.chosen, choices.offered[0].id);
            assert.ok(turn.narration.includes(labels[0]));
            assert.deepEqual(turn.effects.filter(effect => effect.type === 'meter.add'), decision.options[0].effects);
        }
    });

    it('keeps an ending that was reached, and no last place', async t => {
        const account = makeAccount(t);
        const run = read(beginStored(account, 'kneading-you'), { steps: 3 });
        await save(account, run, '1');
        run.state = run.step(run.state, [{ type: 'ending.triggered', turn: run.state.turn, data: { class: 'triumph', id: 'both-names-on-the-door', title: 'Both Names on the Door', cause: 'Ended the story', turn: run.state.turn, at: AT } }]);
        await sealCampaign(account.root, run.id, { at: AT, shadowDir: account.shadowDir });
        const { id } = await load(account, run.id, '1');
        assert.equal(slotOf(account, run.id, 'before'), null);
        assert.deepEqual(folders(archiveRoot(account.root)), [run.id]);
        const row = readRegister(account.root).campaigns[run.id];
        assert.equal(row.ending.id, 'both-names-on-the-door');
        assert.notEqual(row.closure, 'continued-from-save');
        assert.deepEqual(listLiveCampaignIds(account.root), [id]);
    });

    it('saves by itself at a chapter, a route choice and the finale', async t => {
        const account = makeAccount(t);
        const run = beginStored(account, 'kneading-you');
        keepAutomaticSave(account.root, run, { at: AT });
        assert.equal(slotOf(account, run.id, 'chapter').turn, run.state.turn);
        for (const [slot, kind] of [['lock', 'route-lock'], ['finale', 'finale']]) {
            read(run, { until: state => state.kamige.scene.kind === kind });
            keepAutomaticSave(account.root, run, { at: AT });
            assert.equal(slotOf(account, run.id, slot).turn, run.state.turn, slot);
        }
        const at = slotOf(account, run.id, 'finale');
        press(run, run.state.choices.offered[0]);
        keepAutomaticSave(account.root, run, { at: AT });
        assert.deepEqual(slotOf(account, run.id, 'finale'), at, 'only just before it');
    });

    for (const [slot, there] of [
        ['chapter', state => state.act === 2],
        ['lock', state => state.kamige.scene.kind === 'route-lock'],
        ['finale', state => state.kamige.scene.kind === 'finale'],
    ]) {
        it(`saves the ${slot} of the story being told, after a load and another answer`, async t => {
            const account = makeAccount(t);
            const run = beginStored(account, 'kneading-you');
            const answers = state => (state.phase === 'awaiting-choice' ? state.choices.offered : []).filter(card => card.decision);
            const keep = (from, at = AT) => keepAutomaticSave(account.root, from, { at });
            const held = () => JSON.parse(fs.readFileSync(path.join(slotDirOf(account.root, run.id, slot), 'state.json'), 'utf8')).kamige;
            const index = path.join(kamigeSlotsDir(account.root, run.id), 'index.json');
            const told = ({ chose, story, bonds }) => structuredClone({ chose, story, bonds });
            let given = null;
            while (!there(run.state)) {
                if (answers(run.state).length > 1) {
                    await save(account, run, '1', { replace: true });
                    given = structuredClone(run.state.kamige.chose);
                }
                read(run, { steps: 1 });
            }
            assert.equal(keep(run), slot);
            const [first, turn] = [told(held()), run.state.turn];

            const back = openRun(account, (await load(account, run.id, '1')).id);
            assert.deepEqual(back.state.kamige.chose, given);
            const [, option] = Object.entries(first.chose).find(([decision]) => !(decision in given));
            press(back, answers(back.state).find(card => card.decision.option !== option));
            read(back, { until: there });
            assert.equal(back.state.turn, turn, 'the same place at the same turn');
            assert.equal(keep(back), slot);
            assert.deepEqual(told(held()), told(back.state.kamige));
            assert.notDeepEqual(told(held()), first, 'it is another story');

            const saved = fs.readFileSync(index, 'utf8');
            assert.equal(keep(back, '2027-01-01T00:00:00.000Z'), null, 'nothing new without moving on');
            assert.equal(fs.readFileSync(index, 'utf8'), saved);
            const older = JSON.parse(saved);
            delete older.slots[slot].runId;
            fs.writeFileSync(index, JSON.stringify(older));
            assert.equal(keep(back), slot, 'an older save does not say which run it is from');
        });
    }

    for (const point of ['after-copy', 'after-intent', 'after-before', 'after-reading', 'before-rename', 'after-rename', 'after-held', 'before-remove', 'after-family']) {
        for (const slot of ['1', 'before']) {
            it(`ends in one whole place when the server stops ${point.replace('-', ' ')}, loading ${slot}`, async t => {
                const account = makeAccount(t);
                const run = read(beginStored(account, 'kneading-you'), { steps: 3 });
                await save(account, run, '1');
                read(run, { steps: 4 });
                const second = read(openRun(account, (await load(account, run.id, '1')).id), { steps: 2 });
                const wanted = slot === '1' ? '1' : 'before';
                const held = slotOf(account, run.id, wanted);
                const goal = wanted === '1' ? held.turn : slotOf(account, run.id, 'before').turn;
                const here = place(second);
                armCrash(`kamige-load:${point}`);
                try {
                    await assert.rejects(load(account, second.id, slot, { requestId: 'stopped' }), { name: 'SimulatedCrash' });
                } finally {
                    disarmCrashes();
                }
                recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
                assert.equal(listLiveCampaignIds(account.root).length, 1, 'one live run');
                assert.equal(fs.existsSync(kamigeLoadDir(account.root, run.id)), false);
                const [live] = listLiveCampaignIds(account.root);
                if (live === second.id) assert.deepEqual(place(openRun(account, live)), here, 'nothing changed');
                const { id } = await load(account, live, slot, { requestId: 'stopped' });
                assert.equal(openRun(account, id).state.turn, goal);
                assert.deepEqual(folders(kamigeHeldDir(account.root, run.id)), []);
                const lines = Object.values(readReading(account.root, KEY)).flatMap(scene => scene.lines);
                assert.ok(lines.length > 0, 'what was read is written down');
                assert.equal(listLiveCampaignIds(account.root).length, 1);
            });
        }
    }

    it('keeps a run aside until what was read in it can be written down', async t => {
        const account = makeAccount(t);
        const run = read(beginStored(account, 'kneading-you'), { steps: 3 });
        await save(account, run, '1');
        read(run, { steps: 6 });
        const file = readRecordPath(account.root, KEY);
        fs.mkdirSync(file, { recursive: true });
        const second = await load(account, run.id, '1');
        assert.deepEqual(folders(kamigeHeldDir(account.root, run.id)), [run.id]);
        assert.deepEqual(listLiveCampaignIds(account.root), [second.id]);
        fs.rmSync(file, { recursive: true });
        recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
        assert.deepEqual(folders(kamigeHeldDir(account.root, run.id)), []);
        assert.ok(Object.keys(readReading(account.root, KEY)).length > 0);
    });
});
