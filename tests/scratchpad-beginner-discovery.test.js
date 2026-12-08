import { describe, expect, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = relative => readFileSync(path.join(repoRoot, relative), 'utf8');

const homeTemplate = read('public/scripts/templates/welcomePanelOnboarding.html');
const helpTemplate = read('public/scripts/templates/help.html');
const welcomeSource = read('public/scripts/welcome-screen.js');
const scratchpadSource = read('public/scripts/scratchpad/index.js');
const shellSource = read('public/scripts/neconyan-tabs.js');
const slashCommandsSource = read('public/scripts/slash-commands.js');
const startupTemplatesSource = read('public/scripts/startup-templates.js');
const englishCatalogue = JSON.parse(read('public/locales/neconyan/en.json'));
const manifest = JSON.parse(read('default/content/assistants/manifest.json'));

function sliceFunction(source, signature) {
    const start = source.indexOf(signature);
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf('\n}\n', start);
    return source.slice(start, end + 2);
}

describe('Scratchpad is easy to find for a beginner question', () => {
    test('Home lists Ask in Scratchpad with its helper line in the action stack', () => {
        const actions = homeTemplate.slice(homeTemplate.indexOf('neconyan-home-actions'), homeTemplate.indexOf('neconyan-assistant-picker'));
        expect(actions).toContain('data-action="open-scratchpad"');
        expect(actions).toContain('<span>Ask in Scratchpad<small>Ask about Neconyan or any everyday question. No character or story needed.</small></span>');
        expect(actions.indexOf('data-action="open-scratchpad"')).toBeLessThan(actions.indexOf('data-action="open-tab" data-action-value="left:api"'));
    });

    test('Choose an assistant recommends Scratchpad and gives every row a shortcut beside its open button', () => {
        expect(homeTemplate).toContain('Scratchpad is the quickest place to ask them any Neconyan or everyday question.');
        const row = homeTemplate.slice(homeTemplate.indexOf('<article class="neconyan-assistant-row'), homeTemplate.indexOf('</article>'));
        const actions = row.slice(row.indexOf('<div class="neconyan-assistant-actions">'));
        expect(actions).toContain('data-assistant-scratchpad aria-label="Ask {{name}} in Scratchpad"');
        expect(actions).toContain('data-assistant-open disabled');
        expect(actions.indexOf('data-assistant-scratchpad')).toBeLessThan(actions.indexOf('data-assistant-open'));
    });

    test('the startup copy of the Home and help templates matches the source', () => {
        execFileSync(process.execPath, ['scripts/build-startup-templates.js', '--check'], { cwd: repoRoot });
        expect(startupTemplatesSource).toContain('data-assistant-scratchpad');
        expect(startupTemplatesSource).toContain('data-neconyan-help-action');
        expect(welcomeSource).toContain('welcomePanelOnboarding.html?v=20261208-scratchpad-discovery');
    });

    test('Home actions and the assistant shortcut open General Scratchpad with the right assistant', async () => {
        const calls = [];
        const context = vm.createContext({ openScratchpadFromWelcome: async assistant => calls.push(assistant) });
        const handler = sliceFunction(welcomeSource, 'async function handleWelcomeAction(');
        vm.runInContext(handler, context);
        await context.handleWelcomeAction({ dataset: { action: 'open-scratchpad' } });
        await context.handleWelcomeAction({ dataset: { action: 'open-scratchpad', actionValue: 'taro' } });
        expect(calls).toEqual(['', 'taro']);
        expect(welcomeSource).toContain('row.querySelector(\'[data-assistant-scratchpad]\')?.addEventListener(\'click\', () => void openScratchpadFromWelcome(row.dataset.assistantPersonality));');
        const opener = sliceFunction(welcomeSource, 'async function openScratchpadFromWelcome(');
        expect(opener).toContain('await openScratchpad({ assistant });');
        expect(opener).toContain('Scratchpad could not open. Try reloading the page.');
    });

    test('a requested assistant is applied after the session list loads and leaves round tables alone', () => {
        const open = sliceFunction(scratchpadSource, 'export async function openScratchpad(');
        expect(open).toContain('assistant = \'\'');
        const reload = open.indexOf('await reload();');
        const choose = open.indexOf('await chooseAssistant(assistant);');
        expect(reload).toBeGreaterThan(-1);
        expect(choose).toBeGreaterThan(reload);
        expect(open).toContain('ASSISTANTS.some(item => item.id === assistant)');
        expect(open).toContain('!activeSession()?.settings.roundTable');
    });

    test('the rail keeps its Scratchpad label and explains it in the tooltip', () => {
        expect(welcomeSource).toContain('[\'scratchpad\', \'Scratchpad\', \'fa-clipboard-list\']');
        expect(welcomeSource).toContain('scratchpadRailButton.title = t`Scratchpad: ask Miso, Taro or Nori about Neconyan or any everyday question.`;');
    });

    test('Global Search finds Scratchpad for question words', () => {
        const entry = shellSource.match(/\{ route: 'scratchpad',[^\n]*\},/);
        expect(entry).not.toBeNull();
        const page = new Function(`return ${entry[0].replace(/,$/, '')};`)();
        expect(page.label).toBe('Scratchpad');
        expect(page.description).toBe('Ask Miso, Taro or Nori about Neconyan or any everyday question, with or without a chat.');
        for (const keyword of ['ask', 'question', 'questions', 'help', 'how do i', 'assistant', 'general', 'everyday', 'scratch pad']) {
            expect(page.keywords).toContain(keyword);
        }
    });

    test('both tours end by pointing to Scratchpad with a button', () => {
        for (const name of ['WELCOME_TUTORIAL_STEPS', 'SIMPLE_TUTORIAL_STEPS']) {
            const steps = welcomeSource.match(new RegExp(`const ${name} = Object\\.freeze\\(\\[[\\s\\S]*?\\n\\]\\);`))[0];
            const last = vm.runInNewContext(`${steps}\n${name}[${name}.length - 1]`);
            expect(last.ending).toBe(true);
            expect(last.body).toContain('Ask us in **Scratchpad**');
            expect(last.actions).toEqual([{ label: 'Ask in Scratchpad', type: 'open-scratchpad' }]);
        }
        expect(welcomeSource).not.toMatch(/data-home-tour|embedded-tour/);
        expect(homeTemplate).toContain('Replay First paws tour');
    });

    test('the /? help guide ends with a direct Scratchpad button that opens General Scratchpad', () => {
        const footer = helpTemplate.slice(helpTemplate.indexOf('<p class="necoHelpFooter">'));
        expect(footer).toContain('Rather ask? Scratchpad is the quickest place to ask Miso, Taro or Nori');
        expect(footer).toContain('data-neconyan-help-action="scratchpad"');
        const start = slashCommandsSource.indexOf('[data-neconyan-help-action="scratchpad"]');
        expect(start).toBeGreaterThan(-1);
        const handler = slashCommandsSource.slice(start, start + 500);
        expect(handler).toContain('await import(\'./scratchpad/index.js\')');
        expect(handler).toContain('await openScratchpad();');
        expect(handler).toContain('Scratchpad could not open. Try reloading the page.');
    });

    test('General Scratchpad explains itself and offers beginner chips', () => {
        expect(scratchpadSource).toContain('class: \'scratchpad-source-hint\', hidden: true, text: t`Ask about Neconyan or any everyday question.`');
        expect(scratchpadSource).toContain('app.el.sourceHint.hidden = app.source?.kind !== \'general\';');
        expect(scratchpadSource).toContain('t`Ask ${names} anything. Nothing you write here goes into the story.`');
        expect(scratchpadSource).toContain('t`Ask how to do something in Neconyan, get help with an everyday question, talk through ideas or create a character.');
        const prompts = sliceFunction(scratchpadSource, 'function quickPrompts(');
        const general = prompts.slice(prompts.indexOf('general'));
        const labels = [...general.matchAll(/label: t`([^`]+)`/g)].map(match => match[1]).slice(0, 5);
        expect(labels).toEqual(['How do I…', 'Everyday question', 'Brainstorm', 'Help me decide', 'Create a character']);
    });

    test('Scratchpad uses the same assistant roles as Home', () => {
        const roles = sliceFunction(scratchpadSource, 'function assistantRole(');
        expect(manifest.personalities.map(item => item.id)).toEqual(['miso', 'taro', 'nori']);
        for (const assistant of manifest.personalities) {
            expect(roles).toContain(`t\`${assistant.role}\``);
        }
        expect(roles).not.toMatch(/Cheerful guide|Careful troubleshooter|Playful writing partner/);
    });

    test('every new English caption is in the catalogue', () => {
        for (const key of [
            'Ask in Scratchpad',
            'Ask about Neconyan or any everyday question. No character or story needed.',
            'Ask about Neconyan or any everyday question.',
            'Scratchpad: ask Miso, Taro or Nori about Neconyan or any everyday question.',
            'Ask Miso, Taro or Nori about Neconyan or any everyday question, with or without a chat.',
            'How do I…',
            'Everyday question',
        ]) {
            expect(englishCatalogue[key]).toBe(key);
        }
    });
});
