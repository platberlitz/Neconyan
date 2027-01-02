import { describe, expect, test } from '@jest/globals';
import { parse } from 'acorn';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const { CHAT_RENDER_WINDOW_DEFAULT, resolveChatRenderWindowPolicy } = await import('../public/scripts/chat-render-lifecycle/render-window.js');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptSource = readFileSync(path.join(repoRoot, 'public', 'script.js'), 'utf8');
const scriptAst = parse(scriptSource, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ranges: true,
});

function visit(node, callback) {
    if (!node || typeof node !== 'object') {
        return;
    }

    if (typeof node.type === 'string') {
        callback(node);
    }

    for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
            for (const item of value) {
                visit(item, callback);
            }
        } else if (value && typeof value.type === 'string') {
            visit(value, callback);
        }
    }
}

function findNode(node, predicate) {
    let found = null;
    visit(node, current => {
        if (!found && predicate(current)) {
            found = current;
        }
    });
    return found;
}

function findExportedFunction(name) {
    return scriptAst.body
        .find(node => node.type === 'ExportNamedDeclaration'
            && node.declaration?.type === 'FunctionDeclaration'
            && node.declaration.id?.name === name)
        ?.declaration;
}

function findFunctionDeclaration(name) {
    return scriptAst.body
        .find(node => node.type === 'FunctionDeclaration' && node.id?.name === name);
}

function findTopLevelVariable(functionNode, name) {
    for (const statement of functionNode.body.body) {
        if (statement.type !== 'VariableDeclaration') {
            continue;
        }

        const declaration = statement.declarations.find(item => item.id?.name === name);
        if (declaration) {
            return { declaration, statement };
        }
    }

    return null;
}

function getSource(node) {
    return scriptSource.slice(node.range[0], node.range[1]);
}

function firstDrawRuntime({ chatTruncation, explicit = false, messages = 400 }) {
    const runtime = vm.createContext({
        chat: { length: messages },
        power_user: { chat_truncation: chatTruncation },
        CHAT_RENDER_WINDOW_DEFAULT,
        resolveChatRenderWindowPolicy,
        getChatRenderWindowPolicyOptions: () => ({}),
        getEffectiveLowMemoryPolicy: () => ({ explicit: explicit ? { chat_truncation: true } : {} }),
    });
    vm.runInContext(['getChatWorkingWindowSetting', 'getChatRenderWindowSize', 'getChatFirstDrawCount']
        .map(name => getSource(findFunctionDeclaration(name))).join('\n'), runtime);
    return runtime;
}

describe('first draw of a chat', () => {
    test('the default draws 30 messages first while later redraws still keep 100', () => {
        const runtime = firstDrawRuntime({ chatTruncation: 30 });
        expect(runtime.getChatFirstDrawCount(null)).toBe(30);
        expect(runtime.getChatRenderWindowSize()).toBe(100);
    });

    test('a chosen number bounds both the first draw and later redraws', () => {
        for (const chosen of [10, 30, 60, 150]) {
            const runtime = firstDrawRuntime({ chatTruncation: chosen, explicit: true });
            expect(runtime.getChatFirstDrawCount(null)).toBe(chosen);
            expect(runtime.getChatRenderWindowSize()).toBe(chosen);
        }
    });

    test('a rebuild reaches back to the message being read, within the redraw limit', () => {
        const runtime = firstDrawRuntime({ chatTruncation: 30 });
        expect(runtime.getChatFirstDrawCount({ messageId: '390', fallback: null })).toBe(30);
        expect(runtime.getChatFirstDrawCount({ messageId: '340', fallback: { messageId: '339' } })).toBe(61);
        expect(runtime.getChatFirstDrawCount({ messageId: '5', fallback: null })).toBe(100);
        expect(runtime.getChatFirstDrawCount({ messageId: 'missing', fallback: null })).toBe(30);
    });
});

