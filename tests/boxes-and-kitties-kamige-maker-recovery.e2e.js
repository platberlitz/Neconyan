import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { PART_VALUES, openBuild, openTab } from './boxes-and-kitties-builder-e2e-fixture.js';
import { ROOT, goToSetupStep, layoutProblems, openAccount, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';

// Invited characters whose card is missing or swapped (milestone V11): what 'Bring along' says, and that
// following it on that screen, without leaving it, ends in Play. A large cast is only warned about.

const BUILDER = `${ROOT} .bk-bld`;
const STORY = buildFromKamige(JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8')));
const REST = {
    puzzles: ['The Shut Pantry', 'The Stopped Clock'].map(title => ({
        title, goal: 'Find out why it was shut before supper.', holder: null, skill: 'Read the marks on the door with care.', costly: 'Force the lock and spoil what is inside.',
    })),
    opening: { direction: 'Start at the locked dining hall door as rain lashes the panes.', pinned: null },
    ally: { ...PART_VALUES.ally, name: 'Ada Vane', role: 'Housekeeper', about: 'Knows every latch, cellar door and back stair in the hall.' },
    bible: [{ title: 'The Supper Pact', kind: 'rule', keys: ['supper', 'pact'], text: 'Nobody leaves the table before the clock strikes midnight.' }],
};
const CARDS = {
    'mira.png': { name: 'Mira', description: 'Mira keeps the harbour lantern lit.', personality: 'Steady and watchful.' },
    'jade.png': { name: 'Jade', description: 'Jade maps the sea caves with a silver compass.', personality: 'Restless.' },
    'orla.png': { name: 'Orla', description: 'Orla mends the ferry nets.', personality: 'Patient.' },
};
const CARRIED = { 'mira.png': 'Harbour lantern', 'jade.png': 'Silver compass', 'orla.png': 'Net needle' };

/** The page's own request helper: session cookie, CSRF token and all. */
const send = (page, method, url, body) => page.evaluate(async args => {
    const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
    return createApi().call(...args);
}, [method, url, body]);

/** A finished kamige with these cards invited, each owning something the story uses. */
async function invited(page, folder, title, keys) {
    for (const key of keys) fs.writeFileSync(path.join(folder, key), makeCharacterPng(CARDS[key]));
    const { build } = await send(page, 'POST', '/builds', { kind: 'kamige', title });
    const made = await send(page, 'POST', '/cast-selections', {});
    const picked = await send(page, 'PUT', `/cast-selections/${made.id}`, { op: 'add', items: keys.map(key => ({ key, role: 'starter' })) });
    const keepsakes = keys.map(owner => ({ owner, name: CARRIED[owner], about: 'Never far from their hand.' }));
    const values = { ...Object.fromEntries(Object.entries(STORY.parts).map(([part, { value }]) => [part, value])), ...REST, keepsakes };
    // The settings go first: changing the meters under a story that is already written moves its points.
    const set = await send(page, 'PUT', `/builds/${build.id}`, {
        revision: build.revision,
        brief: { ...build.brief, kamige: { ...build.brief.kamige, ...STORY.brief.kamige } },
        setup: { ...build.setup, castSelection: { id: picked.id, revision: picked.revision, manifestHash: picked.manifestHash } },
    });
    const answer = await send(page, 'PUT', `/builds/${build.id}`, {
        revision: set.build.revision,
        parts: Object.fromEntries(Object.entries(values).map(([part, value]) => [part, { value }])),
    });
    return answer.build.id;
}

const swap = (folder, a, b) => {
    const [one, two] = [a, b].map(key => fs.readFileSync(path.join(folder, key)));
    fs.writeFileSync(path.join(folder, a), two);
    fs.writeFileSync(path.join(folder, b), one);
};

const STATES = [
    {
        name: 'missing',
        cards: ['mira.png'],
        spoil: folder => fs.renameSync(path.join(folder, 'mira.png'), path.join(folder, 'mira-harbour.png')),
        says: /Mira's card is no longer in your library/,
        fix: async pick => {
            await pick('mira.png', false);
            await pick('mira-harbour.png', true);
        },
    },
    {
        name: 'swapped',
        cards: ['mira.png', 'jade.png'],
        spoil: folder => swap(folder, 'mira.png', 'jade.png'),
        says: /hold different characters|holds a different character/,
        fix: async pick => {
            for (const on of [false, true]) for (const key of ['mira.png', 'jade.png']) await pick(key, on);
        },
    },
    {
        name: 'two-wrong',
        cards: ['mira.png', 'jade.png'],
        spoil: folder => {
            fs.renameSync(path.join(folder, 'mira.png'), path.join(folder, 'mira-harbour.png'));
            fs.writeFileSync(path.join(folder, 'jade.png'), 'not a picture');
        },
        says: /Mira's card is no longer in your library.*Jade's card \(jade\.png\) cannot be read/,
        // The working copy goes back in the library; the rest happens on the screen.
        mend: folder => fs.writeFileSync(path.join(folder, 'jade.png'), makeCharacterPng(CARDS['jade.png'])),
        fix: async pick => {
            await pick('mira.png', false);
            await pick('mira-harbour.png', true);
        },
    },
];

for (const [size, phone] of [['phone', true], ['desktop', false]]) {
    for (const state of STATES) {
        test(`Bring along leads back to Play: ${state.name} on ${size}`, async ({ app }, info) => {
            test.setTimeout(120000);
            const { page } = await openAccount(app, { phone });
            const folder = path.join(app.dataRoot, 'default-user', 'characters');
            const title = `Supper at the harbour ${state.name}`;
            await invited(page, folder, title, state.cards);
            state.spoil(folder);

            await openKamige(page);
            await openBuild(page, title, phone);
            await openTab(page, 'brief', phone);
            const play = page.locator(`${BUILDER} .bk-bld-primary`);
            await expect(play).toHaveText('Play');
            await press(page, play, phone);
            await expect(page.locator(`${BUILDER} .bk-bld-job-alert`)).toHaveText(state.says, { timeout: 15000 });

            const saves = [];
            page.on('request', request => { if (request.method() === 'PUT' && request.url().includes('/builds/')) saves.push(request.url()); });
            const drawer = page.locator(`${BUILDER} [data-bk-bld-bring="cast"]`);
            const section = page.locator(`${BUILDER} .bk-bld-section`).filter({ has: page.locator('[data-bk-bld-bring="cast"]') });
            if (!await drawer.evaluate(node => node.open)) await press(page, drawer.locator('summary'), phone);
            const row = key => drawer.locator(`[data-cast-key="${key}"]`);
            const note = drawer.locator('.bk-error[role="alert"]');
            await expect(note).toHaveText(state.says);

            // Everybody the build invites is listed and ticked, with or without a card in the library.
            for (const key of state.cards) {
                await expect(row(key)).toBeVisible();
                await expect(row(key).locator('input')).toBeChecked();
            }
            await expect(drawer).not.toContainText('None selected');
            await expect(drawer.getByRole('button', { name: 'Clear', exact: true })).toBeEnabled();
            for (const portrait of await drawer.locator('.bk-cast-picker-row.is-selected .bk-cast-picker-avatar-wrap').all()) {
                await portrait.scrollIntoViewIfNeeded();
                await expect.poll(() => portrait.evaluate(node => {
                    const img = node.querySelector('img');
                    return node.querySelector('.is-shown') ? img.hidden : img.complete && img.naturalWidth > 0;
                })).toBe(true);
            }

            // The heading stays clear of the bars when the section is brought to the top.
            await section.evaluate(node => node.scrollIntoView({ block: 'start' }));
            await settle(page);
            expect(await section.locator('.bk-section-title').evaluate(node => {
                const box = node.getBoundingClientRect();
                const top = node.ownerDocument.elementFromPoint(box.left + 4, box.top + box.height / 2);
                return node === top || node.contains(top);
            }), 'the Bring along heading can be seen').toBe(true);
            await drawer.locator('.bk-cast-picker *').evaluateAll(nodes => nodes.forEach(node => { node.scrollTop = 0; }));
            await screenshot(page, info, `recover-${state.name}-before-${size}`);
            expect(await layoutProblems(page)).toEqual([]);
            await drawer.locator('.bk-cast-picker-row').first().evaluate(node => node.scrollIntoView({ block: 'center' }));
            await settle(page);
            await screenshot(page, info, `recover-${state.name}-list-${size}`);
            // Looking at the list puts nothing right yet, and saves nothing: a save waits up to two seconds.
            await page.waitForTimeout(2500);
            expect(saves, 'opening the list saves nothing').toEqual([]);
            await expect(page.locator(`${BUILDER} .bk-bld-job-alert`)).toHaveText(state.says);

            state.mend?.(folder);
            await state.fix(async (key, on) => {
                const box = row(key).locator('input');
                await expect(box).toBeEnabled();
                await press(page, row(key).locator('.bk-cast-picker-option'), phone);
                // A card that is no longer in the library leaves the list once it is taken out.
                await expect(row(key).locator('input:checked')).toHaveCount(on ? 1 : 0);
                await expect(page.locator(`${BUILDER} .bk-bld-save`)).toHaveText('Saved', { timeout: 15000 });
            });
            await expect(note, 'what was put right is no longer asked for').toBeHidden();
            await expect(page.locator(`${BUILDER} .bk-bld-job-alert`), 'nor does the bar still ask for it').toHaveText('');
            // Whoever comes back is a main character again, and the list says so.
            for (const picked of await drawer.locator('.bk-cast-picker-row.is-selected').all()) {
                await expect(picked.locator('.bk-cast-role-toggle')).toHaveText('Main character');
            }
            await section.evaluate(node => node.scrollIntoView({ block: 'start' }));
            await settle(page);
            await screenshot(page, info, `recover-${state.name}-after-${size}`);
            expect(await layoutProblems(page)).toEqual([]);

            await expect(play).toHaveText('Play');
            await press(page, play, phone);
            await expect(page.locator(BUILDER)).toHaveCount(0, { timeout: 15000 });
            await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        });
    }

    test(`A third invited character brings a warning, and Play still goes ahead, on ${size}`, async ({ app }, info) => {
        test.setTimeout(120000);
        const { page } = await openAccount(app, { phone });
        const folder = path.join(app.dataRoot, 'default-user', 'characters');
        const title = 'Supper with company';
        await invited(page, folder, title, ['mira.png', 'jade.png']);
        fs.writeFileSync(path.join(folder, 'orla.png'), makeCharacterPng(CARDS['orla.png']));

        await openKamige(page);
        await openBuild(page, title, phone);
        await openTab(page, 'brief', phone);
        const drawer = page.locator(`${BUILDER} [data-bk-bld-bring="cast"]`);
        await press(page, drawer.locator('summary'), phone);
        const row = drawer.locator('[data-cast-key="orla.png"]');
        await expect(row.locator('input')).toBeEnabled();
        const warning = drawer.locator('.bk-cast-large-warn');
        await expect(drawer.locator('.is-selected')).toHaveCount(2);
        await expect(warning).toBeHidden();

        const words = 'Large cast (3 invited characters): best with a state-of-the-art model and significantly raises prompt token cost, which grows with everybody you invite.';
        await press(page, row.locator('.bk-cast-picker-option'), phone);
        await expect(warning).toHaveText(words);
        await expect(warning).toHaveAttribute('role', 'status');
        // She comes in as a guest, and counts the same as a main character.
        const role = row.locator('.bk-cast-role-toggle');
        await expect(role).toHaveText('Guest');
        await press(page, role, phone);
        await expect(role).toHaveText('Main character');
        await expect(warning).toHaveText(words);
        await expect(page.locator(`${BUILDER} .bk-bld-save`)).toHaveText('Saved', { timeout: 15000 });
        await warning.evaluate(node => node.scrollIntoView({ block: 'center' }));
        await settle(page);
        await screenshot(page, info, `invite-warning-${size}`);
        expect(await layoutProblems(page)).toEqual([]);

        const play = page.locator(`${BUILDER} .bk-bld-primary`);
        await press(page, play, phone);
        await expect(page.locator(BUILDER)).toHaveCount(0, { timeout: 15000 });
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
        await goToSetupStep(page, 'terms', phone);
        const terms = page.locator(`${ROOT} .bk-setup-large-cast-warn`);
        await expect(terms).toBeVisible();
        await expect(terms).toHaveText(words);
        await screenshot(page, info, `invite-warning-setup-${size}`);
    });
}
