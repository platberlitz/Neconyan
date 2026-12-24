/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, chooseBest, goToSetupStep, layoutProblems, openAccount, press, screenshot, tableState, takeAdvance } from './boxes-and-kitties-e2e-helpers.js';
import { closeStageCard, follow, lastRoll, openKamige, phase, playOne, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';

// The Maker's screen for kamige (milestone V10): a whole short story made by hand, with no model, and played.

const BUILDER = `${ROOT} .bk-bld`;
const PANEL = `${BUILDER} .bk-bld-panel`;
const SKILLS = ['notice', 'survival', 'persuade', 'tinker', 'athletics'];

const PREMISE = {
    title: 'The Winter Ferry', pitch: 'One ferry, one long winter, and a mate who never says what she means.', setting: 'A small ferry on a cold strait.',
    playerRole: 'The new deckhand, hired for one season.', objective: 'Bring the ferry through the winter.', threat: 'The company wants to sell her in spring.',
};
const PLACES = ['The Wheelhouse', 'The Car Deck', 'The Galley', 'The Harbour Wall', 'The Ticket Hut', 'The Lamp Room'];
const PEOPLE = [['Marta Quill', 'First mate'], ['Osk Bramwell', 'Engineer'], ['Tilly Fenwick', 'Ticket seller'], ['Captain Yarrow', 'Captain'], ['Ivo Lanthorn', 'Lamp keeper'], ['Pearl Dunnock', 'Cook']];
const FACTS = ['The ferry has never missed a crossing.', 'Marta turned down a post on the mainland.', 'The company has already found a buyer.'];
const FINALE = ['Hold the wheel through the storm', 'Read the ice ahead of the bow', 'Talk the crew into one last crossing', 'Mend the engine while it runs', 'Haul the last rope in by hand'];

/** What a person does in the Maker, on a phone. */
function hands(page, info) {
    const phone = true;
    const show = async name => {
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `maker-${name}-phone`);
    };
    const saved = async () => {
        // The bar with 'Play' gives way to the keyboard while a field is in use.
        await page.evaluate(() => document.activeElement?.blur());
        await expect.poll(async () => `${await page.locator(`${BUILDER} .bk-bld-save`).textContent()} | ${await page.locator(`${BUILDER} .bk-bld-alert`).textContent()}`, { timeout: 20000 }).toBe('Saved | ');
    };
    const field = name => page.locator(`${PANEL} [data-bk-bld-field="${name}"]`);
    const tab = async id => {
        await press(page, page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab="${id}"]`), phone);
        await expect(page.locator(PANEL)).toHaveAttribute('data-bk-bld-tab', id);
        await expect(page.locator(`${PANEL} > *`)).toHaveCount(1);
    };
    const card = async id => {
        const opener = page.locator(`${PANEL} [data-bk-bld-card="${id}"] .bk-bld-open`);
        if (await opener.getAttribute('aria-expanded') !== 'true') await press(page, opener, phone);
        await expect(opener).toHaveAttribute('aria-expanded', 'true');
        const editor = page.locator(`#bk-bld-edit-${id}`);
        await expect(editor).toBeVisible();
        return editor;
    };
    const write = async words => {
        for (const [name, value] of Object.entries(words)) {
            const control = field(name);
            if (await control.evaluate(node => node.tagName) === 'SELECT') await control.selectOption(value);
            else await control.fill(value);
        }
    };
    /** Fills every blank line of an open card that a person can see. */
    const fillBlanks = async (editor, words) => {
        for (const control of await editor.locator('input[type="text"]:visible, textarea:visible').all()) {
            if (await control.inputValue()) continue;
            const name = await control.getAttribute('data-bk-bld-field');
            const text = words(name);
            if (text) await control.fill(text);
        }
    };
    /** Plays the build on screen to whatever ending it reaches. */
    const play = async (name, picture) => {
        await press(page, page.locator(`${BUILDER} .bk-bld-primary`), phone);
        const problems = page.locator(`${BUILDER} .bk-bld-finding`);
        const steps = page.locator(`${ROOT} .bk-setup-pager`);
        await expect.poll(async () => await problems.count() > 0 || (await steps.isVisible() && !await page.locator(BUILDER).isVisible()), { timeout: 30000 }).toBe(true);
        expect(await problems.allTextContents(), 'nothing is left to put right').toEqual([]);

        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill(name);
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
        await settled(page);
        await show(picture);
        const plain = page.locator(`${ROOT} .bk-page--choices :is(.bk-plaque-plain, .bk-talk-chip, .bk-talk-leave, .bk-hearing)`);
        for (let turn = 0; turn < 160 && (await tableState(page)).view === 'table'; turn++) {
            await settled(page);
            await closeStageCard(page, phone);
            if (await phase(page) === 'awaiting-advance') await takeAdvance(page, phone);
            else if (await plain.count()) await follow(page, () => playOne(page, phone, turn));
            else await lastRoll(page, () => chooseBest(page, phone));
        }
    };
    return { card, field, fillBlanks, play, saved, show, tab, write };
}

