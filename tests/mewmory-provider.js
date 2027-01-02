import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

export const M151_CROSSING = {
    identity: 'Nayuta is the surveyor.',
    appearance: 'Nayuta wears the brass survey compass.',
    event: 'The Crossing lamp dimmed with every passing hour.',
};

function crossingOutput(input) {
    const scene = input.sources.filter(source => source.type === 'chat');
    const ref = ({ id, revision }) => ({ id, revision });
    if (input.mode === 'targeted_repair') {
        const claim = input.pendingClaims.find(item => item.entityId === 'npc:nayuta' && item.claim.field === 'appearance'
            && item.claim.value === M151_CROSSING.appearance);
        const passage = scene.find(source => source.text.includes(M151_CROSSING.appearance));
        return { records: claim && passage ? [{ id: claim.id, kind: 'entity',
            claims: [{ ...claim.claim, ref: ref(passage), quote: M151_CROSSING.appearance }] }] : [],
        commitmentDecisions: [] };
    }
    if (!scene.some(source => source.text.includes(M151_CROSSING.identity))) return null;
    const records = [{
        id: 'entity:nayuta', entityId: 'npc:nayuta', kind: 'entity', isCharacter: true, name: 'Nayuta',
        claims: [
            { field: 'name', value: 'Nayuta', quote: M151_CROSSING.identity },
            { field: 'text', value: M151_CROSSING.identity, quote: M151_CROSSING.identity },
            { field: 'appearance', value: M151_CROSSING.appearance },
        ],
    }];
    const event = scene.find(source => source.text.includes(M151_CROSSING.event));
    if (input.mode === 'preservation_checkpoint' && event) records.push({
        id: 'event:crossing-lamp', kind: 'event', text: M151_CROSSING.event, refs: [ref(event)],
    });
    return { records, activeNpcIds: ['npc:nayuta'], interviews: [] };
}

