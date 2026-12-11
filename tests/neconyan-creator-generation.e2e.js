import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

for (const phone of [false, true]) {
    test(`Catelier accepts interviewer examples with plain-text coverage on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone, activeConnection: true });
        const page = await account.open({ workspace: false });
        await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
        await page.locator('#sb_character_tab_creator').click();
        const creator = page.locator('#sb_character_creator_panel');
        await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
        await creator.getByRole('button', { name: 'Writing partner', exact: true }).click();
        await creator.getByLabel('What would you like to work on?', { exact: true }).fill('Write interviewer examples for a shipwright.');
        const choices = creator.getByRole('group', { name: 'Fields to propose', exact: true });
        await choices.getByRole('checkbox', { name: 'Description', exact: true }).uncheck();
        await choices.getByRole('checkbox', { name: 'Interviewer examples', exact: true }).check();
        const mes_example = 'Interviewer: What should {{user}} know?\n\nMira: "I repair ships."';
        const coverage = 'Added an interviewer exchange about her work and the {{user}} dynamic.';
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: JSON.stringify({ fields: { mes_example }, questions: [], coverage }) } }] };
        await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
        const proposal = creator.locator('.creator-proposal');
        await expect(proposal).toContainText('Written 1 of 1 steps. Ready to review.', { timeout: 30000 });
        await expect(proposal.getByText(coverage, { exact: true })).toBeVisible();
        await expect(proposal.getByRole('button', { name: 'Continue writing', exact: true })).toHaveCount(0);
        await proposal.getByRole('button', { name: 'Accept all fields', exact: true }).click();
        await creator.getByRole('button', { name: 'Greetings & examples', exact: true }).click();
        await expect(creator.getByLabel('Interviewer examples', { exact: true })).toHaveValue(mes_example);
    });

    test(`Creator generation, formats and collaborators on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone, activeConnection: true });
        const page = await account.open({ workspace: false });
        await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
        await page.locator('#sb_character_tab_creator').click();
        const creator = page.locator('#sb_character_creator_panel');
        await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
        await creator.getByRole('button', { name: 'Dossier', exact: true }).click();
        await creator.getByRole('button', { name: 'Convert dossier to card', exact: true }).click();
        await expect(creator.locator('.creator-conversion-status')).toContainText('dossier');
        await creator.getByLabel('Character dossier', { exact: true }).fill('Mira repairs ships with {{poss}} tools and seeks her sister.');
        await creator.getByRole('radio', { name: 'ALIchat', exact: true }).check();
        await expect(creator.getByRole('radio', { name: 'ALIchat', exact: true })).toBeChecked();
        await creator.locator('summary').filter({ hasText: 'Length, tense and style' }).click();
        await creator.getByRole('button', { name: 'Present tense', exact: true }).click();
        await creator.getByRole('button', { name: 'Third person', exact: true }).click();
        await creator.getByLabel('Description & personality words', { exact: true }).fill('2500-4000 interview');
        await creator.getByLabel('Greeting words', { exact: true }).fill('500 opening');
        await creator.getByLabel('Paragraph target', { exact: true }).fill('3-5 paragraphs');
        await creator.getByLabel('Description & personality tokens', { exact: true }).fill('~1200 tokens');
        await creator.getByRole('button', { name: 'On', exact: true }).click();
        await expect(creator.getByLabel('NSFW instructions for descriptions and greetings', { exact: true })).toHaveValue(/nipples, areolae and their colour/);
        await creator.getByLabel('Fetishes to focus on (greetings only)', { exact: true }).fill('body worship, oral sex');
        await page.screenshot({ path: `../screenshots/creator-formats-${phone ? 'phone' : 'desktop'}.png` });
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: JSON.stringify({ fields: { name: 'Mira', description: '<START>\nInterviewer: What do you do?\n{{char}}: I repair ships.' }, questions: [], coverage: ['Kept her occupation.'] }) } }] };
        await creator.getByRole('button', { name: 'Convert dossier to card', exact: true }).click();
        await expect(creator.locator('.creator-proposal')).toBeVisible({ timeout: 30000 });
        await expect(creator.getByRole('button', { name: 'Accept all fields', exact: true })).toBeVisible({ timeout: 60000 });
        // Partial fields are reviewable while later conversion steps are still running.
        // Finish those requests before accepting fields or changing the mock reply.
        await expect(creator).not.toHaveAttribute('aria-busy', 'true', { timeout: 60000 });
        expect(app.provider.calls.some(call => call.messages?.some(message => message.content?.includes('Selected writing format: ALIchat') && message.content?.includes('Description and personality length (word target: 2500-4000 interview') && message.content?.includes('word target: 500 opening') && message.content?.includes('NSFW instructions for descriptions and greetings') && message.content?.includes('Fetish focus for greetings only') && message.content?.includes('body worship, oral sex') && message.content?.includes('present tense outside dialogue quotes')))).toBe(true);
        await creator.getByRole('button', { name: 'Accept all fields', exact: true }).click();
        await creator.getByRole('button', { name: 'Identity', exact: true }).click();
        await expect(creator.getByLabel('Display name', { exact: true })).toHaveValue('Mira');
        await expect(creator.getByLabel('Description', { exact: true })).toHaveValue('<START>\nInterviewer: What do you do?\n{{char}}: I repair ships.');
        const expand = creator.getByRole('button', { name: 'Expand Description', exact: true });
        await expect(expand).toHaveText('');
        await expect(expand.locator('.fa-expand')).toHaveCount(1);
        const personality = creator.locator('.creator-field').filter({ has: page.getByRole('textbox', { name: 'Personality', exact: true }) });
        const lock = personality.getByRole('button', { name: 'Lock for AI', exact: true });
        await lock.scrollIntoViewIfNeeded();
        const position = () => creator.evaluate(host => {
            const values = [];
            for (let node = host; node; node = node.parentElement) values.push({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight });
            return values;
        });
        const before = await position();
        await lock.click();
        await expect(personality.getByRole('button', { name: 'Locked for AI', exact: true })).toBeVisible();
        const after = await position();
        // Saving can shorten the notice above the form. Preserve each scroll position
        // exactly, except where the browser must clamp it to the new bottom limit.
        expect(after.map(value => value.top), JSON.stringify({ before, after }))
            .toEqual(before.map((value, index) => Math.min(value.top, after[index].max)));
        await creator.getByRole('button', { name: 'Writing instructions', exact: true }).click();
        await creator.getByLabel('Custom user instructions', { exact: true }).fill('Write terse, precise sentences.');
        await creator.getByRole('button', { name: 'Identity', exact: true }).click();
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: JSON.stringify({ value: 'Mira repairs ships with {{poss}} tools.' }) } }] };
        await creator.getByRole('button', { name: 'Generate Description', exact: true }).click();
        await expect(creator.getByLabel('Generated suggestion', { exact: true })).toHaveValue('Mira repairs ships with {{poss}} tools.', { timeout: 30000 });
        await creator.getByRole('button', { name: 'Use suggestion', exact: true }).click();
        await expect(creator.getByLabel('Description', { exact: true })).toHaveValue('Mira repairs ships with {{poss}} tools.');
        expect(app.provider.calls.some(call => call.messages?.some(message => message.content?.includes('Write terse, precise sentences.')))).toBe(true);
        await page.screenshot({ path: `../screenshots/creator-generation-${phone ? 'phone' : 'desktop'}.png` });
        await creator.getByRole('button', { name: 'Interview', exact: true }).click();
        for (const name of ['Miso', 'Taro', 'Nori']) await expect(creator.getByRole('button', { name: `Ask ${name}`, exact: true })).toBeVisible();
        await creator.getByRole('button', { name: 'Add a character or assistant', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Add a new assistant', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Use a character card', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Add a new assistant', exact: true }).click();
        await page.getByLabel('Assistant name', { exact: true }).fill('Jun');
        await page.getByRole('textbox', { name: 'Personality', exact: true }).fill('A practical editor who checks continuity.');
        await page.getByRole('button', { name: 'Save assistant', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Use Jun', exact: true })).toBeDisabled();
        await page.getByRole('button', { name: 'Done', exact: true }).click();
        await expect(creator.getByRole('button', { name: 'Ask Jun', exact: true })).toBeVisible();
        await page.screenshot({ path: `../screenshots/creator-collaborators-${phone ? 'phone' : 'desktop'}.png` });
    });
}
