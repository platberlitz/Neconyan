const bk = 'public/scripts/boxes-and-kitties/';
const bkServer = 'src/boxes-and-kitties/';

export default [
    {
        id: 'bk.overview',
        title: 'Boxes & Kitties: Game Masters, difficulty and permadeath',
        keys: ['Boxes & Kitties', 'Boxes and Kitties', 'Beau', 'Bella', 'Game Master', 'custom GM', 'Housecat', 'Alley Cat', 'Feral', 'Ironcat', 'permadeath', 'Cosy Mystery', 'broken ending', 'New game'],
        covers: ['mode:boxes-and-kitties'],
        sources: [
            bk + 'views/setup.js',
            bk + 'views/gm-picker.js',
            bkServer + 'content/gm-packs.js',
            bkServer + 'rules/tables/v1.js',
            bkServer + 'rules/constants.js',
            bkServer + 'rules/signature.js',
        ],
        anchors: ['New game', 'Beau', 'Bella', 'Put your Game Master in the story', 'Housecat', 'Alley Cat', 'Feral', 'Ironcat', 'Permadeath and broken archive lock', 'healthZeroEnding: \'broken\''],
        content: 'Boxes & Kitties is a server-judged tabletop adventure mode. Open it from the workspace modes and choose New game to pick a scenario, a Game Master and your rules. Built-in Game Masters are Beau and Bella, and you can also adapt any character card as a custom GM; optional Put your Game Master in the story places them beside you where they can be hurt or killed. Difficulty tiers are Housecat, Alley Cat, Feral and Ironcat, scaling stakes and reroll caps. Campaigns cannot be rewound or edited: reaching zero health ends the campaign with permadeath and seals it in the archive, except Cosy Mystery which ends in a non-lethal broken ending that still locks the archive permanently.',
    },
    {
        id: 'bk.play-combat',
        title: 'Boxes & Kitties: choices, rerolls, speech, powers, battles and party',
        keys: ['Reroll choices', 'Add a spoken line', 'spoken dialogue', 'no free actions', 'critical failure', 'Compile my powers', 'Power Compiler', 'Boxes & Kitties battle', 'Boxes & Kitties party', 'Stance'],
        sources: [
            bk + 'views/table.js',
            bk + 'shared/labels.js',
            bk + 'components/speech.js',
            bk + 'views/powers-panel.js',
            bk + 'views/battle.js',
            bk + 'components/party.js',
            bkServer + 'rules/constants.js',
        ],
        anchors: ['Reroll choices', 'Add a spoken line', 'Compile my powers', 'Battle moves', 'Your party', 'No free actions'],
        content: 'Every turn in Boxes & Kitties uses the offered choice plaques with no free actions; critical failures are permanent and cannot be undone. Reroll choices replaces the hand up to your difficulty tier\'s campaign cap (Ironcat allows zero rerolls). Add a spoken line lets your character say something alongside your chosen move for story flavour only: spoken dialogue never changes dice, odds or effects. During setup, Compile my powers turns freeform abilities into balanced server-checked moves. Combat opens the Battle screen with structured Battle moves, enemy intent and Your party companions whose fighting roster and camp reserve you manage between acts.',
    },
    {
        id: 'bk.lore-web-art',
        title: 'Boxes & Kitties: Lorebooks, Web Search, Art Packs and Asset Studio',
        keys: ['Boxes & Kitties lorebooks', 'Lorebooks (optional)', 'Web Search (optional)', 'Default campaign Web Search', 'Art Packs', 'Sprite & Background Studio', 'Quick Image Gen Studio', 'Boxes & Kitties art'],
        sources: [
            bk + 'views/setup.js',
            bk + 'views/table-studio.js',
            bk + 'views/art-packs.js',
            bk + 'views/asset-studio.js',
        ],
        anchors: ['Lorebooks (optional)', 'Web Search (optional)', 'Default campaign Web Search', 'Art Packs', 'Sprite & Background Studio'],
        content: 'Before starting a campaign you can attach Lorebooks (optional) for world background and choose Web Search (optional) to let the narrator check real-world facts (you can also set Default campaign Web Search and whether spoken lines wake lore entries in Table Studio). Art Packs downloads optional chapter scene and portrait collections for bundled genres, while Sprite & Background Studio uses Quick Image Gen to create or replace custom Game Master portraits, expressions and scene backgrounds.',
    },
    {
        id: 'bk.studio-prompts-perf',
        title: 'Boxes & Kitties: Table Studio, custom narrator notes and performance',
        keys: ['Table Studio', 'Storybook Folio', 'Visual Novel Stage', 'Atmospheric Full-Bleed', 'Chronicle Book', 'Tactical Minimal', 'Rules & narrator notes', 'Immutable hard rules', 'Custom narrator notes', 'Device performance', 'Boxes & Kitties performance'],
        sources: [
            bk + 'views/table-studio.js',
            bk + 'shared/ui-schema.js',
            bk + 'components/prompt-panel.js',
            bk + 'components/perf-control.js',
        ],
        anchors: ['Storybook Folio', 'Visual Novel Stage', 'Atmospheric Full-Bleed', 'Chronicle Book', 'Tactical Minimal', 'Rules & narrator notes', 'Immutable hard rules', 'Custom narrator notes (optional)', 'Device performance'],
        content: 'Table Studio styles the Boxes & Kitties table with five layout presets: Storybook Folio, Visual Novel Stage, Atmospheric Full-Bleed, Chronicle Book and Tactical Minimal, plus per-device looks. Under Rules & narrator notes, Immutable hard rules shows the locked server rules, while Custom narrator notes (optional) accepts up to 1,200 characters of lower-priority tone and pacing guidance before Begin or during play without altering frozen rules. Device performance offers Auto, Lite, Balanced and Rich tiers: Auto follows Low-memory mode and Reduced Motion, and Lite trims transitions and releases off-screen stage art in the background.',
    },
];
