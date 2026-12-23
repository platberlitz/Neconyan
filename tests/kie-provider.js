import { createServer } from 'node:http';
import { once } from 'node:events';

// A stand-in for Kie.ai, following the replies in its documentation. It never contacts the real service.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const HOSTS = ['api.kie.ai', 'kieai.redpandaai.co', 'tempfile.aiquickdraw.com'];
const reply = (code, msg, data = null) => ({ code, msg, data });

/**
 * Modes: ok, several, pending (never finishes), fail, badKey, noCredit, httpBadKey, limited (one 429 while polling),
 * unknownFirst (the task is briefly unknown), dropPoll (one poll loses its connection), dropCreate, offsite, empty.
 */
export async function createKieProvider(mode = 'ok') {
    const state = { mode, calls: [], image: PNG };
    const polls = new Map();
    const server = createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const [, host, ...rest] = request.url.split('/');
        const path = `/${rest.join('/')}`;
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
        const call = { method: request.method, host, path, body, authorization: request.headers.authorization };
        state.calls.push(call);
        const send = (value, status = 200) => {
            response.writeHead(status, { 'content-type': 'application/json' });
            response.end(JSON.stringify(value));
        };
        if (host === 'tempfile.aiquickdraw.com') {
            response.writeHead(200, { 'content-type': 'image/png' });
            return response.end(state.image);
        }
        if (request.method === 'HEAD') return response.writeHead(204).end();
        if (state.mode === 'badKey') return send(reply(401, 'You do not have access permissions'));
        if (state.mode === 'httpBadKey') return send(reply(401, 'Unauthorized'), 401);
        if (host === 'kieai.redpandaai.co') {
            return send({ success: true, ...reply(200, 'File uploaded successfully', {
                downloadUrl: `https://tempfile.redpandaai.co/x/images/${body.fileName}` }) });
        }
        if (path === '/api/v1/jobs/createTask') {
            if (state.mode === 'noCredit') return send(reply(402, 'Credits insufficient'));
            if (state.mode === 'dropCreate') return request.socket.destroy();
            return send(reply(200, 'success', { taskId: `task${state.calls.filter(item => item.path === path).length}` }));
        }
        if (path.startsWith('/api/v1/jobs/recordInfo')) {
            const taskId = new URL(path, 'http://kie').searchParams.get('taskId');
            const count = (polls.get(taskId) || 0) + 1;
            polls.set(taskId, count);
            if (state.mode === 'unknownFirst' && count === 1) return send(reply(422, 'recordInfo is null'));
            if (state.mode === 'limited' && count === 1) {
                response.setHeader('retry-after', '1');
                return send(reply(429, 'Too many requests'), 429);
            }
            if (state.mode === 'dropPoll' && count === 1) return request.socket.destroy();
            if (state.mode === 'fail') {
                return send(reply(501, 'Playground task failed.', { taskId, state: 'fail', resultJson: null, failCode: '500', failMsg: 'The prompt was refused' }));
            }
            if (state.mode === 'pending' || count < 2) return send(reply(200, 'success', { taskId, state: count === 1 ? 'waiting' : 'generating', resultJson: '' }));
            const urls = {
                several: ['https://tempfile.aiquickdraw.com/images/a.png', 'https://tempfile.aiquickdraw.com/images/b.png'],
                offsite: ['https://storage.example/a.png'], empty: [],
            }[state.mode] || ['https://tempfile.aiquickdraw.com/images/a.png'];
            return send(reply(200, 'success', { taskId, state: 'success', resultJson: JSON.stringify({ resultUrls: urls }), failCode: null, failMsg: null }));
        }
        return send(reply(404, 'Not found'), 404);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    return Object.assign(state, {
        url,
        /** Sends a request meant for Kie.ai to this server; any other host is refused. */
        fetch(address, init) {
            const target = new URL(address);
            if (target.protocol !== 'https:' || !HOSTS.includes(target.hostname)) throw new Error(`Unexpected request to ${address}`);
            return fetch(`${url}/${target.hostname}${target.pathname}${target.search}`, init);
        },
        submissions: () => state.calls.filter(call => call.path === '/api/v1/jobs/createTask' && call.method === 'POST'),
        async close() {
            server.closeAllConnections();
            server.close();
            await once(server, 'close');
        },
    });
}
