// The bonds the house Game Masters bring to a kamige: what each of them likes,
// wants and hides, their heart events, their own route and how they sound at
// every stage of a bond. All three start as strangers.

import { deepFreeze } from '../rules/canonical.js';
import { GM_AVATAR_ID } from '../rules/gm-avatar.js';

/** Which role of meter each sheet figure stands for. */
const ROLE_OF = Object.freeze({ heart: 'closeness', trust: 'safety' });

const SHEETS = deepFreeze({
    beau: {
        npc: 'npc-gm-avatar',
        gm: 'beau',
        start: { heart: 0, trust: 0 },
        routeType: 'Secret Admirer',
        likes: ['gentle', 'forgiving', 'playful', 'honest'],
        dislikes: ['pushy', 'reckless', 'secretive'],
        words: {
            want: 'To look after you well enough that you would choose him even without the coat and the tray.',
            guard: 'That most of the polish is a performance, and that he rehearses it when you are out of the room.',
            tell: 'He catches himself mid-boast, and his bow tie gets more crooked the more he means it.',
            unsaid: 'He is proud of you to a degree no butler should be.',
        },
        clues: {
            noticed: 'Let a small mishap pass without a fuss.',
            acquaintance: 'Ask how he is, then wait for the second answer.',
            familiar: 'Join in when he is being silly.',
            friendly: 'Spend free time with him when there is nothing to serve.',
            close: 'Tell him the truth, even when it is not a compliment.',
            confidant: 'He needs to trust you. Keep a promise he heard you make.',
            intimate: 'Notice him when he is not performing.',
            devoted: 'Let him be plain with you, and be plain back.',
        },
        events: [
            {
                id: 'beau-rehearsal',
                atStage: 'familiar',
                title: 'The Seven-Course Rehearsal',
                goal: 'He serves you a grand dinner with one plate and one candle. It falls apart by the second course, and you both eat toast.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 2 },
                    { op: 'bond.reveal', npc: 'npc-gm-avatar', like: 'playful' },
                ],
            },
            {
                id: 'beau-curtain',
                atStage: 'friendly',
                title: 'Behind the Curtain',
                goal: 'You catch him practising tomorrow\'s flourish alone. He asks whether you would like him better without it.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 },
                    { op: 'meter.add', meter: 'trust', npc: 'npc-gm-avatar', amount: 1 },
                    { op: 'bond.reveal', npc: 'npc-gm-avatar', like: 'gentle' },
                ],
            },
            {
                id: 'beau-bow-tie',
                atStage: 'close',
                title: 'The Crooked Bow Tie',
                goal: 'He stands still long enough for you to straighten his bow tie, and forgets the clever thing he was going to say.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 2 },
                    { op: 'meter.add', meter: 'trust', npc: 'npc-gm-avatar', amount: 1 },
                ],
                moment: 'Beau looking down, flustered, while you straighten his bow tie by lamplight.',
            },
            {
                id: 'beau-no-flourish',
                atStage: 'confidant',
                title: 'No Flourish',
                goal: 'He sets the tray down and tells you what he feels in one plain sentence. You answer it, or ask him to wait.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 2 },
                    { op: 'meter.add', meter: 'trust', npc: 'npc-gm-avatar', amount: 1 },
                ],
            },
        ],
        route: {
            id: 'route-beau',
            npc: 'npc-gm-avatar',
            when: [
                { stage: 'friendly', npc: 'npc-gm-avatar', op: '>=' },
                { meter: 'trust', npc: 'npc-gm-avatar', op: '>=', value: 2 },
            ],
        },
        freeTime: [
            {
                title: 'Polishing the Good Silver',
                goal: 'You sit together and polish silver. He tells you about each piece and gets one of them wrong.',
                effects: [{ op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 }],
            },
            {
                title: 'A Walk With No Schedule',
                goal: 'He has written a schedule for the walk. You can lose it for him.',
                effects: [{ op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 }],
            },
            {
                title: 'The Second-Best Biscuits',
                goal: 'He asks you to judge two plates of biscuits and stands far too close while you do.',
                effects: [{ op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 }],
            },
        ],
        lines: {
            stranger: 'Good evening, my lord. Beau, at your service. The crash you heard was the welcome. (´• ω •`)ゞ',
            noticed: 'You came back, my lord. I had a remark ready for that and I appear to have put it down somewhere. (・_・;)',
            acquaintance: 'Two sugars, my lord. I remembered. I also wrote it on my cuff, but chiefly I remembered. (๑•̀ㅂ•́)و',
            familiar: 'I saved you the good chair. It is the one that does not wobble. I found that out the brisk way. (；・∀・)',
            friendly: 'I do this for every guest, my lord. That is, ah, untrue. I have never done this for any guest. (・_・;)',
            close: 'You have flour on your cheek. I could, that is, there is a napkin. I am holding the napkin. (；・∀・)',
            confidant: 'May I say something without the voice, my lord? I practise the voice. I do not practise being glad to see you. (´•ω•`)',
            intimate: 'Stay a little longer. There is no tea to justify it. I should simply like you to stay. (´•ω•`)',
            devoted: 'I love you, my lord. There was a longer version. It had candles in it. That was the part I meant. (´• ω •`)ゞ',
            wary: 'Of course, my lord. I shall just stand over here. It is a perfectly good spot. (・_・;)',
            guarded: 'Your tea, my lord. I have nothing amusing to add to it today. (・_・;)',
            resentful: 'I laughed when you said it. I would like you to know that I did not find it funny. (´•ω•`)',
            hostile: 'You will be served, my lord, because I do my work properly. Please do not mistake it for kindness. ( ; ･`д･´)',
            nemesis: 'I have put the tray down. I will not be picking it up for you again. ( ; ω ; )',
        },
    },
    bella: {
        npc: 'npc-gm-avatar',
        gm: 'bella',
        start: { heart: 0, trust: 0 },
        routeType: 'Slow Burn',
        likes: ['careful', 'patient', 'practical', 'honest'],
        dislikes: ['reckless', 'flattering', 'pushy'],
        words: {
            want: 'For you to come home in one piece, and to be asked to stay in the room once you have.',
            guard: 'How closely she keeps count of you: your steps, your scratches, the hour you came in.',
            tell: 'The pause before praise gets shorter, and she counts things that do not need counting.',
            unsaid: 'She would like to be looked after, once, without having to request it.',
        },
        clues: {
            noticed: 'Take a sensible precaution where she can see it.',
            acquaintance: 'Give her a straight answer the first time.',
            familiar: 'Let the pause finish. She has not stopped talking.',
            friendly: 'Spend free time on something useful, side by side.',
            close: 'Come back unhurt from something you planned well.',
            confidant: 'She needs to trust you. Admit a mistake before she finds it.',
            intimate: 'Look after her without announcing it.',
            devoted: 'Ask her to stay, and let her answer slowly.',
        },
        events: [
            {
                id: 'bella-inspection',
                atStage: 'familiar',
                title: 'The Inspection',
                goal: 'She inspects your room, finds three faults, and quietly mends the one you had been putting up with.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 },
                    { op: 'meter.add', meter: 'trust', npc: 'npc-gm-avatar', amount: 1 },
                    { op: 'bond.reveal', npc: 'npc-gm-avatar', like: 'practical' },
                ],
            },
            {
                id: 'bella-late-lamp',
                atStage: 'friendly',
                title: 'The Lamp Was Already Lit',
                goal: 'You come in late and find her awake with a cold cup of tea. She says the lamp needed testing. You may let her keep the excuse.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 },
                    { op: 'meter.add', meter: 'trust', npc: 'npc-gm-avatar', amount: 1 },
                    { op: 'bond.reveal', npc: 'npc-gm-avatar', like: 'patient' },
                ],
            },
            {
                id: 'bella-tray',
                atStage: 'close',
                title: 'The Tray That Was Never There',
                goal: 'She drops a tray in front of you. For once she does not pretend otherwise, and lets you help pick up the pieces.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 2 },
                    { op: 'meter.add', meter: 'trust', npc: 'npc-gm-avatar', amount: 1 },
                ],
                moment: 'Bella kneeling among broken china, looking up at you with her composure gone.',
            },
            {
                id: 'bella-adequate',
                atStage: 'confidant',
                title: 'A Better Word Than Adequate',
                goal: 'She tries to say what you are to her, rejects three words aloud, and finds the fourth. You answer it, or ask her to wait.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 2 },
                    { op: 'meter.add', meter: 'trust', npc: 'npc-gm-avatar', amount: 1 },
                ],
            },
        ],
        route: {
            id: 'route-bella',
            npc: 'npc-gm-avatar',
            when: [
                { stage: 'friendly', npc: 'npc-gm-avatar', op: '>=' },
                { meter: 'trust', npc: 'npc-gm-avatar', op: '>=', value: 4 },
            ],
        },
        freeTime: [
            {
                title: 'The Linen Cupboard',
                goal: 'You fold sheets together. She refolds one of yours. By the end she leaves them alone.',
                effects: [{ op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 }],
            },
            {
                title: 'An Hour of Accounts',
                goal: 'She reads out figures and you check them. She has left one error in, to see whether you say so.',
                effects: [{ op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 }],
            },
            {
                title: 'The Long Way Round',
                goal: 'She walks the boundary wall every evening. Tonight she allows company, and slows down for it.',
                effects: [{ op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 }],
            },
        ],
        lines: {
            stranger: 'Bella. Head of household. Wipe your feet. We shall see about the rest.',
            noticed: 'You closed the gate behind you. Most do not. Noted.',
            acquaintance: 'Three questions, and you answered all three. That is unusual. Continue.',
            familiar: 'Your coat was torn at the cuff. It is no longer torn. We need not discuss it.',
            friendly: 'You are eleven minutes late. I was not counting. The clock was, and I happened to be facing it.',
            close: 'That was competent, {title}. ... It was more than competent. I am correcting the record while I still have the nerve.',
            confidant: 'Beau believes I do not get frightened. He is mistaken. I had two lamps lit last night. One was for you.',
            intimate: 'Sit. You have looked after everyone else today, and I find I would like, very much and for no household reason whatever, to have you here beside me until the fire goes out.',
            devoted: 'One house. Two chairs. I love you. I have checked it twice, and the figure is correct.',
            wary: 'You said nine. It is ten. I will remember the difference.',
            guarded: 'The door to my study is closed. That was deliberate.',
            resentful: 'I mended that for you. You did not look at it. Very well. I shall stop.',
            hostile: 'One warning. This is it. I do not keep a second in reserve.',
            nemesis: 'Your bags are packed. Two cases, one hat. The door is behind you.',
        },
    },
    'mecha-kris': {
        npc: 'npc-gm-avatar',
        gm: 'mecha-kris',
        start: { heart: 0, trust: 0 },
        routeType: 'Friends to Lovers',
        likes: ['blunt', 'honest', 'loyal', 'bold'],
        dislikes: ['secretive', 'flattering', 'pushy'],
        words: {
            want: 'Somebody blunt who sticks around, even when he is being a flat, sarcastic pain in the ass.',
            guard: 'That he expects to be left, and is always working out how soon.',
            tell: 'His fans spin up, he stares at the floor and he loses his words.',
            unsaid: 'He has already decided you are one of his people, and it scares him.',
        },
        clues: {
            noticed: 'Say what you mean. He will not pick up a hint.',
            acquaintance: 'Ask about his cats, his games or a puzzle, and let him ramble.',
            familiar: 'Tell him when you disagree. He would rather know.',
            friendly: 'Spend free time with him sitting down.',
            close: 'Come back when you said you would.',
            confidant: 'He needs to trust you. Stay after he has been difficult.',
            intimate: 'Tell him plainly that you like him. Then say it again.',
            devoted: 'Tell him you are staying, and mean it.',
        },
        events: [
            {
                id: 'mk-eggs',
                atStage: 'familiar',
                title: 'Eggs, Again',
                goal: 'He cooks for you because you had a bad day. The eggs are far too salty. You can tell him so, and he likes you better for it.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 2 },
                    { op: 'bond.reveal', npc: 'npc-gm-avatar', like: 'honest' },
                ],
            },
            {
                id: 'mk-cats',
                atStage: 'friendly',
                title: 'Eleven Cats, One Couch',
                goal: 'The cats settle on him, then on you, and nobody can move for an hour. He talks more than he has all week.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 },
                    { op: 'meter.add', meter: 'trust', npc: 'npc-gm-avatar', amount: 1 },
                    { op: 'bond.reveal', npc: 'npc-gm-avatar', like: 'loyal' },
                ],
                moment: 'Mecha-Kris and you pinned to a couch under a pile of cats, his rib vents glowing cyan.',
            },
            {
                id: 'mk-straight',
                atStage: 'close',
                title: 'Say It Straight',
                goal: 'You flirt and he misses it completely. You say it again in plain words. His fans hit full speed and he addresses the floor.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 2 },
                    { op: 'meter.add', meter: 'trust', npc: 'npc-gm-avatar', amount: 1 },
                    { op: 'bond.reveal', npc: 'npc-gm-avatar', like: 'blunt' },
                ],
            },
            {
                id: 'mk-still-here',
                atStage: 'confidant',
                title: 'Still Here',
                goal: 'After a bad argument he assumes you have gone for good. You are in the next room. He finds you there and does not make a joke.',
                effects: [
                    { op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 },
                    { op: 'meter.add', meter: 'trust', npc: 'npc-gm-avatar', amount: 1 },
                ],
            },
        ],
        route: {
            id: 'route-mecha-kris',
            npc: 'npc-gm-avatar',
            when: [
                { stage: 'friendly', npc: 'npc-gm-avatar', op: '>=' },
                { meter: 'trust', npc: 'npc-gm-avatar', op: '>=', value: 3 },
            ],
        },
        freeTime: [
            {
                title: 'The Hard Puzzle',
                goal: 'He walks you through a puzzle one step at a time until it clicks, then claims he invented it.',
                effects: [{ op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 }],
            },
            {
                title: 'One More Boss',
                goal: 'You play a game with the worst team he can put together. He is having a great time and does not look it.',
                effects: [{ op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 }],
            },
            {
                title: 'Somebody Else Cooked',
                goal: 'You bring seafood. He goes quiet, eats all of it, and saves the shrimp for the cats.',
                effects: [{ op: 'meter.add', meter: 'heart', npc: 'npc-gm-avatar', amount: 1 }],
            },
        ],
        lines: {
            stranger: 'Uh, hey. Mecha-Kris. If you need something, just say it. I\'m not gonna guess.',
            noticed: 'Oh. You\'re back. Okay. The chair on the left holds weight, don\'t use the other one.',
            acquaintance: 'Wait, you actually finished the puzzle? Huh. Most people quit at step two. I solved it in the womb, obviously.',
            familiar: 'I made eggs. They\'re salty as hell. Shit, I don\'t know how I keep doing that. You don\'t have to eat \'em, man.',
            friendly: 'You can stay if you want. I mean, I\'m not doing anything. The cats already took your side of the couch anyway.',
            close: 'Uh. You\'re standing kinda close. It\'s fine. The fans just do that. Basically ignore the fans.',
            confidant: 'I keep figuring you\'ll get bored and leave. That\'s not on you, it\'s just how my head works. So, um, tell me if you\'re going.',
            intimate: 'I like you. Like, a lot. I practised that and it was longer, but, shit, I forgot the rest of it.',
            devoted: 'I love you, man. I\'m not doing a bit. You stuck around, so I\'m sticking around. That\'s the whole thing.',
            wary: 'Uh, okay. That\'s not what you said yesterday. I remember stuff, you know.',
            guarded: 'I\'m fine. I\'m gonna go sit over there. Don\'t follow me.',
            resentful: 'You could\'ve just told me. That\'s all I ever ask people for, and you still didn\'t.',
            hostile: 'No. I\'m done helping today. Fans are up, I\'m pissed off, and I want you out of the room.',
            nemesis: 'Yeah. I figured you\'d leave eventually. So I\'m going first this time.',
        },
    },
});

