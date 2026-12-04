/**
 * Brace-level helpers for slicing Lua table literals out of source text.
 * They skip string literals, line comments, block comments and long strings.
 */

/**
 * Find the index of the closing brace matching the opening brace at `startIdx`.
 * Returns -1 when `startIdx` is not a `{` or the brace is unbalanced.
 */
export function findBalancedBrace(str: string, startIdx: number): number {
  if (str[startIdx] !== "{") return -1;
  let depth = 0;
  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === "-" && str[i + 1] === "-") {
      if (str[i + 2] === "[" && str[i + 3] === "[") {
        const closing = str.indexOf("]]", i + 4);
        if (closing === -1) return -1;
        i = closing + 1;
        continue;
      }
      const newline = str.indexOf("\n", i);
      if (newline === -1) return -1;
      i = newline;
      continue;
    }
    if (ch === "[" && str[i + 1] === "[") {
      const closing = str.indexOf("]]", i + 2);
      if (closing === -1) return -1;
      i = closing + 1;
      continue;
    }
    if (ch === '"') {
      const closing = str.indexOf('"', i + 1);
      if (closing === -1) return -1;
      i = closing;
      continue;
    }
    if (ch === "{") depth++;
    if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Count the brace nesting depth at a given position.
 */
export function countBraceDepth(str: string, position: number): number {
  let depth = 0;
  for (let i = 0; i < position; i++) {
    const ch = str[i];
    if (ch === "-" && str[i + 1] === "-") {
      if (str[i + 2] === "[" && str[i + 3] === "[") {
        const closing = str.indexOf("]]", i + 4);
        if (closing === -1 || closing >= position) break;
        i = closing + 1;
        continue;
      }
      const newline = str.indexOf("\n", i);
      if (newline === -1 || newline >= position) break;
      i = newline;
      continue;
    }
    if (ch === "[" && str[i + 1] === "[") {
      const closing = str.indexOf("]]", i + 2);
      if (closing === -1 || closing >= position) break;
      i = closing + 1;
      continue;
    }
    if (ch === '"') {
      const closing = str.indexOf('"', i + 1);
      if (closing === -1 || closing >= position) break;
      i = closing;
      continue;
    }
    if (ch === "{") depth++;
    if (ch === "}") depth--;
  }
  return depth;
}

/**
 * Slice the table literal assigned by the first line that starts with
 * `prefix` followed by `= {` (for example `weapon_template.actions`).
 * Returns null when the assignment is absent or unbalanced.
 */
export function tableAssignedAt(lua: string, prefix: string): string | null {
  const re = new RegExp(`^${prefix.replace(/[.]/g, "\\.")}\\s*=\\s*\\{`, "m");
  const m = re.exec(lua);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  const close = findBalancedBrace(lua, open);
  return close === -1 ? null : lua.slice(open, close + 1);
}
