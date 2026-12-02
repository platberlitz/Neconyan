/* global localStorage */
import fs from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { createCreatorDraft } from '../public/scripts/creator/model.js';

const preferences = {
    style: 'custom',
    writing: {
        prompts: { director: 'Account director.', grounded: 'Account grounded prose.', macros: 'Account macro guidance.' },
        connection: { profile: 'durable', fallbacks: ['durable'], maxTokens: 2048, prefill: 'Account prefill.', partialPrefill: '', stream: true },
        targets: { characterWords: '500', greetingWords: '200', greetingCount: '2', tense: 'present', pov: 'third' },
        nsfw: { enabled: true, instruction: 'Account optional guidance.', fetishes: '' },
        formatInstruction: 'Account custom format.', plistDestination: 'depth_prompt',
        askQuestionsFirst: true, dossierFields: ['description', 'personality'],
        userInstructions: 'Account custom instructions.', mode: 'custom', custom: 'Account prose rules.',
    },
    portraitGuidelines: 'Account watercolour guidelines.', portraitSupportsNegative: true, creator: 'Account author',
};

function privateDraft(id, name) {
    const draft = createCreatorDraft({ id, card: {
        spec: 'chara_card_v3', spec_version: '3.0',
        data: { name, creator: 'Old draft author', description: `${name} description.`,
            system_prompt: `${name} public system prompt.`, extensions: { retained: { custom: 'untouched' } } },
    } });
    Object.assign(draft, { dossier: `${name} private dossier.`, privateNotes: `${name} private notes.`,
        portraitPrompt: `${name} portrait.`, portraitNegativePrompt: `${name} negative portrait.`,
        portraitGuidelines: 'Old draft guidelines.', portraitSupportsNegative: true, style: 'alichat',
        writing: { prompts: { grounded: 'Old draft grounded prose.' }, userInstructions: 'Old draft instructions.',
            connection: { stream: true }, nsfw: { enabled: true }, askQuestionsFirst: true, privateRequest: `${name} private request.` } });
    return draft;
}

async function openCatelier(page) {
    await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    await page.locator('#sb_character_tab_creator').click();
    return page.locator('#sb_character_creator_panel');
}

async function currentDraft(page) {
    // The local recovery copy is stored packed, with repeated lorebook text written once.
    return page.evaluate(async () => {
        const { unpackCreatorDraft } = await import('/scripts/creator/draft-pack.js');
        return unpackCreatorDraft(JSON.parse(localStorage.getItem('neconyan.creator.recovery:default-user')).draft);
    });
}

async function savedPreferences(account) {
    return JSON.parse((await account.post('/api/settings/get')).settings).extension_settings.neconyan_creator;
}

