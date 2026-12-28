/* global document, window */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves } from './chat-scroll-regression-helpers.js';
import { LOGS } from './quest-log-card-helpers.js';

test.use({ serviceWorkers: 'block' });

test('Companion notes keep a card\'s styling, Markdown and the HTML cleaning', async ({ page }) => {
    test.setTimeout(90000);
    await isolateSettingsSaves(page, settings => {
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
    });
    await page.goto('/');
    await page.waitForFunction(() => window.NeconyanShell && document.body.classList.contains('neconyan-rail-ready'));
    await expect(page.locator('#ica--run-status')).not.toHaveText('Loading your agents...');

    const notes = await page.evaluate(async log => {
        const dir = '/scripts/extensions/in-chat-agents/';
        const store = await import(`${dir}agent-store.js`);
        const { formatCompanionContent } = await import(`${dir}companion/companion-ui.js`);
        const [index, bundles] = await Promise.all(['index.json', 'regex-bundles.json'].map(file => fetch(`${dir}templates/${file}`).then(response => response.json())));
        const template = name => index.find(item => item.id === name);
        const drawn = {};
        const draw = async (name, agent, content) => {
            await store.saveAgent({ ...agent, id: 'note-styling', enabled: true });
            drawn[name] = formatCompanionContent('note-styling', { status: 'done', content, format: 'markdown', agentName: 'Note' }, null);
        };
        const quests = template('tpl-quest-log');
        const plain = { ...quests, regexScripts: [] };
        const starred = '<style>.lamp[class*="on"] .glow[class*="warm"]{color:rgb(1, 2, 3)}</style>';
        await draw('quest', { ...quests, regexScripts: bundles[quests.id] }, log);
        await draw('starred', plain, `Before *it* <span class="lamp on">${starred}<b class="glow warm">lit</b></span>`);
        await draw('text', plain, '*slanted* and **bold** with `a * b _ c`\n\n- one\n- *two*');
        await draw('fence', plain, '```\n<style>.a *{color:red} .b *{}</style>\n*kept as typed*\n```');
        await draw('inline', plain, 'Type `<style>*{}</style>` here, *really*.');
        await draw('lookalike', plain, 'nnstyle0x stays <style>.a{color:red}</style> and so does nnstyle1x');
        await draw('unsafe', plain, '<style>@import url("https://evil.example/a.css");.a{background:url(https://evil.example/x.png)}</style><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">x</a><style>.a{}</sty<b>le><img src=x onerror=alert(2)></style>');
        await store.deleteAgent('note-styling');
        return drawn;
    }, LOGS.thirteen.text);

    const styling = html => [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(match => match[1]).join('\n');
    expect(styling(notes.quest)).toContain('data-ql');
    expect(styling(notes.quest)).not.toMatch(/<\/?(?:em|strong)>|CSS ERROR/);
    expect(styling(notes.starred)).toMatch(/class\*="?on"?\][\s\S]*class\*="?warm"?\]/);
    expect(notes.starred).toContain('<em>it</em>');
    expect(notes.text).toMatch(/<em>slanted<\/em> and <strong>bold<\/strong> with <code>a \* b _ c<\/code>/);
    expect(notes.text).toMatch(/<li>[\s\S]*<em>two<\/em>/);
    expect(notes.fence).toContain('&lt;style&gt;.a *{color:red} .b *{}&lt;/style&gt;\n*kept as typed*');
    expect(notes.inline).toMatch(/<code>&lt;style&gt;\*\{\}&lt;\/style&gt;<\/code> here, <em>really<\/em>/);
    expect(notes.lookalike.replace(/<style[\s\S]*?<\/style>/g, '')).toMatch(/nnstyle0x stays[\s\S]*nnstyle1x/);
    expect(styling(notes.lookalike)).toContain('color');
    expect(notes.unsafe).not.toMatch(/<script|onerror=|javascript:|@import|evil\.example/i);
});
