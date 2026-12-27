import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

import { tryWriteFileSync } from '../util.js';

// Shared pages live beside the accounts, not inside them, so an account backup never carries a live link.
export const SHARE_DAYS = Object.freeze([1, 7, 30]);
export const MAX_SHARE_BYTES = 25 * 1024 * 1024;
export const MAX_SHARES = 50;

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const ID = /^[a-f0-9]{64}$/;
const DAY = 24 * 60 * 60 * 1000;

const folder = () => path.join(globalThis.DATA_ROOT, '_shares');
const recordPath = id => path.join(folder(), `${id}.json`);
const pagePath = id => path.join(folder(), `${id}.html`);
const shareId = token => createHash('sha256').update(token).digest('hex');
const failure = (code, status) => Object.assign(new Error(code), { code, status });

function readRecord(id) {
    try {
        const record = JSON.parse(fs.readFileSync(recordPath(id), 'utf8'));
        return typeof record?.owner === 'string' && Number.isFinite(record.expires) ? { ...record, id } : null;
    } catch {
        return null;
    }
}

// The record goes first: without it the page can no longer be opened.
function removeShare(id) {
    fs.rmSync(recordPath(id), { force: true });
    fs.rmSync(pagePath(id), { force: true });
}

function liveShares(now) {
    if (!fs.existsSync(folder())) return [];
    const ids = new Set(fs.readdirSync(folder()).map(name => name.slice(0, 64)).filter(id => ID.test(id)));
    const live = [];
    for (const id of ids) {
        const record = readRecord(id);
        if (record && record.expires > now) live.push(record);
        else removeShare(id);
    }
    return live;
}

const visible = ({ id, token, title, created, expires, messages, card, bytes }) => ({ id, token, title, created, expires, messages, card, bytes });

export function listShares(owner, now = Date.now()) {
    return liveShares(now).filter(record => record.owner === owner).sort((a, b) => b.created - a.created).map(visible);
}

export function createShare(owner, { title, html, days, messages, card }, now = Date.now()) {
    if (typeof html !== 'string' || !html.trim() || !SHARE_DAYS.includes(days)) throw failure('invalid', 400);
    const page = Buffer.from(html, 'utf8');
    if (page.length > MAX_SHARE_BYTES) throw failure('too_large', 413);
    if (listShares(owner, now).length >= MAX_SHARES) throw failure('too_many', 409);

    const token = randomBytes(32).toString('base64url');
    const id = shareId(token);
    const record = {
        owner,
        token,
        title: String(title ?? '').trim().slice(0, 200),
        created: now,
        expires: now + days * DAY,
        messages: Number.isSafeInteger(messages) && messages > 0 ? messages : 0,
        card: card === true,
        bytes: page.length,
    };
    fs.mkdirSync(folder(), { recursive: true, mode: 0o700 });
    try {
        tryWriteFileSync(pagePath(id), page, { mode: 0o600 });
        tryWriteFileSync(recordPath(id), JSON.stringify(record), { mode: 0o600 });
    } catch (error) {
        removeShare(id);
        throw error;
    }
    return visible({ ...record, id });
}

/** @returns {boolean} False when the link is unknown or belongs to someone else. */
export function cancelShare(owner, id) {
    if (typeof id !== 'string' || !ID.test(id) || readRecord(id)?.owner !== owner) return false;
    removeShare(id);
    return true;
}

export function cancelAllShares(owner) {
    for (const { id } of listShares(owner)) removeShare(id);
}

/** @returns {{ owner: string, page: Buffer } | null} */
export function openShare(token, now = Date.now()) {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    const id = shareId(token);
    const record = readRecord(id);
    if (!record) return null;
    if (record.expires <= now) {
        removeShare(id);
        return null;
    }
    return { owner: record.owner, page: fs.readFileSync(pagePath(id)) };
}
