import fs from 'node:fs';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { PART_VALUES, openingScene } from './boxes-and-kitties-builder-e2e-fixture.js';

// The model behind the browser tests that write a kamige: readable words for every blank a prompt lists.

const TOLD = buildFromKamige(JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8'))).parts;
const EXTRA = {
    puzzles: ['The Shut Pantry', 'The Stopped Clock'].map(title => ({
        title, goal: 'Find out why it was shut before supper.', holder: null, skill: 'Read the marks on the door with care.', costly: 'Force the lock and spoil what is inside.',
    })),
    opening: { direction: 'Start at the locked dining hall door as rain lashes the leaded panes and twelve places gleam by candlelight.', pinned: null },
    keepsakes: [{ owner: 'player', name: 'Tarnished dining key', about: 'A heavy iron key left beneath your napkin.' }],
    ally: { ...PART_VALUES.ally, name: 'Ada Vane', role: 'Housekeeper', about: 'Knows every latch, cellar door and back stair in the hall.' },
    bible: [{ title: 'The Supper Pact', kind: 'rule', keys: ['supper', 'pact', 'twelve'], text: 'Twelve guests sit at nine; nobody leaves before the clock strikes midnight.' }],
};
const TAGS = ['honest', 'teasing', 'protective', 'blunt', 'playful', 'gentle', 'patient', 'bold'];
// The original playtest mock cut this sentence to 40 characters before returning it.
export const ROUTE_TYPE = 'The old clock says nine, though the soup has long gone cold.';
const SCENE_TITLES = [
    'The Locked Dining Hall',
    'Footsteps on the Back Stair',
    'The Stopped Mantel Clock',
    'Lanterns in the Pantry',
    'Candlelight by the Cellar Door',
    'Twelve Places at Nine',
    'The Missing Logbook Page',
    'Rain Against the Gallery',
    'A Quiet Word in the Parlour',
    'The Bell Before Midnight',
    'Ashes on the Hearthstone',
    'The House Before Dawn',
    'Two Sets of Wet Boots', 'The Cook Counts Again', 'A Letter Under the Tray', 'Someone Else’s Umbrella',
    'The Portrait Turned Round', 'What the Gardener Saw', 'Cold Tea at Eleven', 'The Key That Does Not Fit',
    'A Hand on the Banister', 'The Second Knock', 'Salt on the Threshold', 'One Chair Too Many',
];
const PLAIN = [
    'She counts the forks twice and says nothing about the thirteenth.', 'He laughs a beat too late and looks at the cellar door.',
    'The old clock says nine, though the soup has long gone cold.', 'Ask who moved the lamp from the stairs before supper began.',
    'A muddy glove lies under the chair that nobody will sit in.', 'She offers you her shawl and does not ask for it back.',
    'The bolt is stiff, yet somebody has oiled it since the morning.', 'He remembers the song but not who taught it to him.',
    'Rain has washed the lane clean of every footprint but one.', 'The twelfth plate is chipped, and only the cook knows why.',
    'You hear her humming in the pantry while the others argue.', 'Nobody wrote the letter, and everybody has read it.',
];
const NEATER = [
    'She counts the forks twice, then hides the thirteenth in her sleeve.', 'His laugh comes late, and his eyes go to the cellar door.',
    'The clock insists on nine. The soup went cold an hour ago.', 'Somebody moved the lamp from the stairs. Ask who, and when.',
    'One muddy glove waits under the chair that everyone avoids.', 'She lends you her shawl and never asks to have it back.',
    'The bolt is old and stiff, but the oil on it is fresh.', 'He knows every word of the song, and not who taught him.',
    'The rain has left a single footprint in the whole lane.', 'Only the cook can say how the twelfth plate was chipped.',
    'Her humming drifts from the pantry, under all the shouting.', 'No one admits to the letter. Everyone can quote it.',
];
const GOALS = [
    ['Find out who bolted the dining hall door before nine.', 'Press the guests for who bolted the hall door.'],
    ['Learn why the cook laid one place too many.', 'Get the cook to explain the extra place.'],
    ['Search the pantry before anybody clears the table.', 'Reach the pantry before the table is cleared.'],
    ['Walk her home and hear what she could not say inside.', 'See her home, and let her say the rest.'],
    ['Decide whom to trust with the cellar key.', 'Choose who carries the cellar key tonight.'],
];
const titles = new Map();

function sceneTitleFor(key) {
    if (!titles.has(key)) titles.set(key, SCENE_TITLES[titles.size % SCENE_TITLES.length]);
    return titles.get(key);
}

/** Realistic words for every blank a prompt lists. */
function filled(prompt, polished = false) {
    const value = {};
    let turn = 0;
    let goal = 0;
    for (const [, key, size, unit, rest] of prompt.matchAll(/^- "([^"]+)" \(([^)]*?) (characters|lines[^)]*|of the list)(?:, never more than \d+)?\): (.*)$/gm)) {
        const [least, most] = size.match(/\d+/g).map(Number);
        const cap = text => {
            const cut = text.slice(0, most ?? least);
            const whole = cut === text ? text : cut.slice(0, cut.lastIndexOf(' '));
            return whole.length >= least ? whole : cut;
        };
        if (unit === 'of the list') {
            const factIds = [...rest.matchAll(/\b(fact-[a-z0-9-]+):/gi)].map(match => match[1]);
            value[key] = factIds.length ? factIds.slice(0, least) : key.endsWith('dislikes') ? TAGS.slice(4, 7) : TAGS.slice(0, least);
        } else if (unit.startsWith('lines')) {
            value[key] = [{
                tag: 'narrate',
                text: polished
                    ? 'Rain beats against the leaded panes while the dining room candles gutter low.'
                    : 'The rain beats against the leaded panes and the candles shiver in the draft.',
            }];
        } else if (key.endsWith('.title') || key === 'title') {
            value[key] = cap(sceneTitleFor(key));
        } else if (key.endsWith('.goal')) {
            value[key] = cap(GOALS[goal++ % GOALS.length][polished ? 1 : 0]);
        } else if (key.includes('statement')) {
            value[key] = cap(polished ? 'I stayed beside the hearth until the clock stopped.' : 'I never left the parlour after the nine o’clock bell.');
        } else if (key.includes('answer') || key.includes('reply') || key.includes('press')) {
            value[key] = cap(polished ? 'The cellar latch clicked twice while everyone was seated.' : 'I heard the cellar latch click twice before the soup cooled.');
        } else if (key.includes('question') || key.includes('prompt')) {
            value[key] = cap('Who held the cellar key when the nine o’clock bell rang?');
        } else if (key.endsWith('.want') || key.endsWith('.fear') || key.endsWith('.tell')) {
            value[key] = cap(polished ? 'Keeps one hand near the tablecloth whenever the lock is named.' : 'Watches the dining hall door whenever anyone mentions the cellar key.');
        } else if (key.endsWith('.route-type')) {
            value[key] = ROUTE_TYPE;
        } else if (key.endsWith('.epilogue') || key.includes('ending')) {
            value[key] = cap(polished ? 'Morning breaks over the wet gravel as the hall door unbolts at last.' : 'At first light the hall door swings open and the guests step into the cold rain.');
        } else {
            value[key] = cap((polished ? NEATER : PLAIN)[turn++ % PLAIN.length]);
        }
    }
    return value;
}

