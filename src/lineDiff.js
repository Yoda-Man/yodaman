/**
 * The changed lines between two texts, in order: { kind: 'del' | 'add', line }.
 * Unlike comparing sets of lines, this sees moved, repeated and blank lines.
 */
export function lineDiff(oldText, newText) {
  const a = oldText ? String(oldText).split('\n') : []
  const b = newText ? String(newText).split('\n') : []
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }

  const del = line => ({ kind: 'del', line })
  const add = line => ({ kind: 'add', line })
  const oldPart = a.slice(start, endA)
  const newPart = b.slice(start, endB)
  // shortcut: a very large rewrite is shown whole, not matched line by line; use a real diff library if that is ever too coarse.
  if (oldPart.length * newPart.length > 4e6) return [...oldPart.map(del), ...newPart.map(add)]

  // Longest common subsequence, from the end so the walk below runs forwards.
  const lcs = Array.from({ length: oldPart.length + 1 }, () => new Array(newPart.length + 1).fill(0))
  for (let i = oldPart.length - 1; i >= 0; i--) {
    for (let j = newPart.length - 1; j >= 0; j--) {
      lcs[i][j] = oldPart[i] === newPart[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }
  const rows = []
  let i = 0
  let j = 0
  while (i < oldPart.length || j < newPart.length) {
    if (i < oldPart.length && j < newPart.length && oldPart[i] === newPart[j]) { i++; j++ }
    else if (j >= newPart.length || (i < oldPart.length && lcs[i + 1][j] >= lcs[i][j + 1])) rows.push(del(oldPart[i++]))
    else rows.push(add(newPart[j++]))
  }
  return rows
}
