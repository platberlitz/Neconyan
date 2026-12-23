import { ROOT, beginCampaign, openAccount, openMode } from './boxes-and-kitties-e2e-helpers.js';

// A begun campaign with its Chatroom at hand, and one feed for each of the nine looks: posts, a reply, a poll, an event
// and the player's own post. For the browser tests of the looks and of the style editor.

export const STORY = 'Wren stepped along the slick stone pier, heard the harbour bell ring twice, and spotted the chalk cipher beside the mooring ring.';
const YOU = 'chatroom-you|Wren Ashdown|I only touched the bell once.';
const poll = (name, question, ...options) => [`chatroom-poll|${name}|${question}`, ...options.map(([label, share]) => `chatroom-option|${label}|${share}`)];
export const FEEDS = {
    'mixed': ['chatroom|sleepy_rat|live|42|she rang it TWICE im going to be sick', 'chatroom-reply|lurker99|lurker|205|sleepy_rat|it was the wind. it is always the wind.', 'chatroom-event|slow mode is on, breathe', ...poll('MothGrl', 'who has the key', ['the gull', 60], ['wren, obviously', 40]), YOU],
    'in-world': ['chatroom|Ada Marsh|Lighthouse|42|That bell has not rung in years.', 'chatroom-reply|Netmender|Dockside|150|Ada Marsh|You say that every spring, and every spring it is the wind.', 'chatroom-event|Notice pinned by the Harbourmaster', ...poll('Old Corrigan', 'Who rang it?', ['The sea', 70], ['Somebody with a key', 30]), YOU],
    'discord/twitch': ['chatroom|toastedbagel|SUB 14mo|265|NOT THE BELL', 'chatroom-reply|mod_keira|MOD|150|toastedbagel|we can all hear it bagel', 'chatroom|lurker420||18|HUH??', 'chatroom-event|Hype Train Level 3!', ...poll('mod_keira', 'ring it again?', ['yes', 88], ['no', 12]), YOU],
    'twitter/x': ['chatroom|hourly delusion|@mothgrl · 3m|315|two rings. TWO. she knows exactly what she is doing', 'chatroom-reply|Local Menace|@real_takes99 · 41s|205|mothgrl|it is a bell', 'chatroom-event|#WhoRangIt · 48.2K posts', ...poll('hourly delusion', 'guilty?', ['yes', 71], ['also yes', 29]), YOU],
    'reddit': ['chatroom|throwaway_99412|1.4k points · 2h|42|AITA for thinking the bell rang itself?', 'chatroom-reply|actually_a_lawyer|812 points · 1h|205|throwaway_99412|YTA. Bells are chattels. Someone rang it.', 'chatroom-reply|PM_ME_YOUR_LORE|-47 points · 58m|150|actually_a_lawyer|Edit: I will not be taking questions', 'chatroom-reply|gull_apologist|3 points · 12m|315|PM_ME_YOUR_LORE|It was a gull, and I can prove it with a long and careful comment that has to wrap on a phone.', 'chatroom-event|Rule 4 reminder: keep it civil', ...poll('throwaway_99412', 'Verdict?', ['NTA', 35], ['YTA', 65]), YOU],
    'ao3/wattpad': ['chatroom|sleepdeprived_angst|Chapter 12 · 2h|315|> heard the harbour bell ring twice', 'WHY would you do this to me at 3am', 'chatroom-reply|kudos_gremlin|Reread #4|92|sleepdeprived_angst|I am on the floor. I live here now.', 'chatroom-event|14 new kudos left on this chapter', ...poll('Guest', 'Slow burn or slower?', ['Slow', 20], ['Slower', 80]), YOU],
    'newsroom': ['chatroom|Dana Reyes|FIELD REPORTER|205|DEVELOPING: witnesses confirm two rings and one very calm gull.', 'chatroom-reply|Marlowe|ANCHOR|18|Dana Reyes|Is the gull prepared to comment, Dana?', 'chatroom-event|OFFICIALS DECLINE COMMENT AS BELL RINGS AGAIN', ...poll('Control Room', 'Do you trust the bell?', ['Yes', 9], ['No', 91]), YOU],
    'thread-board/4chan': ['chatroom|Anonymous|No. 84920110|150|> be harbour', '> bell rings twice', 'who even has the key', 'chatroom-reply|Anonymous|No. 84920111|18|84920110|the wind, you tourist', 'chatroom|Anonymous !!x7Qe|No. 84920115|42|it was me. ask me anything', 'chatroom-event|USER WAS BANNED FOR THIS POST', YOU],
    'infomercial': ['chatroom|Billy Pitch|HOST|92|TIRED OF BELLS THAT RING THEMSELVES?!', 'chatroom-reply|Brenda|CALLER|315|Billy Pitch|Billy, I have not slept since Tuesday!', 'chatroom-event|ONLY 3 EASY PAYMENTS OF $19.99', ...poll('Studio Announcer', 'How many will you take?', ['Two', 10], ['The whole pallet', 90]), YOU, 'chatroom|Greg|FINE PRINT|18|BellHush is not a bell. Gulls sold separately.'],
};

export async function openRoom(app, phone, length = 'short') {
    const { account, page } = await openAccount(app, { phone, activeConnection: true });
    await openMode(page);
    await beginCampaign(page, { phone, length });
    const id = await page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/overview')).json()).active[0].id);
    const call = async (method, tail, data) => (await account.context.request.fetch(`/api/boxes-and-kitties${tail}`, { method, headers: account.headers, ...(data ? { data } : {}) })).json();
    const tab = page.locator(`${ROOT} ${phone ? '.bk-tab' : '.bk-room-tab'}[data-bk-tab='chatroom']`);
    return { account, page, id, call, tab, room: page.locator(`${ROOT} .bk-room`) };
}
