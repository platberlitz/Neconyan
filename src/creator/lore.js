import { creatorBookSource } from './resources.js';
import { creatorGlobalLorebooks } from './bindings.js';
import { creatorReferenceNames } from '../../public/scripts/creator/lore-context.js';

/**
 * The read-only library lorebooks a draft's AI requests may consult: the books it names plus the account's
 * active global books. They are context for the model only and never enter the draft's own books, so a
 * missing or damaged book is reported and skipped rather than failing the request.
 */
export function loadCreatorReferenceBooks(lease, draft) {
    const books = [];
    const missing = [];
    const globals = draft?.includeGlobalLorebooks === true ? creatorGlobalLorebooks(lease) : [];
    for (const name of creatorReferenceNames(draft, globals)) {
        try {
            const source = creatorBookSource(lease, name, { allowMissing: true });
            if (!source?.data || typeof source.data !== 'object') {
                missing.push(name);
                continue;
            }
            books.push({ name: source.name, data: { entries: structuredClone(source.data.entries ?? {}) }, owned: 'reference' });
        } catch {
            missing.push(name);
        }
    }
    return { books, missing };
}
