const { hasSubstantiveAnswer } = require('../../backend/infrastructure/CliOutput');

describe('hasSubstantiveAnswer', () => {
    // `ctx ask` prints its citation block whether or not generation produced
    // anything, so "non-empty string" is not the same as "answered".
    const CITATIONS_ONLY = 'Sources:\n[1] client/game_client.py (1.00)\n[2] README.md (0.88)';

    test('a bare citation list is not an answer', () => {
        expect(hasSubstantiveAnswer(CITATIONS_ONLY)).toBe(false);
    });

    test('citation lines without the header are still not an answer', () => {
        expect(hasSubstantiveAnswer('[1] README.md (1.00)\n[2] docs/api.md (0.5)')).toBe(false);
    });

    test('prose followed by citations is an answer', () => {
        expect(hasSubstantiveAnswer(`It has two dependents and no tests.\n\n${CITATIONS_ONLY}`)).toBe(true);
    });

    test('a tool call is an answer', () => {
        expect(hasSubstantiveAnswer('<tool_call>\n{"name":"impactOf"}\n</tool_call>')).toBe(true);
    });

    test('empty and nullish output is not an answer', () => {
        expect(hasSubstantiveAnswer('')).toBe(false);
        expect(hasSubstantiveAnswer(null)).toBe(false);
        expect(hasSubstantiveAnswer('   \n  ')).toBe(false);
    });
});
