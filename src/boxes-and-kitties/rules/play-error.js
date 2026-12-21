export class PlayError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message || code);
        this.name = 'PlayError';
        this.status = status;
        this.code = code;
        Object.assign(this, extra);
    }
}