/** A deterministic local provider for exercising the real HTTP and browser paths without story/model credentials. */
export async function createMewmoryProvider(port = 0) {
    const calls = [];
    const mode = { fail: false, invalidSelector: false, hold: '' };
    const held = new Set();
    const server = createServer(async (request, response) => {
        response.setHeader('Content-Type', 'application/json');
        // Browser image providers call this fixture directly from the page and probe it with HEAD first.
        response.setHeader('Access-Control-Allow-Origin', '*');
        response.setHeader('Access-Control-Allow-Headers', '*');
        response.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
        if (request.method === 'HEAD' || request.method === 'OPTIONS') return response.end();
        if (request.method === 'GET') {
            if (request.url === '/fixture/calls') return response.end(JSON.stringify(calls));
            return response.end(JSON.stringify({ object: 'list', model_name: 'mewmory-writer', result: 'mewmory-writer', data: [{ id: 'mewmory-writer', object: 'model' }] }));
        }
        let raw = '';
        for await (const chunk of request) raw += chunk;
        const body = JSON.parse(raw);
        if (request.url === '/fixture/hold') {
            mode.hold = body.model;
            mode.holdPhase = body.phase || '';
            return response.end('{}');
        }
        if (request.url === '/fixture/release') {
            mode.hold = '';
            mode.holdPhase = '';
            for (const release of held) release();
            held.clear();
            return response.end('{}');
        }
        // Image requests also carry a string prompt, and tests hold them by their model.
        const name = typeof body.prompt === 'string' && !request.url.includes('/images/') ? 'text-writer' : body.model;
        let extraction;
        if (name === 'extractor') {
            // Several transport checks use the same model name with a plain-text probe and a configured reply.
            try { extraction = JSON.parse(body.messages?.at(-1)?.content); } catch { /* This call has no extraction phase. */ }
        }
        const call = { model: name, stream: body.stream, max_tokens: body.max_tokens, reasoning: body.reasoning, reasoning_effort: body.reasoning_effort,
            body, messages: body.messages, prompt: body.prompt, input: body.input, tools: body.tools, headers: request.headers, url: request.url,
            mewmoryPhase: extraction?.mode, startedAt: Date.now(), completedAt: null };
        calls.push(call);
        if ([].concat(mode.hold).includes(name) && (!mode.holdPhase || mode.holdPhase === extraction?.mode)) {
            await new Promise(resolve => held.add(resolve));
        }
        call.completedAt = Date.now();
        if (mode.disconnect) return response.destroy();
        const httpError = typeof mode.httpError === 'function' ? mode.httpError(body) : mode.httpError;
        if (httpError) {
            response.statusCode = httpError.status;
            return response.end(JSON.stringify(httpError.body));
        }
        if (mode.redirect) {
            response.writeHead(mode.redirectStatus || 307, { Location: mode.redirect });
            return response.end('{}');
        }
        if (request.url.endsWith('/audio/speech')) {
            response.statusCode = mode.audioFail ? 503 : 200;
            response.setHeader('Content-Type', mode.audioType || 'audio/wav');
            // One second of valid PCM audio exercises the actual browser decoder.
            const wav = Buffer.alloc(44 + 16000);
            wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
            wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
            wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
            wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
            return response.end(wav);
        }
        if (body.stream && typeof mode.streamRaw === 'string') {
            response.setHeader('Content-Type', 'text/event-stream');
            return response.end(mode.streamRaw);
        }
        if (body.stream && mode.streamEvents) {
            response.setHeader('Content-Type', 'text/event-stream');
            for (const event of mode.streamEvents) response.write('data: ' + JSON.stringify(event) + '\n\n');
            return response.end('data: [DONE]\n\n');
        }
        if (body.stream && mode.streamReply) {
            const reply = typeof mode.streamReply === 'function' ? mode.streamReply(body) : mode.streamReply;
            response.setHeader('Content-Type', 'text/event-stream');
            call.completedAt = null;
            const event = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n';
            mode.writeStream = content => response.write(event(content));
            mode.failStream = () => response.destroy();
            call.firstTokenAt = Date.now();
            if (reply.toolCall) {
                // A tool call arrives in pieces, as real providers send it: an id and name, then split arguments.
                const tool = delta => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta }] }) + '\n\n';
                response.write(event(reply.toolCall.text ?? ''));
                for (const part of reply.toolCall.parts) response.write(tool({ tool_calls: [{ index: 0, ...part }] }));
                response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\n');
                await new Promise(resolve => { mode.finishStream = resolve; call.finishStream = resolve; });
                if (response.destroyed) return;
                call.completedAt = Date.now();
                return response.end('data: [DONE]\n\n');
            }
            if (reply.reasoning) response.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: reply.reasoning } }] }) + '\n\n');
            if (reply.holdReasoning) await new Promise(resolve => { mode.finishReasoning = resolve; });
            if (reply.reasoningRest) response.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: reply.reasoningRest } }] }) + '\n\n');
            response.write(event(reply.first));
            await new Promise(resolve => { mode.finishStream = resolve; call.finishStream = resolve; });
            if (response.destroyed) return;
            response.write(event(reply.rest));
            call.completedAt = Date.now();
            return response.end('data: [DONE]\n\n');
        }
        if (!mode.fail && typeof mode.beforeReply === 'function') {
            const override = await mode.beforeReply(body);
            if (override) return response.end(JSON.stringify(override));
        }
        if (mode.reply) return response.end(JSON.stringify(typeof mode.reply === 'function' ? await mode.reply(body) : mode.reply));
        if (mode.fail) {
            response.statusCode = mode.failStatus || 503;
            if (mode.retryAfter !== undefined) response.setHeader('Retry-After', String(mode.retryAfter));
            return response.end(JSON.stringify({ error: 'Fixture provider unavailable.' }));
        }
        if (request.url.endsWith('/embeddings')) {
            const values = Array.isArray(body.input) ? body.input : [body.input];
            return response.end(JSON.stringify({
                data: values.map((value, index) => ({ index, embedding: [Number(/gift|kept/i.test(value)), Number(/Mara/.test(value)), 1] })),
                usage: { prompt_tokens: values.length * 10 },
            }));
        }
        let output;
        const input = extraction ?? (['mewmory-writer', 'text-writer'].includes(name) ? null : JSON.parse(body.messages.at(-1).content));
        const crossing = Array.isArray(extraction?.sources) && crossingOutput(extraction);
        if (crossing) {
            output = crossing;
        } else if (name === 'extractor') {
            const scene = input.sources.filter(source => source.type === 'chat');
            const refs = source => [{ id: source.id, revision: source.revision }];
            const introduction = scene.find(source => source.text.includes('Mara has silver eyes'));
            const gift = scene.find(source => source.text.includes('Mara accepts the gift.'));
            const receipt = scene.find(source => source.text.includes('Mara reads the date on the receipt.'));
            const ownerId = input.sources.find(source => source.type === 'character' && source.entityId !== 'player')?.entityId
                || input.existing.find(record => record.kind === 'entity' && record.name === 'Mara')?.entityId || 'npc:mara';
            const records = [];
            const interviews = [];
            for (const source of scene) {
                // Tracker notes arrive labelled at the end of the message text.
                for (const [, name, text] of source.text.matchAll(/\[Tracker output: ([^;\]]+); supplementary state, not dialogue\]\n([^\n]+)/g)) records.push({
                    id: 'state:tracker-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), kind: 'state', entityId: ownerId,
                    text, refs: refs(source),
                });
            }
            if (introduction) records.push({
                id: 'entity:' + ownerId, kind: 'entity', entityId: ownerId, name: 'Mara', text: 'Mara, an ink-stained archivist.',
                isCharacter: true, appearance: 'Silver eyes and ink-stained fingers.', speech: 'Clipped, formal sentences.',
                subjectIds: [ownerId], refs: refs(introduction),
            });
            if (gift) {
                records.push({
                    id: 'event:gift', kind: 'event', text: 'Mara accepted the gift and placed it in her bag.',
                    evidenceStatus: 'established', subjectIds: ['gift'], refs: refs(gift),
                }, {
                    id: 'event:pity-claim', kind: 'event', text: 'Mara said she did not need pity.',
                    evidenceStatus: 'reported', subjectIds: ['gift'], refs: refs(gift),
                }, {
                    id: 'knowledge:gift', kind: 'knowledge', ownerId, subjectIds: ['gift'], method: 'witnessed',
                    text: 'Mara accepted the gift and objected that she did not need pity.',
                    evidenceText: 'Mara accepts the gift.', refs: refs(gift),
                });
                interviews.push({ ownerId, subjectIds: ['gift'], knowledgeIds: ['knowledge:gift'], refs: refs(gift),
                    significance: 'medium', evidenceRefs: refs(gift), reason: 'She kept the gift while objecting.' });
            }
            if (receipt) {
                records.push({
                    id: 'knowledge:receipt', kind: 'knowledge', ownerId, subjectIds: ['gift'], method: 'read',
                    text: 'Mara learned the gift’s purchase date was before the accident.',
                    evidenceText: 'Mara reads the date on the receipt.', refs: refs(receipt),
                });
                interviews.push({ ownerId, subjectIds: ['gift'], knowledgeIds: ['knowledge:receipt'], refs: refs(receipt),
                    significance: 'medium', evidenceRefs: refs(receipt), reason: 'The receipt corrects her earlier assumption.' });
            }
            output = { records, interviews, activeNpcIds: introduction || input.existing.some(record => record.entityId === ownerId) ? [ownerId] : [] };
        } else if (name === 'pawspective') {
            const revised = input.knownFacts.some(fact => fact.text.includes('purchase date'));
            const answer = revised ? '"Perhaps I judged you too quickly." She suppresses a smile.' : '"I do not need pity." She grips the imaginary armchair.';
            output = input.priorInterviews.some(interview => interview.interview.some(turn => turn.answer === answer))
                ? { changed: false } : {
                    changed: true,
                    interview: [{ question: revised ? 'What do you think of the gift now?' : 'Why did you keep it?', answer }],
                    searchDescription: 'SEARCH ONLY: ' + (revised ? 'gift reinterpreted after learning purchase date' : 'gift kept despite objection to pity'),
                    changeExplanation: revised ? 'She learned from the receipt that it was chosen before the accident.' : '',
                    overviews: [{ subjectId: 'gift', status: revised ? 'resolved' : 'active', text: revised
                        ? 'Her objection has softened after learning the purchase date. This does not establish complete trust.'
                        : 'She suspects pity but kept the gift.' }],
                };
        } else if (['selector', 'fallback'].includes(name)) {
            const candidate = input.candidates.find(candidate => candidate.kind === 'interview' && candidate.searchDescription.includes('pity'))
                || input.candidates.find(candidate => candidate.recordId === 'event:gift');
            output = mode.invalidSelector && name === 'selector' ? { replaceMemory: 'Invalid replacement' }
                : {
                    status: 'complete', selections: candidate && input.scene.length ? [{
                        recordId: candidate.recordId, relevanceType: 'direct', currentCueRefs: [input.scene.at(-1).id],
                        memoryEvidenceRefs: [candidate.sourceRefs[0]],
                        justification: 'INSPECT ONLY: the same retained gift is discussed; its present interpretation must accompany the earlier objection.',
                    }] : [], rejections: [], needsEvidence: [],
                };
        } else {
            output = 'Mara touches the bag. "Of course I kept it. Do not make a fuss."';
        }
        if (body.stream && name === 'mewmory-writer') {
            response.setHeader('Content-Type', 'text/event-stream');
            call.firstTokenAt = Date.now();
            response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: output }, finish_reason: null }] }) + '\n\n');
            return response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
        }
        response.end(JSON.stringify({
            choices: [{ text: typeof output === 'string' ? output : JSON.stringify(output),
                message: { role: 'assistant', content: typeof output === 'string' ? output : JSON.stringify(output) }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 40 },
        }));
    });
    await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
    return { server, calls, mode, url: 'http://127.0.0.1:' + server.address().port + '/v1' };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const provider = await createMewmoryProvider(Number(process.env.MEWMORY_FIXTURE_PORT) || 4491);
    console.log('Mewmory fixture provider: ' + provider.url);
}
