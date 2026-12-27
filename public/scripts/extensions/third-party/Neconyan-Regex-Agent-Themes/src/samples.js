/**
 * Sample marker blocks in the exact shape the bundled agent prompts ask the model to emit.
 * Used by the preview gallery and by the integration test, so a theme is always previewed
 * against text the real `findRegex` actually matches.
 *
 * Keyed by spec.key. `partial` exercises the optional-capture path, where unmatched groups
 * interpolate to an empty string and rows must collapse.
 */

export const SAMPLES = Object.freeze({
    scene: {
        full: '[SCENE|Rooftop garden|Dusk|Overcast, wind rising]\ndetail: The city hums below. Someone is already here.\n[/SCENE]',
    },
    time: {
        full: '[TIME|Day 12|Thursday|21:40]\nnote: Curfew in twenty minutes.\n[/TIME]',
    },
    item: {
        full: '[ITEM|➕ GAINED|Brass key|Small, warm to the touch]\nnote: Taken from the desk drawer.\n[/ITEM]',
    },
    event: {
        full: '[EVENT|🎯 QUEST|Deliver the sealed letter|Before dawn]\ncontext: Miruku is waiting at the docks.\n[/EVENT]',
    },
    quest: {
        full: '[QUEST|📜 ACTIVE|Recover the harbour ledger|Miruku]\ngoal: Bring the ledger back before the watch changes.\ndone: Found the brass key\nleft: Open the upper vault; Slip past the clerk\noutcome: pending\n[/QUEST]',
    },
    world: {
        full: '[WORLD|🏛 CULTURE|Ashfall Quarter]\ndetail: The bells ring twice at dusk, never once.\n[/WORLD]',
    },
    status: {
        full: '[STATUS|Miruku|Sprained wrist|🟡 MODERATE]\nnote: Favouring the left hand all evening.\n[/STATUS]',
    },
    secret: {
        full: '[SECRET|Miruku|Forged the guild seal|Only the archivist]\ncontext: Fears the guild more than the law.\n[/SECRET]',
    },
    reputation: {
        full: '[REP|Dock workers|Cautiously friendly|📈 RISING]\ncause: You paid for the crate you broke.\n[/REP]',
    },
    achievement: {
        full: '[ACH|First Forgery|★★★ RARE|Passed a forged seal as genuine]\nunlocked: The archivist never looked twice.\n[/ACH]',
    },
    relationship: {
        full: '[METER|Miruku|7/10|5/10|Wary ally|🌱 Warming]\nThe shared risk on the rooftop pulled you closer.\n[/METER]',
        nonNumeric: '[METER|Miruku|High|Guarded|Wary ally|🌱 Warming]\nStill counts the exits.\n[/METER]',
    },
    'relationship-bond': {
        full: '[METER|Miruku|Wary ally|Growing closer|🌱 Warming]\nroute: Shared secrets\npath: Strangers > Allies > Confidants\nheart: 7/10\ntrust: 5/10\nwant: 4/10\nguard: 6/10\nlikes: Honest answers\ndislikes: Guild politics\ntell: Stops counting the exits\nunsaid: I hoped you would stay\nmemory: The rooftop at dusk\ndate: Tea after curfew\nturn: You returned the ledger\nnext: Say who sent you\n[/METER]',
    },
    parallel: {
        full: '[PARALLEL|City|High]\n- Docks: The night shift is short two hands.\n- Guild hall: A courier arrives asking for you by name.\n- Barracks: Patrol routes changed at sundown.\n[/PARALLEL]',
        partial: '[PARALLEL|City|Low]\n- Docks: The night shift is short two hands.\n[/PARALLEL]',
    },
    'parallel-extended': {
        full: '[OFFSCREEN|City|Rising tension]\nScene 1: Harbour tavern - Fran and the dockmaster\nFran slides a coin across the bar. "You saw the ship come in?" The dockmaster pockets it and looks at the door.\n\nScene 2: Palace kitchens - The baker\nThe baker hums over tomorrow\'s bread and scolds the new boy for burning the onions.\n\nScene 3: North road - Two couriers\nThey argue over a shortcut through the marsh. "It saves a day," one insists. The other is not convinced.\n[/OFFSCREEN]',
        partial: '[OFFSCREEN|City|Regularities]\nScene 1: Palace kitchens - The baker\nThe baker hums over tomorrow\'s bread.\n[/OFFSCREEN]',
    },
    choices: {
        full: '[CHOICES]\n1. Take the ledger and go.\n2. Ask who sent the courier.\n3. Wait until the bells ring.\n4. Leave the way you came.\n[/CHOICES]',
        partial: '[CHOICES]\n1. Take the ledger and go.\n2. Ask who sent the courier.\n[/CHOICES]',
    },
    directions: {
        full: '[DIRECTIONS]\nA. Follow the courier down to the docks.\nB. Stay and press Miruku for the truth.\nC. Search the archivist\'s desk.\nD. Slip out before the bells.\n[/DIRECTIONS]',
        partial: '[DIRECTIONS]\nA. Follow the courier down to the docks.\nB. Stay and press Miruku for the truth.\n[/DIRECTIONS]',
    },
    'npc-major': {
        full: '[NPC:MAJOR|Guild archivist]\nb: Unnamed archivist, 34, woman\na: Ink-stained cuffs, cropped grey hair, a limp she hides\np: Precise, dry, allergic to being thanked\nh: Fifteen years in the archive; the fire was never explained\nr: Distrusts the guild master; owes the dock foreman a favour\n[/NPC]',
    },
    'npc-support': {
        full: '[NPC:SUPPORT|Dock foreman]\nb: Unnamed foreman, 50s, man\na: Broad, sunburnt, missing two fingers\np: Blunt but fair\nh: Ran cargo for the guild before the split\nr: Owed a favour by the archivist\n[/NPC]',
        partial: '[NPC:SUPPORT|Dock foreman]\nb: Unnamed foreman, 50s, man\n[/NPC]',
    },
    'npc-upgrade': {
        full: '[NPC:UP|Dock foreman|MAJOR]\nb: Unnamed, 54, man, dock foreman and informal broker\na: Broad, sunburnt, missing two fingers on his right hand\np: Blunt, fair, and quietly furious about the split\nh: Ran guild cargo for twenty years before walking out\nr: Owes the archivist a favour\n[/NPC]',
    },
    'npc-minor': {
        full: '[NPC:MINOR|Ledger clerk]\nb: Unnamed clerk, 20s\na: Too-large coat, chewed pen\np: Nervous, eager to help\n[/NPC]',
    },
    'npc-ref': {
        full: 'Miruku glances up. [NPC:REF|Miruku|ink-stained cuffs|guarded] Then back to the ledger.',
    },
    'npc-rel': {
        full: '[NPC:REL|Miruku|Now willing to be seen with you in public]',
    },
    chatroom: {
        full: 'CHATROOM_STYLE|dockside\nCHATROOM|makiri|foreman|28|Night shift is short two hands.\nCHATROOM|miruku|archivist|312|>implying the guild will notice\nchatroom-reply|clerk|new|190|makiri|I can cover the ledger until dawn.\nchatroom-poll|makiri|Who watches the south gate tonight?\nchatroom-option|The clerk|64\nchatroom-option|Nobody at all|36\nchatroom-event|makiri pinned the shift poll\nCHATROOM_END',
    },
    'inbox-phone': {
        full: 'PHONE_START|Miruku|3 unread\nPHONE_TEXT|Miruku|21:41|Are you still on the roof?\nPHONE_TEXT|Miruku|21:44|The courier asked for you by name.\nPHONE_END',
    },
    'inbox-letter': {
        full: 'LETTER_START|From the Archive|Sealed at dusk\nLETTER_TEXT|Miruku|Third bell|The ledger you asked after is no longer in the vault.\nLETTER_END',
    },
    'chat-only': {
        full: 'Miruku: You are late.\nMakiri: The bells were early.',
    },
    position: {
        full: 'map-start|Harbour at dusk|Rain easing\nplace|Tavern|Warm and crowded\nwho|{{user}}|here|By the hearth|Drying a coat\nwho|Miruku|near|At the door|Watching the street\nplace|Docks|Quiet after sunset\nwho|Makiri|far|Beside the boat|Checking the ropes\nmove|Miruku|Docks|Tavern\nmap-end',
    },
    clothing: {
        full: 'clothing-start\noutfit|{{user}}|Rain-darkened navy coat; grey trousers; leather boots\noutfit|Miruku|Cream jumper with rolled sleeves; brass watch\noutfit|Léa O’Connor|Wool waistcoat; ink-stained cuffs; blue neckerchief\nclothing-end',
    },
    'visual-map': {
        full: 'map-start|Harbour at dusk|Rain easing\nplace|Tavern|here|building|Warm and crowded\npin|{{user}}|By the hearth|Drying a coat\nplace|Docks|east|water|Quiet after sunset\npin|Miruku|Beside the boat|Checking the ropes\nmove|Miruku|Tavern|Docks\nmap-end',
    },
    vitals: {
        full: 'vitals|{{user}}|Tired but safe\nbar|Health|23|-12|Bruised ribs\nbar|Satiety|41|-6|Missed lunch\nbar|Hydration|57|+15|Drank water\nbar|Energy|78|0|Steady\nbar|Morale|90|+4|Found a friend\nstatus|Bruised ribs|bad\nstatus|Sheltered|good\nvitals-end',
    },
    'plot-compass': {
        full: '**Direction:** Recover the sealed harbour ledger before the night watch changes.\n**Where we are:** Rain hammers the pier roof while {{user}} and Miruku wait behind the lantern shed with a borrowed key.\n**Possible developments:**\n1. Miruku bribes the dock clerk with the **brass token** while {{user}} slips into the records loft.\n2. Follow the *limping courier* toward the customs gate before he delivers the duplicate manifest.\n3. Wait out the watch bells and risk the patrol spotting fresh footprints in the mud.\n**Next move:** 2. Have the courier pause under the bridge lamp so {{user}} can spot the wax seal on his satchel.',
    },
    'user-stats': {
        full: '[USER_STATS]\nName: {{user}}\nLevel: 4\n\nCORE ATTRIBUTES\n**Strength**: 6/10\n**Wits**: 8/10\n\nCOMBAT\n**Swordplay**: 42/100\n\nTraits:\n- **Keen Eye**: Spots exits and tells in a crowded room.\n\nPerks:\n- **Steady Hand**: Keeps composure when a negotiation turns sour.\n[/USER_STATS]',
    },
    'level-up': {
        full: '[LEVEL_UP]\nLevel: 5\nReason: Held the east gate through the night watch.\n\nSkill Growth:\n- **Swordplay**: +4, now 46/100\n- **Tactics**: +3, now 31/100\n\nNew Perk:\n- **Night Watch**: Faster recovery after long shifts.\nEarned By: Staying on post without relief.\n\nOther Changes:\n- **Reputation**: Ward captains treat you as a veteran.\n[/LEVEL_UP]',
    },
    'memory-shard': {
        full: '# MEMORY SHARD: ARC-04\n\n## Current Snapshot\n- Location: Lantern Shed, South Pier\n- Time: Third bell after dusk, heavy rain\n- Goal: Recover the sealed harbour ledger before watch change\n- Mood: Guarded alliance, rising urgency\n\n## Tone & Atmosphere\nSalt fog clings to the pilings while distant watch bells mark each minute; every whisper carries across the wet timber.\n\n## Characters\n### Miruku\n- Role: Guild archivist, guarded ally\n- Carrying: Borrowed loft key and a **brass guild token**\n\n## Relationships\n- Miruku -> {{user}} (guarded trust): Agreed to split the watch only after {{user}} returned the missing archive receipt.\n\n## Story Events\n### 1. [Critical] The Wax-Sealed Satchel (South Pier)\n- What happened: {{user}} spotted the limping courier pausing under the bridge lamp with a duplicate manifest.\n- Aftermath: Miruku traded a spare coat for two minutes of quiet from the dock clerk.\n\n### 2. [Major] The Second Bell\n- What happened: The patrol swapped lantern oil early, narrowing the window into the records loft.\n\n## Key Scenes\n### The Lantern Shed Bargain\nRain hammered the corrugated roof as Miruku slid the brass key across the crate. Neither of them pretended the alliance would outlast sunrise.\n\nMiruku checked the harbor bell twice, counting the seconds between patrol lanterns before nodding toward the stair.\n\n## Memorable Quotes & Voices\n- Miruku: "Count the exits first, then ask who locked them." (quiet warning at the door)\n\n## Callbacks & Loose Threads\n- [Open] Missing Harbour Ledger: Still locked inside the upper vault above the customs desk.\n- [Planted] Limping Courier: Left muddy bootprints leading toward the north sluice.\n- [Moderate] Customs Seal: A second wax stamp matches the clerk\'s sleeve button.\n- [Resolved] Archive Receipt: Returned to Miruku before the first bell.\n- [Minor] Lantern Oil Shortage: Patrol lamps flicker faster along the eastern quay.',
    },
    bold: {
        full: 'The seal was **already broken** when you found it.',
    },
});

/** The sample text for a spec, preferring the fullest variant. */
export function sampleFor(spec, variant = 'full') {
    const entry = SAMPLES[spec.key];
    if (!entry) {
        return null;
    }
    return entry[variant] ?? entry.full ?? null;
}
