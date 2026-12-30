/**
 * The file after one applyPatch. ToolBox writes this and the approval card
 * previews it, so what is approved is what is written. Not String.replace with
 * a string: that rewrites `$&` and `$$` inside the new code.
 */
function patchedText(content, oldText, newText) {
    return content.replace(oldText, () => newText);
}

module.exports = { patchedText };