describe('chat render lifecycle script wiring', () => {
    test('printMessages routes initial-load bottom landing through the lifecycle gate', () => {
        const printMessages = findExportedFunction('printMessages');
        const source = getSource(printMessages);

        expect(source).toContain('const count = getChatFirstDrawCount(readingAnchor);');
        expect(source).toContain('const startIndex = getChatRenderWindowStartIndex(chat.length, count);');
        expect(source).toContain('removeRenderedChatMessages();');
        expect(source).toContain('beginChatLoadBottomLock();');
        expect(source).toContain('await redisplayChat({ startIndex, fade: false, pinBottomDuringRender: true, isCurrent });');
        expect(source).toContain('syncChatHistoryWindowControls();');
        expect(source).toContain('scrollLoadedChatToBottomThroughLifecycle(isCurrent);');
        expect(source).toContain('delay(debounce_timeout.short).then(() => { if (isCurrent()) scrollOnMediaLoad({ force: true, isCurrent }); });');
        // A rebuild after a finished Roleplay reply keeps the reader's place instead of landing at the bottom.
        expect(source).toContain('const readingAnchor = takeChatReloadReadingAnchor();');
        expect(source.indexOf('if (readingAnchor && holdChatReloadReadingAnchor(readingAnchor, isCurrent)) return;'))
            .toBeLessThan(source.indexOf('scrollLoadedChatToBottomThroughLifecycle(isCurrent);'));
        expect(source).toContain('if (readingAnchor && holdChatReloadReadingAnchor(readingAnchor, isCurrent)) return;');

        const lifecycleGate = findFunctionDeclaration('scrollLoadedChatToBottomThroughLifecycle');
        expect(lifecycleGate).toBeTruthy();

        const lifecycleGateSource = getSource(lifecycleGate);
        expect(lifecycleGateSource).toContain('isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.INITIAL_LOAD)');
        expect(lifecycleGateSource).toContain('resolveChatScrollAction({');
        expect(lifecycleGateSource).toContain('intent: CHAT_SCROLL_INTENT.INITIAL_LOAD');
        expect(lifecycleGateSource).toContain('shouldApplyChatBottomScrollAction(action)');
        expect(lifecycleGateSource).toContain('scrollLoadedChatToBottom(isCurrent);');
    });

    test('redisplayChat delegates selected messages to the guarded redisplay renderer', () => {
        const redisplayChat = findExportedFunction('redisplayChat');
        const source = getSource(redisplayChat);

        expect(source).toContain('const shouldReplaceRenderedWindow = replaceRenderedWindow || renderedMessageCount > 0');
        expect(source).toContain('const windowSize = getChatRenderWindowSize();');
        expect(source).toContain('const endIndex = Math.min(targetChat.length, startIndex + windowSize);');
        expect(source).toContain('const messages = targetChat.slice(startIndex, endIndex);');
        expect(source).toContain('await renderRedisplayChatMessages({ messages, startIndex, pinBottomDuringRender: !atomic && pinBottomDuringRender, isCurrent, insertFragment })');
        expect(source).toContain('const pending = atomic ? document.createDocumentFragment() : null;');
        expect(source).toContain('chatElement[0].appendChild(pending);');
        expect(source).toContain('if (!isCurrent()) return;');
        expect(source).toContain('applyCharacterTagsToMessageDivs({ mesIds: renderedMessageIds });');
        expect(source).toContain('syncChatHistoryWindowControls();');
        expect(source).toContain('refreshSwipeButtons(false, fade);');
        expect(source).toContain('applyStylePins();');
        expect(source).toContain('updateEditArrowClasses();');
    });

    test('redisplayChat keeps render-batch routing behind the lifecycle rollout guard', () => {
        const renderRedisplayChatMessages = findFunctionDeclaration('renderRedisplayChatMessages');
        const source = getSource(renderRedisplayChatMessages);

        expect(source).toContain('const batchSize = getMobileChatRenderBatchSize(messages.length);');
        expect(source).toContain('if (isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.REDISPLAY_BATCH))');
        expect(source).toContain('return renderRedisplayChatMessagesThroughLifecycle({ messages, startIndex, batchSize, pinBottomDuringRender, isCurrent, insertFragment });');
        expect(source).toContain('return renderRedisplayChatMessagesLegacy({ messages, startIndex, batchSize, pinBottomDuringRender, isCurrent, insertFragment });');
    });

    test('guard-on redisplayChat delegates batch mechanics to the lifecycle render batch helper', () => {
        const renderRedisplayChatMessagesThroughLifecycle = findFunctionDeclaration('renderRedisplayChatMessagesThroughLifecycle');
        const source = getSource(renderRedisplayChatMessagesThroughLifecycle);

        expect(source).toContain('renderMessagesInBatches({');
        expect(source).toContain('messages,');
        expect(source).toContain('firstMessageId: startIndex');
        expect(source).toContain('batchSize,');
        expect(source).toContain('renderMessageElement: (message, messageId) => updateMessageElement(message, { messageId })');
        expect(source).toContain('insertFragment,');
        expect(source).toContain('waitForNextFrame,');
        expect(source).toContain('markLastMessage: true');
        expect(source).toContain('afterBatch: pinBottomDuringRender ? () => beginChatLoadBottomLock() : undefined');
        expect(source).toContain('shouldContinue: isCurrent');
    });

    test('guard-off redisplayChat keeps legacy inline batching', () => {
        const renderRedisplayChatMessagesLegacy = findFunctionDeclaration('renderRedisplayChatMessagesLegacy');
        const source = getSource(renderRedisplayChatMessagesLegacy);

        expect(source).not.toContain('renderMessagesInBatches');
        expect(source).toContain('const renderedMessageIds = lodash.range(startIndex, startIndex + messages.length, 1);');
        expect(source).toContain('const fragment = document.createDocumentFragment();');
        expect(source).toContain('const messageElement = updateMessageElement(message, { messageId });');
        expect(source).toContain('newMessageElements.at(-1).classList.add(\'last_mes\');');
        expect(source).toContain('insertFragment(fragment);');
        expect(source).toContain('if (pinBottomDuringRender)');
        expect(source).toContain('beginChatLoadBottomLock();');
        expect(source).toContain('await waitForNextFrame();');
        expect(source).toContain('return renderedMessageIds;');
    });

    test('showMoreMessages delegates selected history messages to the guarded show-more renderer', () => {
        const showMoreMessages = findExportedFunction('showMoreMessages');
        const source = getSource(showMoreMessages);

        expect(source).toContain('const requestedWindowSize = messagesToLoad ?? power_user.chat_truncation;');
        expect(source).toContain('const windowSize = getPagedChatRenderWindowSize(requestedWindowSize, renderedMessageCount);');
        expect(source).toContain('preserveAnchor: messagesToLoad === null');
        expect(source).toContain('const firstId = clamp(messageId - count, 0, Infinity);');
        expect(source).toContain('const messages = chat.slice(firstId, messageId);');
        expect(source).toContain('const { inserted, anchor, rows } = await renderShowMoreMessages({');
        expect(source).toContain('pruneRenderedChatMessagesToWindow({ windowSize, pruneFrom: \'end\' });');
        expect(source).toContain('syncChatHistoryWindowControls();');
        expect(source).toContain('refreshSwipeButtons();');
        expect(source).toContain('showMoreButton.remove();');
        expect(source).toContain('applyStylePins();');
        expect(source).toContain('updateEditArrowClasses();');
        expect(source).toContain('await settleVisibleChatMessageAnchor(anchor, 8, isCurrent);');
        expect(source).toContain('await eventSource.emit(event_types.MORE_MESSAGES_LOADED);');
    });

    test('showNewerMessages appends newer history through the bounded redisplay renderer', () => {
        const showNewerMessages = findExportedFunction('showNewerMessages');
        const source = getSource(showNewerMessages);

        expect(source).toContain('const { renderedMessageCount, lastMessageId } = getRenderedChatMessageWindow();');
        expect(source).toContain('const requestedWindowSize = messagesToLoad ?? power_user.chat_truncation;');
        expect(source).toContain('const windowSize = getPagedChatRenderWindowSize(requestedWindowSize, renderedMessageCount);');
        expect(source).toContain('preserveAnchor: messagesToLoad === null');
        expect(source).toContain('const firstId = Number.isInteger(lastMessageId) ? lastMessageId + 1 : 0;');
        expect(source).toContain('const messages = chat.slice(firstId, lastId);');
        expect(source).toContain('const renderedMessageIds = await renderRedisplayChatMessages({ messages, startIndex: firstId, isCurrent });');
        expect(source).toContain('pruneRenderedChatMessagesToWindow({ windowSize, pruneFrom: \'start\' });');
        expect(source).toContain('syncRenderedChatLastMessageClass();');
        expect(source).toContain('syncChatHistoryWindowControls();');
        expect(getSource(findFunctionDeclaration('pruneRenderedChatMessagesToWindow'))).toContain('captureVisibleChatMessageAnchor()');
        expect(source).toContain('applyCharacterTagsToMessageDivs({ mesIds: renderedMessageIds });');
        expect(source).toContain('refreshSwipeButtons();');
        expect(source).toContain('applyStylePins();');
        expect(source).toContain('updateEditArrowClasses();');
        expect(source).toContain('await eventSource.emit(event_types.MORE_MESSAGES_LOADED);');
    });

    test('showMoreMessages keeps render-batch routing behind the lifecycle rollout guard', () => {
        const renderShowMoreMessages = findFunctionDeclaration('renderShowMoreMessages');
        const source = getSource(renderShowMoreMessages);

        expect(source).toContain('const batchSize = getMobileChatRenderBatchSize(messages.length);');
        expect(source).toContain('if (isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.SHOW_MORE_BATCH))');
        expect(source).toContain('await renderShowMoreMessagesThroughLifecycle(renderOptions);');
        expect(source).toContain('await renderShowMoreMessagesLegacy(renderOptions);');
    });

    test('guard-on showMoreMessages delegates batch insertion to the lifecycle render batch helper', () => {
        const renderShowMoreMessagesThroughLifecycle = findFunctionDeclaration('renderShowMoreMessagesThroughLifecycle');
        const source = getSource(renderShowMoreMessagesThroughLifecycle);

        expect(source).toContain('renderMessagesInBatches({');
        expect(source).toContain('messages,');
        expect(source).toContain('firstMessageId: firstId');
        expect(source).toContain('batchSize,');
        expect(source).toContain('renderMessageElement: (message, messageId) => updateMessageElement(message, { messageId })');
        expect(source).toContain('shouldContinue: isCurrent');
        expect(source).not.toContain('insertShowMoreFragment');
    });

    test('guard-off showMoreMessages keeps legacy inline batching', () => {
        const renderShowMoreMessagesLegacy = findFunctionDeclaration('renderShowMoreMessagesLegacy');
        const source = getSource(renderShowMoreMessagesLegacy);

        expect(source).not.toContain('renderMessagesInBatches');
        expect(source).toContain('const fragment = document.createDocumentFragment();');
        expect(source).toContain('const batch = messages.slice(offset, offset + batchSize);');
        expect(source).toContain('const messageElement = updateMessageElement(message, { messageId: firstId + offset + id });');
        expect(source).not.toContain('insertShowMoreFragment');
        expect(source).toContain('await waitForNextFrame();');
    });

    test('addOneMessage passes pre-mutation bottom state into lifecycle bottom scroll', () => {
        const addOneMessage = findExportedFunction('addOneMessage');
        expect(addOneMessage).toBeTruthy();

        const tailAppendState = findTopLevelVariable(addOneMessage, 'tailAppendIsNearBottom');
        expect(tailAppendState).toBeTruthy();
        expect(tailAppendState.declaration.init?.type).toBe('ConditionalExpression');
        expect(findNode(tailAppendState.declaration.init.test, node => node.type === 'Identifier' && node.name === 'isTailAppend')).toBeTruthy();
        expect(findNode(tailAppendState.declaration.init.test, node => node.type === 'Identifier' && node.name === 'scroll')).toBeTruthy();
        expect(tailAppendState.declaration.init.consequent?.callee?.name).toBe('isChatScrolledNearBottom');
        expect(tailAppendState.declaration.init.alternate?.value).toBe(true);

        const firstRenderWork = findNode(addOneMessage, node => node.type === 'CallExpression'
            && node.callee?.name === 'updateMessageElement');
        expect(firstRenderWork).toBeTruthy();
        expect(tailAppendState.statement.range[0]).toBeLessThan(firstRenderWork.range[0]);

        const bottomScrollCall = findNode(addOneMessage, node => node.type === 'CallExpression'
            && node.callee?.name === 'scrollChatToBottom');
        expect(bottomScrollCall).toBeTruthy();

        const scrollOptions = bottomScrollCall.arguments[0];
        expect(scrollOptions?.type).toBe('ObjectExpression');
        expect(scrollOptions.properties).toEqual(expect.arrayContaining([
            expect.objectContaining({
                key: expect.objectContaining({ name: 'waitForFrame' }),
                value: expect.objectContaining({ value: true }),
            }),
            expect.objectContaining({
                key: expect.objectContaining({ name: 'isNearBottom' }),
                value: expect.objectContaining({ name: 'tailAppendIsNearBottom' }),
            }),
        ]));
    });

    test('addOneMessage preserves mobile bottom pin as platform policy', () => {
        const addOneMessage = findExportedFunction('addOneMessage');
        const mobilePinBranch = findNode(addOneMessage, node => node.type === 'IfStatement'
            && node.test?.name === 'shouldPinMobileBottom');

        expect(mobilePinBranch).toBeTruthy();
        expect(findNode(mobilePinBranch.consequent, node => node.type === 'CallExpression'
            && node.callee?.name === 'pinMobileChatToBottom')).toBeTruthy();
        expect(findNode(mobilePinBranch.alternate, node => node.type === 'CallExpression'
            && node.callee?.name === 'scrollChatToBottom')).toBeTruthy();
    });

    test('scrollChatToBottom keeps bottom-scroll routing behind its route gate', () => {
        const scrollChatToBottom = findExportedFunction('scrollChatToBottom');
        const source = getSource(scrollChatToBottom);

        expect(source).toContain('if (isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.BOTTOM_SCROLL))');
        expect(source).toContain('resolveChatBottomScrollAction({');
        expect(source).toContain('shouldApplyChatBottomScrollAction(action)');
        expect(source).toContain('scrollChatElementToBottom();');
    });

    test('addOneMessage keeps compatibility follow-up hooks in place', () => {
        const addOneMessage = findExportedFunction('addOneMessage');
        const source = getSource(addOneMessage);

        expect(source).toContain('const renderedWindowBeforeAdd = getRenderedChatMessageWindow();');
        expect(source).toContain('const shouldResetForTailGap = isTailAppend');
        expect(source).toContain('removeRenderedChatMessages();');
        expect(source).toContain('querySelector(\'.mes.last_mes\')?.classList.remove(\'last_mes\')');
        expect(source).toContain('lastMessageElement?.classList.add(\'last_mes\')');
        expect(source).toContain('pruneRenderedChatMessagesToWindow({ windowSize: pruneWindowSize, pruneFrom: \'start\', anchor: pruneAnchor });');
        expect(source).toContain('syncChatHistoryWindowControls();');
        expect(source).toContain('if (showSwipes) refreshSwipeButtons();');
        expect(source).toContain('applyCharacterTagsToMessageDivs({ mesIds: messageId });');
        expect(source).toContain('updateEditArrowClasses();');
    });

    test('addOneMessage keeps returning the rendered jQuery element', () => {
        const addOneMessage = findExportedFunction('addOneMessage');
        const returnStatement = addOneMessage.body.body.find(node => node.type === 'ReturnStatement');

        expect(returnStatement?.argument).toEqual(expect.objectContaining({
            type: 'Identifier',
            name: 'messageElement',
        }));
    });

    test('updateMessageBlock keeps lifecycle update routing behind the rollout guard', () => {
        const updateMessageBlock = findExportedFunction('updateMessageBlock');
        const source = getSource(updateMessageBlock);

        expect(source).toContain('if (shouldDeferMobileMessageUpdates())');
        expect(source).toContain('queueMobileMessageBlockUpdate(messageId, message, { rerenderMessage });');
        expect(source).toContain('if (isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.MESSAGE_UPDATE))');
        expect(source).toContain('updateMessageBlockThroughLifecycle(messageId, message, { rerenderMessage });');
        expect(source).toContain('applyMessageBlockUpdate(messageId, message, { rerenderMessage });');

        const applyMessageBlockUpdate = findFunctionDeclaration('applyMessageBlockUpdate');
        const applySource = getSource(applyMessageBlockUpdate);

        expect(applySource).toContain('message = chat[messageId] ?? message;');
        expect(applySource).toContain('updateMessageMetaBadges(messageElement, message);');
        expect(applySource).toContain('renderGenerationOutcome(messageElement, message);');
    });

    test('a returning tab repairs message badges from the live chat entry', () => {
        const refresh = findFunctionDeclaration('refreshRenderedMessageMetaBadges');
        const source = getSource(refresh);

        expect(source).toContain('chatElement.find(\'.mes[mesid]\').each');
        expect(source).toContain('updateMessageMetaBadges(element, chat[messageId]);');
        expect(scriptSource).toContain('if (document.visibilityState !== \'hidden\') refreshRenderedMessageMetaBadges();');
        expect(scriptSource).toContain('window.addEventListener(\'pageshow\', refreshRenderedMessageMetaBadges);');
    });

    test('guard-on updateMessageBlock delegates queue mechanics to the lifecycle update queue helper', () => {
        expect(scriptSource).toContain('createMessageUpdateQueue,');

        const getMessageUpdateQueue = findFunctionDeclaration('getMessageUpdateQueue');
        const getQueueSource = getSource(getMessageUpdateQueue);

        expect(getQueueSource).toContain('createMessageUpdateQueue({');
        expect(getQueueSource).toContain('applyUpdate: applyMessageBlockUpdate');

        const updateMessageBlockThroughLifecycle = findFunctionDeclaration('updateMessageBlockThroughLifecycle');
        const lifecycleSource = getSource(updateMessageBlockThroughLifecycle);

        expect(lifecycleSource).toContain('const queue = getMessageUpdateQueue();');
        expect(lifecycleSource).toContain('queue.queue(messageId, message, { rerenderMessage });');
        expect(lifecycleSource).toContain('queue.flush();');
    });

    test('mobile-deferred message updates use the lifecycle update queue without changing scheduling policy', () => {
        expect(scriptSource).not.toContain('pendingMobileMessageUpdates = new Map');
        expect(scriptSource).not.toContain('pendingMobileMessageUpdates.set');

        const getMobileMessageUpdateQueue = findFunctionDeclaration('getMobileMessageUpdateQueue');
        const getMobileQueueSource = getSource(getMobileMessageUpdateQueue);

        expect(getMobileQueueSource).toContain('createMessageUpdateQueue({');
        expect(getMobileQueueSource).toContain('applyUpdate: applyMessageBlockUpdate');

        const flushPendingMobileMessageUpdates = findFunctionDeclaration('flushPendingMobileMessageUpdates');
        const flushSource = getSource(flushPendingMobileMessageUpdates);

        expect(flushSource).toContain('pendingMobileMessageUpdateFrame = 0;');
        expect(flushSource).toContain('pendingMobileMessageUpdateTimer = 0;');
        expect(flushSource).toContain('getMobileMessageUpdateQueue().flush();');

        const queueMobileMessageBlockUpdate = findFunctionDeclaration('queueMobileMessageBlockUpdate');
        const queueSource = getSource(queueMobileMessageBlockUpdate);

        expect(queueSource).toContain('getMobileMessageUpdateQueue().queue(messageId, message, { rerenderMessage });');
        expect(queueSource).toContain('if (pendingMobileMessageUpdateFrame || pendingMobileMessageUpdateTimer)');
        expect(queueSource).toContain('pendingMobileMessageUpdateTimer = window.setTimeout(() =>');
        expect(queueSource).toContain('pendingMobileMessageUpdateFrame = requestAnimationFrame(flushPendingMobileMessageUpdates);');
        expect(queueSource).toContain('scheduleMobileMessageUpdateFlushTimeout();');

        const timeoutSource = getSource(findFunctionDeclaration('scheduleMobileMessageUpdateFlushTimeout'));
        expect(timeoutSource).toContain('pendingMobileMessageUpdateFlushTimeout = window.setTimeout(() =>');
        expect(timeoutSource).toContain('flushPendingMobileMessageUpdates();');
    });

    test('streaming start keeps viewport routing behind the lifecycle rollout guard', () => {
        const onStartStreaming = findNode(scriptAst, node => node.type === 'MethodDefinition'
            && node.key?.name === 'onStartStreaming');
        const source = getSource(onStartStreaming.value);

        expect(source).toContain('hideSwipeButtons({ hideCounters: true });');
        expect(source).toContain('scrollLock = false;');
        expect(source).toContain('scrollLockImmunityUntil = Date.now() + 500;');
        expect(source).toContain('scrollStartedStreamingMessageThroughLifecycle();');
        expect(source).not.toContain('scrollChatToBottom({ waitForFrame: true });');
    });

    test('guard-on streaming start resolves viewport intent through lifecycle scroll rules', () => {
        const scrollStartedStreamingMessageThroughLifecycle = findFunctionDeclaration('scrollStartedStreamingMessageThroughLifecycle');
        const source = getSource(scrollStartedStreamingMessageThroughLifecycle);

        expect(source).toContain('if (!isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.STREAM_START))');
        expect(source).toContain('scrollChatToBottom({ waitForFrame: true });');
        expect(source).toContain('resolveChatScrollAction({');
        expect(source).toContain('intent: CHAT_SCROLL_INTENT.STREAM_PROGRESS');
        expect(source).toContain('autoScrollEnabled: power_user.auto_scroll_chat_to_bottom');
        expect(source).toContain('isNearBottom: isChatScrolledNearBottom()');
        expect(source).toContain('isManualScrollSuppressed: shouldSuppressMobileChatAutoScroll()');
        expect(source).toContain('shouldApplyChatBottomScrollAction(action)');
        expect(source).toContain('scrollChatElementToBottom();');
    });

    test('streaming progress keeps visible DOM write routing behind the lifecycle rollout guard', () => {
        const onProgressStreaming = findNode(scriptAst, node => node.type === 'MethodDefinition'
            && node.key?.name === 'onProgressStreaming');
        const source = getSource(onProgressStreaming.value);

        expect(source).toContain('await this.#checkDomElements(messageId, null, allowStopped);');
        expect(source).toContain('await updateMessageTokenAccounting(chat[messageId],');
        expect(source).toContain('shouldUpdateMetaBadges: !shouldReduceIntermediateStreamingWork');
        expect(source).toContain('this.setFirstSwipe(messageId);');
        expect(source).toContain('this.#queueStreamingVisibleWrite({');
        expect(source).toContain('formattedText,');
        expect(source).toContain('timePassed,');
        expect(source).toContain('currentTokenCount,');
        expect(source).toContain('isFinal,');
    });

    test('streaming progress skips reduced-work intermediate pins and settles once at completion', () => {
        const onProgressStreaming = findNode(scriptAst, node => node.type === 'MethodDefinition'
            && node.key?.name === 'onProgressStreaming');
        const source = getSource(onProgressStreaming.value);

        expect(source).toContain('const shouldUseMobileStreamingPin = !isImpersonate && shouldGuardMobileChatScroll();');
        expect(source).toContain('const shouldPinMobileBottom = shouldUseMobileStreamingPin && shouldPinMobileChatToBottom();');
        expect(source).toContain('if (shouldReduceIntermediateStreamingWork && shouldUseMobileStreamingPin)');
        expect(source).toContain('if (shouldPinMobileBottom && shouldPinMobileChatToBottom())');
        expect(source).toContain('scheduleMobileStreamingBottomPin({ isFinal });');
        expect(source).toContain('isNearBottom: shouldUseMobileStreamingPin ? shouldPinMobileBottom : true');
        expect(source).not.toContain('pinMobileChatToBottom({ waitForFrame: true, settle: isFinal });');

        const shouldPinMobileChatToBottom = findFunctionDeclaration('shouldPinMobileChatToBottom');
        expect(getSource(shouldPinMobileChatToBottom)).toContain('!power_user.auto_scroll_chat_to_bottom');
    });

    test('mobile streaming bottom pin scheduling coalesces smooth intermediate pins', () => {
        expect(scriptSource).toContain('const MOBILE_STREAMING_SCROLL_MIN_INTERVAL_MS = 750;');
        expect(scriptSource).toContain('let mobileStreamingBottomPinFrame = 0;');
        expect(scriptSource).toContain('let mobileStreamingBottomPinTimer = 0;');

        const requestFrame = findFunctionDeclaration('requestMobileStreamingBottomPinFrame');
        const requestFrameSource = getSource(requestFrame);
        expect(requestFrameSource).toContain('requestAnimationFrame(() =>');
        expect(requestFrameSource).toContain('const behavior = getMobileStreamingBottomPinBehavior({');
        expect(requestFrameSource).toContain('if (!shouldPinMobileChatToBottom())');
        expect(requestFrameSource).toContain('pinMobileChatToBottom({');
        expect(requestFrameSource).toContain('waitForFrame: false');
        expect(requestFrameSource).toContain('behavior,');

        const scheduler = findFunctionDeclaration('scheduleMobileStreamingBottomPin');
        const schedulerSource = getSource(scheduler);
        expect(schedulerSource).toContain('clearMobileStreamingBottomPinTimer();');
        expect(schedulerSource).toContain('elapsed >= MOBILE_STREAMING_SCROLL_MIN_INTERVAL_MS');
        expect(schedulerSource).toContain('mobileStreamingBottomPinTimer = setTimeout(() =>');
    });

    test('guard-on streaming progress delegates visible DOM writes to the lifecycle stream buffer', () => {
        expect(scriptSource).toContain('createStreamWriteBuffer,');

        const getStreamingVisibleWriteBuffer = findFunctionDeclaration('getStreamingVisibleWriteBuffer');
        const getBufferSource = getSource(getStreamingVisibleWriteBuffer);

        expect(getBufferSource).toContain('createStreamWriteBuffer({');
        expect(getBufferSource).toContain('applyWrite: applyStreamingVisibleWrite');

        const applyStreamingVisibleWrite = findFunctionDeclaration('applyStreamingVisibleWrite');
        const applySource = getSource(applyStreamingVisibleWrite);

        expect(applySource).toContain('applyStreamFadeIn(messageTextDom, formattedText,');
        expect(applySource).toContain('} else if (isFinal) {');
        expect(applySource).toContain('messageTextDom.innerHTML = formattedText;');
        expect(applySource).toContain('applyStreamDomPatch(messageTextDom, formattedText);');
        expect(applySource).toContain('messageTokenCounterDom.textContent = `${currentTokenCount}t`;');
        expect(applySource).toContain('messageTimerDom.textContent = timePassed.timerValue;');
        expect(applySource).toContain('messageTimerDom.title = timePassed.timerTitle;');

        const queueStreamingVisibleWrite = findNode(scriptAst, node => node.type === 'MethodDefinition'
            && node.key?.name === 'queueStreamingVisibleWrite');
        const queueSource = getSource(queueStreamingVisibleWrite.value);

        expect(queueSource).toContain('if (!isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.STREAM_PROGRESS))');
        expect(queueSource).toContain('applyStreamingVisibleWrite(messageId, write, { isFinal });');
        expect(queueSource).toContain('getStreamingVisibleWriteBuffer().queue(messageId, write, { isFinal });');
    });

    test('swipe replacement keeps viewport routing behind the lifecycle rollout guard', () => {
        const getSwipeReplacementViewportUpdate = findFunctionDeclaration('getSwipeReplacementViewportUpdate');
        const source = getSource(getSwipeReplacementViewportUpdate);

        expect(source).toContain('if (!useLifecycleRoute || !isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.REPLACE_MESSAGE))');
        expect(source).toContain('const anchor = isLastMessageSwipe && !isChatScrolledNearBottom()');
        expect(source).toContain('captureVisibleChatMessageAnchor()');
        expect(source).toContain('scrollWithAddOneMessage: isLastMessageSwipe && !anchor');
        expect(source).toContain('intent: CHAT_SCROLL_INTENT.REPLACE_MESSAGE');
        expect(source).toContain('autoScrollEnabled: power_user.auto_scroll_chat_to_bottom');
        expect(source).toContain('isNearBottom,');
        expect(source).toContain('hasAnchor: Boolean(anchor)');
        expect(source).toContain('isManualScrollSuppressed: shouldSuppressMobileChatAutoScroll()');
        expect(source).toContain('scrollWithAddOneMessage: false');
    });

    test('guard-on swipe replacement applies bottom or anchor lifecycle actions', () => {
        const applySwipeReplacementViewportUpdate = findFunctionDeclaration('applySwipeReplacementViewportUpdate');
        const applySource = getSource(applySwipeReplacementViewportUpdate);

        expect(applySource).toContain('shouldApplyChatBottomScrollAction(viewportUpdate?.action)');
        expect(applySource).toContain('requestAnimationFrame(() =>');
        expect(applySource).toContain('scrollChatElementToBottom();');
        expect(applySource).toContain('await settleSwipeReplacementAnchor(viewportUpdate);');

        const shouldSettleSwipeReplacementAnchor = findFunctionDeclaration('shouldSettleSwipeReplacementAnchor');
        const settleSource = getSource(shouldSettleSwipeReplacementAnchor);

        expect(settleSource).toContain('Boolean(viewportUpdate?.anchor)');
        expect(settleSource).toContain('viewportUpdate.action.action === CHAT_SCROLL_ACTION.PRESERVE_ANCHOR');
    });

    test('display-only swipe replacement delegates viewport handling without touching generation flow', () => {
        const swipe = findExportedFunction('swipe');
        const source = getSource(swipe);

        expect(source).toContain('let swipeViewportUpdate = null;');
        expect(source).toContain('let isOverswipeReplacement = false;');
        expect(source).toContain('const useLifecycleRoute = source !== SWIPE_SOURCE.DELETE && source !== SWIPE_SOURCE.BACK && !isOverswipeReplacement;');
        expect(source).toContain('swipeViewportUpdate = getSwipeReplacementViewportUpdate({ isLastMessageSwipe, useLifecycleRoute });');
        expect(source).toContain('isOverswipeReplacement = true;');
        expect(source).toContain('addOneMessage(chat[mesId], { type: \'swipe\', forceId: mesId, scroll: swipeViewportUpdate.scrollWithAddOneMessage, showSwipes: false });');
        expect(source).toContain('await applySwipeReplacementViewportUpdate(swipeViewportUpdate);');
        expect(source).toContain('await settleSwipeReplacementAnchor(swipeViewportUpdate);');

        const runGenerateBlock = source.slice(source.indexOf('if (run_generate) {'), source.indexOf('} else {', source.indexOf('if (run_generate) {')));
        expect(runGenerateBlock).not.toContain('getSwipeReplacementViewportUpdate');
        expect(runGenerateBlock).not.toContain('addOneMessage');
    });

    test('guard-on message rendering registers delegated resize observation', () => {
        expect(scriptSource).toContain('createDelegatedResizeObserver,');
        expect(scriptSource).toContain('let chatMessageResizeObserver = null;');
        expect(scriptSource).toContain('const chatMessageResizeStates = new Map();');

        const updateMessageElement = findExportedFunction('updateMessageElement');
        expect(getSource(updateMessageElement)).toContain('observeChatMessageResize(messageElement);');

        const observeChatMessageResize = findFunctionDeclaration('observeChatMessageResize');
        const observeSource = getSource(observeChatMessageResize);

        expect(observeSource).toContain('if (!isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.MEDIA_RESIZE) || !canObserveChatMessageResize())');
        expect(observeSource).toContain('const messageBlock = getMessageBlockElement(messageElement);');
        expect(observeSource).toContain('pendingResizeObserveBlocks.add(messageBlock);');
        expect(observeSource).toContain('requestAnimationFrame(() =>');
        // Blocks queued in the same frame flush in one batch with one shared viewport capture.
        expect(observeSource).toContain('const blocks = [...pendingResizeObserveBlocks];');
        expect(observeSource).toContain('const viewportState = captureChatMessageResizeViewportState();');
        expect(observeSource).toContain('const observer = getChatMessageResizeObserver();');
        expect(observeSource).toContain('unobserveChatMessageResizeBlock(block);');
        expect(observeSource).toContain('const metadata = { ...viewportState, blockHeight: getObservedElementHeight(block) };');
        expect(observeSource).toContain('observer.observe(block, metadata)');
        expect(observeSource).toContain('chatMessageResizeStates.set(block, metadata);');

        const getMessageBlockElement = findFunctionDeclaration('getMessageBlockElement');
        expect(getSource(getMessageBlockElement)).toContain('element.matches(\'.mes_block\') ? element : element.querySelector(\'.mes_block\')');

        const getChatMessageResizeObserver = findFunctionDeclaration('getChatMessageResizeObserver');
        expect(getSource(getChatMessageResizeObserver)).toContain('createDelegatedResizeObserver({');
        expect(getSource(getChatMessageResizeObserver)).toContain('onResize: onChatMessageResize');

        // An explicit unobserve before the shared observation frame must also drop the
        // block from the pending batch, so the frame cannot re-observe it.
        expect(getSource(findFunctionDeclaration('unobserveChatMessageResizeBlock'))).toContain('pendingResizeObserveBlocks.delete(messageBlock);');
    });

    test('guard-on message resize resolves media-resize intent through lifecycle scroll rules', () => {
        const isActiveStreamingMessageResizeBlock = findFunctionDeclaration('isActiveStreamingMessageResizeBlock');
        const streamingResizeSource = getSource(isActiveStreamingMessageResizeBlock);

        expect(streamingResizeSource).toContain('!streamingProcessor || streamingProcessor.isFinished');
        expect(streamingResizeSource).toContain('const streamingMessageId = Number(streamingProcessor.messageId);');
        expect(streamingResizeSource).toContain('element?.closest?.(\'.mes\')');
        expect(streamingResizeSource).toContain('messageElement?.getAttribute(\'mesid\')');

        const applyChatMessageResizeAction = findFunctionDeclaration('applyChatMessageResizeAction');
        const source = getSource(applyChatMessageResizeAction);

        expect(source).toContain('if (!isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.MEDIA_RESIZE))');
        expect(source).toContain('const resizeState = metadata ?? captureChatMessageResizeState(element, entry);');
        expect(source).toContain('if (isActiveStreamingMessageResizeBlock(element))');
        expect(source).toContain('refreshChatMessageResizeState(element, metadata, entry);');
        expect(source).toContain('intent: CHAT_SCROLL_INTENT.MEDIA_RESIZE');
        expect(source).toContain('autoScrollEnabled: power_user.auto_scroll_chat_to_bottom');
        expect(source).toContain('isNearBottom: Boolean(resizeState.isNearBottom)');
        expect(source).toContain('hasAnchor: Boolean(resizeState.anchor)');
        expect(source).toContain('isManualScrollSuppressed: shouldSuppressMobileChatAutoScroll()');
        expect(source).toContain('shouldApplyChatBottomScrollAction(action)');
        expect(source).toContain('scrollChatToBottom({ waitForFrame: true, isNearBottom: true });');
        expect(source).toContain('isRecentChatTap()');
        expect(source).toContain('action.action === CHAT_SCROLL_ACTION.PRESERVE_ANCHOR');
        expect(source).toContain('await settleVisibleChatMessageAnchor(resizeState.anchor);');
        expect(source).toContain('refreshChatMessageResizeState(element, metadata, entry);');
    });

    test('saved-message growth preserves the reader and the reload hold owns the viewport', () => {
        const batchSource = getSource(findExportedFunction('changeMessagesBelowReader'));
        expect(batchSource).toContain('const anchor = captureVisibleChatMessageAnchor();');
        expect(batchSource).toContain('restoreVisibleChatMessageAnchor(anchor);');
        expect(batchSource).toContain('markReaderPreservingResizeBlock(messageBlock);');
        expect(batchSource).toContain('messageBlock?.isConnected');
        expect(batchSource).toContain('if (changed) refreshObservedChatMessageResizeViewportStates();');
        const markSource = getSource(findFunctionDeclaration('markReaderPreservingResizeBlock'));
        expect(markSource).toContain('readerPreservingResizeBlocks.add(messageBlock);');
        expect(markSource).toContain('metadata.growthBelowReader = true;');
        const baselineSource = getSource(findExportedFunction('refreshChatViewportBaseline'));
        expect(baselineSource).toContain('refreshObservedChatMessageResizeViewportStates();');

        const singleSource = getSource(findExportedFunction('changeMessageBelowReader'));
        expect(singleSource).toContain('return changeMessagesBelowReader(messageElement, mutate);');

        const applySource = getSource(findFunctionDeclaration('applyChatMessageResizeAction'));
        expect(applySource).toContain('metadata?.growthBelowReader');
        expect(applySource).toContain('restoreHeldChatReadingPosition();');
        expect(applySource).toContain('chatReloadReadingAnchorHoldActive');
        expect(applySource.indexOf('metadata?.growthBelowReader')).toBeLessThan(applySource.indexOf('const nextHeight ='));

        const holdSource = getSource(findFunctionDeclaration('holdChatReloadReadingAnchor'));
        expect(holdSource).toContain('stopChatReloadReadingAnchorHold();');
        expect(holdSource).toContain('const token = chatReloadReadingAnchorHoldToken;');
        expect(holdSource).toContain('token !== chatReloadReadingAnchorHoldToken');
        expect(holdSource).toContain('chatReloadReadingAnchorHoldRestore = restore;');
        expect(holdSource).toContain('chatReloadReadingAnchorHoldIsCurrent = isCurrent;');
        expect(holdSource).toContain('createChatSendReleaseGuard(chatSendStartRevision)');
        expect(holdSource).toContain('chatReloadReadingAnchorHoldSendStarted = sendStarted;');
        expect(holdSource).toContain('sendStarted()');
        expect(holdSource).toContain('Math.max(...CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS) + 1');

        const guardSource = getSource(findFunctionDeclaration('createChatSendReleaseGuard'));
        expect(guardSource).toContain('let sawIdle = !sendActive;');
        expect(guardSource).toContain('chatSendStartRevision !== sendRevision');
        expect(guardSource).toContain('is_send_press && sawIdle');

        const deactivateSource = getSource(findExportedFunction('deactivateSendButtons'));
        expect(deactivateSource).toContain('if (!is_send_press && markBodyGenerating) chatSendStartRevision += 1;');
        const roleplayJobSource = getSource(findExportedFunction('setRoleplayJobControls'));
        expect(roleplayJobSource).toContain('previous.id !== activeRoleplayJob.id) chatSendStartRevision += 1;');

        const restoreHoldSource = getSource(findExportedFunction('restoreHeldChatReadingPosition'));
        expect(restoreHoldSource).toContain('stopChatReloadReadingAnchorHold();');
        expect(restoreHoldSource).toContain('chatReloadReadingAnchorHoldIsCurrent');
        expect(restoreHoldSource).toContain('chatReloadReadingAnchorHoldSendStarted?.()');
        expect(restoreHoldSource).not.toContain('if (is_send_press)');
        expect(restoreHoldSource).toContain('chatReloadReadingAnchorHoldRestore?.()');

        const keepSource = getSource(findExportedFunction('keepChatReadingPositionOnNextLoad'));
        expect(keepSource).toContain('normalizeChatReloadReadingAnchor(anchor)');
        const normalizeSource = getSource(findFunctionDeclaration('normalizeChatReloadReadingAnchor'));
        expect(normalizeSource).toContain('anchor.part');
        expect(normalizeSource).toContain('anchor.fallback');

        const redisplaySource = getSource(findExportedFunction('redisplayChat'));
        expect(redisplaySource).toContain('neconyan:chat-rows-prepared');
        expect(redisplaySource.indexOf('neconyan:chat-rows-prepared')).toBeLessThan(redisplaySource.indexOf('chatElement[0].appendChild(pending);'));
    });

    test('native Roleplay previews use shared bottom scrolling to retire stale resize anchors', () => {
        const previewSource = readFileSync(path.join(repoRoot, 'public/scripts/neconyan-conversation/roleplay-preview.js'), 'utf8');
        const previewAst = parse(previewSource, { ecmaVersion: 'latest', sourceType: 'module' });
        const coreImport = previewAst.body.find(node => node.type === 'ImportDeclaration' && node.source.value === '../../script.js');
        expect(coreImport.specifiers.some(node => node.imported?.name === 'scrollChatToBottom')).toBe(true);
        expect(coreImport.specifiers.some(node => node.imported?.name === 'refreshChatViewportBaseline')).toBe(true);
        expect(previewSource).toContain('if (nearBottom) scrollChatToBottom({ isNearBottom: nearBottom });');
        expect(previewSource).toContain('else refreshChatViewportBaseline();');
        expect(findNode(previewAst, node => node.type === 'AssignmentExpression'
            && node.left.type === 'MemberExpression' && node.left.property.name === 'scrollTop')).toBeNull();
    });

    test('a rewritten reply keeps the words on screen in place and waits for scrolling to stop', () => {
        const sourceOf = name => getSource(findExportedFunction(name) ?? findFunctionDeclaration(name));

        const updateSource = sourceOf('updateMessageBlock');
        expect(updateSource).toContain('if (rerenderMessage && isChatScrollInMotion())');
        expect(updateSource).toContain('runWhenChatScrollSettles(resolve)');
        expect(updateSource.indexOf('runWhenChatScrollSettles(resolve)')).toBeLessThan(updateSource.indexOf('if (shouldDeferMobileMessageUpdates())'));

        const applySource = sourceOf('applyMessageBlockUpdate');
        expect(applySource).toContain('changeMessageTextForReader(');
        expect(applySource).toContain('if (shouldPinMobileBottom && !keptReader)');

        const readerSource = sourceOf('changeMessageTextForReader');
        expect(readerSource).toContain('captureContentAnchor(');
        expect(readerSource).toContain('measureContentAnchorShift(');
        expect(readerSource).toContain('markReaderPreservingResizeBlock(');

        expect(sourceOf('setRoleplayJobControls')).toContain('changeMessageTextForReader(');

        const previewSource = readFileSync(path.join(repoRoot, 'public/scripts/neconyan-conversation/roleplay-preview.js'), 'utf8');
        expect(previewSource).toContain('changeMessageTextForReader(() => node?.querySelector(\'.mes_text\') ?? null, draw);');
        expect(previewSource).toContain('isChatScrollInMotion()');
        expect(previewSource).toContain('render(true);');
    });

    test('the saved-reply handover measures the preview before the swap and yields to a scrolling reader', () => {
        const sourceOf = name => getSource(findExportedFunction(name) ?? findFunctionDeclaration(name));

        expect(sourceOf('normalizeChatReloadReadingAnchor')).toContain('anchor.content');

        const redisplaySource = sourceOf('redisplayChat');
        expect(redisplaySource).toContain('onBeforeCommit?.();');
        expect(redisplaySource.indexOf('onBeforeCommit?.();')).toBeLessThan(redisplaySource.indexOf('removePreviousMessages();\n', redisplaySource.indexOf('onBeforeCommit?.();')));
        expect(redisplaySource.indexOf('neconyan:chat-rows-prepared')).toBeLessThan(redisplaySource.indexOf('onBeforeCommit?.();'));

        const adoptSource = sourceOf('adoptSavedChatTail');
        expect(adoptSource).toContain('onBeforeCommit: measureHandover');
        expect(adoptSource).toContain('onCommit: finishHandover');

        const holdSource = sourceOf('holdChatReloadReadingAnchor');
        expect(holdSource).toContain('\'touchmove\'');
        expect(holdSource).toContain('measureVisibleMessageAnchorShift(chatNode, anchor)');
        expect(holdSource).toContain('heldScrollTop = chatNode.scrollTop;');
        expect(holdSource).toContain('if (isChatScrollInMotion()) { release(); return false; }');
        expect(sourceOf('applyChatMessageResizeAction')).toContain('if (readerPreserved || isChatScrollInMotion())');

        const settleSource = sourceOf('settleVisibleChatMessageAnchor');
        expect(settleSource).toContain('measureVisibleMessageAnchorShift(chatNode, anchor)');
        expect(settleSource).toContain('yielded = readerIsScrolling();');
    });

    test('message resize metadata refreshes viewport anchors on chat scroll', () => {
        const refreshObservedChatMessageResizeViewportStates = findFunctionDeclaration('refreshObservedChatMessageResizeViewportStates');
        const source = getSource(refreshObservedChatMessageResizeViewportStates);

        expect(source).toContain('if (chatMessageResizeStates.size === 0)');
        expect(source).toContain('const viewportState = captureChatMessageResizeViewportState();');
        expect(source).toContain('for (const [element, metadata] of chatMessageResizeStates)');
        expect(source).toContain('unobserveChatMessageResizeBlock(element);');
        expect(source).toContain('Object.assign(metadata, viewportState);');

        expect(scriptSource).toContain('const chatScrollHandler = function () {');
        expect(scriptSource).toContain('refreshObservedChatMessageResizeViewportStates();');
    });

    test('message resize observer cleans up on chat removal paths', () => {
        const unobserveChatMessageResize = findFunctionDeclaration('unobserveChatMessageResize');
        const unobserveSource = getSource(unobserveChatMessageResize);

        expect(unobserveSource).toContain('messageElement.toArray().forEach(unobserveChatMessageResize);');
        expect(unobserveSource).toContain('unobserveChatMessageResizeBlock(messageBlock);');

        const disposeChatMessageResizeObserver = findFunctionDeclaration('disposeChatMessageResizeObserver');
        const disposeSource = getSource(disposeChatMessageResizeObserver);

        expect(disposeSource).toContain('chatMessageResizeObserver?.dispose();');
        expect(disposeSource).toContain('chatMessageResizeObserver = null;');
        expect(disposeSource).toContain('chatMessageResizeStates.clear();');

        expect(getSource(findExportedFunction('redisplayChat'))).toContain('unobserveChatMessageResize(removedMessageElements);');
        expect(getSource(findExportedFunction('clearChat'))).toContain('disposeChatMessageResizeObserver();');
        const deleteLastMessageSource = getSource(findExportedFunction('deleteLastMessage'));
        expect(deleteLastMessageSource).toContain('const deletedMessageId = chat.length - 1;');
        expect(deleteLastMessageSource).toContain('chatElement.find(`.mes[mesid="${deletedMessageId}"]`)');
        expect(deleteLastMessageSource).toContain('unobserveChatMessageResize(messageElement);');
        expect(getSource(findExportedFunction('deleteMessage'))).toContain('unobserveChatMessageResize(messageElement);');
        expect(scriptSource).toContain('$(window).on(\'beforeunload\', () => {');
        expect(scriptSource).toContain('disposeChatMessageResizeObserver();');

        const onChatMessageResize = findFunctionDeclaration('onChatMessageResize');
        expect(getSource(onChatMessageResize)).toContain('unobserveChatMessageResizeBlock(element);');
    });

    test('guard-on mobile viewport events route through the lifecycle observer helper', () => {
        expect(scriptSource).toContain('createMobileViewportObserver,');
        expect(scriptSource).toContain('let mobileChatViewportObserver = null;');

        const setupMobileChatViewportObserver = findFunctionDeclaration('setupMobileChatViewportObserver');
        const setupSource = getSource(setupMobileChatViewportObserver);

        expect(setupSource).toContain('if (!isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.MOBILE_VIEWPORT))');
        expect(setupSource).toContain('window.visualViewport?.addEventListener(\'scroll\', onViewportChange, { passive: true });');
        expect(setupSource).toContain('window.visualViewport?.addEventListener(\'resize\', onViewportChange, { passive: true });');
        expect(setupSource).toContain('disposeMobileChatViewportObserver();');
        expect(setupSource).toContain('mobileChatViewportObserver = createMobileViewportObserver({');
        expect(setupSource).toContain('onViewportChange,');
        expect(setupSource).toContain('onViewportSettle: onViewportChange');
        expect(setupSource).toContain('mobileChatViewportObserver.start();');

        const initSource = scriptSource.slice(scriptSource.indexOf('const chatElementScroll = document.getElementById(\'chat\');'));
        expect(initSource).toContain('const markMobileViewportScroll = getMobileViewportScrollHandler();');
        expect(scriptSource).toContain('const CHAT_SHELL_WHEEL_SURFACE_SELECTOR = \'#sheld, #chat_wrapper, #form_sheld, #top-bar, #send_form\';');
        expect(scriptSource).toContain('const shellBoundary = getChatShellWheelBoundary(event.target);');
        expect(scriptSource).toContain('hasScrollableWheelTarget(event.target, shellBoundary)');
        expect(initSource).toContain('document.addEventListener(\'wheel\', routeShellWheelToChat, { passive: false, capture: true });');
        expect(initSource).toContain('setupMobileChatViewportObserver(markMobileViewportScroll);');
    });

    test('initial chat load keeps bottom pin settling across late layout passes', () => {
        expect(scriptSource).toContain('const CHAT_SCROLL_BOTTOM_THRESHOLD_PX = 24;');
        expect(scriptSource).toContain('const CHAT_LOAD_BOTTOM_LOCK_EXTRA_MS = 250;');
        expect(scriptSource).toContain('const CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS = Object.freeze([80, 250, MOBILE_CHAT_LOAD_SCROLL_SETTLE_MS, 900, 1600, 2400]);');
        expect(scriptSource).toContain('history.scrollRestoration = \'manual\';');

        const beginChatLoadBottomLock = findFunctionDeclaration('beginChatLoadBottomLock');
        const lockSource = getSource(beginChatLoadBottomLock);
        expect(lockSource).toContain('chatLoadBottomLockUntil = Math.max(chatLoadBottomLockUntil, Date.now() + durationMs);');
        expect(lockSource).toContain('scrollLockImmunityUntil = Math.max(scrollLockImmunityUntil, chatLoadBottomLockUntil);');
        expect(lockSource).toContain('pinChatLoadToBottom();');

        const pinChatLoadToBottom = findFunctionDeclaration('pinChatLoadToBottom');
        const pinSource = getSource(pinChatLoadToBottom);
        expect(pinSource).toContain('if (!isCurrent() || !isChatLoadBottomLockActive())');
        expect(pinSource).toContain('scrollChatElementToBottom();');

        const scrollLoadedChatToBottom = findFunctionDeclaration('scrollLoadedChatToBottom');
        const source = getSource(scrollLoadedChatToBottom);
        expect(source).toContain('const latestSettleDelay = Math.max(...CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS);');
        expect(source).toContain('const bottomLockDurationMs = latestSettleDelay + CHAT_LOAD_BOTTOM_LOCK_EXTRA_MS;');
        expect(source).toContain('beginChatLoadBottomLock({ durationMs: bottomLockDurationMs });');
        expect(source).toContain('scrollLockImmunityUntil = Math.max(scrollLockImmunityUntil, chatLoadBottomLockUntil);');
        expect(source).toContain('requestMobileChatBottomPin({ requireNearBottom: false, durationMs: bottomLockDurationMs + MOBILE_SEND_SCROLL_SETTLE_MS });');
        expect(source).toContain('for (const delayMs of CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS)');
        expect(source).toContain('setTimeout(() => { if (isCurrent()) pinChatLoadToBottom({ waitForFrame: true, isCurrent }); }, delayMs);');
        expect(source).not.toContain('force: true');

        const initSource = scriptSource.slice(scriptSource.indexOf('const chatElementScroll = document.getElementById(\'chat\');'));
        expect(initSource).toContain('clearChatLoadBottomLock();');
        expect(initSource).toContain('if (isChatLoadBottomLockActive() && !isChatScrolledNearBottom())');
        expect(initSource).toContain('pinChatLoadToBottom();');
        expect(initSource).toContain('lastChatPointerUpAt = Date.now();');

        const clearLockSource = getSource(findFunctionDeclaration('clearChatLoadBottomLock'));
        expect(clearLockSource).toContain('scrollLockImmunityUntil = 0;');
    });

    test('mobile viewport lifecycle route preserves existing scroll suppression policy', () => {
        const getMobileViewportScrollHandler = findFunctionDeclaration('getMobileViewportScrollHandler');
        const handlerSource = getSource(getMobileViewportScrollHandler);

        expect(handlerSource).toContain('if (mobileChatTouchScrolling || Date.now() < mobileChatManualScrollSuppressedUntil)');
        expect(handlerSource).toContain('markMobileChatManualScroll({ suppressMs: MOBILE_CHAT_VIEWPORT_SCROLL_SUPPRESS_MS });');

        const resetMobileViewportScrollState = findFunctionDeclaration('resetMobileViewportScrollState');
        const resetSource = getSource(resetMobileViewportScrollState);

        expect(resetSource).toContain('mobileChatTouchScrolling = false;');
        expect(resetSource).toContain('mobileChatManualScrollSuppressedUntil = 0;');
        expect(resetSource).toContain('mobileChatBottomPinUntil = 0;');
    });

    test('mobile viewport lifecycle observer resets on chat clear and disposes on unload', () => {
        const disposeMobileChatViewportObserver = findFunctionDeclaration('disposeMobileChatViewportObserver');
        const disposeSource = getSource(disposeMobileChatViewportObserver);

        expect(disposeSource).toContain('mobileChatViewportObserver?.dispose();');
        expect(disposeSource).toContain('mobileChatViewportObserver = null;');

        const resetMobileChatViewportLifecycle = findFunctionDeclaration('resetMobileChatViewportLifecycle');
        const resetSource = getSource(resetMobileChatViewportLifecycle);

        expect(resetSource).toContain('if (!isChatRenderLifecycleRolloutEnabled(CHAT_RENDER_LIFECYCLE_ROUTE.MOBILE_VIEWPORT))');
        expect(resetSource).toContain('resetMobileViewportScrollState();');
        expect(resetSource).toContain('setupMobileChatViewportObserver(getMobileViewportScrollHandler());');

        expect(getSource(findExportedFunction('clearChat'))).toContain('resetMobileChatViewportLifecycle();');
        expect(scriptSource).toContain('$(window).on(\'beforeunload\', () => {');
        expect(scriptSource).toContain('disposeMobileChatViewportObserver();');
    });

    test('routes Roleplay render window calculation through the low-memory policy and protects active edits or streams when pruning', () => {
        const policyOptionsSource = getSource(findFunctionDeclaration('getChatRenderWindowPolicyOptions'));
        expect(policyOptionsSource).toContain('const lowMemoryPolicy = getEffectiveLowMemoryPolicy();');
        expect(policyOptionsSource).toContain('lowMemoryActive: lowMemoryPolicy.active');
        expect(policyOptionsSource).toContain('historyExplicit: lowMemoryPolicy.roleplayWindowPreserved');

        const windowSizeSource = getSource(findFunctionDeclaration('getChatRenderWindowSize'));
        expect(windowSizeSource).toContain('resolveChatRenderWindowPolicy({');

        const pagedSizeSource = getSource(findFunctionDeclaration('getPagedChatRenderWindowSize'));
        expect(pagedSizeSource).toContain('resolvePagedChatRenderWindowSize(');

        const protectedSource = getSource(findFunctionDeclaration('isProtectedRenderedChatMessage'));
        expect(protectedSource).toContain('#curEditTextarea, .reasoning_edit_textarea');
        expect(protectedSource).toContain('streamingProcessor && !streamingProcessor.isFinished');

        const pruneSource = getSource(findFunctionDeclaration('pruneRenderedChatMessagesToWindow'));
        expect(pruneSource).toContain('selectPrunableChatMessages(renderedMessages, excessMessageCount, pruneFrom)');
    });

    test('chat chrome changes record corrected heights above the reader on both the anchored and the at-bottom path', () => {
        const chromeSource = getSource(findFunctionDeclaration('changeChatChromeForReader'));
        expect(chromeSource).toContain('restoreVisibleChatMessageAnchor(anchor);');
        const bottomBranch = chromeSource.slice(chromeSource.indexOf('} else if (distanceFromBottom !== null) {'));
        expect(bottomBranch).toContain('shiftChatForChangeAboveReader(');
        expect(bottomBranch).toContain('syncChatBlockHeightsAboveViewport();');
        // restoreVisibleChatMessageAnchor already syncs after its own correction.
        expect(getSource(findFunctionDeclaration('restoreVisibleChatMessageAnchor'))).toContain('syncChatBlockHeightsAboveViewport();');
    });

    test('response controls moving under the last reply keep a reader at the bottom there, so the next swipe is not held', () => {
        const runnerCall = findNode(scriptAst, node => node.type === 'CallExpression' && node.callee?.name === 'setReaderChangeRunner');
        const runnerSource = getSource(runnerCall);
        expect(runnerSource).toContain('{ keepBottom = false } = {}');
        expect(runnerSource).toContain('keepBottom ? changeChatChromeForReader(mutate) : changeMessagesBelowReader(rows, mutate)');

        const controlsSource = readFileSync(path.join(repoRoot, 'public/scripts/desktop-response-controls.js'), 'utf8');
        expect(controlsSource).toContain('changeRowsForReader(chat, affectedRows, apply, { keepBottom: true });');
    });
});