test('a short kamige is made by hand on a phone, with no model, and played to an ending', async ({ app }, info) => {
    test.setTimeout(600000);
    const phone = true;
    const { page } = await openAccount(app, { phone });
    const faults = [];
    page.on('pageerror', error => faults.push(String(error.stack || error.message).split('\n').slice(0, 6).join(' | ')));
    const { card, field, fillBlanks, play, saved, show, tab, write } = hands(page, info);

    await openKamige(page);
    await press(page, page.locator(`${ROOT} .bk-make-kamige`), phone);
    await expect(page.locator(BUILDER)).toBeVisible({ timeout: 30000 });
    await field('brief').fill('A ferry crew, one long winter, and one person worth staying for.');
    await write({ 'kamige.focus': 'romance' });
    await saved();
    await show('brief');

    await tab('premise');
    await card('premise');
    await write(Object.fromEntries(Object.entries(PREMISE).map(([name, value]) => [`premise.${name}`, value])));
    await write({ 'premise.genre': 'romance', 'premise.length': 'short', 'premise.recommendedTier': 'housecat', 'premise.intensity': 'mild' });
    await saved();

    await tab('world');
    await card('truth');
    await write({ 'core.digest': 'The company sells the ferry in spring unless the winter pays for her. Marta knows, and has told nobody.' });
    const places = await card('places');
    for (const [at, name] of PLACES.entries()) {
        await field(`core.places.${at}`).fill(name);
        // The page shows as many actions as this place takes.
        const taken = places.locator(`[data-bk-bld-field^="places.${at}."][data-bk-bld-field$=".text"]`);
        await expect(taken).not.toHaveCount(0);
        for (let row = 0; row < await taken.count(); row++) {
            await write({ [`places.${at}.${row}.skill`]: SKILLS[(at + row) % 5], [`places.${at}.${row}.text`]: `${['Make yourself useful in', 'Look around', 'Spend an hour in', 'Lend a hand in'][row % 4]} ${name.toLowerCase()}` });
        }
    }
    await show('places');
    const facts = await card('facts');
    for (const [at, fact] of FACTS.entries()) {
        await press(page, facts.locator('.bk-bld-add'), phone);
        await field(`facts.${at}`).fill(fact);
    }
    await saved();

    await tab('cast');
    const cast = await card('people');
    for (const [at, [name, role]] of PEOPLE.entries()) {
        await press(page, cast.locator('.bk-bld-add'), phone);
        await write({ [`cast.${at}.name`]: name, [`cast.${at}.role`]: role, [`cast.${at}.secret`]: `${name.split(' ').at(-1)} is afraid of the spring.` });
    }
    await saved();

    await tab('story');
    await fillBlanks(await card('chapters'), name => (name.endsWith('title') ? `Chapter ${Number(name.match(/\d/)[0]) + 1}` : `Get the ferry through the ${['first', 'second', 'last'][name.match(/\d/)[0]]} part of the winter`));
    await card('finale');
    for (const [at, text] of FINALE.entries()) await write({ [`finale.${at}.skill`]: SKILLS[at], [`finale.${at}.text`]: text });
    await saved();

    await tab('brief');
    await press(page, field('bonded.marta-quill'), phone);
    await expect(field('bonded.marta-quill')).toBeChecked();
    await saved();

    await tab('scenes');
    const layout = await card('layout');
    await press(page, layout.locator('.bk-bld-lay'), phone);
    const cards = page.locator(`${PANEL} [data-bk-bld-card]:not([data-bk-bld-card="layout"])`);
    await expect(cards).toHaveCount(16, { timeout: 20000 });
    await show('scenes');
    for (const [at, id] of (await cards.evaluateAll(nodes => nodes.map(node => node.dataset.bkBldCard))).entries()) {
        const editor = await card(id);
        let answer = 0;
        await fillBlanks(editor, name => (name.endsWith('.title') ? `Crossing number ${at + 1}`
            : name.endsWith('.goal') ? 'Find out what the winter wants of you.'
                : name.endsWith('.prompt') ? 'The wind turns. What do you do?'
                    : name.endsWith('.label') ? ['Stay beside her at the rail', 'Go below and warm your hands', 'Say what you have been thinking'][answer++ % 3] : ''));
        if (at === 0) await show('scene');
        await page.evaluate(() => document.activeElement?.blur());
    }
    await saved();

    await tab('story');
    await fillBlanks(await card('endings'), name => (name.endsWith('.title') ? `Spring, ${name.match(/\d+/)[0]}` : 'The ice goes out with the tide, and you both watch it go.'));
    // A route needs a plain victory and an ending that is not one, so the first route's two change places.
    const kinds = page.locator('#bk-bld-edit-endings').getByLabel('What kind of ending');
    await kinds.nth(0).selectOption({ label: 'Victory at a price' });
    await kinds.nth(1).selectOption({ label: 'Victory' });
    await show('endings');
    await saved();

    await tab('routes');
    await card('bond-marta-quill');
    for (const [name, tags] of Object.entries({ likes: ['honest', 'gentle', 'patient', 'loyal'], dislikes: ['pushy', 'blunt', 'secretive', 'reckless'] })) {
        for (const [at, tag] of tags.entries()) await write({ [`bonds.marta-quill.${name}.${at}`]: tag });
    }
    await show('bond');
    await saved();

    await play('Wren Ashdown', 'played');
    await expect(page.locator(`${ROOT} .bk-ending-title`)).toHaveText(/^Spring, \d+$/, { timeout: 30000 });
    await expect(page.locator(`${ROOT} .bk-epilogue`)).toContainText('The ice goes out with the tide, and you both watch it go.');
    await expect(page.locator(`${ROOT} .bk-ending-class`)).toHaveText('Victory at a price');
    await show('ending');
    expect(faults).toEqual([]);
});

