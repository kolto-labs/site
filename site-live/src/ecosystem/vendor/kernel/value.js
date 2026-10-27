// @ts-check
/** Copy JSON data before freezing: callers retain no mutable input references. */
export function snapshot(value) {
  const seen = new Set();
  function copy(input) {
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input;
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (!input || typeof input !== 'object' || seen.has(input)) throw new TypeError('Expected acyclic JSON data');
    if (!Array.isArray(input) && Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) throw new TypeError('Expected plain JSON object');
    seen.add(input);
    const result = Array.isArray(input) ? input.map(copy) : Object.fromEntries(Object.keys(input).sort().map(key => [key, copy(input[key])]));
    seen.delete(input);
    return Object.freeze(result);
  }
  return copy(value);
}

export function fingerprint(value) { return JSON.stringify(snapshot(value)); }
export function failure(code, message, detail = {}) { return snapshot({ ok: false, error: { code, message, detail } }); }
export function finding(code, packages, explain, detail = {}, fixes = []) {
  return snapshot({ id: code, code, severity: 'block', packages: [...new Set(packages)].sort(), explain, detail, fixes });
}
export function chooseFix(packages) {
  return [{ type: 'choose', detail: { packages: [...new Set(packages)].sort() }, explain: `Choose one of ${[...new Set(packages)].join(', ')} or select versions with compatible requirements.` }];
}
