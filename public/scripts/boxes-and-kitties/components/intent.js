import { h, icon } from '../ui.js';
import { harmWord, intentIcon, intentSentence, intentWord } from '../shared/battle-labels.js';

// A number shows only when the server sent one.
export function intentBadge(intent, names = {}, { frame = 'fight' } = {}) {
    if (!intent) return null;
    const target = intent.targetId && intent.targetId !== intent.enemyId ? names[intent.targetId] : '';
    const band = harmWord(intent.band);
    return h('span', {
        class: 'bk-intent',
        role: 'img',
        title: intentSentence(intent, names),
        'aria-label': intentSentence(intent, names),
        dataset: { bkIntent: intent.kind || 'attack', bkFrame: frame },
    }, [
        icon(intentIcon(intent.kind, frame)),
        h('span', { class: 'bk-intent-word', text: intentWord(intent.kind, frame) }),
        target ? h('span', { class: 'bk-intent-target', text: `at ${target}` }) : null,
        band ? h('span', { class: 'bk-intent-band', text: band }) : null,
        Number(intent.harm) > 0 ? h('span', { class: 'bk-intent-harm bk-num', text: `~${intent.harm}` }) : null,
    ]);
}
