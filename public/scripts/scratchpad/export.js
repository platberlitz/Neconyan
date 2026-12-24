import { t, translate } from '../i18n.js';
import { h } from '../notebooks/dom.js';
import { callGenericPopup, POPUP_RESULT, POPUP_TYPE } from '../popup.js';
import { exportReply, replySwipes } from './swipes.js';
import { portableSettings } from './portable-settings.js';

/** Import requests are capped at 4 MB; anything above this is retried without its attachments. */
export const MAX_IMPORT_BYTES = 3_500_000;

export function exportFileName(name, extension) {
    return `${String(name ?? '').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'scratchpad'}.${extension}`;
}

/** The importable file. Keep the transcript and assistant identities; leave private settings behind. */
export function buildSessionExport(session, assistants, options = {}) {
    const used = new Set([session.assistant, ...session.settings.participants, ...session.messages.map(item => item.assistant)]);
    const profiles = assistants.filter(item => item.personality && used.has(item.id)).map(item => [item.id, {
        id: item.id, name: item.name, personality: item.personality, examples: item.examples,
        ...(options.attachments && item.avatar ? { avatar: item.avatar } : {}),
    }]);
    return {
        format: 'neconyan-scratchpad',
        version: 1,
        exported: new Date().toISOString(),
        session: {
            name: session.name,
            pinnedNote: session.pinnedNote || '',
            assistant: session.assistant,
            gender: session.gender,
            settings: { ...portableSettings(session.settings), assistants: Object.fromEntries(profiles) },
            messages: session.messages.filter(item => item.state !== 'pending').map(item => exportReply(item, options)),
        },
    };
}

