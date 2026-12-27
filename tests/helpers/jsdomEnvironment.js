/** A browser page for component tests, on the current jsdom (jest-environment-jsdom pins an old one). */
const { default: JSDOMEnvironment } = require('@jest/environment-jsdom-abstract');
const jsdom = require('jsdom');

module.exports = class extends JSDOMEnvironment {
    constructor(config, context) {
        super(config, context, jsdom);
        // jsdom leaves these out; the app's streaming code needs them.
        Object.assign(this.global, { TextEncoder, TextDecoder });
    }
};
