// The optional Chatroom's work (plan 10): the switch and its settings, one
// background job after a narrated turn, and one more for each post the player
// sends. A job reads the campaign, never writes to it: whatever happens to its
// call, the turn, the event log and the rules stay as they were. service.js
// only wires this in.

import fs from 'node:fs';

import roomModule, {
    ROOM_LIMITS,
    answeredRows,
    publicRows,
    roomContext,
    roomViewerName,
    styleSection,
} from './modules/chatroom.js';
import { buildChatroomViewerRow } from '../../public/scripts/extensions/in-chat-agents/companion/chatroom-feed.js';
import { BK_OUTPUT_FLOOR, contextFitsBudget, fallbackReason, runBkModelStep } from './run-step.js';
import { emptyRoom, readRoom, writeRoom } from './store/chatroom.js';
import {
    addStyle,
    listStyles,
    readStyles,
    removeStyle,
    resetPlatformPrompt,
    resolveStyle,
    setPlatformPrompt,
    styleChoices,
    styleLibrary,
    updateStyle,
} from './store/chatroom-styles.js';
import { StoreError, archiveDir, assertCampaignId, campaignDir } from './store/paths.js';

/** One call, answered within this or not at all (plan 10.4). */
export const ROOM_TIMEOUT_MS = 45_000;

const toldTurns = state => (state?.turns ?? []).map(turn => turn.n);

// The latest told turn is still the player's present until they choose again or a fight begins.
const isPresent = (state, turn) => state?.status === 'active' && state.mode !== 'battle'
    && toldTurns(state).at(-1) === turn && state.phase !== 'narrating';

/**
 * A generate that leaves the player's own style text as typed: a text
 * completion connection expands macros in every message it is given.
 */
function keepingLiteral(generate, text) {
    const guard = environment => {
        const { evaluate, fork } = environment;
        environment.evaluate = (value, ...options) => (typeof value === 'string' && value.includes(text)
            ? value.split(text).map(part => evaluate(part, ...options)).join(text)
            : evaluate(value, ...options));
        if (fork) environment.fork = () => guard(fork());
        return environment;
    };
    return request => generate({ ...request, macroEnvironment: guard(request.macroEnvironment) });
}

/**
 * @param {object} deps service wiring: runner, ready, withLock,
 * campaignLockKey, campaignJobKey, openLive, readCampaign, publicView,
 * readCast, readCard, cardText, directoriesOf, resolveNarrator, stepContext,
 * isFenced, isSingleSlot, publish, now
 */
