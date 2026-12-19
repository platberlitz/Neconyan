// The first bundled scenario. It ships a complete prebuilt world, so a
// campaign can start and finish without any model calls.

import { deepFreeze } from '../rules/canonical.js';
import { buildPuzzles } from '../worldgen/puzzles.js';

export const LANTERN_BELOW_SCENARIO = deepFreeze({
    schema: 'bk.scenario/1',
    id: 'the-lantern-below',
    source: 'bundled',
    title: 'The Lantern Below',
    cover: 'bk-art/cover-lantern-below',
    genre: 'cosmic-horror',
    secondaryGenre: null,
    pitch: 'The lighthouse at Saltmere has been dark for nine nights. Tonight it is lit, and nobody is inside.',
    length: 'standard',
    recommendedTier: 'alley-cat',
    content: { intensity: 'dark' },
    premise: {
        setting: 'A failing harbour town in a wet autumn.',
        playerRole: 'An insurance assessor sent to value the lighthouse.',
        objective: 'Find out who lit the lamp, and put it out for good.',
        threat: 'Each night the light burns, more of the town walks into the sea.',
    },
    locks: { genre: true, length: false, tier: false },
    prebuiltWorld: 'the-lantern-below',
    spoilerSealed: false,
});

const LOCATIONS = [
    {
        id: 'saltmere-quay',
        name: 'Saltmere Quay',
        tags: ['harbour', 'outdoors'],
        art: 'bk-art/loc-saltmere-quay',
        links: ['harbour-office', 'tide-caves'],
        worseExit: 'tide-caves',
        affordances: [
            { id: 'q-crowd', skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], text: 'Watch the townsfolk drifting towards the waterline' },
            { id: 'q-boats', skill: 'athletics', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], text: 'Cross the moored boats to reach the lighthouse causeway' },
            { id: 'q-clerk', skill: 'deceive', band: 'standard', risk: 'medium', stakes: ['exposure'], reward: ['info'], text: 'Pose as a town clerk and ask the dockhands what they saw' },
            { id: 'q-tracks', skill: 'survival', band: 'standard', risk: 'medium', stakes: ['resource'], reward: ['progress'], text: 'Follow the wet footprints that lead off the end of the quay' },
            { id: 'q-sheds', skill: 'tinker', band: 'easy', risk: 'low', stakes: ['time'], reward: ['loot'], text: 'Search the abandoned net sheds for anything useful' },
        ],
    },
    {
        id: 'harbour-office',
        name: 'The Harbour Office',
        tags: ['indoors', 'town'],
        art: 'bk-art/loc-harbour-office',
        links: ['saltmere-quay'],
        worseExit: 'saltmere-quay',
        affordances: [
            { id: 'h-ada', skill: 'persuade', band: 'standard', risk: 'low', stakes: ['relationship'], reward: ['ally'], npc: 'ada', flagOnSuccess: 'ada_trusts_you', text: 'Convince Ada Marsh that you came to help with the lamp' },
            { id: 'h-records', skill: 'lore', band: 'standard', risk: 'low', stakes: ['nerve'], reward: ['info'], text: 'Read the harbour records for the nights the lamp burned' },
            { id: 'h-strongbox', skill: 'tinker', band: 'hard', risk: 'medium', stakes: ['time'], reward: ['progress'], text: 'Pick the lock on the harbourmaster\'s strongbox' },
            { id: 'h-press', skill: 'intimidate', band: 'standard', risk: 'medium', stakes: ['relationship'], reward: ['progress'], npc: 'ada', text: 'Press Ada for the name of the last keeper' },
            { id: 'h-window', skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['position'], text: 'Time the beam from the office window and learn its rhythm' },
        ],
    },
    {
        id: 'tide-caves',
        name: 'The Tide Caves',
        tags: ['caves', 'water'],
        art: 'bk-art/loc-tide-caves',
        links: ['saltmere-quay', 'lighthouse-stair'],
        worseExit: 'saltmere-quay',
        affordances: [
            { id: 'c-wade', skill: 'athletics', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], text: 'Wade through the rising tide towards the inner cave' },
            { id: 'c-carvings', skill: 'lore', band: 'standard', risk: 'medium', stakes: ['nerve'], reward: ['info'], text: 'Study the carvings someone has cut beneath the tideline' },
            { id: 'c-hide', skill: 'stealth', band: 'standard', risk: 'medium', stakes: ['exposure'], reward: ['position'], text: 'Hide in a crevice and watch who comes down with the tide' },
            { id: 'c-lanterns', skill: 'tinker', band: 'standard', risk: 'medium', stakes: ['resource'], reward: ['loot'], text: 'Salvage the drowned lanterns wedged among the rocks' },
            { id: 'c-currents', skill: 'survival', band: 'standard', risk: 'medium', stakes: ['time'], reward: ['progress'], text: 'Read the currents and find the dry path under the cliff' },
        ],
    },
    {
        id: 'lighthouse-stair',
        name: 'The Lighthouse Stair',
        tags: ['tower', 'indoors'],
        art: 'bk-art/loc-lighthouse-stair',
        links: ['tide-caves', 'lamp-room'],
        worseExit: 'tide-caves',
        affordances: [
            { id: 's-climb', skill: 'athletics', band: 'hard', risk: 'high', stakes: ['harm'], reward: ['progress'], text: 'Climb the broken spiral stair two steps at a time' },
            { id: 's-listen', skill: 'notice', band: 'standard', risk: 'low', stakes: ['nerve'], reward: ['info'], text: 'Stop and listen to the voices drifting down the stair' },
            { id: 's-door', skill: 'melee', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['position'], text: 'Force the swollen door on the landing with your shoulder' },
            { id: 's-journal', skill: 'lore', band: 'standard', risk: 'medium', stakes: ['nerve'], reward: ['progress'], flagOnSuccess: 'journal_read', text: 'Read the keeper\'s journal left open on the landing' },
            { id: 's-oil', skill: 'survival', band: 'easy', risk: 'low', stakes: ['resource'], reward: ['recover'], text: 'Rest by the oil stores and bind your cut hands' },
        ],
    },
    {
        id: 'drowned-chapel',
        name: 'The Drowned Chapel',
        tags: ['chapel', 'water'],
        art: 'bk-art/loc-drowned-chapel',
        links: ['lamp-room'],
        worseExit: 'tide-caves',
        affordances: [
            { id: 'd-martin', skill: 'persuade', band: 'standard', risk: 'low', stakes: ['relationship'], reward: ['ally'], npc: 'martin', text: 'Ask Martin Crane what the chapel bell once warned against' },
            { id: 'd-bell', skill: 'athletics', band: 'standard', risk: 'high', stakes: ['harm'], reward: ['progress'], text: 'Climb into the flooded belfry and ring the drowned bell' },
            { id: 'd-pews', skill: 'stealth', band: 'standard', risk: 'medium', stakes: ['exposure'], reward: ['progress'], text: 'Slip between the pews while the congregation sings to the sea' },
            { id: 'd-hymn', skill: 'deceive', band: 'hard', risk: 'medium', stakes: ['exposure'], reward: ['position'], text: 'Join the hymn and pretend you hear the light calling too' },
            { id: 'd-font', skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], text: 'Search the font for what the pilgrims left behind' },
        ],
    },
    {
        id: 'lamp-room',
        name: 'The Lamp Room',
        tags: ['tower', 'light'],
        art: 'bk-art/loc-lamp-room',
        links: ['lighthouse-stair'],
        worseExit: 'lighthouse-stair',
        affordances: [
            { id: 'l-gear', skill: 'tinker', band: 'standard', risk: 'high', stakes: ['time'], reward: ['progress'], text: 'Jam the turning gear with the keeper\'s own tools' },
            { id: 'l-keeper', skill: 'intimidate', band: 'hard', risk: 'high', stakes: ['relationship'], reward: ['position'], npc: 'the-keeper', text: 'Stare down the thing wearing the keeper\'s coat' },
            { id: 'l-panes', skill: 'ranged', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], text: 'Shatter the lens panes one by one from across the room' },
            { id: 'l-brace', skill: 'defence', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['position'], text: 'Brace against the beam and shield your eyes as it turns' },
            { id: 'l-breathe', skill: 'survival', band: 'easy', risk: 'low', stakes: ['nerve'], reward: ['recover'], text: 'Crouch below the lamp and steady your breathing' },
        ],
    },
];

