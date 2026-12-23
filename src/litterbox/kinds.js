import { lorebookKind, presetKind } from './authoring-kinds.js';
import { resumeRestoreLocked } from './restore.js';

const kinds = { lorebook: lorebookKind, preset: presetKind };

/** How each kind of item is restored, recovered after a crash and tidied up when it is deleted for good. */
export const LITTERBOX_KIND_HOOKS = Object.freeze(Object.fromEntries(Object.entries(kinds).map(([name, kind]) => [
    name, Object.freeze({ resumeRestoreLocked: (lease, item, context) => resumeRestoreLocked(lease, item, kind, context), ...kind }),
])));
