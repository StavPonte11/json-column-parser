#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { runCli } from './runCli';

// Commands such as head close the pipe early, which isn't an error.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
	if (error.code !== 'EPIPE') {
		throw error;
	}
});

process.exitCode = runCli(process.argv.slice(2), {
	readStdin: () => {
		if (process.stdin.isTTY) {
			process.stderr.write('Type or paste a type, then press Ctrl+D\n');
		}
		return readFileSync(0, 'utf8');
	},
	out: (text: string) => process.stdout.write(text),
	err: (text: string) => process.stderr.write(text)
});