const ACTS = [
    {
        n: 1,
        title: 'The Dark Light',
        goal: 'Learn why the lamp is burning and find a way out to the lighthouse.',
        locations: ['saltmere-quay', 'harbour-office'],
        pushOn: { id: 'push-1', skill: 'athletics', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], text: 'Push on towards the causeway, whatever the tide is doing' },
        beats: ['The beam sweeps Saltmere Quay as Tam Wren waits by the moorings with his boathook.', 'Townsfolk stand at the waterline, staring.', 'The causeway opens at low tide.'],
        lootTable: [
            { id: 'brass-lens', name: 'Brass spyglass', tags: ['tool'], bonus: { skill: 'notice', value: 10 }, uses: null },
            { id: 'oilskin', name: 'Oilskin coat', tags: ['clothing'], bonus: { skill: 'survival', value: 5 }, uses: null },
            { id: 'salt-tonic', name: 'Salt tonic', tags: ['consumable'], uses: 1, consumable: 'heal-8' },
            { id: 'office-key', name: 'Harbour office keys', tags: ['tool'], bonus: { skill: 'tinker', value: 10 }, uses: null },
            { id: 'smelling-salts', name: 'Smelling salts', tags: ['consumable'], uses: 1, consumable: 'steady-3' },
        ],
    },
    {
        n: 2,
        title: 'The Keeper\'s Stair',
        goal: 'Get under the cliff and up the lighthouse stair.',
        locations: ['tide-caves', 'lighthouse-stair'],
        pushOn: { id: 'push-2', skill: 'athletics', band: 'standard', risk: 'medium', stakes: ['harm'], reward: ['progress'], text: 'Keep climbing towards the light, whatever waits above' },
        beats: ['Water fills the caves behind you.', 'The stair groans under every step.', 'Someone has been writing on the walls.'],
        lootTable: [
            { id: 'climbing-rope', name: 'Tarred rope', tags: ['tool'], bonus: { skill: 'athletics', value: 10 }, uses: null },
            { id: 'tide-chart', name: 'Tide chart', tags: ['document'], bonus: { skill: 'survival', value: 10 }, uses: null },
            { id: 'bandage-roll', name: 'Roll of bandages', tags: ['consumable'], uses: 1, consumable: 'cure:bleeding' },
            { id: 'ship-biscuit', name: 'Tin of ship\'s biscuit', tags: ['consumable'], uses: 1, consumable: 'supplies-2' },
            { id: 'sal-volatile', name: 'Sal volatile', tags: ['consumable'], uses: 1, consumable: 'cure:frightened' },
        ],
    },
    {
        n: 3,
        title: 'The Lamp Room',
        goal: 'Reach the lamp and put it out for good.',
        locations: ['drowned-chapel', 'lamp-room'],
        pushOn: { id: 'push-3', skill: 'athletics', band: 'standard', risk: 'high', stakes: ['harm'], reward: ['progress'], text: 'Make straight for the lamp and end this tonight' },
        beats: ['The congregation sings to the sea.', 'The lamp turns without anyone turning it.', 'The light is looking for its next keeper.'],
        lootTable: [
            { id: 'keeper-lantern', name: 'The keeper\'s hand lantern', tags: ['tool'], bonus: { skill: 'notice', value: 15 }, uses: null },
            { id: 'bell-hammer', name: 'Bell hammer', tags: ['weapon'], bonus: { skill: 'melee', value: 10 }, uses: null },
            { id: 'iron-charm', name: 'Iron charm', tags: ['consumable', 'charm'], uses: 1, consumable: 'boost-15' },
            { id: 'black-tincture', name: 'Black tincture', tags: ['consumable'], uses: 1, consumable: 'heal-8' },
        ],
    },
];

