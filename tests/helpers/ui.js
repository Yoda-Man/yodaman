/**
 * Mounts a real component in a page and answers its requests from a table, so a
 * test clicks and types like a user and checks what reached the server.
 *
 *   const calls = serve({ 'GET /api/plugins': [...], 'DELETE /api/plugins/x': fail(403, 'no') });
 *   mount('components/PluginsWindow');
 *
 * An unlisted request answers 404, like the runtime. Use with
 * `@jest-environment ./tests/helpers/jsdomEnvironment.js`.
 */
const path = require('path');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.__viteImportMeta__ = { env: { DEV: false, PROD: true, MODE: 'test', BASE_URL: '/' }, url: 'file:///test' };
globalThis.__APP_VERSION__ = require('../../package.json').version;
window.HTMLElement.prototype.scrollIntoView = () => {};

const React = require('react');
const testing = require('@testing-library/react');
// The default failure prints the whole page.
testing.configure({ getElementError: (message) => new Error(message) });

const fail = (status, error) => ({ __status: status, error });
/** An agent task's reply: events streamed one per chunk. Pass a promise to hold the stream open. */
const stream = (...events) => ({ __stream: events });

function respond(answer) {
    if (answer.__stream) {
        const events = [...answer.__stream];
        return {
            ok: true, status: 200, headers: { get: () => 'text/event-stream' },
            body: { getReader: () => ({
                read: async () => {
                    if (!events.length) return { done: true };
                    const event = await events.shift();
                    return { done: false, value: new TextEncoder().encode(`data: ${JSON.stringify(event)}\n`) };
                }
            }) }
        };
    }
    const status = answer.__status || 200;
    return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => answer };
}

function serve(routes) {
    const calls = [];
    globalThis.fetch = window.fetch = async (url, options = {}) => {
        const method = options.method || 'GET';
        const { pathname, searchParams } = new URL(url, 'http://localhost');
        const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
        const call = { route: `${method} ${decodeURIComponent(pathname)}`, query: Object.fromEntries(searchParams), body };
        calls.push(call);
        const answer = routes[call.route];
        return respond((typeof answer === 'function' ? await answer(call) : answer) ?? fail(404, 'Not found'));
    };
    calls.to = (route) => calls.filter((call) => call.route === route);
    return calls;
}

function mount(component, props = {}, name = 'default') {
    const Component = require(path.join('../../src', component))[name];
    const view = testing.render(React.createElement(Component, props));
    return { ...view, update: (next) => view.rerender(React.createElement(Component, { ...props, ...next })) };
}

module.exports = { ...testing, serve, mount, fail, stream };
