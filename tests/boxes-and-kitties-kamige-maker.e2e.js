/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, openAccount, press } from './boxes-and-kitties-e2e-helpers.js';
import { openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { BUILDER, FACTS, FINALE, PANEL, PEOPLE, PLACES, PREMISE, SKILLS, hands } from './boxes-and-kitties-kamige-maker-e2e-helpers.js';

// The Maker's screen for kamige (milestone V10): a whole short story made by hand, with no model, and played.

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
    const cards = page.locator(`${PANEL} [data-bk-bld-card]:not([data-bk-bld-card="layout"], [data-bk-bld-card="talks"], [data-bk-bld-card="script"])`);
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
    const { add, addPuzzle, card, drawerOf, field, fillBlanks, openAll, play, saved, show, tab, write } = hands(page, info);
    const results = name => (/results\./.test(name) ? 'The lamp gutters, and you learn a little more than you wanted.' : '');

    await openKamige(page);
    await press(page, page.locator(`${ROOT} .bk-make-kamige`), phone);
    await expect(page.locator(BUILDER)).toBeVisible({ timeout: 30000 });
    await field('brief').fill('A lamp went out on a ferry, and somebody lies about it.');
    await write({ 'kamige.focus': 'mystery', 'kamige.script': 'ahead' });
    await expect(field('kamige.bonds')).not.toBeChecked();
    // A mystery starts with a meter of its own, since a hearing has to cost something.
    await expect(field('meters.0.name')).toHaveValue('Dread');
    await write({ 'meters.0.name': 'Suspicion' });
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
    const cards = page.locator(`${PANEL} [data-bk-bld-card]:not([data-bk-bld-card="layout"], [data-bk-bld-card="talks"], [data-bk-bld-card="script"])`);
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
    await write({ [`talks.${ids[0]}.0.effects.0.what`]: { label: 'Learn: The lamp was put out by hand.' } });
    await show('mystery-line');
    await saved();

    await tab('puzzles');
    const { id: heard, editor: hearing } = await addPuzzle('testimony', 'hearing');
    await openAll(hearing);
    const free = await field(`testimonies.${heard}.scene`).locator('option').evaluateAll(nodes => nodes.map(node => ({ id: node.value, label: node.textContent })).filter(node => node.id));
    const second = free.filter(scene => scene.label.startsWith('2.'));
    expect(second.length).toBeGreaterThan(1);
    await write({
        [`testimonies.${heard}.title`]: 'The engineer explains', [`testimonies.${heard}.scene`]: second[0].id, [`testimonies.${heard}.npc`]: 'osk-bramwell', [`testimonies.${heard}.pattern`]: 'lie',
        [`testimonies.${heard}.statements.0.text`]: 'The wind blew the lamp out.', [`testimonies.${heard}.statements.1.text`]: 'I was below with the engine.', [`testimonies.${heard}.statements.2.text`]: 'Nobody came aboard that night.',
        [`testimonies.${heard}.contradictions.0.evidence`]: { label: 'Fact: The lamp was put out by hand.' }, [`testimonies.${heard}.contradictions.0.reveal`]: 'He looks at his fingers. There is soot on them.',
        [`testimonies.${heard}.contradictions.0.hints`]: 'Think about the lamp.\nCan wind pinch a wick?\nShow him that it was put out by hand.',
        [`testimonies.${heard}.routes.skill.text`]: 'Press him about the soot', [`testimonies.${heard}.routes.costly.text`]: 'Let him walk away for now', [`testimonies.${heard}.routes.costly.says`]: 'I did it. Ask me why another day.',
    });
    await fillBlanks(hearing, name => (name.endsWith('press.gist') ? 'He says it again, and slower.' : results(name)));
    await press(page, hearing.getByRole('button', { name: 'Add the price' }), phone);
    await show('mystery-hearing');
    await saved();
    const { id: asked, editor: question } = await addPuzzle('question', 'question');
    await openAll(question);
    await write({
        [`deductions.${asked}.scene`]: second[1].id, [`deductions.${asked}.question`]: 'How did the lamp go out?', [`deductions.${asked}.answer`]: { label: 'Fact: The lamp was put out by hand.' },
        [`deductions.${asked}.hints`]: 'The glass was warm.\nNobody felt a draught.\nA hand did it.', [`deductions.${asked}.reveal`]: 'Somebody wanted the deck dark.', [`deductions.${asked}.missed`]: 'The lamp keeps its secret for now.',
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
