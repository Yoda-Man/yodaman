const { lineDiff } = require('../../src/lineDiff');

const show = (a, b) => lineDiff(a, b).map(({ kind, line }) => `${kind === 'add' ? '+' : '-'}${line}`);

test.each([
    ['a changed line', 'a\nb\nc', 'a\nB\nc', ['-b', '+B']],
    ['two lines swapped', 'a\nb', 'b\na', ['-a', '+a']],
    ['a repeated line', 'a\nb', 'a\na\nb', ['+a']],
    ['a blank line added', 'a\nb', 'a\n\nb', ['+']],
    ['no change', 'a\nb', 'a\nb', []],
    ['a new file', '', 'a\nb', ['+a', '+b']],
    ['an emptied file', 'a', '', ['-a']]
])('%s', (_name, before, after, expected) => {
    expect(show(before, after)).toEqual(expected);
});

test('a very large rewrite is shown whole', () => {
    const text = (prefix) => Array.from({ length: 2100 }, (_, i) => `${prefix}${i}`).join('\n');
    expect(lineDiff(text('a'), text('b'))).toHaveLength(4200);
});
