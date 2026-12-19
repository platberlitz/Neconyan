// The rules kit for a world the player wrote: neutral numbers and labels,
// no names, places, art or tone of its own. Every name in such a campaign
// comes from the player's scenario or the storyteller.

export const OPEN_TABLE_ID = 'open-table';

const card = (id, stake, minor, title, effects, mustDepict) => ({ id, stake, minor, title, effects, mustDepict });

export const OPEN_TABLE = {
    schema: 'bk.genre/1',
    id: OPEN_TABLE_ID,
    label: 'Open Table',
    pitch: 'Your own world, played with the table rules and nothing else added.',
    toneWords: ['faithful', 'grounded', 'clear'],
    narrationGuide: 'Follow the player\'s world exactly: its names, places, tone and history. Invent only what the world leaves open, and keep it consistent with what is already written.',
    skills: [
        { id: 'quick-wits', label: 'Quick Wits', attribute: 'intelligence' },
        { id: 'steady-hands', label: 'Steady Hands', attribute: 'agility' },
        { id: 'kind-word', label: 'Kind Word', attribute: 'presence' },
    ],
    vitalLabels: { health: 'Health', resolve: 'Resolve', supplies: 'Supplies' },
    clockLabels: { doom: 'Trouble', objective: 'Goal' },
    statusPool: ['frightened', 'exhausted', 'marked', 'advantage', 'inspired', 'hidden'],
    mechanics: { signatureRule: 'none', doomRate: 1, harmMix: { health: 0.5, resolve: 0.5 }, startingSupplies: 2 },
    complicationDeck: [
        card('a-small-hurt', 'harm', true, 'A Small Hurt', [{ type: 'health', value: -1 }], 'Something sharp, hot or heavy catches you, and it stings.'),
        card('a-bad-fall', 'harm', false, 'A Bad Fall', [{ type: 'health', value: -2 }, { type: 'status.add', id: 'exhausted' }], 'The ground gives way or your footing goes, and you land hard.'),
        card('a-hard-blow', 'harm', false, 'A Hard Blow', [{ type: 'health', value: -3 }], 'Whatever you are up against lands a heavy hit.'),
        card('a-sinking-feeling', 'nerve', true, 'A Sinking Feeling', [{ type: 'resolve', value: -1 }], 'Something here does not add up, and it unsettles you.'),
        card('a-warning', 'nerve', false, 'A Warning', [{ type: 'resolve', value: -3 }, { type: 'status.add', id: 'frightened' }], 'Someone makes it clear you are not welcome to keep going.'),
        card('doubt-creeps-in', 'nerve', false, 'Doubt Creeps In', [{ type: 'resolve', value: -2 }], 'A choice you made earlier starts to look like a mistake.'),
        card('running-low', 'resource', true, 'Running Low', [{ type: 'supplies', value: -1 }], 'You reach for what you packed and find less than you hoped.'),
        card('a-costly-favour', 'resource', false, 'A Costly Favour', [{ type: 'supplies', value: -2 }], 'Help comes, but it takes a good share of what you carry.'),
        card('time-slips-away', 'time', true, 'Time Slips Away', [{ type: 'doom', value: 1 }], 'A delay you could not avoid eats into the time you have.'),
        card('the-moment-passes', 'time', false, 'The Moment Passes', [{ type: 'doom', value: 2 }], 'You arrive just after the chance you were chasing has gone.'),
        card('a-long-detour', 'time', false, 'A Long Detour', [{ type: 'doom', value: 1 }, { type: 'resolve', value: -1 }], 'The way ahead is closed and the only other path is slow.'),
        card('someone-noticed', 'exposure', true, 'Someone Noticed', [{ type: 'status.add', id: 'marked' }], 'A pair of eyes lingers on you a moment too long.'),
        card('word-gets-around', 'exposure', false, 'Word Gets Around', [{ type: 'status.add', id: 'marked' }, { type: 'doom', value: 1 }], 'What you did is being talked about, and not quietly.'),
        card('a-cold-shoulder', 'relationship', true, 'A Cold Shoulder', [{ type: 'resolve', value: -1 }], 'Someone you counted on turns away without a word.'),
        card('trust-strained', 'relationship', false, 'Trust Strained', [{ type: 'resolve', value: -3 }], 'Someone close to you starts to wonder whose side you are on.'),
        card('a-friend-in-trouble', 'relationship', false, 'A Friend in Trouble', [{ type: 'resolve', value: -2 }, { type: 'doom', value: 1 }], 'Someone you care about pays for a step you took.'),
        card('something-breaks', 'gear', true, 'Something Breaks', [{ type: 'item.damage', pick: 'best-tool' }], 'Your most useful tool cracks at the worst moment.'),
        card('something-lost', 'gear', false, 'Something Lost', [{ type: 'item.lose', pick: 'best-tool' }], 'You reach for your best tool and it is simply not there.'),
        card('boxed-in', 'position', true, 'Boxed In', [{ type: 'status.add', id: 'cornered' }], 'The way out closes behind you.'),
        card('caught-out', 'position', false, 'Caught Out', [{ type: 'status.add', id: 'cornered' }, { type: 'resolve', value: -2 }], 'You are found exactly where you should not be.'),
    ],
    enemyArchetypes: [
        { id: 'trouble', name: 'Trouble', template: 'minion', about: 'Whatever stands in the way here, as the world describes it.' },
        { id: 'rival', name: 'Rival', template: 'skirmisher', about: 'Someone who wants the same thing and will not step aside.' },
        { id: 'the-threat', name: 'The Threat', template: 'elite', about: 'The greatest danger this world holds for you.' },
    ],
    allyArchetypes: [
        { id: 'helper', name: 'Helper', about: 'Someone in this world willing to lend a hand.' },
        { id: 'guide', name: 'Guide', about: 'Someone who knows the way better than you do.' },
    ],
    lootTheme: ['useful tools', 'provisions', 'keepsakes', 'coin'],
    locationSeeds: ['starting place', 'meeting place', 'crossing', 'shelter', 'high ground', 'hidden place'],
    namingBank: {
        people: ['The Stranger', 'The Neighbour', 'The Keeper', 'The Traveller', 'The Elder', 'The Messenger', 'The Watcher', 'The Rival'],
        places: ['The Crossing', 'The Square', 'The Old Road', 'The Gate', 'The Hall', 'The Edge of Town'],
    },
    endingsFlavour: {
        triumph: 'You did what you set out to do, and the world remembers it.',
        victory: 'You reached your goal, and the road home is yours.',
        pyrrhic: 'You won, but it cost more than you meant to pay.',
        defeat: 'The goal slipped away, and the story ends unfinished.',
        broken: 'You lay down the task and walk away from it.',
        death: 'Your story ends here.',
        forfeit: 'You leave the story where it stands.',
    },
    art: {
        qigStyle: 'none',
        promptFragments: ['scene from the player\'s world', 'clear readable composition'],
        negativeFragments: ['text', 'watermark'],
        backgroundSet: ['bg-open-table'],
        spriteSet: ['sp-open-table'],
        atmosphere: { hue: 0, strength: 0 },
    },
    content: { defaultIntensity: 'dark', allowed: ['mild', 'dark', 'grim'] },
};
