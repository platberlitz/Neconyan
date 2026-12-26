/* Talk words: patience and how a talk ends. */

export const patienceLabel = (left, max) => `Patience: ${left} of ${max}`;

export const chipName = chip => String(chip?.text || '').replace(/^Talk(?::| to)\s*/, '') || String(chip?.npc || '');

/** 'Talk to' in a kamige, whose cards read as whole sentences. */
export const talkVerb = chip => (/^Talk to /.test(chip?.text) ? 'Talk to' : 'Talk');

export function endedLine(reason, name) {
    if (reason === 'patience') return `${name} has had enough of talking.`;
    if (reason === 'solved') return `That settles it with ${name}.`;
    return `You say goodbye to ${name}.`;
}
