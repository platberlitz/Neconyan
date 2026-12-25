import path from 'node:path';
import { STORY_STUDIO_MAX_STATE_BYTES, normalizeStoryStudioLocator, normalizeStoryStudioState, storyStudioSidecarPath } from '../endpoints/story-studio.js';
import { checkStandaloneMemory, STANDALONE_ARCHIVE, STANDALONE_RECOVERY } from '../mewmory/store.js';
import { assertStoryFile, manuscriptIsSaved } from '../story-studio/manuscripts.js';
import { captureImportTarget } from './import-publication.js';
import { storyImportFile } from './import-content-policy.js';
import { uiText } from '../../public/scripts/ui-text.js';
import { formatLocaleSlots } from '../../public/scripts/localization-format.js';

// The text comes after its notes, lorebook and memories: until it is there, the story is not in the list.
const MEMORIES = [STANDALONE_ARCHIVE, STANDALONE_RECOVERY];
const ORDER = ['notes', 'lorebook', STANDALONE_RECOVERY, STANDALONE_ARCHIVE, 'manuscript.jsonl', 'meta.json', 'manuscript.previous.jsonl'];

/** Groups the backup's blank stories, and leaves out whatever would replace a story already in this account. */
export function arrangeStoryImports(lease, directories, files, { lorebooks }) {
    const texts = new Set(files.map(file => storyImportFile(file.relative)).filter(item => item?.kind === 'manuscript.jsonl').map(item => item.id));
    const here = new Set();
    const notes = new Map();
    const known = new Set(files.map(file => storyImportFile(file.relative)?.id).filter(Boolean));
    for (const id of known) {
        if (manuscriptIsSaved(directories, id)) here.add(id);
        const sidecar = storyStudioSidecarPath(directories, normalizeStoryStudioLocator({ scope: 'standalone', chatId: id }));
        notes.set(path.relative(directories.root, sidecar).split(path.sep).join('/'), id);
    }
    const names = new Set(files.map(file => file.relative));
    const others = [];
    const stories = [];
    const excluded = [];
    for (const file of files) {
        const item = storyImportFile(file.relative);
        if (!item) { others.push(file); continue; }
        const id = item.id ?? notes.get(file.relative);
        const book = item.kind === 'lorebook';
        const leaveOut = reason => excluded.push({ file: file.relative, reason });
        if (id && here.has(id)) leaveOut(uiText('This story is already in this account. The copy here was kept.'));
        else if (book && !texts.has(id)) {
            if (lorebooks) others.push(file);
            else leaveOut(uiText('Lorebooks were not selected for this import.'));
        } else if (!id || !texts.has(id)) leaveOut(uiText('The story this belongs to is not in the backup.'));
        else if (MEMORIES.includes(item.kind) && !MEMORIES.every(name => names.has(file.relative.slice(0, -item.kind.length) + name))) {
            leaveOut(uiText('One of the two memory files of this story is missing from the backup, so its memories were left out.'));
        } else if (book && !lorebooks && captureImportTarget(lease, file.relative).evidence) leaveOut(uiText('A lorebook with this name is already here and was kept.'));
        else stories.push({ ...file, story: id });
    }
    const rank = file => ORDER.indexOf(storyImportFile(file.relative).kind);
    stories.sort((left, right) => left.story.localeCompare(right.story) || rank(left) - rank(right));
    return { files: [...others, ...stories], excluded };
}

/** Checks one file of a blank story before anything is saved. */
export function checkStoryImport(file, bytes) {
    const { kind } = storyImportFile(file.relative);
    try {
        if (kind === 'manuscript.jsonl' || kind === 'manuscript.previous.jsonl') return assertStoryFile(file.story, bytes);
        const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (kind === 'meta.json') {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Not an object');
        } else if (MEMORIES.includes(kind)) {
            checkStandaloneMemory(file.story, kind, value);
        } else {
            if (bytes.length > STORY_STUDIO_MAX_STATE_BYTES) throw new Error('Too large');
            normalizeStoryStudioState(value, file.story);
        }
    } catch (error) {
        const reason = { 'meta.json': uiText('The story details are not valid. They are worked out from the story instead.'), notes: uiText('The story notes are not valid.') };
        const memories = MEMORIES.includes(kind) && uiText('The memories of this story cannot be read, so the story comes without them.');
        throw Object.assign(error, { importDamage: memories || reason[kind] || uiText('The story file is damaged or too large.') });
    }
}

/** A story whose text cannot be read leaves its other files behind too, and its two memory files only come together. */
export function storyFilesLeftOut(plan, skipped) {
    const known = new Set(skipped.map(item => item.index));
    const unread = new Set(skipped.filter(item => storyImportFile(item.relative)?.kind === 'manuscript.jsonl').map(item => plan.files[item.index].story));
    const isMemory = relative => MEMORIES.includes(storyImportFile(relative)?.kind);
    const forgotten = new Set(skipped.filter(item => isMemory(item.relative)).map(item => plan.files[item.index].story));
    return [...plan.files.entries()]
        .filter(([index, file]) => file.story && !known.has(index) && (isMemory(file.relative) && forgotten.has(file.story) || unread.has(file.story)
            && !(storyImportFile(file.relative).kind === 'lorebook' && plan.parts.includes('lorebooks'))))
        .map(([index, file]) => ({ index, relative: file.relative, reason: unread.has(file.story)
            ? formatLocaleSlots(uiText('Left out \'${0}\': its story could not be read.'), file.relative)
            : formatLocaleSlots(uiText('Left out \'${0}\': the memories of this story could not be read.'), file.relative) }));
}
