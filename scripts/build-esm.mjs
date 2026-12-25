// Adds an ES module next to the CommonJS files from tsc.
import { writeFileSync } from 'node:fs';
import { build } from 'esbuild';

await build({
	entryPoints: ['src/index.ts'],
	outfile: 'lib/index.mjs',
	bundle: true,
	format: 'esm',
	target: 'es2020',
	sourcemap: true,
	// The package contains the source files already.
	sourcesContent: false
});

// TypeScript reads this file for `import`, and lib/src/index.d.ts for `require`.
writeFileSync('lib/index.d.mts', 'export * from \'./src/index.js\';\n');