export function createChatroom(deps) {
    const { runner, withLock, campaignLockKey, isFenced } = deps;
    const turnKey = (root, id) => `${root}:${id}:chatroom`;
    const replyKey = (root, id) => `${root}:${id}:chatroom-reply`;
    const isPost = row => Boolean(row?.startsWith('chatroom-you|'));
    const liveJob = (root, id) => runner.liveFor(replyKey(root, id)) ?? runner.liveFor(turnKey(root, id));
    const globalState = root => deps.globalSettings?.(root) ?? { enabled: false, style: 'in-world' };

    /**
     * What 'Try again' would ask for: the present turn when its feed did not
     * come, or the player's last post when nothing answered it (a failed call,
     * or a server stopped in the middle of one). Null when nothing waits.
     */
    function waitingFor(room, state) {
        const latest = toldTurns(state).at(-1);
        const noted = kind => (room.quiet?.kind === kind ? { reason: room.quiet.reason, ...(room.quiet.detail ? { detail: room.quiet.detail } : {}) } : null);
        if (latest !== undefined && isPresent(state, latest) && !room.feeds.some(feed => feed.turn === latest)) {
            return { kind: 'turn', turn: latest, ...(room.quiet?.turn === latest ? noted('turn') : null) };
        }
        const last = room.feeds.at(-1);
        return last && isPost(last.rows.at(-1)) ? { kind: 'reply', turn: last.turn, ...(noted('reply') ?? { reason: 'interrupted' }) } : null;
    }

    function viewOf(root, id, room, state, { readOnly = false } = {}) {
        const doc = room ?? emptyRoom();
        const global = readOnly ? null : globalState(root);
        const enabled = readOnly ? Boolean(doc.feeds.length || doc.enabled) : global.enabled;
        const job = readOnly ? null : liveJob(root, id);
        const waiting = enabled && !readOnly && !job ? waitingFor(doc, state) : null;
        const library = readStyles(root);
        const chosen = resolveStyle(library, readOnly ? doc.style : global.style);
        return {
            campaignId: id,
            revision: doc.revision,
            enabled,
            readOnly,
            // The style the next feed is told in. Global settings keep the id of a style this account no longer has
            // until the player picks another, and styleMissing says so.
            style: chosen.id,
            styleMissing: chosen.missing && !readOnly,
            styles: styleChoices(library),
            extraCards: doc.extraCards,
            latestTurn: toldTurns(state).at(-1) ?? null,
            // 'quiet' when a call failed or was cut off; 'idle' with canRetry when the present turn simply has no feed yet.
            status: job
                ? { state: 'writing', kind: job.kind === 'chatroom-reply' ? 'reply' : 'turn', turn: job.turn, canRetry: false }
                : { state: waiting?.reason ? 'quiet' : 'idle', ...waiting, canRetry: Boolean(waiting) },
            feeds: doc.feeds.map(feed => ({ ...feed, rows: publicRows(feed.rows) })),
            limits: { viewerPost: ROOM_LIMITS.viewerPost, extraCards: ROOM_LIMITS.extraCards },
        };
    }

    /** Names the newest post, so a browser can tell whether it has been read. */
    function lastPost(room) {
        const feed = room.feeds.at(-1);
        return feed ? `${feed.turn}:${feed.rows.length}` : '';
    }

    function announce(root, id, room, turn, override = null) {
        const global = globalState(root);
        const enabled = override?.enabled ?? global.enabled;
        const chosen = resolveStyle(readStyles(root), override?.style ?? global.style);
        deps.publish(root, id, {
            type: 'chatroom',
            revision: room.revision,
            enabled,
            style: chosen.id,
            last: lastPost(room),
            turn,
            state: liveJob(root, id) ? 'writing' : room.quiet ? 'quiet' : 'idle',
        });
    }

    function checkRevision(root, id, room, state, revision) {
        const current = room ?? emptyRoom();
        if (revision === current.revision) return current;
        throw new StoreError(409, 'chatroom_changed', 'The Chatroom moved on. Here is the latest feed.', { chatroom: viewOf(root, id, room, state) });
    }

    // Accepts one job for a room that is on; the call itself runs outside every lock.
    function accept(root, id, kind, turn, extra = {}) {
        return runner.accept({
            key: kind === 'chatroom' ? turnKey(root, id) : replyKey(root, id),
            kind,
            root,
            id,
            campaignKey: deps.campaignJobKey(root, id),
            turn,
            attemptTimeoutMs: ROOM_TIMEOUT_MS,
            stallTimeoutMs: ROOM_TIMEOUT_MS + 5_000,
            ...extra,
        });
    }

    /** The room as the browser reads it; an ended campaign keeps its saved feeds, read only. */
    async function get(accountRoot, id) {
        assertCampaignId(id);
        const root = await deps.ready(accountRoot);
        if (!fs.existsSync(campaignDir(root, id)) && fs.existsSync(archiveDir(root, id))) {
            return viewOf(root, id, readRoom(archiveDir(root, id)), null, { readOnly: true });
        }
        const loaded = deps.openLive(root, id);
        return viewOf(root, id, readRoom(loaded.dir), loaded.state, { readOnly: loaded.state.status !== 'active' });
    }

    // One change under the campaign's lock, on a campaign still being played.
    async function change(accountRoot, id, revision, work) {
        assertCampaignId(id);
        const root = await deps.ready(accountRoot);
        return withLock(campaignLockKey(root, id), () => {
            const loaded = deps.openLive(root, id, { write: true });
            if (loaded.state.status !== 'active') throw new StoreError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
            const room = checkRevision(root, id, readRoom(loaded.dir), loaded.state, revision);
            const { next, turn, status = 200, start = null } = work({ root, loaded, room });
            const saved = writeRoom(loaded.dir, next);
            start?.();
            announce(root, id, saved, turn ?? null);
            return { status, body: viewOf(root, id, saved, loaded.state) };
        });
    }

    function abortCampaignJobs(root, id, reason = 'chatroom_off') {
        for (const key of [turnKey(root, id), replyKey(root, id)]) runner.abort(key, reason);
    }

    /** Aborts live room jobs across active campaigns on turn-off and notifies open tables of global changes. */
    function onGlobalSettingsChange(root, { enabled, style, turnedOff = false, skipBroadcastId = null } = {}) {
        const ids = deps.listActiveIds?.(root) ?? [];
        for (const id of ids) {
            if (turnedOff) abortCampaignJobs(root, id, 'chatroom_off');
            if (id === skipBroadcastId) continue;
            const dir = campaignDir(root, id);
            if (!fs.existsSync(dir)) continue;
            const doc = readRoom(dir) ?? emptyRoom();
            announce(root, id, doc, null, { enabled, style });
        }
    }

    /** Global on/off and style plus per-campaign extra library characters. Turning it off keeps the saved feeds. */
    async function put(accountRoot, id, { revision, ...patch }) {
        assertCampaignId(id);
        const root = await deps.ready(accountRoot);
        await withLock(campaignLockKey(root, id), () => {
            const loaded = deps.openLive(root, id, { write: true });
            if (loaded.state.status !== 'active') throw new StoreError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
            const room = checkRevision(root, id, readRoom(loaded.dir), loaded.state, revision);
            if (patch.style !== undefined && resolveStyle(readStyles(root), patch.style).missing) {
                throw new StoreError(409, 'chatroom_style_missing', 'That Chatroom style no longer exists. Pick another.', { chatroom: viewOf(root, id, room, loaded.state) });
            }
        });
        const globalPatch = {};
        if (patch.enabled !== undefined) globalPatch.chatroomEnabled = patch.enabled;
        if (patch.style !== undefined) globalPatch.chatroomStyle = patch.style;
        if (Object.keys(globalPatch).length) {
            await deps.updateGlobalSettings(root, globalPatch, { skipBroadcastId: id });
        }
        return withLock(campaignLockKey(root, id), () => {
            const loaded = deps.openLive(root, id, { write: true });
            if (loaded.state.status !== 'active') throw new StoreError(409, 'campaign_sealed', 'That campaign has ended and is sealed.');
            const existing = readRoom(loaded.dir);
            const room = existing ?? emptyRoom();
            if (patch.enabled === false) abortCampaignJobs(root, id, 'chatroom_off');
            const shouldWrite = Boolean(existing) || patch.extraCards !== undefined || patch.enabled === true || patch.style !== undefined;
            const next = {
                ...room,
                ...(patch.extraCards !== undefined ? { extraCards: patch.extraCards } : {}),
                ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
                ...(patch.style !== undefined ? { style: patch.style } : {}),
                ...(patch.enabled === false ? { quiet: null } : {}),
            };
            const saved = shouldWrite ? writeRoom(loaded.dir, next) : room;
            announce(root, id, saved, null);
            return { status: 200, body: viewOf(root, id, saved, loaded.state) };
        });
    }

    function assertReady(root, id) {
        if (!globalState(root).enabled) throw new StoreError(409, 'chatroom_off', 'Turn on the Chatroom first.');
        if (liveJob(root, id)) throw new StoreError(409, 'chatroom_busy', 'The room is still writing. Wait for it to finish.');
    }

    const newFeed = (turn, style) => ({ turn, style: style.id, look: style.look, rows: [], createdAt: deps.now() });

    /** The player's own post: saved at once, then answered by one call. Never a game action. */
    function reply(accountRoot, id, { revision, text }) {
        return change(accountRoot, id, revision, ({ root, loaded, room }) => {
            assertReady(root, id);
            const turn = toldTurns(loaded.state).at(-1);
            if (turn === undefined) throw new StoreError(409, 'nothing_to_answer', 'The room opens after the first turn has been told.');
            const row = buildChatroomViewerRow(roomViewerName(loaded.state.sheet?.name), text);
            if (!row) throw new StoreError(400, 'bad_reply', 'Type a reply first.');
            const feed = room.feeds.find(entry => entry.turn === turn) ?? newFeed(turn, resolveStyle(readStyles(root), globalState(root).style));
            const feeds = [...room.feeds.filter(entry => entry.turn !== turn), { ...feed, rows: [...feed.rows, row] }];
            return { next: { ...room, feeds, quiet: null }, turn, status: 202, start: () => accept(root, id, 'chatroom-reply', turn) };
        });
    }

    /** 'Try again', for whatever the view says is waiting. */
    function retry(accountRoot, id, { revision }) {
        return change(accountRoot, id, revision, ({ root, loaded, room }) => {
            assertReady(root, id);
            const waiting = waitingFor(room, loaded.state);
            if (!waiting) throw new StoreError(409, 'turn_passed', 'The story has moved on, so there is nothing to try again.');
            return { next: { ...room, quiet: null }, turn: waiting.turn, status: 202, start: () => accept(root, id, waiting.kind === 'reply' ? 'chatroom-reply' : 'chatroom', waiting.turn) };
        });
    }

    /**
     * Called once a story job has committed its events and told the browser. It
     * starts one job when a turn was told and the global Chatroom is on, and never throws,
     * so a turn cannot fail or wait because of the room.
     */
    function afterCommit(root, id, dir, state, events) {
        try {
            const told = events.findLast(event => event.type === 'turn.narrated')?.data?.turn;
            if (!Number.isInteger(told) || !isPresent(state, told) || !globalState(root).enabled) return;
            // A room still writing about an earlier turn is stopped: that turn has passed.
            runner.abort(turnKey(root, id), 'turn_passed');
            accept(root, id, 'chatroom', told);
        } catch (error) {
            console.warn('[Boxes & Kitties] The Chatroom could not start.', error?.message || error);
        }
    }

    /** On a connection that takes one request at a time, the player's next turn goes first. */
    function beforeTurn(root, id) {
        if (!liveJob(root, id) || !deps.isSingleSlot(root)) return;
        for (const key of [turnKey(root, id), replyKey(root, id)]) runner.abort(key, 'turn_passed');
    }

    // Whole cards, in their own words: main characters and guests the story has brought in, then the extra library characters.
    async function cardsFor(root, dir, view, room, sceneText) {
        const met = new Set([...(view.state.cast ?? []), ...(view.state.npcs ?? []), ...(view.state.party?.active ?? []), ...(view.state.party?.reserve ?? [])].map(entry => entry.name));
        const members = (deps.readCast(dir)?.members ?? []).filter(member => member.role === 'starter' || met.has(member.name));
        const cards = members.slice(0, ROOM_LIMITS.extraCards).map(member => ({ name: member.name, text: deps.cardText(member, 'in the story', sceneText) }));
        const directories = deps.directoriesOf(root);
        for (const avatar of room.extraCards) {
            if (members.some(member => member.avatar === avatar)) continue;
            try {
                const card = await deps.readCard(directories, avatar);
                cards.push({ name: card.name, text: deps.cardText(card, 'an extra reactor from outside the story', sceneText) });
            } catch {
                // A card no longer in the library simply is not in the room.
            }
        }
        return cards;
    }

    // Saves a job's outcome when the room, the turn and the campaign are all still there for it.
    async function settle(job, apply) {
        await withLock(campaignLockKey(job.root, job.campaignId), () => {
            const { root, campaignId: id } = job;
            const dir = campaignDir(root, id);
            if (job.abandoned || isFenced(root, id) || !fs.existsSync(dir)) return;
            const { state } = deps.readCampaign(root, id);
            const global = globalState(root);
            if (!global.enabled || state.status !== 'active') return;
            const room = readRoom(dir) ?? emptyRoom();
            // A feed for a turn that a newer told turn has replaced is dropped.
            if (job.kind === 'chatroom' && toldTurns(state).at(-1) !== job.turn) return;
            const next = apply(room);
            if (!next) return;
            const saved = writeRoom(dir, next);
            const chosen = resolveStyle(readStyles(root), global.style);
            // The job is done writing, even though the runner settles it a moment later.
            deps.publish(root, id, { type: 'chatroom', revision: saved.revision, enabled: true, style: chosen.id, last: lastPost(saved), turn: job.turn, state: saved.quiet ? 'quiet' : 'idle' });
        });
    }

    function quiet(job, reason, detail = '') {
        return settle(job, room => ({ ...room, quiet: { turn: job.turn, kind: job.kind === 'chatroom-reply' ? 'reply' : 'turn', reason, ...(detail ? { detail } : {}) } }));
    }

    async function execute(job) {
        const { root, campaignId: id } = job;
        const isReply = job.kind === 'chatroom-reply';
        if (job.abandoned || isFenced(root, id)) return;
        const loaded = await withLock(campaignLockKey(root, id), () => (fs.existsSync(campaignDir(root, id)) ? deps.readCampaign(root, id) : null));
        const global = globalState(root);
        // Switched off, ended, or the player has already moved on: no call is made.
        if (!loaded || !global.enabled || loaded.state.status !== 'active' || (!isReply && !isPresent(loaded.state, job.turn))) return;
        const room = readRoom(loaded.dir) ?? emptyRoom();
        const { narrator, reason, detail } = await deps.resolveNarrator(root, 'chatroom');
        if (!narrator) return quiet(job, reason ?? 'no_connection', detail);
        const view = deps.publicView(root, loaded);
        const told = roomContext(view, job.turn);
        if (!told) return quiet(job, 'turn_passed');
        const feed = room.feeds.find(entry => entry.turn === job.turn);
        const viewerRow = isReply ? feed?.rows.at(-1) : null;
        if (isReply && !isPost(viewerRow)) return;
        const earlier = isReply ? feed.rows.slice(0, -1) : [];
        const past = [...room.feeds.filter(entry => entry.turn < job.turn).flatMap(entry => entry.rows), ...earlier];
        const [, viewerName, ...viewerText] = viewerRow?.split('|') ?? [];
        // Read once: a style changed or deleted while the room writes changes the next feed, not this one.
        const style = resolveStyle(readStyles(root), isReply ? feed.style : global.style);
        const ctx = {
            room: told,
            style: style.id,
            styleName: style.name,
            stylePrompt: style.prompt,
            cards: await cardsFor(root, loaded.dir, view, room, [...told.before, ...told.reply].join('\n')),
            previous: past.slice(-ROOM_LIMITS.promptRows),
            viewer: isReply ? { name: viewerName, text: viewerText.join('|') } : null,
            intensity: loaded.campaign.frozen?.content?.intensity ?? null,
            allowPoll: !earlier.some(row => row.startsWith('chatroom-poll|')),
        };
        // A smaller model gets fewer extra characters, last picked first, rather than half a card.
        while (ctx.cards.length && !contextFitsBudget(narrator.limits, roomModule.buildMessages(ctx).messages, BK_OUTPUT_FLOOR).fits) ctx.cards.pop();
        const jobContext = await deps.stepContext(root, narrator, {
            signal: job.signal,
            attemptTimeoutMs: job.attemptTimeoutMs,
            deadlineAt: Date.now() + job.attemptTimeoutMs,
            checkFence: () => job.abandoned || isFenced(root, id),
        });
        // Exactly one call: the first connection ready for this role, with no repair and no second connection.
        const candidate = narrator.routes?.chatroom?.candidates.find(entry => entry.binding);
        const step = await runBkModelStep(jobContext, {
            module: roomModule,
            ctx,
            binding: narrator.binding ?? null,
            route: candidate ? { role: 'chatroom', offline: false, candidates: [candidate] } : null,
            generate: narrator.generate && style.prompt !== null ? keepingLiteral(narrator.generate, styleSection(ctx)) : narrator.generate ?? null,
            namespace: `bk-chatroom:${id}:${job.turn}:${job.id}`,
            allowRetry: false,
            countFallback: false,
        });
        if (step.source === 'fallback' || !step.value) return quiet(job, fallbackReason(step.errors), step.detail);
        let rows = step.value.rows;
        if (isReply) {
            try {
                rows = answeredRows(earlier, viewerRow, rows);
            } catch {
                return quiet(job, 'empty_reply');
            }
        }
        await settle(job, current => {
            const kept = current.feeds.find(entry => entry.turn === job.turn);
            // The player's post may only gain an answer; a feed that changed meanwhile is left alone.
            if (isReply && kept?.rows.at(-1) !== viewerRow) return null;
            if (!isReply && kept) rows = [...rows, ...kept.rows];
            const next = { ...(kept ?? newFeed(job.turn, style)), rows };
            const settledQuiet = current.quiet?.turn === job.turn || current.quiet?.kind === 'turn' ? null : current.quiet;
            return { ...current, feeds: [...current.feeds.filter(entry => entry.turn !== job.turn), next], quiet: settledQuiet };
        });
    }

    /** A job that threw or ran out of time leaves the room quiet, and nothing else. */
    function fail(job, error) {
        return quiet(job, job.timedOut ? 'timeout' : 'model_error', String(error?.message ?? '').slice(0, 300));
    }

    /** Stores per-campaign extra characters from a build without overriding global Chatroom on/off or style. */
    function begin(dir, _on, choices = null) {
        const extraCards = Array.isArray(choices?.extraCards) ? choices.extraCards.filter(Boolean) : [];
        if (!extraCards.length) return;
        try {
            writeRoom(dir, { ...emptyRoom(), extraCards });
        } catch (error) {
            console.warn('[Boxes & Kitties] The Chatroom extra characters could not be saved.', error?.message || error);
        }
    }

    /** What the table's view carries: global state on active campaigns, saved history on archived ones. */
    function summary(root, dir, { readOnly = false } = {}) {
        const room = readRoom(dir);
        if (readOnly) {
            if (!room || (!room.enabled && !room.feeds.length)) return {};
            const chosen = resolveStyle(readStyles(root), room.style);
            return { chatroom: { enabled: Boolean(room.feeds.length || room.enabled), revision: room.revision, style: chosen.id, last: lastPost(room) } };
        }
        const global = globalState(root);
        if (!global.enabled && !room) return {};
        const chosen = resolveStyle(readStyles(root), global.style);
        return { chatroom: { enabled: global.enabled, revision: room?.revision ?? 0, style: chosen.id, last: room ? lastPost(room) : '' } };
    }

    const onAccount = work => async (accountRoot, ...args) => work(await deps.ready(accountRoot), ...args);

    /** The account's style library; only 'library' and the changes made to it answer with prompts. */
    const styles = Object.freeze({
        list: onAccount(listStyles),
        library: onAccount(root => styleLibrary(root)),
        add: onAccount(async (root, body) => ({ status: 201, body: await addStyle(root, body) })),
        update: onAccount(updateStyle),
        remove: onAccount(async (root, id, body) => {
            const result = await removeStyle(root, id, body);
            const global = globalState(root);
            if (global.style === id) onGlobalSettingsChange(root, { enabled: global.enabled, style: global.style });
            return result;
        }),
        setPlatform: onAccount(setPlatformPrompt),
        resetPlatform: onAccount(resetPlatformPrompt),
    });

    return { begin, get, put, reply, retry, afterCommit, beforeTurn, execute, fail, summary, onGlobalSettingsChange, styles };
}
