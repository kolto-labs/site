// @ts-check
/** @typedef {{kind:string,key:string,path?:string,range?:{start:number,end:number}}} ResourceAddress */
/** @typedef {{pkg:string,address:ResourceAddress,mode:string,source:string,evidence?:string,confidence?:number,strategy?:string,value?:unknown}} Claim */
/** @typedef {{id:string,index:'exact'|'trie'|'interval',parent?:string,containedBy?:string[],overlap?:'equal'|'prefix'|'range',normalize?:{case?:'fold'|'keep',separators?:string,maxKeyLength?:number}}} ResourceKind */
/** @typedef {{id:string,version:string,resourceKinds:ResourceKind[],mergeRules?:object[]}} Profile */
import { snapshot, fingerprint, finding, chooseFix } from './value.js';
export { snapshot, fingerprint, failure, finding, chooseFix } from './value.js';
export { parseVersion, compareVersions, validRange, satisfies } from './version.js';

const MODES = new Set(['read', 'create', 'replace', 'patch', 'append', 'extend', 'own', 'remove']);
const SOURCES = new Set(['declared', 'inferred-static', 'inferred-dynamic', 'profile-rule', 'crowd']);

/** Validate profile data; strategy implementations are supplied separately by the trusted host. */
export function normalizeProfile(input) {
  const profile = snapshot(input);
  if (!profile.id || typeof profile.id !== 'string' || typeof profile.version !== 'string' || !Array.isArray(profile.resourceKinds)) throw new TypeError('Profile needs id, version and resourceKinds');
  const kinds = new Map();
  for (const kind of profile.resourceKinds) {
    if (typeof kind.id !== 'string' || !/^[A-Za-z0-9._-]+$/.test(kind.id) || kinds.has(kind.id) || !['exact', 'trie', 'interval'].includes(kind.index)) throw new TypeError('Invalid or duplicate resource kind');
    if (kind.overlap && !['equal', 'prefix', 'range'].includes(kind.overlap)) throw new TypeError('Unknown overlap rule');
    if (kind.normalize?.case && !['fold', 'keep'].includes(kind.normalize.case)) throw new TypeError('Unknown case normalization');
    if (kind.normalize?.maxKeyLength !== undefined && (!Number.isSafeInteger(kind.normalize.maxKeyLength) || kind.normalize.maxKeyLength < 1)) throw new TypeError('Invalid maximum key length');
    kinds.set(kind.id, kind);
  }
  for (const kind of kinds.values()) {
    for (const parent of [...(kind.containedBy ?? []), ...(kind.parent ? [kind.parent] : [])]) {
      if (!kinds.has(parent)) throw new TypeError(`Unknown parent kind ${parent}`);
      if ((kind.normalize?.case ?? 'keep') !== (kinds.get(parent).normalize?.case ?? 'keep')) throw new TypeError('Contained resource kinds must use the same effective case normalization');
    }
    const visit = (id, path) => {
      if (path.has(id)) throw new TypeError('Resource kind containment cycle');
      const k = kinds.get(id);
      for (const p of [...(k.containedBy ?? []), ...(k.parent ? [k.parent] : [])]) visit(p, new Set([...path, id]));
    };
    visit(kind.id, new Set());
  }
  if (profile.mergeRules !== undefined && !Array.isArray(profile.mergeRules)) throw new TypeError('mergeRules must be an array');
  for (const rule of profile.mergeRules ?? []) {
    if (!(rule.kinds === '*' || Array.isArray(rule.kinds) && rule.kinds.every(kind => kinds.has(kind))) || !Array.isArray(rule.modes) || rule.modes.length !== 2 || !rule.modes.every(mode => MODES.has(mode)) || !rule.verdict || typeof rule.explain !== 'string') throw new TypeError('Malformed merge rule');
  }
  return profile;
}

