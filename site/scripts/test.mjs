// Runs tests/*.test.ts with node:test. esbuild compiles them first, so this
// works on any Node 22+ (with or without built-in TypeScript support).
import { build } from 'esbuild';
import { readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const out = join(import.meta.dirname, '..', 'node_modules', '.cache', 'tests');
rmSync(out, { recursive: true, force: true });
const entries = readdirSync('tests').filter((f) => f.endsWith('.test.ts')).map((f) => join('tests', f));
await build({ entryPoints: entries, outdir: out, bundle: true, platform: 'node', format: 'esm', outExtension: { '.js': '.mjs' }, logLevel: 'warning' });
const files = readdirSync(out).map((f) => join(out, f));
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(r.status ?? 1);
