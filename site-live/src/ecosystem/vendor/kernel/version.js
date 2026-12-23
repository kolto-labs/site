// @ts-check
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = VERSION.exec(value);
  if (!match) return null;
  const parts = match.slice(1, 4).map(Number);
  if (parts.some(part => !Number.isSafeInteger(part))) return null;
  const pre = match[4] ? match[4].split('.') : [];
  if (pre.some(part => /^\d+$/.test(part) && (!/^(0|[1-9]\d*)$/.test(part) || !Number.isSafeInteger(Number(part))))) return null;
  return { parts, pre };
}
export function compareVersions(a, b) {
  const left = parseVersion(a), right = parseVersion(b);
  if (!left || !right) throw new TypeError('Invalid semantic version');
  for (let i = 0; i < 3; i++) if (left.parts[i] !== right.parts[i]) return left.parts[i] < right.parts[i] ? -1 : 1;
  if (!left.pre.length || !right.pre.length) return left.pre.length === right.pre.length ? 0 : left.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i], y = right.pre[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
function tokenComparators(token) {
  if (/^(\*|x|X)$/.test(token)) return [];
  const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(token);
  if (!match) return null;
  const [, op = '=', value] = match;
  if (parseVersion(value)) {
    const { parts: [a, b, c] } = parseVersion(value);
    if (op === '^') return [['>=', value], ['<', a ? `${a + 1}.0.0` : b ? `0.${b + 1}.0` : `0.0.${c + 1}`]];
    if (op === '~') return [['>=', value], ['<', `${a}.${b + 1}.0`]];
    return [[op, value]];
  }
  const partial = /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*|[xX*]))?(?:\.(0|[1-9]\d*|[xX*]))?$/.exec(value);
  if (!partial || !['=', '~', '^'].includes(op)) return null;
  const [, major, minor, patch] = partial;
  // A numeric patch is a complete version, never a partial fallback after parse failure.
  if (patch && !/[xX*]/.test(patch)) return null;
  if (minor && /[xX*]/.test(minor) && patch && !/[xX*]/.test(patch)) return null;
  const a = Number(major), b = minor && !/[xX*]/.test(minor) ? Number(minor) : null;
  if (![a, b ?? 0].every(Number.isSafeInteger)) return null;
  const low = `${a}.${b ?? 0}.0`;
  const high = op === '^' && a > 0 || b === null ? `${a + 1}.0.0` : `${a}.${b + 1}.0`;
  return [['>=', low], ['<', high]];
}
function parseRange(range) {
  if (typeof range !== 'string' || !range.trim()) return null;
  const branches = [];
  for (const branch of range.split('||')) {
    if (!branch.trim()) return null;
    const terms = branch.trim().split(/\s+/).map(tokenComparators);
    if (terms.some(term => term === null)) return null;
    const comparators = terms.flat();
    if (comparators.some(([, value]) => !parseVersion(value))) return null;
    branches.push(comparators);
  }
  return branches;
}
export function validRange(range) { return parseRange(range) !== null; }
export function satisfies(version, range) {
  const parsed = parseVersion(version), branches = parseRange(range);
  if (!parsed || !branches) return false;
  return branches.some(comparators => {
    if (parsed.pre.length && !comparators.some(([, v]) => { const p = parseVersion(v); return p.pre.length && p.parts.every((part, i) => part === parsed.parts[i]); })) return false;
    return comparators.every(([op, v]) => { const c = compareVersions(version, v); return op === '=' ? c === 0 : op === '>' ? c > 0 : op === '<' ? c < 0 : op === '>=' ? c >= 0 : c <= 0; });
  });
}