/** The told premise, in a genre the prompt allows: a drawn surprise may be of any genre. */
function premiseFor(prompt) {
    const told = TOLD.premise?.value ?? TOLD.premise;
    const allowed = /^- "genre": one of (.+)$/m.exec(prompt)?.[1].split(', ') ?? [told.genre];
    return allowed.includes(told.genre) ? told : { ...told, genre: allowed[0], secondaryGenre: null, intensity: null };
}

/** A model that writes, asks, checks, changes and polishes a kamige. `hold` keeps one step waiting. */
export function script() {
    const mode = { hold: '', yes: 0, pause: 0, failRevise: false };
    const seen = [];
    let release = () => {};
    let arrived = () => {};
    const say = content => ({ id: 'mock', object: 'chat.completion', model: 'mewmory-writer', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });
    const answer = (prompt, writing, revising, polishing) => {
        const part = writing ?? revising ?? polishing;
        if (/preparing a Boxes & Kitties kamige/.test(prompt)) {
            return { questions: [{ plain: 'What kind of love story should it be?', suggestions: ['Slow Burn', 'Second Chance'] }, { plain: 'How dark may a bad ending go?', suggestions: ['Sad, never cruel', 'As dark as it needs'] }], characterChecks: [] };
        }
        if (/before the kamige is written/.test(prompt)) {
            return { greeting: 'Pull up a chair, friend.', questions: [{ id: 'q-1', text: 'So, what kind of love story should it be?' }, { id: 'q-2', text: 'And how dark may a bad ending go?' }] };
        }
        if (/You are checking words of a Boxes & Kitties kamige build/.test(prompt)) {
            const keys = [...new Set([...prompt.matchAll(/"(q\d+)": \{ "answer"/g)].map(match => match[1]))];
            const found = [
                { answer: 'yes', why: 'Nobody has said yet that the lamp was moved, but the guests already talk about it.', suggestion: 'Let the cook mention the lamp one scene earlier.' },
                { answer: 'yes', why: 'The cellar door was bolted at nine, yet a guest walks in from the lane at ten.', suggestion: 'Say outright that the side door stayed unlatched until ten.' },
            ];
            return { answers: Object.fromEntries(keys.map((key, n) => [key, n === 0 && mode.yes ? found[--mode.yes] : { answer: 'no', why: '', suggestion: '' }])) };
        }
        if (revising && mode.failRevise) return {};
        if (!part) return null;
        const blanks = filled(prompt, Boolean(revising || polishing));
        const told = { ...EXTRA, premise: premiseFor(prompt) }[part] ?? TOLD[part]?.value ?? TOLD[part];
        const value = Object.keys(blanks).length ? blanks : part === 'premise' ? { ...told, length: 'short', ...(revising ? { title: 'Thirteen for Supper' } : {}) } : told;
        return { value, coverage: revising ? 'There are thirteen guests now, and the title says so.' : `Wrote the ${part}.`, questions: [], characterChecks: [] };
    };
    return {
        seen, mode,
        hold(part) {
            mode.hold = part;
            const here = new Promise(resolve => { arrived = resolve; });
            const open = new Promise(resolve => { release = resolve; });
            mode.open = open;
            return { reached: () => here, release: () => { mode.hold = ''; release(); } };
        },
        async reply(body) {
            const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
            const writing = /You are writing one part of a Boxes & Kitties kamige build: (\w+)\./.exec(prompt)?.[1];
            const revising = /You are revising one part of a Boxes & Kitties (?:kamige|campaign) build: (\w+)\./.exec(prompt)?.[1];
            const polishing = /It is one part of a Boxes & Kitties kamige build: (\w+)\./.exec(prompt)?.[1];
            const id = writing ?? (revising ? `revise:${revising}` : polishing ? `polish:${polishing}` : '');
            seen.push(id);
            if (id && id === mode.hold) {
                const { open } = mode;
                arrived();
                await open;
            } else if (mode.pause) await new Promise(resolve => setTimeout(resolve, mode.pause));
            const found = answer(prompt, writing, revising, polishing);
            return say(found ? JSON.stringify(found) : openingScene(prompt));
        },
    };
}