const CAST = [
    {
        id: 'ada',
        name: 'Ada Marsh',
        role: 'harbourmaster',
        archetype: 'ally',
        sprite: 'bk-art/npc-ada-marsh',
        disposition: 'wary',
        secret: 'She signed the order that closed the lighthouse, and she has the only other key.',
        health: 20,
        key: true,
        location: 'harbour-office',
        recruitable: { when: { flag: 'ada_trusts_you' }, role: 'support' },
    },
    {
        id: 'martin',
        name: 'Martin Crane',
        role: 'archivist',
        archetype: 'sceptic',
        sprite: 'bk-art/npc-martin-crane',
        disposition: 'neutral',
        secret: 'He has been ringing the bell every night to keep the tide out of the chapel.',
        health: 16,
        key: false,
        location: 'drowned-chapel',
    },
    {
        id: 'the-keeper',
        name: 'The Keeper',
        role: 'the thing in the keeper\'s coat',
        archetype: 'drowned-pilgrim',
        sprite: 'bk-art/npc-the-keeper',
        disposition: 'hostile',
        secret: 'It is what is left of Tobias Wren, and it wants someone to take its place.',
        health: 30,
        key: false,
        location: 'lamp-room',
    },
];

const CALAMITIES = [
    { id: 'cal-lb-01', stake: 'nerve', minor: false, title: 'It noticed you', effects: [{ type: 'status.add', id: 'marked' }, { type: 'doom', value: 1 }], mustDepict: 'Something vast turns its attention to the character and does not turn away.' },
    { id: 'cal-lb-02', stake: 'harm', minor: false, title: 'The stair gives way', effects: [{ type: 'health', value: -6 }, { type: 'status.add', id: 'bleeding' }], mustDepict: 'Rotten wood collapses and the character falls hard onto stone.' },
    { id: 'cal-lb-03', stake: 'gear', minor: false, title: 'The sea takes it', effects: [{ type: 'item.lose', pick: 'best-tool' }, { type: 'resolve', value: -1 }], mustDepict: 'A wave rips the character\'s most useful tool away into the dark water.' },
    { id: 'cal-lb-04', stake: 'time', minor: false, title: 'Another night falls', effects: [{ type: 'doom', value: 2 }], mustDepict: 'Hours vanish. When the character looks up, the lamp is burning again.' },
    { id: 'cal-lb-05', stake: 'exposure', minor: false, title: 'The congregation sees you', effects: [{ type: 'status.add', id: 'marked' }, { type: 'status.add', id: 'cornered' }], mustDepict: 'A row of wet faces turns towards the character all at once.' },
    { id: 'cal-lb-06', stake: 'harm', minor: true, title: 'A slip on the weed', effects: [{ type: 'health', value: -3 }], mustDepict: 'The character slips on black weed and lands badly.' },
    { id: 'cal-lb-07', stake: 'nerve', minor: true, title: 'Voices in the walls', effects: [{ type: 'resolve', value: -1 }, { type: 'status.add', id: 'frightened' }], mustDepict: 'Someone inside the walls says the character\'s name.' },
    { id: 'cal-lb-08', stake: 'time', minor: true, title: 'The tide comes in early', effects: [{ type: 'doom', value: 1 }], mustDepict: 'The water rises faster than any tide should.' },
    { id: 'cal-lb-09', stake: 'resource', minor: true, title: 'Soaked through', effects: [{ type: 'supplies', value: -1 }], mustDepict: 'A wave soaks the character\'s pack and spoils what was inside.' },
    { id: 'cal-lb-10', stake: 'position', minor: true, title: 'Cut off by the water', effects: [{ type: 'status.add', id: 'cornered' }], mustDepict: 'The way back floods, forcing the character forward.' },
];

