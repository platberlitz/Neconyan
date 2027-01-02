import { parse } from '@adobe/css-tools';
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const stylesheets = [
    { name: 'Catline icons', url: new URL('../public/css/neconyan-icons.css', import.meta.url) },
    { name: 'Macro Enhanced', url: new URL('../public/scripts/extensions/third-party/MacroEnhanced/style.css', import.meta.url) },
    { name: 'chat widgets', url: new URL('../public/css/neconyan-chat-widgets.css', import.meta.url) },
    {
        name: 'Time Machine',
        url: new URL('../public/scripts/extensions/third-party/Neconyan-Time-Machine/style.css', import.meta.url),
    },
    {
        name: 'in-chat agents',
        url: new URL('../public/scripts/extensions/in-chat-agents/style.css', import.meta.url),
    },
    {
        name: 'mobile shell',
        url: new URL('../public/css/neconyan-mobile-shell.css', import.meta.url),
    },
    {
        name: 'chat menus',
        url: new URL('../public/css/neconyan-menus.css', import.meta.url),
    },
    {
        name: 'window docks',
        url: new URL('../public/css/neconyan-window-docks.css', import.meta.url),
    },
    {
        name: 'help guide',
        url: new URL('../public/css/neconyan-help.css', import.meta.url),
    },
    {
        name: 'slash commands',
        url: new URL('../public/css/neconyan-slash-commands.css', import.meta.url),
    },
    {
        name: 'character folder tabs',
        url: new URL('../public/css/neconyan-character-folders.css', import.meta.url),
    },
    {
        name: 'Mewmory',
        url: new URL('../public/css/mewmory.css', import.meta.url),
    },
    {
        name: 'visual toggles',
        url: new URL('../public/css/neconyan-visual-toggles.css', import.meta.url),
    },
    {
        name: 'chat and writing settings',
        url: new URL('../public/css/neconyan-chat-writing.css', import.meta.url),
    },
    {
        name: 'author\'s note panel',
        url: new URL('../public/css/neconyan-authors-note.css', import.meta.url),
    },
    {
        name: 'character purrks',
        url: new URL('../public/css/neconyan-purrks.css', import.meta.url),
    },
    {
        name: 'character cast editor',
        url: new URL('../public/css/neconyan-character-cast.css', import.meta.url),
    },
    {
        name: 'input history',
        url: new URL('../public/scripts/extensions/input-history/style.css', import.meta.url),
    },
    {
        name: 'regex',
        url: new URL('../public/scripts/extensions/regex/style.css', import.meta.url),
    },
    {
        name: 'CSS snippets',
        url: new URL('../public/scripts/extensions/css-snippets/style.css', import.meta.url),
    },
    {
        name: 'Starlight Conservatory shell style',
        url: new URL('../public/css/shell-styles/starlight-conservatory.css', import.meta.url),
    },
    {
        name: 'Sunken Reef shell style',
        url: new URL('../public/css/shell-styles/sunken-reef.css', import.meta.url),
    },
    {
        name: 'Neconyan group chats',
        url: new URL('../public/css/neconyan-groups.css', import.meta.url),
    },
    {
        name: 'Group chats base styles',
        url: new URL('../public/css/rm-groups.css', import.meta.url),
    },
    {
        name: 'Story Mode studio',
        url: new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/style.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties',
        url: new URL('../public/css/neconyan-boxes-and-kitties.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Tour',
        url: new URL('../public/css/neconyan-bk-tour.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Panels',
        url: new URL('../public/css/neconyan-boxes-and-kitties-panels.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Layouts',
        url: new URL('../public/css/neconyan-boxes-and-kitties-layouts.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Studio',
        url: new URL('../public/css/neconyan-boxes-and-kitties-studio.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Effects',
        url: new URL('../public/css/neconyan-boxes-and-kitties-effects.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Battle',
        url: new URL('../public/css/neconyan-boxes-and-kitties-battle.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Audio',
        url: new URL('../public/css/neconyan-boxes-and-kitties-audio.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Play',
        url: new URL('../public/css/neconyan-boxes-and-kitties-play.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties story pictures',
        url: new URL('../public/css/neconyan-boxes-and-kitties-pictures.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Kamige',
        url: new URL('../public/css/neconyan-boxes-and-kitties-kamige.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Chatroom',
        url: new URL('../public/css/neconyan-boxes-and-kitties-chatroom.css', import.meta.url),
    },
    {
        name: 'Boxes & Kitties Campaign Builder',
        url: new URL('../public/css/neconyan-boxes-and-kitties-builder.css', import.meta.url),
    },
    {
        name: 'Story Mode Workshop',
        url: new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/workshop.css', import.meta.url),
    },
].map(stylesheet => ({
    ...stylesheet,
    source: readFileSync(fileURLToPath(stylesheet.url), 'utf8').replace(/\r\n/g, '\n'),
}));

const reducedMotionQueryPattern = /prefers-reduced-motion\s*:\s*reduce/i;
const motionPropertyPattern = /^(?:-webkit-)?(?<family>transition|animation)(?:-.+)?$/;
const disabledMotionValuePattern = /^none(?:\s*!important)?$/i;

function visitRules(rules, isReducedMotion, visitor) {
    for (const rule of rules) {
        const nestedReducedMotion = isReducedMotion
            || (rule.type === 'media' && reducedMotionQueryPattern.test(rule.media));

        if (rule.type === 'rule') {
            visitor(rule, nestedReducedMotion);
        }

        if (Array.isArray(rule.rules)) {
            visitRules(rule.rules, nestedReducedMotion, visitor);
        }
    }
}

function auditMotionGuards(source, sourceName) {
    const ast = parse(source, { source: sourceName });
    const motionRequirements = new Set();
    const reducedMotionGuards = new Set();

    visitRules(ast.stylesheet.rules, false, (rule, isReducedMotion) => {
        for (const declaration of rule.declarations ?? []) {
            if (declaration.type !== 'declaration') {
                continue;
            }

            const propertyMatch = declaration.property.match(motionPropertyPattern);
            if (!propertyMatch) {
                continue;
            }

            const family = propertyMatch.groups.family;
            for (const selector of rule.selectors) {
                const guardKey = `${family}: ${selector}`;
                if (isReducedMotion && disabledMotionValuePattern.test(declaration.value)) {
                    reducedMotionGuards.add(guardKey);
                } else if (!isReducedMotion && !disabledMotionValuePattern.test(declaration.value)) {
                    motionRequirements.add(guardKey);
                }
            }
        }
    });

    return [...motionRequirements].filter(requirement => !reducedMotionGuards.has(requirement));
}

describe('audited UI motion CSS', () => {
    for (const { name, source } of stylesheets) {
        test(`${name} guards every transition and animation for reduced motion`, () => {
            expect(auditMotionGuards(source, name)).toEqual([]);
        });
    }

    test('caps the audited mobile sheet radius at the design-system maximum', () => {
        const mobileShellSource = stylesheets.find(stylesheet => stylesheet.name === 'mobile shell').source;

        expect(mobileShellSource).toContain('border-radius: 20px 20px 0 0 !important;');
        expect(mobileShellSource).not.toContain('border-radius: 22px 22px 0 0 !important;');
    });

    test('uses shared companion motion without repainting a clipped, blurred panel', () => {
        const inChatAgentsSource = stylesheets.find(stylesheet => stylesheet.name === 'in-chat agents').source;
        const mobileShellSource = stylesheets.find(stylesheet => stylesheet.name === 'mobile shell').source;

        const panelRules = inChatAgentsSource.slice(inChatAgentsSource.indexOf('.ica--tpanel {'), inChatAgentsSource.indexOf('.ica--tpanel-header {'));
        expect(panelRules).not.toMatch(/clip-path|transition:/);
        expect(mobileShellSource).toContain('-webkit-backdrop-filter: blur(22px);');
        expect(mobileShellSource).toContain('backdrop-filter: blur(22px);');
    });
});
