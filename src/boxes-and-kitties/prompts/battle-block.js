// The battle block a battle round is narrated from (spec 14.13.1). The
// block itself is written by the rules (roundReport) and saved in the
// battle.round-resolved event; this file reads it back for the prompt, the
// template and the Layer A checks, so the model and the checks always see
// the same saved text.

const OPEN = /^<battle_round_outcome round="(\d+)" of="(\d+)" frame="([a-z-]+)" trust="authoritative">$/;
const CLOSE = '</battle_round_outcome>';
const ACTION = /^(\d+) ([^:]+): (.+)$/;
const ROLL = /\broll (\d+) vs (\d+), ([A-Z ]+)\./;
const SENTENCE = /[^.!?]+[.!?]+/g;

export const BATTLE_BLOCK_MAX_CHARS = 2400;

/** Splits a run of sentences ('A goes down. B flees.') into items. */
export function sentencesOf(text) {
    return (String(text ?? '').match(SENTENCE) ?? []).map(part => part.trim()).filter(Boolean);
}

/**
 * Reads a saved <battle_round_outcome> block.
 * @param {string} block
 * @returns {{round: number, of: number, frame: string, order: string[], actions: object[],
 *   mustShow: string[], standing: string, next: string, numbers: Set<string>, text: string}|null}
 */
export function readBattleBlock(block) {
    const text = String(block ?? '').trim();
    if (!text || text.length > BATTLE_BLOCK_MAX_CHARS) return null;
    const lines = text.split('\n');
    const head = lines[0].match(OPEN);
    if (!head || lines[lines.length - 1] !== CLOSE) return null;
    const out = {
        round: Number(head[1]),
        of: Number(head[2]),
        frame: head[3],
        order: [],
        actions: [],
        mustShow: [],
        standing: '',
        next: '',
        numbers: new Set(),
        text,
    };
    for (const line of lines.slice(1, -1)) {
        if (line.startsWith('ORDER: ')) {
            out.order = line.slice(7).split(', ').filter(name => name && name !== 'nobody acted');
        } else if (line.startsWith('MUST SHOW: ')) {
            out.mustShow = sentencesOf(line.slice(11));
        } else if (line.startsWith('STANDING: ')) {
            out.standing = line.slice(10);
        } else if (line.startsWith('NEXT: ')) {
            out.next = line.slice(6);
        } else {
            const action = line.match(ACTION);
            if (!action) continue;
            const body = action[3];
            const roll = body.match(ROLL);
            const lead = body.split('. ')[0].replace(/\.$/, '');
            const on = lead.lastIndexOf(' on ');
            out.actions.push({
                n: Number(action[1]),
                name: action[2],
                verb: on > 0 ? lead.slice(0, on) : lead,
                targetName: on > 0 ? lead.slice(on + 4) : null,
                roll: roll ? Number(roll[1]) : null,
                target: roll ? Number(roll[2]) : null,
                outcome: roll ? roll[3].trim() : null,
                detail: (roll ? body.slice(body.indexOf(roll[0]) + roll[0].length) : body.slice(lead.length + 1)).trim(),
            });
        }
    }
    for (const number of text.slice(text.indexOf('\n')).match(/\d+/g) ?? []) out.numbers.add(number);
    return out;
}

/** The block saved with a battle.round-resolved event, or null. */
export function battleBlockFromEvent(event) {
    const data = event?.data ?? event;
    const report = data?.report;
    return readBattleBlock(report) ? report : null;
}