const FINALE = [
    { id: 'fin-salt', skill: 'survival', skills: ['survival', 'defence'], stakes: ['harm'], reward: ['progress'], flagOnSuccess: 'lamp_extinguished', text: 'Haul seawater up the stair and drown the flame' },
    { id: 'fin-gear', skill: 'tinker', skills: ['tinker', 'notice'], stakes: ['time'], reward: ['progress'], flagOnSuccess: 'lamp_extinguished', text: 'Break the turning gear so the beam never sweeps the town again' },
    { id: 'fin-keeper', skill: 'melee', skills: ['melee', 'intimidate', 'deceive'], stakes: ['harm'], reward: ['progress'], flagOnSuccess: 'lamp_extinguished', text: 'Drive the thing in the keeper\'s coat out through the gallery door' },
    { id: 'fin-words', skill: 'lore', skills: ['lore', 'persuade'], stakes: ['nerve'], reward: ['progress'], flagOnSuccess: 'lamp_extinguished', text: 'Speak the words from the keeper\'s journal and close the lens' },
    { id: 'fin-shutters', skill: 'athletics', skills: ['athletics', 'ranged', 'stealth'], stakes: ['harm'], reward: ['progress'], flagOnSuccess: 'lamp_extinguished', text: 'Climb the lantern frame and haul the storm shutters closed' },
];