function normalizePart(value, kind, isPath = false) {
  if (typeof value !== 'string' || !value || /[\u0000-\u001f\u007f%#@]/.test(value) || !isPath && value.includes(':') || value !== value.trim()) throw new TypeError('Ambiguous resource address');
  let text = value.normalize('NFC');
  const separators = kind.normalize?.separators ?? '/';
  if (typeof separators !== 'string' || !separators.includes('/')) throw new TypeError('Invalid separator normalization');
  for (const separator of separators) if (separator !== '/') text = text.split(separator).join('/');
  if (text.includes('\\')) throw new TypeError('Unrecognized separator');
  if (isPath && text.startsWith('/')) text = text.slice(1);
  if (text.startsWith('/') || text.endsWith('/') || text.split('/').some(part => !part || part === '.' || part === '..')) throw new TypeError('Traversal or ambiguous resource address');
  if (kind.normalize?.case === 'fold') text = text.toLowerCase();
  if (text.length > (kind.normalize?.maxKeyLength ?? 4096)) throw new TypeError('Resource address too long');
  return text;
}

/** Ranges are half-open [start,end), represented by safe nonnegative integers.
 * @param {ResourceAddress} input
 * @param {Profile} profile
 */
export function canonicalAddress(input, profile) {
  if (!input || typeof input !== 'object') throw new TypeError('Address must be an object');
  const kind = profile.resourceKinds.find(item => item.id === input.kind);
  if (!kind) throw new TypeError(`Unknown resource kind ${input.kind}`);
  const key = normalizePart(input.key, kind);
  const path = input.path === undefined ? null : normalizePart(input.path, kind, true);
  let range = null;
  if (input.range !== undefined) {
    const { start, end } = input.range;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) throw new TypeError('Invalid half-open address range');
    range = { start, end };
  }
  if (kind.index === 'interval' && !range || kind.index !== 'interval' && range) throw new TypeError('Range does not match resource kind');
  return snapshot({ kind: kind.id, key, ...(path === null ? {} : { path }), ...(range === null ? {} : { range }), canonical: `${kind.id}:${key}${path === null ? '' : `#${path}`}${range === null ? '' : `@${range.start}+${range.end - range.start}`}` });
}

function containsKind(parent, child, kinds) {
  const entry = kinds.get(child);
  return [...(entry.containedBy ?? []), ...(entry.parent ? [entry.parent] : [])].some(id => id === parent || containsKind(parent, id, kinds));
}
function tokens(address) { return [...address.key.split('/'), ...(address.path === undefined ? [] : ['#', ...address.path.split('/')])]; }
function overlaps(a, b, kinds) {
  const x = a.address, y = b.address, xt = tokens(x), yt = tokens(y);
  const same = xt.length === yt.length && xt.every((part, i) => part === yt[i]);
  const prefix = (left, right) => left.length <= right.length && left.every((part, i) => part === right[i]);
  let structural = false;
  if (x.kind === y.kind) structural = same || (kinds.get(x.kind).overlap === 'prefix' || !kinds.get(x.kind).overlap && kinds.get(x.kind).index === 'trie') && (prefix(xt, yt) || prefix(yt, xt));
  else structural = containsKind(x.kind, y.kind, kinds) && prefix(xt, yt) || containsKind(y.kind, x.kind, kinds) && prefix(yt, xt);
  return structural && (!x.range || !y.range || x.range.start < y.range.end && y.range.start < x.range.end);
}

function verdictFor(a, b, profile, strategies) {
  if (a.mode === 'read' && b.mode === 'read') return { type: 'commute' };
  if (a.mode === 'own' || b.mode === 'own') return { type: 'conflict', severity: 'block' };
  const matches = (profile.mergeRules ?? []).filter(rule => (rule.kinds === '*' || rule.kinds.includes(a.address.kind) && rule.kinds.includes(b.address.kind)) && (rule.modes[0] === a.mode && rule.modes[1] === b.mode || rule.modes[1] === a.mode && rule.modes[0] === b.mode));
  // Multiple applicable rules are ambiguous, rather than implicit precedence.
  if (matches.length !== 1) return { type: 'conflict', severity: 'block' };
  const rule = matches[0], verdict = rule.verdict;
  if (typeof rule.evidence !== 'string' || !rule.evidence.trim()) return { type: 'conflict', severity: 'block' };
  if (verdict.type === 'equal-ok') {
    // Only explicit byte/digest evidence can establish equality; absent or arbitrary objects cannot.
    return typeof a.value === 'string' && /^(sha256:[a-f0-9]{64}|hex:(?:[a-f0-9]{2})+)$/i.test(a.value) && a.value === b.value ? verdict : { type: 'conflict', severity: 'block' };
  }
  if (verdict.type === 'merge') return strategies.includes(verdict.strategy) && a.strategy === verdict.strategy && b.strategy === verdict.strategy ? verdict : { type: 'conflict', severity: 'block' };
  if (verdict.type === 'order') {
    if (!['a-before-b', 'b-before-a'].includes(verdict.constraint)) return { type: 'conflict', severity: 'block' };
    return rule.modes[0] !== a.mode ? { ...verdict, constraint: verdict.constraint === 'a-before-b' ? 'b-before-a' : 'a-before-b' } : verdict;
  }
  if (verdict.type === 'commute') return verdict;
  return { type: 'conflict', severity: 'block' };
}

/** Indexed prefix candidates plus interval sweeps, with blocking refusal on incomplete analysis. */
export function detectConflicts(claims, inputProfile, { strategies = [], maxComparisons = 250000, maxFindings = 2000 } = {}) {
  if (!Array.isArray(strategies) || !strategies.every(id => typeof id === 'string' && id)) throw new TypeError('Strategies must be explicit registered IDs');
  if (![maxComparisons, maxFindings].every(limit => Number.isSafeInteger(limit) && limit > 0)) throw new TypeError('Resource analysis budgets must be positive safe integers');
  const profile = normalizeProfile(inputProfile), kinds = new Map(profile.resourceKinds.map(kind => [kind.id, kind]));
  const findings = [], normalized = [], root = { children: new Map(), entries: [] };
  let comparisons = 0, inspectedClaims = 0;
  const stop = Symbol('resource-analysis-exhausted');
  const append = item => { if (findings.length >= maxFindings) throw stop; findings.push(item); };
  try {
    for (const raw of claims) {
      inspectedClaims++;
      try {
        if (typeof raw.pkg !== 'string' || !raw.pkg || !MODES.has(raw.mode) || !SOURCES.has(raw.source)) throw new TypeError('Invalid claim identity, mode or provenance');
        if (raw.source.startsWith('inferred-') && (!(raw.confidence >= 0 && raw.confidence <= 1) || !raw.evidence)) throw new TypeError('Inferred claims need confidence and evidence');
        const claim = snapshot({ ...raw, address: canonicalAddress(raw.address, profile) });
        normalized.push(claim);
      } catch (error) {
        append(finding('invalid-claim', [typeof raw?.pkg === 'string' ? raw.pkg : 'unknown'], `${raw?.pkg ?? 'A selected mod'} has an unsupported resource claim; select a reviewed version.`, { reason: String(error.message) }, [{ type: 'choose', detail: { package: raw?.pkg ?? 'unknown' }, explain: 'Select a version with reviewed resource metadata.' }]));
      }
    }
    const compare = (a, b) => {
      if (comparisons >= maxComparisons) throw stop;
      comparisons++;
      if (a.pkg === b.pkg || !overlaps(a, b, kinds)) return;
      const verdict = verdictFor(a, b, profile, strategies);
      if (verdict.type === 'commute' || verdict.type === 'equal-ok') return;
      const packages = [a.pkg, b.pkg], blocked = verdict.type === 'conflict';
      append(snapshot({ id: `resource:${a.pkg}:${b.pkg}:${a.address.canonical}:${b.address.canonical}`, code: blocked ? 'resource-conflict' : `resource-${verdict.type}`, severity: blocked ? 'block' : 'info', packages, resource: a.address.canonical, a, b, verdict, explain: blocked ? `${a.pkg} and ${b.pkg} both change ${a.address.key}; choose one or a reviewed compatible version.` : `${a.pkg} and ${b.pkg} require ${verdict.type === 'merge' ? 'a verified merge' : 'the specified load order'} for ${a.address.key}.`, fixes: blocked ? chooseFix(packages) : [{ type: verdict.type, detail: verdict, explain: `Apply the supported ${verdict.type} operation.` }] }));
    };
    for (const claim of normalized) {
      let node = root;
      for (const token of tokens(claim.address)) {
        for (const previous of node.entries) compare(previous, claim);
        if (!node.children.has(token)) node.children.set(token, { children: new Map(), entries: [] });
        node = node.children.get(token);
      }
      // Same-node comparisons are deferred to a sweep, avoiding quadratic disjoint intervals.
      const descendants = [...node.children.values()];
      while (descendants.length) { const child = descendants.pop(); for (const previous of child.entries) compare(previous, claim); for (const descendant of child.children.values()) descendants.push(descendant); }
      node.entries.push(claim);
    }
    const pending = [root];
    while (pending.length) {
      const node = pending.pop(), plain = node.entries.filter(c => !c.address.range), intervals = node.entries.filter(c => c.address.range).sort((a, b) => a.address.range.start - b.address.range.start || a.pkg.localeCompare(b.pkg));
      for (let i = 0; i < plain.length; i++) { for (let j = 0; j < i; j++) compare(plain[j], plain[i]); for (const interval of intervals) compare(plain[i], interval); }
      let active = [];
      for (const interval of intervals) { active = active.filter(previous => previous.address.range.end > interval.address.range.start); for (const previous of active) compare(previous, interval); active.push(interval); }
      for (const child of node.children.values()) pending.push(child);
    }
  } catch (error) {
    if (error !== stop) throw error;
    findings.push(finding('resource-analysis-exhausted', [], 'Resource checks could not finish for this setup; review a smaller selection or ask the host to raise the resource analysis limit before applying.',
      { inspectedClaims, totalClaims: claims.length, comparisons, reportedFindings: findings.length, maxComparisons, maxFindings, complete: false },
      [{ type: 'choose', detail: { maxComparisons, maxFindings }, explain: 'Review a smaller selection or raise the host resource analysis limit and review again.' }]));
  }
  return snapshot(findings.sort((a, b) => a.id.localeCompare(b.id)));
}

/** Deterministic Kahn ordering, returning the unresolved cycle/blocked nodes on failure. */
export function topologicalOrder(ids, edges) {
  const outgoing = new Map(ids.map(id => [id, new Set()])), counts = new Map(ids.map(id => [id, 0]));
  for (const [before, after] of edges) if (outgoing.has(before) && outgoing.has(after) && !outgoing.get(before).has(after)) { outgoing.get(before).add(after); counts.set(after, counts.get(after) + 1); }
  const ready = ids.filter(id => !counts.get(id)).sort(), order = [];
  while (ready.length) { const id = ready.shift(); order.push(id); for (const after of [...outgoing.get(id)].sort()) { counts.set(after, counts.get(after) - 1); if (!counts.get(after)) { ready.push(after); ready.sort(); } } }
  return snapshot({ order, cycle: ids.filter(id => !order.includes(id)).sort() });
}