describe('swipe chrome restore waits for a touch scroll', () => {
    test('restoring swipe room under a finger is deferred to the end of the gesture', () => {
        const source = getSource(findExportedFunction('refreshSwipeButtons'));
        expect(source).toContain('if (swipeChromeRestoreChangesRowHeights() && isChatScrollInMotion())');
        expect(source).toContain('scheduleSwipeChromeRestore(updateCounters);');
        expect(source.indexOf('if (swipeChromeRestoreChangesRowHeights()'))
            .toBeLessThan(source.indexOf('return changeChatChromeForReader'));

        const helper = getSource(findFunctionDeclaration('swipeChromeRestoreChangesRowHeights'));
        expect(helper).toContain('!swipesHidden');
        expect(helper).toContain('hideAllSwipeButtons');
        expect(helper).toContain('isSwipingAllowed()');

        expect(scriptSource).toContain('const SWIPE_CHROME_RESTORE_MAX_WAIT_MS = 30000;');
        const scheduler = getSource(findFunctionDeclaration('scheduleSwipeChromeRestore'));
        expect(scheduler).toContain('if (swipeChromeRestoreScheduled) return;');
        expect(scheduler).toContain('const generation = getChatGeneration();');
        expect(scheduler).toContain('runWhenChatScrollSettles(');
        expect(scheduler).toContain('deadline: Date.now() + SWIPE_CHROME_RESTORE_MAX_WAIT_MS');
        expect(scheduler).toContain('getChatGeneration() !== generation');
    });

    test('atomic redisplay restores history window controls before onCommit measures the saved row', () => {
        const redisplaySource = getSource(findExportedFunction('redisplayChat'));
        const atomicStart = redisplaySource.indexOf('if (atomic) {');
        const atomicBlock = redisplaySource.slice(atomicStart, redisplaySource.indexOf('} else {', atomicStart));
        expect(atomicBlock).toContain('syncChatHistoryWindowControls();');
        expect(atomicBlock.indexOf('syncChatHistoryWindowControls();'))
            .toBeLessThan(atomicBlock.indexOf('onCommit?.();'));
    });

    test('chat touch tracking cleans up even if the touched element is removed mid-gesture', () => {
        const trackTarget = findNode(scriptAst, node => node.type === 'FunctionDeclaration' && node.id?.name === 'trackChatTouchTarget');
        const markInput = findNode(scriptAst, node => node.type === 'VariableDeclarator' && node.id?.name === 'markChatScrollInput');
        expect(trackTarget).toBeTruthy();
        expect(markInput).toBeTruthy();
        const trackSource = getSource(trackTarget);
        expect(trackSource).toContain('touchend');
        expect(trackSource).toContain('touchcancel');
        expect(trackSource).toContain('trackedChatTouchTargets');

        expect(getSource(markInput)).toContain('trackChatTouchTarget(event.target)');
    });

    test('hiding generation swipe controls is not mistaken for a restore', () => {
        // hideSwipeButtons clears swiping first, so its refresh runs at once.
        const hideSource = getSource(findExportedFunction('hideSwipeButtons'));
        expect(hideSource).toContain('swipesHidden = true;');
        expect(hideSource.indexOf('swipesHidden = true;')).toBeLessThan(hideSource.indexOf('refreshSwipeButtons'));
    });
});
