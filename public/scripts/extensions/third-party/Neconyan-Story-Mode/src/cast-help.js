/**
 * Help from a model for the Cast: drafts for a person's empty fields and three people the story
 * could use. Both go through the Prewriter's connection and its consent rule. Every fact about a
 * person comes from `castForModel`, so Private notes and people switched Off never leave.
 */
import * as api from './api.js';
import { readCast } from './cast.js';
import { castForModel, clipBytes, describePerson, FILL_FIELDS, normalisePerson, parseCandidates, parseFill, PRESENCE_OFF, utf8Bytes } from './cast-model.js';
import { activeConnection } from './consent.js';
import { PREWRITER_REQUEST, storyForPlanning } from './prewriter.js';
import { renderTemplate, requestState, systemPromptFor } from './prompt-blocks.js';
import { assertCurrentSource, captureSource } from './state-contract.js';

export const NEEDS_MODEL = 'Connect a model to get suggestions.';
export const NEEDS_PRESENCE = 'Turn this person on to get help with them.';
const PERSON_BYTES = 700;
const CAST_BYTES = 9000;

/** Whether there is a model to ask: the connected one, or one saved for the Prewriter. */
export function helpReady() {
    return Boolean(activeConnection(api.ctx()) || api.roleRoute('prewriter')?.connectionProfileId);
}

/** The people a model may hear about, as text, with how many of them fitted. */
export function peopleForRequest(skip = '') {
    const people = castForModel(readCast()).filter((person) => person.id !== skip).map((person) => clipBytes(describePerson(person), PERSON_BYTES));
    const card = api.currentCharacter()?.name;
    if (card) people.unshift(`Name: ${card}`);
    const kept = [];
    let room = CAST_BYTES;
    for (const person of people) {
        room -= utf8Bytes(person) + 2;
        if (room < 0) break;
        kept.push(person);
    }
    return { count: kept.length, text: kept.length ? `People already in the story:\n${kept.join('\n\n')}` : '' };
}

const peopleText = (skip) => peopleForRequest(skip).text;

async function ask(template, vars, { responseLength, signal }) {
    const source = captureSource(api.ctx());
    const reply = await api.runRoleRequest(PREWRITER_REQUEST.role, {
        kind: 'prewriter',
        systemPrompt: systemPromptFor('prewriter', requestState({ role: 'prewriter' })),
        prompt: renderTemplate(template, { ...vars, story: storyForPlanning() }),
        responseLength,
        signal,
    });
    assertCurrentSource(source, api.ctx());
    signal?.throwIfAborted();
    return reply;
}

/** Drafts for the empty fields of the person being edited, by field. Nothing is changed here. */
export async function draftFields(values, { id = '', signal } = {}) {
    const person = normalisePerson({ ...values, id: id || 'draft' });
    if (!person) throw new Error('Add a name first.');
    if (person.presence === PRESENCE_OFF) throw new Error(NEEDS_PRESENCE);
    const [known] = castForModel({ people: [person] });
    const wanted = FILL_FIELDS.filter((field) => !known[field]);
    if (!wanted.length) return {};
    const reply = await ask('castFill', { fields: wanted.join(', '), person: describePerson(known), cast: peopleText(id) }, { responseLength: 900, signal });
    const drafts = parseFill(reply, wanted);
    if (!Object.keys(drafts).length) throw new Error('The model sent back nothing that fits here. Try again.');
    return drafts;
}

/** Up to three people the story could use. */
export async function suggestPeople({ signal } = {}) {
    const people = parseCandidates(await ask('castSuggest', { count: '3', cast: peopleText() }, { responseLength: 700, signal }), readCast());
    if (!people.length) throw new Error('The model sent back nobody new. Try again.');
    return people;
}
