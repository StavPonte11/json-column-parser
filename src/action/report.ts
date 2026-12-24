import { SchemaChange } from '../schema/diff';

export const COMMENT_MARKER = '<!-- json-column-parser-schema-guard -->';
// GitHub rejects comments of 65,536 characters or more.
const MAX_LENGTH = 60000;

export type FileReport = {
	path: string;
	changes: Array<SchemaChange>;
	deleted?: boolean;
	error?: string;
};

/** Show untrusted text as code, so that GitHub doesn't interpret any of it. */
const code = (text: string): string => {
	const line = text.replace(/\s+/g, ' ').trim() || ' ';
	const runs = line.match(/`+/g) ?? [];
	const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
	const fence = '`'.repeat(longest + 1);
	const padding = runs.length ? ' ' : '';
	return fence + padding + line + padding + fence;
};

const describe = ({ path, change, from = '', to = '' }: SchemaChange) => {
	const place = path ? code(path) : 'the whole type';
	switch (change) {
	case 'added':
		return `${place} was added as ${code(to)}`;
	case 'removed':
		return `${place} was removed`;
	case 'type':
		return `type of ${place} changed from ${code(from)} to ${code(to)}`;
	case 'nullability':
		return `${place} changed from ${from} to ${to}`;
	case 'order':
		return `field order of ${place} changed to ${code(to)}`;
	}
};

export const countBreaking = (files: Array<FileReport>): number =>
	files.reduce(
		(sum: number, { changes, deleted }: FileReport) =>
			sum + (deleted ? 1 : changes.filter(({ breaking }) => breaking).length),
		0
	);

const describeFile = ({ changes, deleted, error }: FileReport) => {
	if (error !== undefined) {
		return [`- ❌ **Error:** ${code(error)}`];
	}
	if (deleted) {
		return ['- ⚠️ **Breaking:** the file was deleted'];
	}
	const [breaking, others] = [true, false].map((value: boolean) =>
		changes.filter((change: SchemaChange) => change.breaking === value)
	);
	return [
		...breaking.map(change => `- ⚠️ **Breaking:** ${describe(change)}`),
		...others.map(change => `- ${describe(change)}`)
	];
};

/** Write the report as Markdown. Pass only files that have something to report. */
export const writeReport = (files: Array<FileReport>): string => {
	if (!files.length) {
		return `${COMMENT_MARKER}\n### Schema changes\n\nNo schema changes\n`;
	}
	const breaking = countBreaking(files);
	const title =
		breaking === 0
			? 'No breaking changes'
			: `${breaking} breaking change${breaking === 1 ? '' : 's'}`;

	let text = `${COMMENT_MARKER}\n### Schema changes\n\n${title}\n`;
	let hidden = 0;
	for (const file of files) {
		const [first, ...rest] = describeFile(file);
		const lines = [`\n**${code(file.path)}**\n\n${first}\n`, ...rest.map(line => `${line}\n`)];
		for (const line of lines) {
			if (hidden || text.length + line.length > MAX_LENGTH) {
				hidden++;
			} else {
				text += line;
			}
		}
	}
	return hidden ? `${text}\n${hidden} more changes are not shown\n` : text;
};
