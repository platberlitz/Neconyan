// Turns the codes of the kamige checks into sentences a person can act on: what is
// wrong, where, and the first thing to change. The codes themselves stay in the answer.

const PARTS = Object.freeze({
    scenes: 'Scenes', talks: 'Lines', script: 'Script', testimonies: 'Testimonies', bonds: 'Bonds', routes: 'Routes', loops: 'Loops',
    endings: 'Endings', facts: 'Facts', finale: 'Finale', places: 'Places', brief: 'Brief', core: 'Core', cast: 'Cast', loot: 'Items', premise: 'Premise',
});

/** What a shape check refused, by the last word of its code. */
const SHAPES = Object.freeze({
    shape: 'holds something of the wrong kind. Take it out or write it again.',
    id: 'has a name the game cannot use. Use small letters, numbers and hyphens, 64 at most.',
    'too-many': 'holds more than the game can keep. Take some out.',
    'too-long': 'has a text that is too long. Shorten it to 600 characters or fewer.',
    'too-deep': 'has conditions nested too deeply. Make them simpler.',
    name: 'has a field name the game cannot use. Rename it or take it out.',
});

// Codes of checkKamige, authoredKamige and the script check, most particular first. `$1` is what the brackets caught.
const REASONS = [
    [/^script:too-long$/, 'script', 'The script is over 1,200,000 characters, the most one kamige can hold. Shorten some scenes.'],
    [/^script\.(.+)\.recalls:(.+):may-be-unheard$/, 'script', 'A script line in the scene \'$1\' reminds the player of the line \'$2\', but the player may not have heard it. Make an earlier scene on every path wait for that line, or take the reminder out.'],
    [/^script\.heart\.(.+?):unknown$/, 'script', 'The script has words for a heart event \'$1\' that does not exist. Add the event to Bonds, or take the words out.'],
    [/^script\.(.+?):scene-unknown$/, 'script', 'The script has words for a scene \'$1\' that does not exist. Add the scene, or take the words out.'],
    [/^script\.(.+?):missing$/, 'script', 'The script has nothing to say at \'$1\'. Write at least one line there.'],
    [/^script\.(.+?):may-be-empty$/, 'script', 'At \'$1\' every script line has a condition, so the page could be empty. Leave one line without a condition.'],
    [/^script\.(.+?):not-present$/, 'script', 'At \'$1\' somebody speaks who is not in that scene. Add them to the scene, or give the line to somebody else.'],
    [/^script\.(.+?):too-many-lines$/, 'script', 'At \'$1\' the script has too many lines. Keep to 40 for a scene and 8 after an answer.'],
    [/^script[.:]/, 'script', 'The script has a line the game cannot show. Write that line again.'],
    [/^ending\.(.+):reserved-id$/, 'endings', 'The ending \'$1\' has a name that starts with \'early-\', which the game keeps for stories that stop early. Give it another name.'],
    [/^ending\.(.+):unknown-fact$/, 'endings', 'The ending \'$1\' teaches a fact that does not exist. Add the fact, or take it off the ending.'],
    [/^ending\.(.+):not-one-route$/, 'endings', 'The ending \'$1\' does not belong to one route. Let its condition name exactly one.'],
    [/^ending\.(.+?):/, 'endings', 'The ending \'$1\' cannot be reached as it is written. Check its condition.'],
    [/^early-endings/, 'script', 'A story written ahead needs a title and at least one line for each way it can stop early: Health, Resolve, Doom and giving up.'],
    [/^(?:testimony|deduction)\.(.+):.*cost/, 'testimonies', 'The costly way in \'$1\' asks for something the player may not have. Let it cost a meter, which can always be paid.'],
    [/^testimony\.(.+):decisive-off$/, 'testimonies', 'Decisive hearings are off, but \'$1\' is one. Turn them on in the Brief, or take the hearing out of the last scene.'],
    [/^testimony\.(.+):results$/, 'testimonies', '\'Press hard\' in \'$1\' needs its five results, one for each way a roll can go.'],
    [/^testimony\.(.+):needs-one-scene$/, 'testimonies', '\'$1\' needs exactly one scene that opens it. Name it in that scene.'],
    [/^(?:testimony|deduction)\.(.+?):/, 'testimonies', '\'$1\' cannot be settled as it is written. Check its statements, its evidence and its costly way.'],
    [/^(?:finale|action)\.(.+):results$/, null, 'The action \'$1\' needs its five results, one for each way a roll can go.'],
    [/^loops:off(?::(.+))?$/, 'loops', 'Loops are off, but this build still remembers earlier tellings. Turn Loops on, or take those conditions out.'],
    [/^loops\.opens\.(.+?):/, 'loops', 'Loops opens a route \'$1\' that does not exist, or opens it after one that does not. Check the routes it names.'],
    [/^loops\.learned\.(.+?):/, 'loops', 'Loops says what the ending \'$1\' teaches, but that ending does not exist.'],
    [/^kamige:unreadable$/, null, 'Some of the rules in this build cannot be read. Look at Scenes, Lines, Testimonies and Routes for something left half-written.'],
    [/^kamige:length$/, 'premise', 'Choose one of the four lengths for this kamige.'],
    [/^meters?[.:]/, 'brief', 'The meters do not work as they are. Keep to four, with at most one for Closeness and one for Safety, and let every meter move somewhere.'],
    [/^bonded:count$/, 'brief', 'Choose two to five people to bond with. One is enough only when the story has a single route.'],
    [/^bonded\.(.+?):/, 'brief', '\'$1\' cannot be somebody to bond with. Choose a person who is in the cast, once.'],
    [/^(?:people|event)\.(.+?):/, 'bonds', 'Bonds has something about \'$1\' that the game cannot use. Check their likes, their stages and their heart events.'],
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

const labelOf = part => PARTS[part] ?? null;

/** {part, code, text} for one code. `part` is null when the code belongs to no single part. */
export function kamigeReason(code) {
    const text = String(code);
    for (const [pattern, part, sentence] of REASONS) {
        const match = pattern.exec(text);
        if (match) return { part: part ?? partIn(text), code: text, text: sentence.replace(/\$(\d)/g, (_, n) => match[Number(n)] ?? '') };
    }
    const part = partIn(text);
    const fault = SHAPES[text.slice(text.lastIndexOf(':') + 1)];
    if (fault) return { part, code: text, text: `${labelOf(part) ?? 'This build'} ${fault}` };
    return { part, code: text, text: `${labelOf(part) ?? 'This build'} does not work as it is written. Check it, then try again.` };
}

function partIn(code) {
    const name = /^(?:parts\.)?([a-z]+)/.exec(code)?.[1];
    if (name === 'action') return 'places';
    return Object.hasOwn(PARTS, name ?? '') ? name : null;
}

/** The first few reasons as one message, each said once. */
export function kamigeReasons(codes, most = 3) {
    const texts = [...new Set(codes.map(code => kamigeReason(code).text))];
    const rest = texts.length - most;
    return [...texts.slice(0, most), ...(rest > 0 ? [`There is more to look at after that: ${rest}.`] : [])].join(' ');
}