const FACTS = [
    { id: 'lb-f0', text: 'Saltmere has lost a third of its fishing boats this autumn.', hidden: false },
    { id: 'lb-f1', text: 'The lamp has been lit with oil from the harbour office stores.', hidden: true },
    { id: 'lb-f2', text: 'The last keeper, Tobias Wren, was declared drowned nine nights ago.', hidden: true },
    { id: 'lb-f3', text: 'Everyone who walked into the sea had watched the beam for too long.', hidden: true },
    { id: 'lb-f4', text: 'Ada Marsh signed the order to close the lighthouse.', hidden: true },
    { id: 'lb-f5', text: 'The carvings under the tideline are older than the town.', hidden: true },
    { id: 'lb-f6', text: 'The chapel bell was rung to warn ships away from something beneath the water.', hidden: true },
    { id: 'lb-f7', text: 'The lamp only needs one keeper, and it is always looking for the next.', hidden: true },
    { id: 'lb-f8', text: 'Salt water puts the flame out where nothing else will.', hidden: true },
];

const ALLIES = [
    {
        id: 'tam',
        name: 'Tam Wren',
        role: 'striker',
        joinsAct: 1,
        loyalty: 5,
        about: 'The drowned keeper\'s nephew, handy with a boathook and reckless when trouble breaks.',
    },
];

const ENCOUNTERS = [
    {
        id: 'quay-wreckers',
        title: 'The Wreckers on the Quay',
        prompt: 'Stand against the wreckers cutting the boats loose',
        act: 1,
        location: 'saltmere-quay',
        frame: 'fight',
        risk: 'high',
        enemies: [
            { template: 'elite', name: 'Wrecker Captain', count: 1, tags: ['human', 'leader'], weak: ['ranged'], resist: [] },
            { template: 'minion', name: 'Wrecker', count: 2, tags: ['human'], weak: [], resist: [] },
        ],
        escape: 'standard',
        onYield: 'wreckers_yielded',
        captureBranch: 'taken_by_wreckers',
        rewards: {
            objective: 2,
            flag: 'wreckers_scattered',
            fact: 'lb-f1',
            loot: { key: 'battle-wrecker-gaff', id: 'wrecker-gaff', name: 'Wrecker\'s gaff', tags: ['tool'], bonus: { skill: 'melee', value: 5 }, uses: null },
        },
        arena: {
            tags: ['harbour', 'outdoors'],
            hazard: null,
            affordances: [
                { id: 'crates', label: 'Topple the crates', text: 'Shove the stacked fish crates onto them', skill: 'athletics', band: 'standard', effect: { on: 'foe', harm: 'light', status: 'staggered' } },
                { id: 'mooring-line', label: 'Snare a mooring line', text: 'Whip a loose mooring line round their legs', skill: 'tinker', band: 'hard', effect: { on: 'foe', status: 'pinned' } },
                { id: 'lantern-glare', label: 'Swing a lamp', text: 'Swing a quay lamp into their eyes', skill: 'notice', band: 'standard', effect: { on: 'foes', status: 'marked' } },
            ],
        },
    },
    {
        id: 'stair-faithful',
        title: 'The Faithful on the Stair',
        prompt: 'Talk down the lamp\'s faithful blocking the stair',
        act: 2,
        location: 'lighthouse-stair',
        frame: 'showdown',
        risk: 'high',
        enemies: [
            { template: 'elite', name: 'Sister Agnes', count: 1, tags: ['human', 'leader'], weak: ['persuade'], resist: ['intimidate'] },
            { template: 'minion', name: 'Lamp-watcher', count: 2, tags: ['human'], weak: [], resist: [] },
        ],
        escape: 'standard',
        onYield: 'faithful_stood_aside',
        captureBranch: null,
        rewards: { objective: 2, flag: 'faithful_stood_aside', fact: 'lb-f3' },
        objective: { label: 'Slip past', text: 'Slip past the faithful while they argue over the lamp', skill: 'stealth', band: 'standard', need: 3 },
        arena: {
            tags: ['tower', 'indoors'],
            hazard: null,
            affordances: [
                { id: 'drowned-names', label: 'Read the drowned names', text: 'Read out the names of the drowned from the stair wall', skill: 'lore', band: 'standard', effect: { on: 'foes', status: 'frightened' } },
                { id: 'hold-the-door', label: 'Hold the landing', text: 'Plant yourself in the landing door and refuse to move', skill: 'defence', band: 'standard', effect: { on: 'self', guard: 6 } },
            ],
        },
    },
    {
        id: 'cave-pursuit',
        title: 'The Tide Caves Pursuit',
        prompt: 'Run down the drowned shapes before the tide turns',
        act: 2,
        location: 'tide-caves',
        frame: 'chase',
        risk: 'high',
        enemies: [
            { template: 'skirmisher', name: 'Drowned Follower', count: 2, tags: ['drowned'], weak: ['survival'], resist: [] },
        ],
        escape: 'hard',
        onYield: null,
        captureBranch: null,
        rewards: { objective: 2, fact: 'lb-f5' },
        objective: { label: 'Cut them off', text: 'Cut through the side tunnel and get ahead of them', skill: 'survival', band: 'standard', need: 3 },
        arena: {
            tags: ['caves', 'water'],
            hazard: null,
            affordances: [
                { id: 'rock-ledge', label: 'Take the high ledge', text: 'Scramble up the dry ledge above the pools', skill: 'athletics', band: 'standard', effect: { on: 'self', status: 'advantage' } },
                { id: 'tide-pool', label: 'Kick up the pools', text: 'Kick spray from the tide pools into their faces', skill: 'survival', band: 'standard', effect: { on: 'foe', harm: 'light', status: 'weakened' } },
            ],
        },
    },
];

