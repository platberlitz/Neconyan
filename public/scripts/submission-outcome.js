/**
 * What a submission ended with when its HTTP answer never arrived.
 *
 * A phone that suspends the page while a request is in flight rejects the fetch
 * after the request was sent, so a missing answer says nothing about whether the
 * server took the work. Such a request is asked about again before anything
 * else happens (see the submit helpers); only when the server cannot be asked at
 * all does it end as unconfirmed, which no caller may report as a refusal.
 */
export const SUBMISSION_UNCONFIRMED = 'ROLEPLAY_SUBMISSION_UNCONFIRMED';

/** How long to wait before asking again about a request whose answer was lost: at once, then one and two seconds on. */
export const LOST_ANSWER_DELAYS = Object.freeze([0, 1000, 2000]);

/** Whether an error is the unconfirmed-submission error rather than the server's own answer. */
export function isUnconfirmedSubmission(error) {
    return typeof error === 'object' && error !== null && error.code === SUBMISSION_UNCONFIRMED;
}

/** The error a submission ends with when the server could not be asked about it. The message is for the console and for callers with their own wording. */
export function unconfirmedSubmissionError(key, message) {
    return Object.assign(new Error(message), { code: SUBMISSION_UNCONFIRMED, key });
}

/** The wait before one more attempt at a request whose answer was lost. */
export function waitForLostAnswer(delay) {
    return delay ? new Promise(resolve => setTimeout(resolve, delay)) : Promise.resolve();
}
