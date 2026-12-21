/* Talk words: patience and how a talk ends. */

export const patienceLabel = (left, max) => `Patience: ${left} of ${max}`;

export const chipName = chip => String(chip?.text || '').replace(/^Talk:\s*/, '') || String(chip?.npc || '');

export function endedLine(reason, name) {
    if (reason === 'patience') return `${name} has had enough of talking.`;
    if (reason === 'solved') return `That settles it with ${name}.`;
    return `You say goodbye to ${name}.`;
}
