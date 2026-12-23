// The optional Chatroom's own file beside a campaign (plan 10.8),
// chatroom.json, bk.chatroom/1. It is not part of the event log, holds no
// rules state and touches no rules hash. A campaign without the file has the
// Chatroom off and an empty page; so has one whose file is damaged. A style is
// kept by its id, never its prompt, and each feed keeps the look it was told in.

import path from 'node:path';

import { DEFAULT_ROOM_STYLE, ROOM_LIMITS, fitRows, isRoomStyle } from '../modules/chatroom.js';
import { isStyleId } from './chatroom-styles.js';
import { readJson, writeJsonAtomic } from './files.js';
import { CHATROOM_SCHEMA } from './schemas.js';

export const CHATROOM_FILE = 'chatroom.json';
export const CHATROOM_FILE_BYTES = 1024 * 1024;

const CARD = /^[^/\\]{1,255}\.png$/i;
const QUIET_REASON = /^[a-z_]{1,48}$/;
const turnOf = value => (Number.isInteger(value) && value >= 0 ? value : null);

export function isRoomCard(value) {
    return typeof value === 'string' && CARD.test(value) && !value.startsWith('.');
}

export function emptyRoom() {
    return { schema: CHATROOM_SCHEMA, enabled: false, style: DEFAULT_ROOM_STYLE, extraCards: [], revision: 0, feeds: [], quiet: null };
}

function cleanFeed(feed, roomStyle) {
    const turn = turnOf(feed?.turn);
    if (turn === null || !Array.isArray(feed.rows)) return null;
    const style = isStyleId(feed.style) ? feed.style : roomStyle;
    const rows = fitRows(feed.rows.filter(row => typeof row === 'string' && row && !row.includes('\n')));
    if (!rows.length) return null;
    return {
        turn,
        style,
        look: [feed.look, style, DEFAULT_ROOM_STYLE].find(isRoomStyle),
        rows,
        viewerPosts: rows.filter(row => row.startsWith('chatroom-you|')).length,
        createdAt: typeof feed.createdAt === 'string' ? feed.createdAt : null,
    };
}

function cleanQuiet(quiet) {
    const turn = turnOf(quiet?.turn);
    if (turn === null) return null;
    return {
        turn,
        kind: quiet.kind === 'reply' ? 'reply' : 'turn',
        reason: QUIET_REASON.test(quiet.reason) ? quiet.reason : 'model_error',
        ...(typeof quiet.detail === 'string' && quiet.detail ? { detail: quiet.detail.slice(0, 300) } : {}),
    };
}

/** Anything saved, read as a whole room: unknown or broken values become their defaults, over-long feeds are trimmed. */
export function cleanRoom(saved) {
    const style = isStyleId(saved?.style) ? saved.style : DEFAULT_ROOM_STYLE;
    const byTurn = new Map();
    for (const entry of Array.isArray(saved?.feeds) ? saved.feeds : []) {
        const feed = cleanFeed(entry, style);
        if (feed) byTurn.set(feed.turn, feed);
    }
    const room = {
        schema: CHATROOM_SCHEMA,
        enabled: saved?.enabled === true,
        style,
        extraCards: [...new Set((Array.isArray(saved?.extraCards) ? saved.extraCards : []).filter(isRoomCard))].slice(0, ROOM_LIMITS.extraCards),
        revision: turnOf(saved?.revision) ?? 0,
        feeds: [...byTurn.values()].sort((a, b) => a.turn - b.turn),
        quiet: cleanQuiet(saved?.quiet),
    };
    const size = value => Buffer.byteLength(JSON.stringify(value, null, 2));
    let bytes = size(room);
    while (bytes > CHATROOM_FILE_BYTES && room.feeds.length > 1) {
        // Indented inside the file, a feed takes a little more than on its own.
        bytes -= size(room.feeds.shift());
    }
    return room;
}

/** @returns {object|null} the campaign's room, or null when it never had one */
export function readRoom(dir) {
    try {
        const saved = readJson(path.join(dir, CHATROOM_FILE), CHATROOM_SCHEMA, { optional: true });
        return saved ? cleanRoom(saved) : null;
    } catch {
        return emptyRoom();
    }
}

export function writeRoom(dir, room) {
    const next = { ...cleanRoom(room), revision: (room.revision ?? 0) + 1 };
    writeJsonAtomic(path.join(dir, CHATROOM_FILE), next);
    return next;
}

/** The room as it stood at a saved turn: feeds told later are left out, and nothing is waiting. */
export function roomAtTurn(room, turn) {
    if (!room) return null;
    return { ...room, feeds: room.feeds.filter(feed => feed.turn <= turn), quiet: null };
}
