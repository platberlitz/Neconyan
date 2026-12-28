// Turns the codes of the kamige checks into sentences a person can act on: what is
// wrong, where, and the first thing to change. The codes themselves stay in the answer.

import { routeKey } from './kamige-names.js';

const PARTS = Object.freeze({
    scenes: 'Scenes', talks: 'Lines', script: 'Script', testimonies: 'Testimonies', bonds: 'Bonds', routes: 'Routes', loops: 'Loops',
    endings: 'Endings', facts: 'Facts', finale: 'Finale', places: 'Places', brief: 'Brief', core: 'Core', cast: 'Cast', loot: 'Items', premise: 'Premise',
});

/** What a shape check refused, by the last word of its code. */
const SHAPES = Object.freeze({
    shape: part => `Something in ${part} is of the wrong kind. Take it out or write it again.`,
    id: part => `Something in ${part} has a name the game cannot use. Use small letters, numbers and hyphens, 64 at most.`,
    'too-many': part => `There is more in ${part} than the game can keep. Take some out.`,
    'too-long': part => `A text in ${part} is too long. Keep a line to 600 characters and the name of a meter to 12.`,
    'too-deep': part => `A condition in ${part} is nested too deeply. Make it simpler.`,
    name: part => `Something in ${part} has a field name the game cannot use. Rename it or take it out.`,
});

