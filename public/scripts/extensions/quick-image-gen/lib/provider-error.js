/**
 * An HTTP error answer from an image or text service. The message stays English for logs and retries;
 * qigProvider keeps the parts, so a notice can translate the frame and leave the service's words as they are.
 */
export function providerError(name, status, detail) {
    const error = new Error(detail === undefined ? `${name} error ${status}` : `${name} error ${status}: ${detail}`);
    error.qigProvider = { name, status, detail };
    return error;
}
