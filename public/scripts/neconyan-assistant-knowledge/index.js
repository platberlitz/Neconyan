import core from './core.js';
import appearance from './appearance.js';
import modes from './modes.js';
import memory from './memory.js';
import tools from './tools.js';
import connections from './connections.js';
import notes from './notes.js';
import scratchpad from './scratchpad.js';
import creator from './creator.js';
import sync from './sync.js';
import boxesAndKitties from './boxes-and-kitties.js';

export const topics = Object.freeze([...core, ...appearance, ...modes, ...memory, ...tools, ...connections, ...notes, ...scratchpad, ...creator, ...sync, ...boxesAndKitties]
    .map(topic => Object.freeze({ ...topic, keys: Object.freeze([...topic.keys]), verification: 'source' })));

/** Three characters calculated from the help text, so an edit changes it without lengthening the size-capped reference. */
export function knowledgeRevision(list) {
    let hash = 0;
    for (const character of JSON.stringify(list)) hash = (Math.imul(hash, 31) + character.codePointAt(0)) >>> 0;
    return (hash % 36 ** 3).toString(36).padStart(3, '0');
}

export const KNOWLEDGE_REVISION = knowledgeRevision(topics);