test('Catelier builds complete localisation captions while keeping named draft and collaborator data raw', async ({ app }) => {
    const account = await app.account();
    const named = privateDraft('caption-fixture-named', 'Cat Maid');
    named.interview = { turns: [], assistants: [
        { id: 'named-helper', name: 'Cat Maid', instructions: 'Read the draft.', examples: '' },
        { id: 'unnamed-helper', name: '', instructions: 'Read the draft.', examples: '' },
    ] };
    const unnamed = privateDraft('caption-fixture-unnamed', '');
    const explicitFallbackSpelling = privateDraft('caption-fixture-explicit-name', 'Untitled character');
    for (const draft of [named, unnamed, explicitFallbackSpelling]) {
        const saved = await account.context.request.post('/api/creator/save', {
            headers: { ...account.headers, 'X-Neconyan-Account': 'default-user' }, data: { draft, expectedRevision: null },
        });
        expect(saved.ok(), await saved.text()).toBe(true);
    }
    const page = await account.open({ workspace: false });
    await page.evaluate(async () => {
        const { addLocaleData, getCurrentLocale } = await import('/scripts/i18n.js');
        addLocaleData(getCurrentLocale(), {
            'Cat Maid': 'An incorrect second translation',
            'Untitled character': 'Fixture display fallback',
            'scoped.creator.discard_named': 'Fixture discard [${0}]',
            'scoped.creator.discard_untitled': 'Fixture discard untitled',
            'scoped.creator.recover_named': 'Fixture recover [${0}]',
            'scoped.creator.recover_untitled': 'Fixture recover untitled',
            'scoped.creator.reset_director': 'Fixture reset director',
            'scoped.creator.reset_grounded': 'Fixture reset grounded',
            'scoped.creator.reset_macros': 'Fixture reset macros',
            'scoped.creator.add_alt_greetings': 'Fixture add alternate greetings',
            'scoped.creator.add_group_greetings': 'Fixture add group greetings',
            'scoped.creator.add_tags': 'Fixture add tags',
            'scoped.creator.ask_collaborator_named': 'Fixture ask [${0}]',
            'scoped.creator.ask_collaborator_unnamed': 'Fixture ask unnamed',
            'scoped.creator.edit_collaborator_named': 'Fixture edit [${0}]',
            'scoped.creator.edit_collaborator_unnamed': 'Fixture edit unnamed',
        });
    });
    const creator = await openCatelier(page);
    await expect(creator.getByRole('button', { name: 'Fixture discard [Cat Maid]', exact: true })).toBeVisible();
    await expect(creator.getByRole('button', { name: 'Fixture discard untitled', exact: true })).toBeVisible();
    await expect(creator.getByRole('button', { name: 'Fixture discard [Untitled character]', exact: true })).toBeVisible();
    await creator.locator('.creator-draft-list').getByRole('button', { name: 'Fixture display fallback', exact: true }).click();
    await creator.getByRole('button', { name: 'Drafts', exact: true }).click();
    await expect(creator.getByRole('button', { name: 'Fixture recover untitled', exact: true })).toBeVisible();
    await creator.locator('.creator-draft-list').getByRole('button', { name: 'Cat Maid', exact: true }).click();
    await creator.getByRole('button', { name: 'Drafts', exact: true }).click();
    await expect(creator.getByRole('button', { name: 'Fixture recover [Cat Maid]', exact: true })).toBeVisible();
    await creator.getByRole('button', { name: 'Fixture recover [Cat Maid]', exact: true }).click();
    await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
    for (const title of ['Fixture reset director', 'Fixture reset grounded', 'Fixture reset macros']) {
        await expect(creator.getByRole('button', { name: title, exact: true })).toHaveAttribute('title', title);
    }
    await creator.getByRole('button', { name: 'Greetings & examples', exact: true }).click();
    await expect(creator.getByRole('button', { name: 'Fixture add alternate greetings', exact: true })).toBeVisible();
    await expect(creator.getByRole('button', { name: 'Fixture add group greetings', exact: true })).toBeVisible();
    await creator.getByRole('button', { name: 'Details', exact: true }).click();
    await expect(creator.getByRole('button', { name: 'Fixture add tags', exact: true })).toBeVisible();
    await creator.getByRole('button', { name: 'Interview', exact: true }).click();
    const collaborators = creator.locator('.creator-collaborator-list');
    await expect(collaborators.getByRole('button', { name: 'Fixture ask [Cat Maid]', exact: true })).toBeVisible();
    await expect(collaborators.getByRole('button', { name: 'Fixture ask unnamed', exact: true })).toBeVisible();
    await expect(collaborators.getByText('Fixture edit [Cat Maid]', { exact: true })).toBeVisible();
    await expect(collaborators.getByText('Fixture edit unnamed', { exact: true })).toBeVisible();
});

function sharedValues(draft) {
    return { style: draft.style, writing: Object.fromEntries(Object.keys(preferences.writing).map(key => [key, draft.writing[key]])),
        portraitGuidelines: draft.portraitGuidelines, portraitSupportsNegative: draft.portraitSupportsNegative, creator: draft.card.data.creator };
}

