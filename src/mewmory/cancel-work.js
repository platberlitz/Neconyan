import { abortJob } from '../jobs/runner.js';
import { listJobs, requestCancellation } from '../jobs/store.js';
import { hash } from './core.js';
import { abortMewmoryRecall } from './retrieval.js';
import { onStandaloneDeleted } from './standalone-source.js';
import { abortMewmoryProcessing } from './worker.js';
import { uiText } from '../../public/scripts/ui-text.js';

/** Stops everything Mewmory is doing for one chat or blank story. */
export function cancelMemoryWork(directories, locator, owner) {
    abortMewmoryProcessing(directories, locator);
    abortMewmoryRecall(directories, locator);
    for (const job of listJobs(directories, { owner, includeDismissed: true })) {
        if (!job.type.startsWith('mewmory.') || hash(job.intent?.locator) !== hash(locator)
            || !['queued', 'running', 'waiting'].includes(job.state)) continue;
        requestCancellation(directories, job.id, { reason: uiText('Mewmory was turned off.') });
        abortJob(job.id);
    }
}

onStandaloneDeleted(cancelMemoryWork);
