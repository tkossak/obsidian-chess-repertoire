import { rmSync } from 'node:fs';
import { build } from 'esbuild';
import { chessgroundPatch } from './chessground-patch.mjs';

const entries = process.argv.slice(2);
rmSync('.test-build', { recursive: true, force: true });
await build({
	entryPoints: entries.length ? entries : ['tests/*.test.ts'],
	bundle: true,
	alias: { obsidian: './tests/stubs/obsidian.ts' },
	external: ['jsdom'],
	platform: 'node',
	format: 'cjs',
	outdir: '.test-build',
	logLevel: 'warning',
	plugins: [chessgroundPatch],
});