for (const phone of [true, false]) {
    test(`Catelier shares account settings without sharing private draft content on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone, configureSettings(saved) {
            saved.extension_settings.neconyan_creator = structuredClone(preferences);
        } });
        const oldDraft = privateDraft('legacy-mira', 'Legacy Mira');
        const response = await account.context.request.post('/api/creator/save', {
            headers: { ...account.headers, 'X-Neconyan-Account': 'default-user' }, data: { draft: oldDraft, expectedRevision: null },
        });
        expect(response.ok(), await response.text()).toBe(true);
        const page = await account.open({ workspace: false });
        let creator = await openCatelier(page);
        await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
        await expect(creator.getByLabel('Display name', { exact: true })).toBeVisible();
        expect(sharedValues(await currentDraft(page))).toEqual(preferences);
        await creator.getByLabel('Display name', { exact: true }).fill('New Mira');
        await creator.getByLabel('Description', { exact: true }).fill('Only the new draft description.');
        await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
        await expect(creator.getByLabel('Stream live output', { exact: true })).toBeChecked();
        await creator.getByLabel('Stream live output', { exact: true }).uncheck();
        await creator.getByLabel('Connection profile', { exact: true }).selectOption('');
        await creator.getByLabel('Prefill', { exact: true }).fill('');
        await creator.getByLabel('Description & personality words', { exact: true }).fill('');
        await creator.getByRole('button', { name: 'Off', exact: true }).click();
        await creator.getByLabel('Director prompt', { exact: true }).fill('');
        await creator.getByLabel('Grounded prose prompt', { exact: true }).fill('');
        const instructions = creator.getByLabel('Custom user instructions', { exact: true });
        await expect(instructions).toHaveValue(preferences.writing.userInstructions);
        expect(await instructions.evaluate(node => node.closest('.creator-field').previousElementSibling.querySelector('label')?.textContent)).toBe('Grounded prose prompt');
        await instructions.fill('');
        await creator.getByRole('button', { name: 'Writing partner', exact: true }).click();
        await expect(creator.getByLabel('Ask questions first', { exact: true })).toBeChecked();
        await creator.getByLabel('Ask questions first', { exact: true }).uncheck();
        await creator.getByLabel('My prose rules', { exact: true }).fill('');
        await creator.getByRole('button', { name: 'Portrait', exact: true }).click();
        await creator.getByLabel('Image prompt guidelines (optional)', { exact: true }).fill('');
        await expect(creator.getByLabel('Image provider supports negative prompts', { exact: true })).toBeChecked();
        await creator.getByLabel('Image provider supports negative prompts', { exact: true }).uncheck();
        await creator.getByRole('button', { name: 'Details', exact: true }).click();
        await creator.getByLabel('Creator', { exact: true }).fill('Shared current author');
        await creator.getByRole('button', { name: 'Identity', exact: true }).click();
        await creator.getByRole('radio', { name: 'Natural description', exact: true }).check();

        const expected = structuredClone(preferences);
        expected.style = 'plain';
        Object.assign(expected.writing.connection, { stream: false, profile: '', prefill: '' });
        expected.writing.targets.characterWords = '';
        expected.writing.nsfw.enabled = false;
        Object.assign(expected.writing.prompts, { director: '', grounded: '' });
        Object.assign(expected.writing, { userInstructions: '', askQuestionsFirst: false, custom: '' });
        Object.assign(expected, { portraitGuidelines: '', portraitSupportsNegative: false, creator: 'Shared current author' });
        await expect.poll(() => savedPreferences(account), { timeout: 20000 }).toEqual(expected);
        await creator.getByRole('button', { name: 'Undo', exact: true }).click();
        await expect(creator.getByLabel('Description', { exact: true })).toHaveValue('');
        expect(sharedValues(await currentDraft(page))).toEqual(expected);
        await creator.getByRole('button', { name: 'Redo', exact: true }).click();
        await expect(creator.getByLabel('Description', { exact: true })).toHaveValue('Only the new draft description.');
        expect(sharedValues(await currentDraft(page))).toEqual(expected);

        await creator.getByRole('button', { name: 'Drafts', exact: true }).click();
        await creator.locator('.creator-draft-list').getByRole('button', { name: 'Legacy Mira', exact: true }).click();
        await expect(creator.getByLabel('Display name', { exact: true })).toHaveValue('Legacy Mira');
        const opened = await currentDraft(page);
        expect(sharedValues(opened)).toEqual(expected);
        expect(opened.dossier).toBe(oldDraft.dossier);
        expect(opened.privateNotes).toBe(oldDraft.privateNotes);
        expect(opened.portraitPrompt).toBe(oldDraft.portraitPrompt);
        expect(opened.portraitNegativePrompt).toBe(oldDraft.portraitNegativePrompt);
        expect(opened.writing.privateRequest).toBe(oldDraft.writing.privateRequest);
        await expect(creator.getByLabel('Description', { exact: true })).toHaveValue(oldDraft.card.data.description);
        await creator.getByRole('button', { name: 'Prompts', exact: true }).click();
        await expect(creator.getByLabel('Custom user instructions', { exact: true })).toHaveCount(0);
        await expect(creator.getByLabel('Main prompt', { exact: true })).toHaveValue(oldDraft.card.data.system_prompt);
        await creator.getByRole('button', { name: 'Server requests', exact: true }).click();
        await expect(creator.locator('[data-creator-server-requests]')).toBeVisible();
        await expect(creator.getByRole('button', { name: 'Server requests', exact: true })).toHaveAttribute('aria-expanded', 'true');
        await creator.getByRole('button', { name: 'Server requests', exact: true }).click();
        await expect(creator.locator('[data-creator-server-requests]')).toHaveCount(0);
        await expect(creator.getByRole('button', { name: 'Server requests', exact: true })).toHaveAttribute('aria-expanded', 'false');

        await creator.getByRole('button', { name: 'Drafts', exact: true }).click();
        const restoredSource = privateDraft('backup-jun', 'Backup Jun');
        await creator.getByText('Restore a private draft backup', { exact: true }).locator('..').locator('input').setInputFiles({
            name: 'private-backup.json', mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify({ format: 'neconyan-creator-backup', version: 1, draft: restoredSource })),
        });
        await expect(creator.getByRole('heading', { name: 'Backup Jun', exact: true })).toBeVisible();
        const restored = await currentDraft(page);
        expect(restored.id).not.toBe(restoredSource.id);
        expect(sharedValues(restored)).toEqual(expected);
        expect(restored.dossier).toBe(restoredSource.dossier);
        expect(restored.privateNotes).toBe(restoredSource.privateNotes);
        expect(restored.writing.privateRequest).toBe(restoredSource.writing.privateRequest);
        await creator.getByRole('button', { name: 'Preview & export', exact: true }).click();
        const downloadEvent = page.waitForEvent('download');
        await creator.getByRole('button', { name: 'Download character JSON', exact: true }).click();
        const download = await downloadEvent;
        const exported = JSON.parse(await fs.readFile(await download.path(), 'utf8'));
        expect(exported.spec).toBe('chara_card_v3');
        expect(exported.data.creator).toBe('Shared current author');
        expect(exported.data.extensions.retained).toEqual({ custom: 'untouched' });
        expect(JSON.stringify(exported)).not.toContain('private');
        expect(JSON.stringify(exported)).not.toContain('Account director.');
        expect(JSON.stringify(await savedPreferences(account))).not.toContain('private');

        await page.reload();
        creator = await openCatelier(page);
        await creator.getByRole('button', { name: 'Recover Backup Jun', exact: true }).click();
        expect(sharedValues(await currentDraft(page))).toEqual(expected);
        await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
        await expect(creator.getByLabel('Stream live output', { exact: true })).not.toBeChecked();
        await expect(creator.getByLabel('Grounded prose prompt', { exact: true })).toHaveValue('');
        await expect(creator.getByLabel('Custom user instructions', { exact: true })).toHaveValue('');
        await expect(creator.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await creator.getByRole('button', { name: 'Drafts', exact: true }).click();
        await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
        await expect(creator.getByLabel('Display name', { exact: true })).toHaveValue('');
        const fresh = await currentDraft(page);
        expect(sharedValues(fresh)).toEqual(expected);
        expect(fresh.card.data.description).toBe('');
        expect(fresh.dossier).toBe('');
        expect(fresh.privateNotes).toBe('');
        expect(fresh.portraitPrompt).toBeUndefined();
        expect(fresh.writing.privateRequest).toBeUndefined();
    });

    test(`Catelier shares the creator chosen in a library comparison on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(120000);
        const account = await app.account({ phone, configureSettings(saved) {
            saved.extension_settings.neconyan_creator = structuredClone(preferences);
        } });
        const draft = privateDraft('compare-mira', 'Compare Mira');
        Object.assign(draft.source, { avatar: account.avatar, revision: 'original-library-revision' });
        // The draft changed the author it imported, so the library's new author is a real conflict to resolve.
        draft.source.original.data.creator = 'Library author when imported';
        const response = await account.context.request.post('/api/creator/save', {
            headers: { ...account.headers, 'X-Neconyan-Account': 'default-user' }, data: { draft, expectedRevision: null },
        });
        expect(response.ok(), await response.text()).toBe(true);
        const remoteCard = structuredClone(draft.card);
        remoteCard.data.creator = 'Creator chosen from library';
        const page = await account.open({ workspace: false });
        await page.route('**/api/creator/character', route => route.fulfill({ json: {
            owner: 'default-user', avatar: account.avatar, revision: 'changed-library-revision', card: remoteCard, extraBooks: [],
        } }));
        const creator = await openCatelier(page);
        await creator.locator('.creator-draft-list').getByRole('button', { name: 'Compare Mira', exact: true }).click();
        await creator.getByRole('button', { name: 'Details', exact: true }).click();
        // A card from the library keeps its own author rather than the account's Creator name.
        await expect(creator.getByLabel('Creator', { exact: true })).toHaveValue(draft.card.data.creator);
        await creator.getByRole('button', { name: 'Review & save', exact: true }).click();
        await creator.getByRole('button', { name: 'Compare with library', exact: true }).click();
        const conflict = creator.locator('.creator-review-item').filter({ has: page.getByRole('heading', { name: 'data / creator', exact: true }) });
        await conflict.getByRole('radio', { name: 'Keep library', exact: true }).check();
        await creator.getByRole('button', { name: 'Apply comparison to draft', exact: true }).click();
        await expect(creator.getByLabel('Creator', { exact: true })).toHaveValue(remoteCard.data.creator);
        await expect.poll(async () => (await savedPreferences(account)).creator, { timeout: 20000 }).toBe(remoteCard.data.creator);
        await creator.getByRole('button', { name: 'Undo', exact: true }).click();
        await expect(creator.getByLabel('Creator', { exact: true })).toHaveValue(draft.card.data.creator);
        expect((await savedPreferences(account)).creator).toBe(remoteCard.data.creator);
        await creator.getByRole('button', { name: 'Drafts', exact: true }).click();
        await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
        await creator.getByRole('button', { name: 'Details', exact: true }).click();
        await expect(creator.getByLabel('Creator', { exact: true })).toHaveValue(remoteCard.data.creator);
        expect((await currentDraft(page)).privateNotes).toBe('');
    });
}

