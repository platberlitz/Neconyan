/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, openAccount, press } from './boxes-and-kitties-e2e-helpers.js';
import { openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { BUILDER, FINALE, PANEL, PEOPLE, PLACES, PREMISE, SKILLS, hands } from './boxes-and-kitties-kamige-maker-e2e-helpers.js';

// Every kind of kamige can be made by hand and finished, in Simple Mode too, which shows the fewest settings.
// A romance and a mystery without bonds in normal mode are in boxes-and-kitties-kamige-maker.e2e.js. No model is called.

const KINDS = {
    'romance': { focus: 'romance', bonds: true, hearing: false },
    'mystery without bonds': { focus: 'mystery', bonds: false, hearing: true },
    'mystery with bonds': { focus: 'mystery', bonds: true, hearing: true },
    'mystery and romance': { focus: 'both', bonds: true, hearing: true },
};
const WALKS = [...Object.keys(KINDS).map(kind => [kind, true]), ['mystery with bonds', false], ['mystery and romance', false]];
const PROOF = 'The lamp was put out by hand.';

for (const [kind, simple] of WALKS) {
    test(`a short ${kind} can be made and finished in ${simple ? 'Simple Mode' : 'normal mode'}`, async ({ app }, info) => {
        test.setTimeout(600000);
        const phone = true;
        const { focus, bonds, hearing } = KINDS[kind];
        const name = `${kind.replaceAll(' ', '-')}-${simple ? 'simple' : 'normal'}`;
        const { page } = await openAccount(app, { phone });
        const faults = [];
        page.on('pageerror', error => faults.push(String(error.stack || error.message).split('\n').slice(0, 6).join(' | ')));
        const { add, addPuzzle, card, drawerOf, field, fillBlanks, openAll, play, saved, show, tab, write } = hands(page, info);
        const rest = () => page.evaluate(() => document.activeElement?.blur());

        if (simple) {
            await page.evaluate(() => {
                document.documentElement.classList.add('neconyan-simple-mode');
                window.dispatchEvent(new CustomEvent('neconyan:simple-mode-changed', { detail: { enabled: true } }));
            });
        }
        await openKamige(page);
        await press(page, page.locator(`${ROOT} .bk-make-kamige`), phone);
        await expect(page.locator(BUILDER)).toBeVisible({ timeout: 30000 });
        await field('brief').fill('A lamp went out on a ferry, and one person is worth staying for.');
        await write({ 'kamige.focus': focus });
        if (focus === 'mystery' && bonds) await press(page, field('kamige.bonds'), phone);
        await saved();
        await expect(field('kamige.script')).toHaveCount(simple ? 0 : 1);
        await expect(field('meters.0.name')).toHaveValue(bonds ? 'Heart' : 'Dread');

        await tab('premise');
        await card('premise');
        await write(Object.fromEntries(Object.entries(PREMISE).map(([key, value]) => [`premise.${key}`, value])));
        await write({ 'premise.genre': hearing ? 'gothic-horror' : 'romance', 'premise.length': 'short', 'premise.recommendedTier': 'housecat', 'premise.intensity': 'mild' });
        await saved();

        await tab('world');
        await card('truth');
        await write({ 'core.digest': 'Osk put the lamp out so that nobody would see the buyer come aboard.' });
        const places = await card('places');
        for (const [at, place] of PLACES.entries()) {
            await field(`core.places.${at}`).fill(place);
            const taken = places.locator(`[data-bk-bld-field^="places.${at}."][data-bk-bld-field$=".text"]`);
            await expect(taken).not.toHaveCount(0);
            for (let row = 0; row < await taken.count(); row++) {
                await write({ [`places.${at}.${row}.skill`]: SKILLS[(at + row) % 5], [`places.${at}.${row}.text`]: `${['Search every corner of', 'Look around', 'Spend an hour in', 'Lend a hand in'][row % 4]} ${place.toLowerCase()}` });
            }
        }
        const facts = await card('facts');
        for (const [at, fact] of [PROOF, 'Osk was not in the engine room.', 'A buyer came aboard at night.'].entries()) {
            await add(facts);
            await field(`facts.${at}`).fill(fact);
        }
        await saved();

        await tab('cast');
        const cast = await card('people');
        for (const [at, [person, role]] of PEOPLE.entries()) {
            await add(cast);
            await write({ [`cast.${at}.name`]: person, [`cast.${at}.role`]: role, [`cast.${at}.secret`]: `${person.split(' ').at(-1)} saw the lamp go out.` });
        }
        await saved();

        await tab('story');
        await fillBlanks(await card('chapters'), key => (key.endsWith('title') ? `Chapter ${Number(key.match(/\d/)[0]) + 1}` : `Get through the ${['first', 'second', 'last'][key.match(/\d/)[0]]} night on the ferry`));
        const loot = page.locator(`${PANEL} [data-bk-bld-card="loot"]`);
        if (hearing && await loot.count()) {
            const count = Number((await (await card('loot')).textContent()).match(/takes (\d+) items/)?.[1] ?? 0);
            await write({ loot: Array.from({ length: count }, (_, at) => `Brass token ${at + 1}`).join('\n') });
        }
        await card('finale');
        for (const [at, text] of FINALE.entries()) await write({ [`finale.${at}.skill`]: SKILLS[at], [`finale.${at}.text`]: text });
        await saved();

        if (bonds) {
            await tab('brief');
            await press(page, field('bonded.marta-quill'), phone);
            await expect(field('bonded.marta-quill')).toBeChecked();
            await saved();
        }

        await tab('scenes');
        await press(page, (await card('layout')).locator('.bk-bld-lay'), phone);
        const cards = page.locator(`${PANEL} [data-bk-bld-card]:not([data-bk-bld-card="layout"], [data-bk-bld-card="talks"], [data-bk-bld-card="script"])`);
        await expect(cards).toHaveCount(bonds ? 16 : 12, { timeout: 20000 });
        const ids = await cards.evaluateAll(nodes => nodes.map(node => node.dataset.bkBldCard));
        for (const [at, id] of ids.entries()) {
            let answer = 0;
            await fillBlanks(await card(id), key => (key.endsWith('.title') ? `Night watch ${at + 1}`
                : key.endsWith('.goal') ? 'Find out what the winter wants of you.'
                    : key.endsWith('.prompt') ? 'The wind turns. What do you do?'
                        : key.endsWith('.label') ? ['Stay beside her at the rail', 'Go below and warm your hands', 'Say what you have been thinking'][answer++ % 3] : ''));
            await rest();
        }

        if (hearing) {
            const opening = await card(ids[0]);
            if (!await opening.locator('[data-bk-bld-field*=".present."]:checked').count()) await press(page, opening.locator('[data-bk-bld-field$=".present.ivo-lanthorn"]'), phone);
            const talk = drawerOf(opening, 'Lines to talk about');
            await press(page, talk.locator('summary').first(), phone);
            const row = `talks.${ids[0]}.${await talk.locator('[data-bk-bld-field$=".gist"]').count()}`;
            await add(talk);
            await write({ [`${row}.label`]: 'Ask what happened to the lamp', [`${row}.gist`]: 'Somebody pinched the wick. The glass was still warm.' });
            await press(page, field(`${row}.needed`), phone);
            const gives = drawerOf(talk, 'What this line changes');
            await press(page, gives.locator('summary').first(), phone);
            await add(gives);
            await write({ [`${row}.effects.0.what`]: { label: `Learn: ${PROOF}` } });
            await saved();

            await tab('puzzles');
            const { id, editor } = await addPuzzle('testimony', 'hearing');
            await openAll(editor);
            const at = `testimonies.${id}`;
            const second = await field(`${at}.scene`).locator('option').evaluateAll(nodes => nodes.filter(node => node.textContent.startsWith('2.')).map(node => node.value));
            expect(second.length).toBeGreaterThan(0);
            await write({
                [`${at}.title`]: 'The engineer explains', [`${at}.scene`]: second[0], [`${at}.npc`]: 'osk-bramwell', [`${at}.pattern`]: 'lie',
                [`${at}.statements.0.text`]: 'The wind blew the lamp out.', [`${at}.statements.1.text`]: 'I was below with the engine.', [`${at}.statements.2.text`]: 'Nobody came aboard that night.',
                [`${at}.contradictions.0.evidence`]: { label: `Fact: ${PROOF}` }, [`${at}.contradictions.0.reveal`]: 'He looks at his fingers. There is soot on them.',
                [`${at}.contradictions.0.hints`]: 'Think about the lamp.\nCan wind pinch a wick?\nShow him that it was put out by hand.',
                [`${at}.routes.skill.text`]: 'Press him about the soot', [`${at}.routes.costly.text`]: 'Let him walk away for now', [`${at}.routes.costly.says`]: 'I did it. Ask me why another day.',
            });
            await fillBlanks(editor, key => (key.endsWith('press.gist') ? 'He says it again, and slower.' : ''));
            await press(page, editor.getByRole('button', { name: 'Add the price' }), phone);
            await show(`${name}-hearing`);
            await saved();
        }

        await tab('story');
        await fillBlanks(await card('endings'), key => (key.endsWith('.title') ? `Spring, ${key.match(/\d+/)[0]}` : 'The ice goes out with the tide, and you watch it go.'));
        await saved();

        if (bonds) {
            await tab('routes');
            await card('bond-marta-quill');
            for (const [list, tags] of Object.entries({ likes: ['honest', 'gentle', 'patient', 'loyal'], dislikes: ['pushy', 'blunt', 'secretive', 'reckless'] })) {
                for (const [at, tag] of tags.entries()) await write({ [`bonds.marta-quill.${list}.${at}`]: tag });
            }
            await saved();
        }

        if (kind === 'mystery with bonds') {
            // Bonds switched off after all is written: one line says what to do, and its button leads to the switch.
            await tab('brief');
            await press(page, field('kamige.bonds'), phone);
            await saved();
            await expect(field('meters.0.name')).toHaveValue('Dread');
            await press(page, page.locator(`${BUILDER} .bk-bld-primary`), phone);
            const lines = page.locator(`${BUILDER} .bk-bld-finding`);
            await expect(lines).toHaveCount(1, { timeout: 30000 });
            await expect(lines).toContainText('Turn bonds on again, or clear the chapters on the Scenes tab');
            await lines.scrollIntoViewIfNeeded();
            await show(`${name}-bonds-off`);
            await tab('scenes');
            await press(page, lines.locator('.bk-bld-lead'), phone);
            await expect(field('kamige.bonds')).toBeFocused();
            await expect(field('kamige.bonds')).toBeInViewport();
            await press(page, field('kamige.bonds'), phone);
            await saved();
            await expect(field('meters.0.name')).toHaveValue('Heart');
            await rest();
        }

        await play('Wren Ashdown', `${name}-played`);
        await expect(page.locator(`${ROOT} .bk-ending-title`)).toHaveText(/^Spring, \d+$/, { timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-epilogue`)).toContainText('The ice goes out with the tide, and you watch it go.');
        await show(`${name}-ending`);
        expect(faults).toEqual([]);
    });
}
