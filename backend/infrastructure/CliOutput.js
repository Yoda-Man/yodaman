/**
 * Does this reply contain an actual answer, or only citations or nothing?
 *
 * A small model sometimes returns only a list of sources. That is not empty, so
 * a plain check would show the user filenames as the answer.
 *
 * @param {string} output The model's reply.
 * @returns {boolean} True when there is prose beyond the citations.
 */
function hasSubstantiveAnswer(output) {
    const text = String(output ?? '');
    // Everything before the citation block is the answer.
    const prose = text.split(/^\s*Sources:\s*$/m)[0];
    // Drop any stray citation lines that appear without the header.
    const withoutCitations = prose
        .split('\n')
        .filter(line => !/^\s*\[\d+\]\s+\S+\s+\([\d.]+\)\s*$/.test(line))
        .join('\n');
    return withoutCitations.trim().length > 0;
}

module.exports = { hasSubstantiveAnswer };