test('M136-B Catelier preserves colliding interview names and canonical macro inputs while translating controls', async ({ app }) => {
    test.setTimeout(180000);
    const account = await app.account({ configureSettings(saved) {
        saved.extension_settings.neconyan_creator = structuredClone(preferences);
        Object.assign(saved.extension_settings.neconyan_creator.writing.connection, { stream: false, prefill: '' });
    } });
    const name = 'Interviewer';
    const authored = '$& <b>Recap</b>';
    const draft = privateDraft('interview-captions', name);
    draft.interview = { defaultsAdded: true, assistants: [{ id: 'peer', name, instructions: 'Be brief.' }], turns: [
        { id: 'old-q', speaker: name, text: authored }, { id: 'old-a', speaker: 'character', text: authored },
    ] };
    draft.notebookSources = [{ title: authored }];
    draft.books = [{ id: 'lore-fixture', name: 'Fixture book', mode: 'copy', data: { entries: {
        0: { uid: 0, comment: authored, content: 'Keep.', key: [], disable: true, agentBlacklisted: true },
        1: { uid: 1, comment: '', content: 'Keep.', key: [], disable: false, agentBlacklisted: false },
    } } }];
    const saved = await account.context.request.post('/api/creator/save', {
        headers: { ...account.headers, 'X-Neconyan-Account': 'default-user' }, data: { draft, expectedRevision: null },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    app.provider.mode.reply = () => ({ choices: [{ message: { role: 'assistant', content: authored } }] });
    const page = await account.open({ workspace: false });
    await page.evaluate(async () => {
        const { addLocaleData, getCurrentLocale } = await import('/scripts/i18n.js');
        addLocaleData(getCurrentLocale(), { Description: 'fixture description', Interviewer: 'wrong speaker',
            'scoped.creator.generate_field': '[${0}] generate', 'scoped.creator.interview_questioner': 'fixture interviewer',
            'scoped.creator.connection_fallback': '#${0} fallback', 'scoped.creator.imported_notebook': '[${0}] source',
            'scoped.creator.lore_disabled_protected': '[${0}] protected off', 'scoped.creator.lore_entry': 'entry#${0}',
            'scoped.creator.agent_order': '[${0}] order', 'scoped.character_folders.story_setting': 'fictional world' });
    });
    const creator = await openCatelier(page);
    await creator.locator('.creator-draft-list').getByRole('button', { name, exact: true }).click();
    await expect(creator.getByRole('button', { name: '[fixture description] generate', exact: true })).toBeVisible();
    await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
    await expect(creator.getByRole('combobox', { name: '#1 fallback' })).toHaveValue('durable');
    await expect(creator.getByText('#1 fallback', { exact: true })).toBeVisible();
    await creator.getByRole('button', { name: 'Interview', exact: true }).click();
    const transcript = creator.locator('.creator-interview');
    await expect(transcript.locator('h4')).toHaveText(['fixture interviewer', name]);
    await creator.getByRole('textbox', { name: 'Ask or direct the conversation', exact: true }).fill('Question for the collaborator.');
    await creator.getByRole('button', { name: 'Ask Interviewer', exact: true }).click();
    await expect(transcript.locator('h4')).toHaveText(['fixture interviewer', name, 'fixture interviewer', name], { timeout: 60000 });
    await expect(transcript.locator('.creator-interview-text').last()).toHaveText(authored);
    await expect(transcript.locator('b')).toHaveCount(0);
    const turns = (await currentDraft(page)).interview.turns;
    expect(turns.map(turn => turn.speaker)).toEqual([name, 'character', name, name]);
    await creator.getByRole('button', { name: 'Macros & pronouns', exact: true }).click();
    await expect(creator.getByRole('textbox', { name: 'Example user name', exact: true })).toHaveValue(name);
    const preview = page.waitForRequest(req => req.url().endsWith('/api/creator/macro-preview'));
    await creator.getByRole('button', { name: 'Preview built-in macros', exact: true }).click();
    expect((await preview).postDataJSON()).toMatchObject({ user: name, character: name, text: '{{char}} meets {{user}}.' });
    await creator.getByRole('button', { name: 'Notebook sources', exact: true }).click();
    await expect(creator.getByText(`[${authored}] source`, { exact: true })).toBeVisible();
    await creator.getByRole('button', { name: 'Lorebooks', exact: true }).click();
    await expect(creator.locator('.creator-lore-entry > summary')).toHaveText([`[${authored}] protected off`, 'entry#1']);
    await creator.getByRole('button', { name: 'Post-process with agents', exact: true }).click();
    const agent = creator.locator('.creator-agent-pill').first();
    const agentName = await agent.locator('.creator-choice-label').innerText();
    await agent.getByRole('checkbox').check();
    await expect(creator.locator('.creator-agent-order')).toHaveText(`[${agentName}] order`);
    await page.evaluate(async () => { void (await import('/scripts/neconyan-character-folders.js')).openOrganiser(); });
    const preset = page.locator('.neconyan-folder-ai select').first();
    await preset.selectOption('setting');
    await expect(preset.locator('option:checked')).toHaveText('fictional world');
    await expect(page.locator('.neconyan-folder-organiser-prompt')).toContainText('Sort each character by the world their story takes place in');
});