// Codes of checkKamige, authoredKamige and the script check, most particular first. `$1` is what the brackets caught.
const REASONS = [
    [/^(bonds):off$/, 'brief', 'Bonds are off, but the chapters still hold routes for people to bond with. Turn bonds on again, or clear the chapters on the Scenes tab and lay them out again. A version is saved first.'],
    [/^bonds:on$/, 'scenes', 'The chapters were laid out without bonds. Clear them on the Scenes tab, then lay them out again. A version is saved first.'],
    [/^testimony\.(.+?):costly-way:no-price$/, 'testimonies', 'The costly way in \'$1\' costs nothing yet. Let it cost a meter.'],
    [/^[a-z]+\.(.+?):(?:.*:)?meter-unknown:(.+)$/, null, 'Something here uses the meter \'$2\', which this kamige does not have. Take that out, or add the meter in the Brief.'],
    [/^[a-z]+\.(.+?):(?:.*:)?meter-person:(.+)$/, null, 'Something here uses the meter \'$2\' in the wrong way. A meter for Closeness or Safety needs a person, and any other meter counts for the whole story.'],
    [/^meter\.(.+):never-moves$/, 'brief', 'Nothing in the story moves the meter \'$1\'. Let an answer or the costly way of a hearing change it, or take the meter out.'],
    [/^lock:earned-without-meter$/, 'routes', 'No meter follows people, so nobody can be closest. Let the player choose the route, or add a meter for Closeness or Safety in the Brief.'],
    [/^scene\.(.+?):lock-(?:question|says-nothing)$/, 'routes', 'The question that settles the route needs words, and it has to say: This choice decides whose story you follow.'],
    [/^scene\.(.+?):lock-(?:label|options)$/, 'routes', 'The question that settles the route needs one answer for each route, 12 to 140 characters long.'],
    [/^places\.place\.(\d+):count$/, 'places', 'Place $1 does not have the number of actions this story needs. Open Places to see how many it takes.'],
    [/^places\.place\.(\d+):text$/, 'places', 'Place $1 has an action with nothing written in it, or with words the game cannot use. Write it again.'],
    [/^(?:places|core)\.places\b/, 'places', 'The story needs six places, each with a name of its own.'],
    [/^core\.(acts?)\b/, 'core', 'The story needs three chapters, each with a title, a goal and three steps.'],
    [/^core\.digest\b/, 'core', 'Nothing is written yet about what is really going on. Write it under World.'],
    [/^cast:count$/, 'brief', 'A kamige has room for two invited characters, or one when your Game Master is somebody to bond with. Take the others out under Bring along.'],
    [/^cast\.people:count$/, 'cast', 'The story needs six people. Give each one a name, a role and a secret.'],
    [/^cast\.person\.(\d+):text$/, 'cast', 'Person $1 needs a name, a role and a secret.'],
    [/^cast\.people:duplicate/, 'cast', 'Two people share a name. Give each one a name of their own.'],
    [/^loot\.items:/, 'loot', 'The list of items is too short, too long or has a gap. Open Loot to see how many it takes.'],
    [/^finale\.actions:/, 'finale', 'The finale needs five actions, each with something written in it.'],
    [/banned-name\((.+)\)/, null, 'The game does not use the name \'$1\'. Choose another one.'],
    [/^script:too-long$/, 'script', 'The script is over 1,200,000 characters, the most one kamige can hold. Shorten some scenes.'],
    [/^script\.(.+)\.recalls:(.+):may-be-unheard$/, 'script', 'A script line in the scene \'$1\' reminds the player of the line \'$2\', but the player may not have heard it. Make an earlier scene on every path wait for that line, or take the reminder out.'],
    [/^script\.heart\.(.+?):unknown$/, 'script', 'The script has words for a heart event \'$1\' that does not exist. Add the event to Bonds, or take the words out.'],
    [/^script\.(.+?):scene-unknown$/, 'script', 'The script has words for a scene \'$1\' that does not exist. Add the scene, or take the words out.'],
    [/^script\.(.+?):missing$/, 'script', 'The script has nothing to say at \'$1\'. Write at least one line there.'],
    [/^script\.(.+?):may-be-empty$/, 'script', 'At \'$1\' every script line has a condition, so the page could be empty. Leave one line without a condition.'],
    [/^script\.(.+?):not-present$/, 'script', 'At \'$1\' somebody speaks who is not in that scene. Add them to the scene, or give the line to somebody else.'],
    [/^script\.(.+?):too-many-lines$/, 'script', 'At \'$1\' the script has too many lines. Keep to 40 for a scene and 8 after an answer.'],
    [/^script[.:]/, 'script', 'The script has a line the game cannot show. Write that line again.'],
    [/^endings:win$/, 'endings', 'None of the endings is a good one. Make at least one of them a triumph or a victory.'],
    [/^endings:loss$/, 'endings', 'None of the endings is a bad one. Make at least one of them a defeat or a death.'],
    [/^route\.(.+):no-good-ending$/, 'endings', 'The route \'$1\' has no good ending. Make one of its endings a triumph or a victory.'],
    [/^route\.(.+):only-good-endings$/, 'endings', 'The route \'$1\' has only good endings. Give it one that is not a triumph or a victory.'],
    [/^ending\.(.+):reserved-id$/, 'endings', 'The ending \'$1\' has a name that starts with \'early-\', which the game keeps for stories that stop early. Give it another name.'],
    [/^ending\.(.+):unknown-fact$/, 'endings', 'The ending \'$1\' teaches a fact that does not exist. Add the fact, or take it off the ending.'],
    [/^ending\.(.+):not-one-route$/, 'endings', 'The ending \'$1\' does not belong to one route. Let its condition name exactly one.'],
    [/^ending\.(.+?):/, 'endings', 'The ending \'$1\' cannot be reached as it is written. Check its condition.'],
    [/^early-endings/, 'script', 'A story written ahead needs a title and at least one line for each way it can stop early: Health, Resolve, Doom and giving up.'],
    [/^testimony\.(.+?):costly-way:cost-not-always-payable/, 'testimonies', 'The costly way in \'$1\' asks for something the player may not have. Let it cost a meter, which can always be paid.'],
    [/^testimony\.(.+?):no-costly-way$/, 'testimonies', '\'$1\' has no costly way, so a player without evidence could never leave it. Write one, and let it cost a meter.'],
    [/^testimony\.(.+?):costly-way:/, 'testimonies', 'The costly way in \'$1\' has a price the game cannot take. Let it cost a meter.'],
    [/^(?:testimony|deduction)\.(.+?):.*(?:fact|item|person)-unknown:(.+)$/, 'testimonies', '\'$1\' asks for \'$2\', which is nowhere in the story. Add it, or ask for something that is.'],
    [/^lost-hearing:unknown$/, 'testimonies', 'The rule for a lost last hearing is unknown.'],
    [/^lost-hearing:no-final-hearing$/, 'testimonies', 'This story keeps the player\'s answers when a last hearing is lost, but has no final hearing.'],
    [/^testimony\.(.+):decisive-off$/, 'testimonies', 'Decisive hearings are off, but \'$1\' is one. Turn them on in the Brief, or take the hearing out of the last scene.'],
    [/^testimony\.(.+):results$/, 'testimonies', '\'Press hard\' in \'$1\' needs its five results, one for each way a roll can go.'],
    [/^testimony\.(.+):needs-one-scene$/, 'testimonies', '\'$1\' needs exactly one scene that opens it. Name it in that scene.'],
    [/^(?:testimony|deduction)\.(.+?):evidence-unreachable/, 'testimonies', '\'$1\' asks for something the player may not have found by then. Let an earlier scene give the item or the fact. A person counts once the player has met them, or once a fact the player holds names them.'],
    [/^(?:testimony|deduction)\.(.+?):/, 'testimonies', '\'$1\' cannot be settled as it is written. Check its statements, its evidence and its costly way.'],
    [/^(?:finale|action)\.(.+):results$/, null, 'The action \'$1\' needs its five results, one for each way a roll can go.'],
    [/^loops:off(?::(.+))?$/, 'loops', 'Loops are off, but this build still remembers earlier tellings. Turn Loops on, or take those conditions out.'],
    [/^loops\.opens\.(.+?):/, 'loops', 'Loops opens a route \'$1\' that does not exist, or opens it after one that does not. Check the routes it names.'],
    [/^loops\.learned\.(.+?):/, 'loops', 'Loops says what the ending \'$1\' teaches, but that ending does not exist.'],
    [/^kamige:unreadable$/, null, 'Some of the rules in this build cannot be read. Look at Scenes, Lines, Testimonies and Routes for something left half-written.'],
    [/^kamige:length$/, 'premise', 'Choose one of the four lengths for this kamige.'],
    [/^meters?[.:]/, 'brief', 'The meters do not work as they are. Keep to four, with at most one for Closeness and one for Safety, and let every meter move somewhere.'],
    [/^bonded:count$/, 'brief', 'Choose two to five people to bond with. One is enough only when the story has a single route.'],
    [/^bonded\.(.+?):top-stage-too-early$/, 'scenes', '\'$1\' can reach the last stage before the story is half told. Let fewer of the early answers bring you closer, or by less.'],
    [/^bonded\.(.+?):/, 'brief', '\'$1\' cannot be somebody to bond with. Choose a person who is in the cast, once.'],
    [/^(?:people|event)\.(.+?):/, 'bonds', 'Bonds has something about \'$1\' that the game cannot use. Check their likes, their stages and their heart events.'],
    [/^line\.(.+?):speaker-absent/, 'talks', 'The line \'$1\' is said by somebody who is not in its scene. Add them to the scene, or give the line to somebody else.'],
    [/^line\.(.+?):/, 'talks', 'The line \'$1\' cannot be said as it is written. Check its text, its condition and what it gives.'],
    [/^talks\.(.+):scene-unknown$/, 'talks', 'Lines are written for a scene \'$1\' that does not exist. Add the scene, or take the lines out.'],
    [/^talks?[.:]/, 'talks', 'One of the lines cannot be said where it stands. Check who says it and what it gives.'],
    [/^routes:too-many$/, 'routes', 'This length has no room for so many routes. Take one out, or choose a longer length.'],
    [/^lock:/, 'routes', 'The scene where the player chooses a route is missing or cannot decide. Give the story one, before the last chapter.'],
    [/^route\.(.+?):/, 'routes', 'The route \'$1\' does not work as it is written. Check who it follows, its scenes and what opens it.'],
    [/^routes[.:]/, 'routes', 'The routes do not work together as they are. Check that one of them follows nobody.'],
    [/^chart:too-many/, 'scenes', 'The story has more paths than the game can check. Take out some answers or conditions.'],
    [/^scene\.(.+?):/, 'scenes', 'The scene \'$1\' does not work as it is written. Check its order, its place, who is there and what it asks.'],
    [/^decision\.(.+?):/, 'scenes', 'The question \'$1\' does not work as it is written. Give it two to four different answers.'],
    [/^(?:chart|scenes|path)[.:]/, 'scenes', 'The scenes do not lead from the first chapter to an ending. Check their order and their conditions.'],
    [/^(?:finale|places)\..*skill/, null, 'Every action in a kamige needs to name its skill. Choose one for each action.'],
];

