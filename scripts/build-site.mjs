// Builds the playground into site-dist. Pass --serve to preview it locally.
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import * as esbuild from 'esbuild';

const output = 'site-dist';
const options = {
	entryPoints: ['site/main.ts'],
	outfile: `${output}/main.js`,
	bundle: true,
	minify: true,
	format: 'esm',
	target: 'es2020'
};

rmSync(output, { recursive: true, force: true });
mkdirSync(output);
for (const file of ['index.html', 'style.css']) {
	copyFileSync(`site/${file}`, `${output}/${file}`);
}

if (process.argv.includes('--serve')) {
	const context = await esbuild.context(options);
	const { port } = await context.serve({ servedir: output, host: '127.0.0.1' });
	console.log(`Playground: http://127.0.0.1:${port}`);
} else {
	await esbuild.build(options);
	console.log(`Built the playground in ${output}`);
}
