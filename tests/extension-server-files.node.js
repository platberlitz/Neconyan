import { test } from 'node:test';

// The server loads these extension files too. An import of the page's own code (i18n.js, for example) would stop it from starting.
const files = [
    'quick-reply/src/quick-reply-set-list.js',
    'tts/lib/text-prep.js',
    'third-party/Neconyan-Hopper/server/index.js',
    'third-party/Neconyan-Hopper/src/core.js',
    'third-party/Neconyan-Hopper/src/storage.js',
    'third-party/Neconyan-Hopper/src/storage-format.js',
    'third-party/Neconyan-Lorebook-Distiller/src/core.js',
    'third-party/Neconyan-PromptTags/src/preset-store.js',
    'third-party/Neconyan-PromptTags/src/settings.js',
    'third-party/Neconyan-Regex-Agent-Themes/src/display-labels.js',
    // Not loaded by the server, but Node tests load them.
    'third-party/Neconyan-BotSearcher/client/copy.js',
    'quick-reply/src/ui/ctx/MenuItem.js',
];

for (const file of files) {
    test(`${file} loads without a page`, async () => {
        await import(new URL(`../public/scripts/extensions/${file}`, import.meta.url).href);
    });
}