/** Codes of the shape checks begin with the part and end with one of those words. */
const SHAPE_CODE = /^(?!routes:too-many$)(?:scenes|talks|script|testimonies|bonds|routes|loops|endings|facts|finale|places|brief)[.:](?:.*:)?(?:shape|id|too-many|too-deep|name|(?<!^script:)too-long)$/;

/** Codes that begin with a route. Everywhere else an id that a route shares is its person's. */
const ROUTE_CODE = /^(?:route|loops\.opens)\./;

/** Where the thing a code begins with is written. */
const HOLDERS = Object.freeze({
    action: 'places', scene: 'scenes', decision: 'scenes', testimony: 'testimonies', deduction: 'testimonies', line: 'talks',
    ending: 'endings', people: 'bonds', event: 'bonds', route: 'routes', lock: 'routes',
});

const labelOf = part => PARTS[part] ?? null;

/** {part, code, text} for one code. `part` is null when the code belongs to no single part. */
export function kamigeReason(code, names = {}) {
    const whole = String(code);
    // What a scene holds is named by itself: the hearing is wrong, not the scene around it.
    const text = whole.replace(/^scene\.[^:]+:(?=(?:testimony|deduction|decision|line)\.)/, '');
    const fault = SHAPE_CODE.test(text) ? SHAPES[text.slice(text.lastIndexOf(':') + 1)] : null;
    if (fault) return { part: partIn(text), code: whole, text: fault(labelOf(partIn(text))) };
    // This one is about the id itself.
    const known = text.endsWith(':reserved-id') ? {} : names;
    const called = (id, n) => [...(n === 1 && ROUTE_CODE.test(text) ? [routeKey(id)] : []), id].filter(key => Object.hasOwn(known, key)).map(key => known[key])[0] ?? id;
    for (const [pattern, part, sentence] of REASONS) {
        const match = pattern.exec(text);
        if (match) return { part: part ?? partIn(text), code: whole, ...(match[1] ? { id: match[1] } : {}), text: sentence.replace(/\$(\d)/g, (_, n) => called(match[Number(n)] ?? '', Number(n))) };
    }
    const part = partIn(text);
    return { part, code: whole, text: `${labelOf(part) ?? 'This build'} does not work as it is written. Check it, then try again.` };
}