test('a short mystery without bonds, every word written ahead, is made by hand and played to an ending', async ({ app }, info) => {
    test.setTimeout(900000);
    const phone = true;
    const { page } = await openAccount(app, { phone });
    const faults = [];
    page.on('pageerror', error => faults.push(String(error.stack || error.message).split('\n').slice(0, 6).join(' | ')));
    const { card, field, fillBlanks, play, saved, show, tab, write } = hands(page, info);
    const add = async (within, at = 0) => press(page, within.locator('.bk-bld-add:visible').nth(at), phone);
    /** Opens every drawer of a card, spoilers too. */
    const openAll = async editor => {
        const shut = editor.locator('details:not([open])');
        for (let left = await shut.count(); left > 0; left--) {
            await press(page, shut.first().locator('summary').first(), phone);
            await expect(shut).toHaveCount(left - 1);
        }
        await expect(editor.getByText('Opening the script.')).toHaveCount(0);
    };
    /** A new hearing or question opens its own card. */
    const addPuzzle = async (kind, id) => {
        await card('puzzle-list');
        await press(page, page.locator(`${PANEL} [data-bk-bld-add="${kind}"]`), phone);
        await expect(page.locator(`${PANEL} [data-bk-bld-card="${id}"] .bk-bld-open`)).toHaveAttribute('aria-expanded', 'true');
        return card(id);
    };
    const drawerOf = (editor, label) => editor.locator('details').filter({ has: page.locator('summary', { hasText: label }) }).last();
    const results = name => (/results\./.test(name) ? 'The lamp gutters, and you learn a little more than you wanted.' : '');

    await openKamige(page);
    await press(page, page.locator(`${ROOT} .bk-make-kamige`), phone);
    await expect(page.locator(BUILDER)).toBeVisible({ timeout: 30000 });
    await field('brief').fill('A lamp went out on a ferry, and somebody lies about it.');
    await write({ 'kamige.focus': 'mystery', 'kamige.script': 'ahead' });
    await expect(field('kamige.bonds')).not.toBeChecked();
    const settings = page.locator(`${PANEL} .bk-bld-kamige`);
    await add(settings);
    await write({ 'meters.0.name': 'Suspicion', 'meters.0.icon': 'eye' });
    await saved();

    await tab('premise');
    await card('premise');
    await write(Object.fromEntries(Object.entries({ ...PREMISE, title: 'The Lamp Went Out' }).map(([name, value]) => [`premise.${name}`, value])));
    await write({ 'premise.genre': 'gothic-horror', 'premise.length': 'short', 'premise.recommendedTier': 'housecat', 'premise.intensity': 'mild' });
    await saved();

    await tab('world');
    await card('truth');
    await write({ 'core.digest': 'Osk put the lamp out so that nobody would see the buyer come aboard.' });
    const places = await card('places');
    for (const [at, name] of PLACES.entries()) {
        await field(`core.places.${at}`).fill(name);
        const taken = places.locator(`[data-bk-bld-field^="places.${at}."][data-bk-bld-field$=".text"]`);
        await expect(taken).not.toHaveCount(0);
        for (let row = 0; row < await taken.count(); row++) {
            await write({ [`places.${at}.${row}.skill`]: SKILLS[(at + row) % 5], [`places.${at}.${row}.text`]: `${['Search every corner of', 'Look around', 'Spend an hour in', 'Lend a hand in'][row % 4]} ${name.toLowerCase()}` });
        }
    }
    await openAll(places);
    await fillBlanks(places, results);
    const facts = await card('facts');
    for (const [at, fact] of ['The lamp was put out by hand.', 'Osk was not in the engine room.', 'A buyer came aboard at night.'].entries()) {
        await add(facts);
        await field(`facts.${at}`).fill(fact);
    }
    await saved();

    await tab('cast');
    const cast = await card('people');
    for (const [at, [name, role]] of PEOPLE.entries()) {
        await add(cast);
        await write({ [`cast.${at}.name`]: name, [`cast.${at}.role`]: role, [`cast.${at}.secret`]: `${name.split(' ').at(-1)} saw the lamp go out.` });
    }
    await saved();

    await tab('story');
    await fillBlanks(await card('chapters'), name => (name.endsWith('title') ? `Chapter ${Number(name.match(/\d/)[0]) + 1}` : `Get through the ${['first', 'second', 'last'][name.match(/\d/)[0]]} night on the ferry`));
    const loot = page.locator(`${PANEL} [data-bk-bld-card="loot"]`);
    if (await loot.count()) {
        const count = Number((await (await card('loot')).textContent()).match(/takes (\d+) items/)?.[1] ?? 0);
        await write({ loot: Array.from({ length: count }, (_, at) => `Brass token ${at + 1}`).join('\n') });
    }
    const finale = await card('finale');
    for (const [at, text] of FINALE.entries()) await write({ [`finale.${at}.skill`]: SKILLS[at], [`finale.${at}.text`]: text });
    await openAll(finale);
    await fillBlanks(finale, results);
    const early = await card('early');
    await expect(early.getByText('Opening the script.')).toHaveCount(0);
    await fillBlanks(early, name => (name.endsWith('.title') ? 'The night wins' : 'The ferry drifts, and nobody asks about the lamp again.'));
    await saved();

    await tab('scenes');
    await press(page, (await card('layout')).locator('.bk-bld-lay'), phone);
    const cards = page.locator(`${PANEL} [data-bk-bld-card]:not([data-bk-bld-card="layout"])`);
    await expect(cards).toHaveCount(12, { timeout: 20000 });
    const ids = await cards.evaluateAll(nodes => nodes.map(node => node.dataset.bkBldCard));
    const blanks = at => {
        let answer = 0;
        return name => (name.endsWith('.title') ? `Night watch ${at + 1}` : name.endsWith('.goal') ? 'Find out who put the lamp out.' : name.endsWith('.prompt') ? 'Whose word do you take?'
            : name.endsWith('.gist') ? 'There was soot on the shutter, and it was still warm.' : name.endsWith('.label') ? ['Take the word of the engineer', 'Trust only what you saw', 'Say nothing and keep watch'][answer++ % 3] : '');
    };
    for (const [at, id] of ids.entries()) {
        await fillBlanks(await card(id), blanks(at));
        await page.evaluate(() => document.activeElement?.blur());
    }

    // The first scene waits until a line has given the fact that breaks the hearing.
    const opening = await card(ids[0]);
    if (!await opening.locator('[data-bk-bld-field*=".present."]:checked').count()) await press(page, opening.locator('[data-bk-bld-field$=".present.ivo-lanthorn"]'), phone);
    const talk = drawerOf(opening, 'Lines to talk about');
    await press(page, talk.locator('summary').first(), phone);
    await add(talk);
    await write({ [`talks.${ids[0]}.0.label`]: 'Ask what happened to the lamp', [`talks.${ids[0]}.0.gist`]: 'Somebody pinched the wick. The glass was still warm.' });
    await press(page, field(`talks.${ids[0]}.0.needed`), phone);
    const gives = drawerOf(talk, 'What this line changes');
    await press(page, gives.locator('summary').first(), phone);
    await add(gives);
    await write({ [`talks.${ids[0]}.0.effects.0.what`]: 'fact|fact-1' });
    await show('mystery-line');
    await saved();

    await tab('puzzles');
    const hearing = await addPuzzle('testimony', 'hearing-1');
    await openAll(hearing);
    const free = await field('testimonies.hearing-1.scene').locator('option').evaluateAll(nodes => nodes.map(node => ({ id: node.value, label: node.textContent })).filter(node => node.id));
    const second = free.filter(scene => scene.label.startsWith('2.'));
    expect(second.length).toBeGreaterThan(1);
    await write({
        'testimonies.hearing-1.title': 'The engineer explains', 'testimonies.hearing-1.scene': second[0].id, 'testimonies.hearing-1.npc': 'osk-bramwell', 'testimonies.hearing-1.pattern': 'lie',
        'testimonies.hearing-1.statements.0.text': 'The wind blew the lamp out.', 'testimonies.hearing-1.statements.1.text': 'I was below with the engine.', 'testimonies.hearing-1.statements.2.text': 'Nobody came aboard that night.',
        'testimonies.hearing-1.contradictions.0.evidence': 'fact|fact-1', 'testimonies.hearing-1.contradictions.0.reveal': 'He looks at his fingers. There is soot on them.',
        'testimonies.hearing-1.contradictions.0.hints': 'Think about the lamp.\nCan wind pinch a wick?\nShow him that it was put out by hand.',
        'testimonies.hearing-1.routes.skill.text': 'Press him about the soot', 'testimonies.hearing-1.routes.costly.text': 'Let him walk away for now', 'testimonies.hearing-1.routes.costly.says': 'I did it. Ask me why another day.',
    });
    await fillBlanks(hearing, name => (name.endsWith('press.gist') ? 'He says it again, and slower.' : results(name)));
    await press(page, hearing.getByRole('button', { name: 'Add the price' }), phone);
    await show('mystery-hearing');
    await saved();
    const question = await addPuzzle('question', 'question-1');
    await openAll(question);
    await write({
        'deductions.question-1.scene': second[1].id, 'deductions.question-1.question': 'How did the lamp go out?', 'deductions.question-1.answer': 'fact|fact-1',
        'deductions.question-1.hints': 'The glass was warm.\nNobody felt a draught.\nA hand did it.', 'deductions.question-1.reveal': 'Somebody wanted the deck dark.', 'deductions.question-1.missed': 'The lamp keeps its secret for now.',
    });
    await show('mystery-question');
    await saved();

    // Every scene opens, and answers, in the author's own words.
    await tab('scenes');
    for (const id of ids) {
        const editor = await card(id);
        const script = drawerOf(editor, 'Script');
        await press(page, script.locator('summary').first(), phone);
        await expect(script.getByText('Opening the script.')).toHaveCount(0);
        const adds = await script.locator('.bk-bld-add').count();
        for (let at = 0; at < adds - 1; at++) await add(script, at);
        await fillBlanks(script, () => 'The water knocks on the hull, and somebody walks overhead.');
        if (id === ids[0]) await show('mystery-script');
        await page.evaluate(() => document.activeElement?.blur());
    }
    await saved();

    await tab('story');
    await fillBlanks(await card('endings'), name => (name.endsWith('.title') ? `Morning, ${name.match(/\d+/)[0]}` : 'The lamp is lit again, and this time everybody watches it.'));
    await saved();

    await play('Wren Ashdown', 'mystery-played');
    await expect(page.locator(`${ROOT} .bk-ending-title`)).toHaveText(/^Morning, \d+$/, { timeout: 30000 });
    await expect(page.locator(`${ROOT} .bk-epilogue`)).toContainText('The lamp is lit again, and this time everybody watches it.');
    await show('mystery-ending');
    expect(faults).toEqual([]);
});
