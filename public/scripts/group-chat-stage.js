import { formatLocaleSlots } from './localization-format.js';

/**
 * The group bar's stage line: who answers next and where the scene is, in a short phone form,
 * a longer desktop form and a full sentence for screen readers. Pure so Node tests can pin it.
 */

const plain = (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), '');
const plainScoped = (english, _key, ...values) => formatLocaleSlots(english, ...values);

/**
 * @typedef {object} GroupStageInput
 * @property {{ name: string, reason: 'muted'|'away' }|null} [blocked] A pick that could not speak
 * @property {number|null} [talking] Replies left in a running 'Let them talk', or null
 * @property {boolean} [awaitingPick] Manual order is waiting for the user to pick
 * @property {string[]} [whisper] Whisper targets
 * @property {string[]} [queue] Members the user lined up, in order
 * @property {'natural'|'list'|'manual'|'pooled'|'director'} [strategy] Reply order
 * @property {string[]} [predicted] Who the reply order will pick (list next, pooled pool, director pick)
 * @property {boolean} [directorWaiting] The Scene Director handed the turn back to the user
 * @property {string} [directorReason] The Scene Director's note
 * @property {string} [location] Scene location
 * @property {number} [present] Members in the scene
 * @property {number} [total] Members in the group
 */

function nextForms(names, t, translate) {
    const [first, ...rest] = names;
    // The long form keeps the existing 'Next up' wording, which is already translated.
    if (!rest.length) return { short: translate('Next: ${0}', 'scoped.group.next_one', first), long: t`Next up: ${first}` };
    return { short: translate('Next: ${0} +${1}', 'scoped.group.next_more', first, rest.length), long: t`Next up: ${first}, then ${rest.join(', ')}` };
}

/**
 * @param {GroupStageInput} input
 * @param {(strings: TemplateStringsArray, ...values: any[]) => string} [t] Translator tag
 * @param {(english: string, key: string, ...values: any[]) => string} [translate] Fills a caption that has its own scoped key; named so that the catalogue collects its texts
 * @returns {{ short: string, long: string, sceneShort: string, sceneLong: string, sentence: string, tone: string }}
 */
export function describeGroupStage(input = {}, t = plain, translate = plainScoped) {
    const names = list => (Array.isArray(list) ? list.filter(Boolean) : []);
    const whisper = names(input.whisper);
    const queue = names(input.queue);
    const predicted = names(input.predicted);
    let forms;
    let tone = 'idle';

    if (input.blocked?.name) {
        const name = input.blocked.name;
        tone = 'blocked';
        forms = input.blocked.reason === 'away'
            ? { short: translate('${0} is away', 'scoped.group.member_away', name), long: t`${name} is away. Bring them back to let them speak.` }
            : { short: t`${name} is muted`, long: t`${name} is muted. Unmute to let them speak.` };
    } else if (Number.isFinite(input.talking) && input.talking !== null) {
        const left = Math.max(0, Number(input.talking));
        tone = 'talking';
        forms = { short: t`Talking · ${left} left`, long: t`Talking among themselves · ${left} left` };
    } else if (input.awaitingPick) {
        tone = 'awaiting';
        forms = { short: t`Who answers?`, long: t`Your message is in. Who answers?` };
    } else if (whisper.length) {
        tone = 'whisper';
        forms = {
            short: whisper.length > 1
                ? translate('Whisper: ${0} +${1}', 'scoped.group.whisper_more', whisper[0], whisper.length - 1)
                : translate('Whisper: ${0}', 'scoped.group.whisper_one', whisper[0]),
            long: t`Whisper to ${whisper.join(', ')}`,
        };
    } else if (queue.length) {
        tone = 'queued';
        forms = nextForms(queue, t, translate);
    } else if (input.strategy === 'director') {
        if (predicted.length) {
            const text = t`Director picked: ${predicted.join(', ')}`;
            forms = { short: text, long: text };
        } else if (input.directorWaiting) {
            const waiting = t`Waiting for you`;
            forms = { short: waiting, long: [waiting, input.directorReason].filter(Boolean).join(' · ') };
        } else {
            forms = { short: t`Director picks`, long: t`Scene Director picks who answers` };
        }
    } else if (input.strategy === 'manual') {
        forms = { short: t`You pick`, long: t`You pick who answers` };
    } else if (input.strategy === 'list') {
        forms = predicted.length ? nextForms(predicted, t, translate) : { short: t`Roster order`, long: t`Members answer in roster order` };
    } else if (input.strategy === 'pooled' && predicted.length > 1) {
        forms = { short: t`One of ${predicted.length} answers`, long: t`Next from: ${predicted.join(', ')}` };
    } else if (input.strategy === 'pooled' && predicted.length === 1) {
        forms = nextForms(predicted, t, translate);
    } else {
        forms = { short: t`Whoever fits`, long: t`Whoever fits answers` };
    }

    const total = Math.max(0, Number(input.total) || 0);
    const present = Math.min(total, Math.max(0, Number(input.present) || 0));
    const count = t`${present} of ${total} here`;
    const location = String(input.location || '').trim();
    const sceneShort = [count, location].filter(Boolean).join(' · ');
    const sceneLong = [t`Scene`, location, count].filter(Boolean).join(' · ');
    const lead = forms.long.replace(/\.$/, '');
    const sentence = lead.endsWith('?') ? `${lead} ${sceneLong}.` : `${lead}. ${sceneLong}.`;
    return { ...forms, sceneShort, sceneLong, sentence, tone };
}