const ENDINGS = [
    {
        id: 'end-lamp',
        class: 'triumph',
        priority: 10,
        title: 'The Lamp Unlit',
        when: { all: [{ flag: 'lamp_extinguished' }, { flag: 'journal_read' }] },
        epilogueFacts: ['The keeper\'s journal is burned on the quay.', 'Nobody walks into the sea again.'],
    },
    {
        id: 'end-dawn',
        class: 'victory',
        priority: 10,
        title: 'Dawn over Saltmere',
        when: { all: [{ flag: 'lamp_extinguished' }, { flag: 'ada_trusts_you' }] },
        epilogueFacts: ['Ada Marsh writes the report herself.', 'The lighthouse is boarded up by winter.'],
    },
    {
        id: 'end-keeper',
        class: 'pyrrhic',
        priority: 10,
        title: 'The New Keeper',
        when: { all: [{ flag: 'lamp_extinguished' }, { stat: 'scars', op: '>=', value: 1 }] },
        epilogueFacts: ['The lamp is dark, but someone still climbs the stair every night.'],
    },
    {
        id: 'end-sea',
        class: 'defeat',
        priority: 5,
        title: 'The Town Walks into the Sea',
        when: { not: { flag: 'lamp_extinguished' } },
        epilogueFacts: ['By spring Saltmere is empty, and the lamp still burns.'],
    },
];

