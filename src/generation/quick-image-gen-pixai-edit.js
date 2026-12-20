import { createHash } from 'node:crypto';

import { readArtifact, writeArtifact } from '../jobs/artifacts.js';
import { roleplayHash } from '../roleplay-store.js';
import { applyPixaiMediaIds, collectPixaiMediaIds, pixaiEditSources,
    resolvePixaiEditMediaIds } from '../../public/scripts/extensions/quick-image-gen/lib/pixai-editing.js';
import { prepareQuickImageReference } from './quick-image-gen-reference.js';

const fail = (message, code = 'QIG_PROVIDER_ERROR') => Object.assign(new Error(message), { status: 409, code });
const sourceDigest = source => createHash('sha256').update(source).digest('hex');

/**
 * Give every image of a PixAI edit its media ID before the request is built.
 * The uploads are free, but their IDs are saved first: a resumed job must send the request it already accepted,
 * and a repeated upload would give the same picture a different ID.
 */
export async function resolveQueuedPixaiMediaIds(context, { effectId, edit, apiKey, fingerprint, withAccount, readSettingsLocked, fetchImpl }) {
    const mediaName = `input:quick-image:${effectId}:pixai-media`;
    const names = new Map(pixaiEditSources(edit).map((source, index) => [source, `input:quick-image:${effectId}:pixai-upload:${index}`]));
    const saved = readArtifact(context.directories, context.job.id, mediaName);
    const known = saved?.fingerprint === fingerprint && Array.isArray(saved.mediaIds) && saved.hash === roleplayHash({ fingerprint, mediaIds: saved.mediaIds })
        ? new Map(saved.mediaIds.map(entry => [entry.sourceHash, entry])) : new Map();
    const resolved = await resolvePixaiEditMediaIds(applyPixaiMediaIds(edit, source => known.get(sourceDigest(source))), {
        apiKey,
        fetchImpl,
        signal: context.signal,
        createError: fail,
        readSource: async source => {
            const name = names.get(source);
            if (!name) throw fail('The PixAI edit image is missing.', 'QIG_INVALID_INPUT');
            let prepared;
            try {
                prepared = await prepareQuickImageReference(context, { name, source, fingerprint, withAccount, readSettingsLocked, fetchImpl });
            } catch (error) {
                if (error?.code !== 'QIG_INVALID_REFERENCE') throw error;
                throw fail(error.message, 'QIG_INVALID_INPUT');
            }
            return { bytes: new Uint8Array(prepared.bytes.buffer, prepared.bytes.byteOffset, prepared.bytes.byteLength), mime: prepared.format.mime };
        },
    });
    const mediaIds = collectPixaiMediaIds(resolved)
        .map(({ source, mediaId, width, height }) => ({ sourceHash: sourceDigest(source), mediaId, width, height }));
    if (mediaIds.length) {
        const record = { fingerprint, mediaIds };
        writeArtifact(context.directories, context.job.id, mediaName, { ...record, hash: roleplayHash(record) });
    }
    return resolved;
}
