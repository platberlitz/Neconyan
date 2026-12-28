import { beatsForLines } from './beats.js';
import { translate } from './translate.js';

export function partyChatBeats({ person, name, expression, reply, status, prompt, spoken, player }, view) {
    const text = reply && (status === 'written' ? reply : translate(reply));
    const lines = text ? [{ tag: 'say', speaker: person, text, expression }] : [];
    const beats = beatsForLines(lines, '', view, { spoken: spoken || (prompt ? translate(player) : player) });
    if (text && beats[1]) beats[1].speakerName = name;
    return beats;
}
