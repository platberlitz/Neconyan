// Template narration for one battle round (spec 14.13.3): every action line
// of the saved block becomes one plain sentence, then every MUST SHOW item
// is repeated as written. Used when the model is off or its narration fails
// the checks, so it never drops a casualty.

import { readBattleBlock } from '../prompts/battle-block.js';

const FRAME_OPENERS = Object.freeze({
    fight: 'Steel and claws',
    showdown: 'Words and nerve',
    chase: 'Feet and breath',
});

function outcomeWords(outcome) {
    const text = String(outcome ?? '').toUpperCase();
    if (!text) return '';
    if (text.includes('CRITICAL') && text.includes('SUCCESS')) return ' lands perfectly';
    if (text.includes('CRITICAL')) return ' goes badly wrong';
    if (text.includes('PARTIAL')) return ' only half works';
    if (text.includes('SUCCESS')) return ' lands';
    if (text.includes('FAIL')) return ' misses';
    return '';
}

// 'Your Strike on Gate Warden lands: 7 harm.' Card names stay as written, so
// the sentence reads the same for 'Attempt retreat' and 'Silver Tray Parry'.
function actionSentence(action, pcName) {
    const owner = action.name === pcName ? 'Your' : `${action.name}'s`;
    const aimed = action.targetName && action.targetName !== action.name;
    const target = aimed ? ` on ${action.targetName === pcName ? 'you' : action.targetName}` : '';
    const detail = action.detail.replace(/\.$/, '');
    const sentence = `${owner} ${action.verb}${target}${outcomeWords(action.outcome)}${detail ? `: ${detail}` : ''}.`;
    return sentence.replace(/\.\.$/, '.');
}

/**
 * @param {string} block the saved <battle_round_outcome> block
 * @param {{pcName?: string, battleName?: string}} [options]
 * @returns {{text: string}}
 */
export function battleTemplate(block, { pcName = '', battleName = '' } = {}) {
    const read = readBattleBlock(block);
    if (!read) return { text: '' };
    const opener = `${FRAME_OPENERS[read.frame] ?? 'The fight'}: round ${read.round}${battleName ? ` of ${battleName}` : ''}.`;
    const actions = read.actions.map(action => actionSentence(action, pcName)).join(' ');
    const paragraphs = [`${opener} ${actions}`.trim()];
    if (read.mustShow.length) paragraphs.push(read.mustShow.join(' '));
    return { text: paragraphs.join('\n\n') };
}
