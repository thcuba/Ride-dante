/**
 * Verifies that zero source files inside `packages/virtual-soundcard` import
 * relative paths escaping the package directory.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgRoot = path.resolve(__dirname, '..');
const scanRoots = [path.join(pkgRoot, 'src'), path.join(pkgRoot, 'vite.config.ts')];

const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

const violations = [];

function walk(entry) {
  if (!fs.existsSync(entry)) return;
  const stat = fs.statSync(entry);
  if (stat.isDirectory()) {
    for (const child of fs.readdirSync(entry)) {
      walk(path.join(entry, child));
    }
    return;
  }
  if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry)) return;

  const content = fs.readFileSync(entry, 'utf8');
  let match;
  while ((match = IMPORT_RE.exec(content)) !== null) {
    const spec = match[1] || match[2];
    if (!spec || (!spec.startsWith('.') && !spec.startsWith('/'))) continue;
    const resolved = path.resolve(path.dirname(entry), spec);
    const rel = path.relative(pkgRoot, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      violations.push({
        file: path.relative(pkgRoot, entry),
        specifier: spec,
        resolved,
      });
    }
  }
}

for (const root of scanRoots) walk(root);

if (violations.length > 0) {
  console.error('Package isolation FAILED — imports escape packages/virtual-soundcard:');
  for (const v of violations) {
    console.error(`  - ${v.file}: "${v.specifier}" -> ${v.resolved}`);
  }
  process.exit(1);
}

console.log('Package isolation OK: 0 external relative imports.');