export const HOUSE_BONDS = SHEETS;

/**
 * A house Game Master's sheet as the parts of a kamige, under the meters that
 * story has. A figure with no meter for it is dropped, from the route too.
 * @param {string} gmId 'beau', 'bella' or 'mecha-kris'
 * @param {{meters: object[], address?: string, npcId?: string}} options address is how Bella names the player, such as 'my lady'
 * @returns {{person: object, route: object, freeTime: object[]}|null}
 */
export function houseBond(gmId, { meters, address = '', npcId = GM_AVATAR_ID }) {
    if (!Object.hasOwn(SHEETS, gmId)) return null;
    const sheet = SHEETS[gmId];
    const meterOf = name => meters.find(meter => meter.role === ROLE_OF[name])?.id ?? null;
    const effects = written => written
        .map(({ op, meter, ...rest }) => {
            if (rest.npc === GM_AVATAR_ID) rest.npc = npcId;
            return op === 'meter.add' ? { type: op, ...rest, meter: meterOf(meter) } : { type: op, ...rest };
        })
        .filter(effect => effect.type !== 'meter.add' || effect.meter);
    const spoken = line => (address ? line.replaceAll('{title}', address) : line.replaceAll(', {title}', ''));
    const conditions = sheet.route.when
        .map(({ stage, op, meter, value }) => (stage ? { stage: true, npc: npcId, op, value: stage } : { meter: meterOf(meter), npc: npcId, op, value }))
        .filter(condition => condition.stage || condition.meter);
    return {
        person: {
            routeType: sheet.routeType,
            likes: [...sheet.likes],
            dislikes: [...sheet.dislikes],
            start: Object.fromEntries(Object.entries(sheet.start).filter(([name]) => meterOf(name)).map(([name, value]) => [meterOf(name), value])),
            words: { ...sheet.words },
            clues: structuredClone(sheet.clues),
            events: sheet.events.map(entry => ({ ...entry, effects: effects(entry.effects) })),
            lines: Object.fromEntries(Object.entries(sheet.lines).map(([stage, line]) => [stage, spoken(line)])),
        },
        route: { id: sheet.route.id, npc: npcId, when: { all: conditions } },
        freeTime: sheet.freeTime.map(hour => ({ ...hour, effects: effects(hour.effects) })),
    };
}
