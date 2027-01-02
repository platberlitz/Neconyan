/* global globalThis */
// Loaded into a disposable test server with --import. It moves that server's clock ahead by
// SHIFT_DAYS, because the time a file last changed on disk cannot be set back by a test.
const RealDate = Date;
const shift = Number(process.env.SHIFT_DAYS || 0) * 24 * 60 * 60 * 1000;

globalThis.Date = class extends RealDate {
    constructor(...args) {
        if (args.length) super(...args);
        else super(RealDate.now() + shift);
    }

    static now() {
        return RealDate.now() + shift;
    }
};