function partIn(code) {
    const name = /^(?:parts\.)?([a-z]+)/.exec(code)?.[1];
    if (Object.hasOwn(HOLDERS, name ?? '')) return HOLDERS[name];
    return Object.hasOwn(PARTS, name ?? '') ? name : null;
}

/** One entry for each thing to put right: the part to open, what is wrong there, and what it is about. */
export function kamigeProblems(codes, names) {
    const seen = new Map();
    for (const code of codes) {
        const { part, text, id = null } = kamigeReason(code, names);
        if (!seen.has(text)) seen.set(text, { part, text, ...(id ? { id } : {}) });
    }
    return [...seen.values()].slice(0, 40);
}

export const partNames = parts => parts.map(part => labelOf(part) ?? 'One part').join(', ');
export const missingProblems = parts => parts.map(part => ({ part, text: `${labelOf(part) ?? 'One part'}: nothing is written here yet.` }));

/** The first few reasons as one message, each said once. */
export function kamigeReasons(codes, most = 3, names = {}) {
    const texts = [...new Set(codes.map(code => kamigeReason(code, names).text))];
    const rest = texts.length - most;
    return [...texts.slice(0, most), ...(rest > 0 ? [`There is more to look at after that: ${rest}.`] : [])].join(' ');
}

/** What a sealed kamige may say about a refused save: the player's own brief in full, and of the rest only which part it is. */
export function sealedReasons(codes) {
    const own = codes.filter(code => /^brief[.:]/.test(code));
    return {
        message: own.length === codes.length && own.length ? kamigeReasons(own) : 'Something in this sealed kamige does not fit together, so nothing was saved. Reload it and try again.',
        errors: [...own, ...new Set(codes.filter(code => !own.includes(code)).map(code => kamigeReason(code).part ?? 'build'))],
    };
}