function fenced(text, language = '') {
    const longest = Math.max(2, ...(String(text).match(/`+/g) ?? []).map(run => run.length));
    const fence = '`'.repeat(longest + 1);
    return `${fence}${language}\n${text}\n${fence}`;
}

function linkText(value) {
    return String(value ?? '').replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&').trim();
}

/** A transcript for reading. It cannot be imported again, and shows the chosen version of each reply. */
export function sessionMarkdown(session, { reasoning = false, sources = false, attachments = false, nameOf = message => message.assistantName || '' } = {}) {
    const parts = [`# ${linkText(session.name) || 'Scratchpad'}`];
    if (session.pinnedNote?.trim()) parts.push(`## ${t`Pinned note`}\n\n${session.pinnedNote}`);
    for (const message of session.messages) {
        if (message.state === 'pending') continue;
        const user = message.role === 'user';
        const versions = user ? 1 : replySwipes(message).length;
        const heading = user ? t`You` : linkText(nameOf(message)) || t`Assistant`;
        const position = Number(message.swipeIndex) + 1;
        parts.push(versions > 1 ? `## ${heading} (${t`version ${position} of ${versions}`})` : `## ${heading}`);
        if (message.rehearsal) parts.push(`*${t`Rehearsal: a draft, not an event in the story.`}*`);
        if (reasoning && !user && message.reasoning) parts.push(`<details>\n<summary>${translate('Thinking', 'scoped.scratchpad.thinking')}</summary>\n\n${message.reasoning}\n\n</details>`);
        if (message.text) parts.push(message.text);
        for (const attachment of user && Array.isArray(message.attachments) ? message.attachments : []) {
            const name = linkText(attachment.name) || t`Attachment`;
            if (!attachments) parts.push(`*${t`Attached: ${name}`}*`);
            else if (attachment.kind === 'image' && attachment.dataUrl) parts.push(`![${name}](${attachment.dataUrl})`);
            else parts.push(`**${name}**\n\n${fenced(attachment.text ?? '')}`);
        }
        const found = sources && !user && Array.isArray(message.webSearch?.sources) ? message.webSearch.sources : [];
        if (found.length) {
            const queries = Array.isArray(message.webSearch.queries) ? message.webSearch.queries.filter(item => typeof item === 'string' && item) : [];
            const searched = queries.length > 1
                ? ` (${t`Search queries: ${linkText(queries.join('; '))}`})`
                : (queries[0] || message.webSearch.query) ? ` (${t`Search query: ${linkText(queries[0] || message.webSearch.query)}`})` : '';
            parts.push([`**${t`Sources`}**${searched}`, '',
                ...found.map((source, index) => `${index + 1}. [${linkText(source.title) || linkText(source.url)}](<${String(source.url).replace(/[<>\s]/g, '')}>)`)].join('\n'));
        }
    }
    return `${parts.join('\n\n')}\n`;
}

/** Drops attachments from an export that is too large to send back in one request. */
export function withoutAttachments(session) {
    return { ...session, messages: (Array.isArray(session?.messages) ? session.messages : []).map(message => {
        if (!message || typeof message !== 'object') return message;
        const rest = { ...message };
        delete rest.attachments;
        return rest;
    }) };
}

function choice(type, name, label, hint, checked, onChange, { ownLabel = false } = {}) {
    return h('label', { class: 'scratchpad-check' },
        h('input', { type, name, checked, onchange: event => onChange(event.currentTarget.checked) }),
        h('span', { text: label, 'data-i18n-ignore': ownLabel ? '' : null }), h('small', { text: hint }));
}

/** Resolves with `{ format, reasoning, sources, attachments }`, or null when the user cancels. */
export async function chooseSessionExport({ onPdf } = {}) {
    const options = { format: 'json', reasoning: false, sources: false, attachments: false };
    const content = h('div', { class: 'scratchpad-review scratchpad-section scratchpad-export' },
        h('h3', { text: t`Export this session` }),
        h('fieldset', { class: 'scratchpad-export-group' },
            h('legend', { text: t`File type` }),
            choice('radio', 'scratchpad-export-format', t`Scratchpad file`, t`Can be imported again, with every version of each reply.`, true, () => { options.format = 'json'; }),
            choice('radio', 'scratchpad-export-format', t`Markdown`, t`A transcript for reading or sharing. It cannot be imported again.`, false, () => { options.format = 'markdown'; }),
            choice('radio', 'scratchpad-export-format', t`PDF / print`, t`Opens a print view. Choose Save as PDF in your browser's print options.`, false, () => { options.format = 'pdf'; })),
        h('fieldset', { class: 'scratchpad-export-group' },
            h('legend', { text: t`Also include` }),
            choice('checkbox', 'scratchpad-export-reasoning', translate('Thinking', 'scoped.scratchpad.thinking'), t`The assistants' thinking, where a reply saved it.`, false, value => { options.reasoning = value; }, { ownLabel: true }),
            choice('checkbox', 'scratchpad-export-sources', t`Web search sources`, t`The query and the numbered links under each reply.`, false, value => { options.sources = value; }),
            choice('checkbox', 'scratchpad-export-attachments', t`Attached files and images`, t`Makes the file much larger. A file too large to import again is imported without them.`, false, value => { options.attachments = value; })),
        h('p', { class: 'scratchpad-review-hint', text: t`Without extras, the export keeps the conversation and pinned note. A Scratchpad file also keeps the assistants used and their tone, but not sharing settings, connections or prompt overrides.` }));
    const error = h('p', { class: 'scratchpad-error', role: 'alert', hidden: true });
    content.append(error);
    const result = await callGenericPopup(content, POPUP_TYPE.CONFIRM, '', { okButton: t`Export`, cancelButton: t`Cancel`,
        onClosing: popup => {
            if (popup.result !== POPUP_RESULT.AFFIRMATIVE || options.format !== 'pdf') return true;
            try { onPdf(options); return true; } catch (failure) { error.textContent = failure.message; error.hidden = false; return false; }
        },
    });
    return result === POPUP_RESULT.AFFIRMATIVE ? options : null;
}