// The words of the world's four leads (bk.puzzle/1); the structure comes from
// the stock puzzle shapes. A standard story plays the first two.
export const LANTERN_BELOW_PUZZLE_WORDS = [
    {
        pattern: 'learn-and-tell',
        holder: 'ada',
        title: 'The Other Key',
        goal: 'Ada Marsh holds the only other key to the lighthouse. Give her a reason to trust you with the truth.',
        items: ['Keeper\'s last tide log'],
        reveals: [
            'Tangled in a net on the quay you found the keeper\'s last tide log, still legible.',
            'Ada read the tide log twice, went pale, and finally believed you about the lamp.',
        ],
        hints: [
            ['The quay has been collecting more than fish this week.', 'Search the nets on Saltmere Quay for something of the keeper\'s.'],
            ['Ada will not trust an assessor on their word alone.', 'Ada needs to see the keeper\'s own record of those nights.'],
        ],
        skill: 'Win Ada round with a frank account of the burning lamp',
        costly: 'Pay for Ada\'s silence and her trust with supplies and lost time',
        flag: 'ada_trusts_you',
    },
    {
        pattern: 'combine-and-use',
        title: 'The Hatch on the Stair',
        goal: 'Someone locked the iron hatch halfway up the lighthouse stair. Find a way through it.',
        items: ['Brass key bow', 'Barnacled key blade', 'Mended stair key'],
        objects: ['Iron hatch on the stair'],
        reveals: [
            'In the tide caves you found a brass key bow and a barnacled key blade among the wrack.',
            'You fitted the blade into the bow and made a stair key that turns.',
            'The mended key turned. Behind the hatch lay the keeper\'s journal, and you read it through.',
        ],
        hints: [
            ['The tide leaves odd things in the caves below the cliff.', 'Search the Tide Caves for pieces of brass and iron.'],
            ['Two of the things you carry were once one thing.', 'Put the key bow and the key blade together.'],
            ['The hatch on the stair is locked, not stuck.', 'A key you made yourself fits the hatch.'],
        ],
        skill: 'Prise the iron hatch open with the keeper\'s own tools',
        costly: 'Spend supplies and the night\'s best hours breaking the hatch',
        flag: 'journal_read',
    },
    {
        pattern: 'proof-of-deed',
        holder: 'martin',
        title: 'The Names in the Font',
        goal: 'Martin Crane only helps someone who honours the drowned. Bring him proof that you do.',
        items: ['Chalk and wax paper', 'Rubbing of the drowned names'],
        objects: ['Drowned names on the font'],
        reveals: [
            'In the chapel porch you found chalk and wax paper left by a pilgrim.',
            'You took a careful rubbing of every name cut into the font.',
            'Martin read the drowned names aloud, one by one, and then he listened to you.',
        ],
        hints: [
            ['The chapel keeps its own records of the drowned.', 'Look around the Drowned Chapel for something to copy with.'],
            ['The font remembers everyone the sea has taken.', 'Copy the names cut into the font.'],
            ['Martin wants proof that the dead matter to you.', 'Martin needs to see the names of the drowned in your hand.'],
        ],
        skill: 'Recite the drowned you know of until Martin hears you out',
        costly: 'Pay for candles and masses for the drowned with your supplies',
    },
    {
        pattern: 'password',
        title: 'The Oil Store',
        goal: 'Lamp oil keeps going missing from the harbour office stores. Get into the store room and see why.',
        items: ['Harbour signal card'],
        objects: ['Barred store-room door'],
        reveals: [
            'A dockhand dropped a signal card on the quay with the store-room knock pencilled on it.',
            'You knocked the signal, the bar lifted, and the oil drums inside were nearly empty.',
        ],
        hints: [
            ['The dockhands on the quay come and go from the stores.', 'Watch the quay for something a dockhand drops.'],
            ['The store room opens to the right knock, not to force.', 'The signal card tells you how to knock.'],
        ],
        skill: 'Work the bar on the store-room door loose with a knife',
        costly: 'Bribe a dockhand with supplies and wait for the store to open',
    },
];

const SEALED = {
    digest: 'A lighthouse lamp that lures the town into the sea, kept alight by what is left of its drowned keeper.',
    locations: LOCATIONS,
    cast: CAST,
    acts: ACTS,
    flags: [
        { id: 'lamp_extinguished', label: 'The lamp is out' },
        { id: 'ada_trusts_you', label: 'Ada trusts you' },
        { id: 'journal_read', label: 'You read the keeper\'s journal' },
        { id: 'keeper_seen', label: 'You have seen the Keeper' },
        { id: 'wreckers_scattered', label: 'The wreckers are scattered' },
        { id: 'wreckers_yielded', label: 'The wreckers surrendered' },
        { id: 'taken_by_wreckers', label: 'The wreckers took you' },
        { id: 'faithful_stood_aside', label: 'The faithful stood aside' },
    ],
    allies: ALLIES,
    encounters: ENCOUNTERS,
    endings: ENDINGS,
    calamities: CALAMITIES,
    finale: FINALE,
    facts: FACTS,
    loreDigest: '',
    researchDigest: '',
};

const LEADS = buildPuzzles(SEALED, { words: LANTERN_BELOW_PUZZLE_WORDS });
if (LEADS.errors.length) throw new Error(`The Lantern Below leads: ${LEADS.errors.join(', ')}`);

export const LANTERN_BELOW_WORLD = deepFreeze({
    schema: 'bk.world/1',
    public: {
        title: 'The Lantern Below',
        pitch: LANTERN_BELOW_SCENARIO.pitch,
        setting: LANTERN_BELOW_SCENARIO.premise.setting,
        playerRole: LANTERN_BELOW_SCENARIO.premise.playerRole,
        objective: LANTERN_BELOW_SCENARIO.premise.objective,
        cover: LANTERN_BELOW_SCENARIO.cover,
        genreLabel: 'Cosmic Horror',
    },
    sealed: { ...SEALED, puzzles: LEADS.puzzles },
    checks: { source: 'bundled' },
    madeBy: { kind: 'bundled' },
});
