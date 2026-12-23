import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

// Deliberately copy only the presentation bridge, never private council material.
const source = process.argv[2];
if (!source) throw new Error('Usage: node scripts/vendor-ecosystem.mjs <core-checkout>');
const destination = resolve(dirname(fileURLToPath(import.meta.url)), '../src/ecosystem/vendor');
const files = ['kernel/value.js', 'kernel/version.js', 'kernel/index.js', 'ui/index.js'];
const digests = {};
for (const file of files) {
  const bytes = await readFile(resolve(source, 'packages', file));
  await mkdir(dirname(resolve(destination, file)), { recursive: true });
  await writeFile(resolve(destination, file), bytes);
  digests[file] = createHash('sha256').update(bytes).digest('hex');
}
await writeFile(resolve(destination, 'provenance.json'), JSON.stringify({ format: 'internal-copy-v1', sha256: digests }, null, 2) + '\n');
console.log(`Copied ${files.length} ecosystem presentation modules.`);
