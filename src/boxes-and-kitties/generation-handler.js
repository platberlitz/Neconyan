import { registerHandler } from '../jobs/runner.js';
import { GENERATION_JOB_TYPE } from './generation-records.js';

// Boxes & Kitties tickets live in the shared job store but are driven by the
// play service. The shared runner must never start one by itself: a ticket it
// finds queued (for example after a crash mid-write) settles instead of
// replaying a paid model call.
registerHandler(GENERATION_JOB_TYPE, async () => {
    const error = new Error('This story request stopped. Try it again from Boxes & Kitties.');
    error.code = 'BK_GENERATION_EXTERNAL';
    throw error;
});
