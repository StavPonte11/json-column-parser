import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { importAny, InputFormat, isDialect } from '../convert/importAny';
import { diff } from '../schema/diff';
import {
	COMMENT_MARKER,
	countBreaking,
	FileReport,
	writeReport
} from './report';

export type GuardIo = {
	log: (text: string) => void;
	fetch: typeof fetch;
};

type Env = Record<string, string | undefined>;
type Comment = { id: number; body?: string; user?: { type?: string } };

/** Write a message that GitHub shows on the run. Line breaks would end it. */
const annotate = (level: 'error' | 'warning', message: string): string =>
	`::${level}::${message
		.replace(/%/g, '%25')
		.replace(/\r/g, '%0D')
		.replace(/\n/g, '%0A')}`;

const checkFormat = (name: string): InputFormat => {
	if (isDialect(name) || name === 'avro' || name === 'json-schema') {
		return name;
	}
	throw new Error(`Unknown value "${name}" for the input "from"`);
};

const compareFiles = (
	base: string,
	patterns: Array<string>,
	format: InputFormat,
	directory: string | undefined
): Array<FileReport> => {
	const git = (...args: Array<string>): string =>
		execFileSync('git', args, {
			cwd: directory,
			encoding: 'utf8',
			maxBuffer: 256 * 1024 * 1024,
			stdio: ['ignore', 'pipe', 'pipe']
		});
	const hasCommit = (name: string): boolean => {
		try {
			git('cat-file', '-e', `${name}^{commit}`);
			return true;
		} catch {
			return false;
		}
	};
	if (!hasCommit(base)) {
		// The default checkout has only the newest commit.
		git('fetch', '--quiet', '--no-tags', '--depth=1', 'origin', base);
	}

	const names = git(
		'diff',
		'--name-status',
		'--no-renames',
		'-z',
		base,
		'HEAD',
		'--',
		...patterns.map((pattern: string) => `:(glob)${pattern}`)
	).split('\0');

	const reports: Array<FileReport> = [];
	for (let index = 0; index + 1 < names.length; index += 2) {
		const [status, path] = [names[index], names[index + 1]];
		if (status === 'D') {
			reports.push({ path, changes: [], deleted: true });
		} else if (status === 'M') {
			try {
				// Read from Git, because a file on disk could be a link to another.
				const [before, after] = [base, 'HEAD'].map((commit: string) =>
					importAny(git('show', `${commit}:${path}`), format)
				);
				const changes = diff(before.type, after.type, {
					dialect: before.dialect
				});
				reports.push({ path, changes });
			} catch (error) {
				reports.push({
					path,
					changes: [],
					error: (error as Error).message
				});
			}
		}
	}
	return reports.filter(
		({ changes, deleted, error }) =>
			changes.length || deleted || error !== undefined
	);
};

/** Create or update a single comment on the pull request. */
const comment = async (
	report: string,
	hasChanges: boolean,
	pullRequest: number,
	env: Env,
	io: GuardIo
): Promise<void> => {
	const api = `${env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${env.GITHUB_REPOSITORY}/issues`;
	const request = async (method: string, url: string, body?: object) => {
		const response = await io.fetch(url, {
			method,
			headers: {
				accept: 'application/vnd.github+json',
				authorization: `Bearer ${env.INPUT_TOKEN}`,
				'content-type': 'application/json'
			},
			body: body && JSON.stringify(body)
		});
		if (!response.ok) {
			throw new Error(`GitHub answered with status ${response.status}`);
		}
		return response.json();
	};

	let existing: Comment | undefined;
	for (let page = 1; !existing; page++) {
		const comments = (await request(
			'GET',
			`${api}/${pullRequest}/comments?per_page=100&page=${page}`
		)) as Array<Comment>;
		// Anyone can write the marker, so the author must be a bot too.
		existing = comments.find(
			({ body, user }) =>
				user?.type === 'Bot' && body?.startsWith(COMMENT_MARKER)
		);
		if (comments.length < 100) {
			break;
		}
	}

	if (existing) {
		await request('PATCH', `${api}/comments/${existing.id}`, { body: report });
	} else if (hasChanges) {
		await request('POST', `${api}/${pullRequest}/comments`, { body: report });
	}
};

/** Compare the schema files of a pull request. Returns the exit code. */
export const runGuard = async (env: Env, io: GuardIo): Promise<number> => {
	try {
		const event = JSON.parse(
			readFileSync(env.GITHUB_EVENT_PATH ?? '', 'utf8')
		);
		const pullRequest = event.pull_request;
		if (!pullRequest) {
			throw new Error('This action works only on pull_request events');
		}
		const patterns = (env.INPUT_FILES ?? '')
			.split('\n')
			.map((line: string) => line.trim())
			.filter(Boolean);
		if (!patterns.length) {
			throw new Error('The input "files" is empty');
		}

		const files = compareFiles(
			pullRequest.base.sha,
			patterns,
			checkFormat(env.INPUT_FROM || 'hive'),
			env.GITHUB_WORKSPACE
		);
		const report = writeReport(files);
		const breaking = countBreaking(files);

		if (env.GITHUB_STEP_SUMMARY) {
			appendFileSync(env.GITHUB_STEP_SUMMARY, report);
		}
		if (env.GITHUB_OUTPUT) {
			appendFileSync(env.GITHUB_OUTPUT, `breaking=${breaking}\n`);
		}
		if (env.INPUT_TOKEN) {
			try {
				await comment(report, files.length > 0, pullRequest.number, env, io);
			} catch (error) {
				io.log(
					annotate(
						'warning',
						`Could not comment on the pull request: ${(error as Error).message}. ` +
							'The report is in the summary of this run'
					)
				);
			}
		}

		if (files.some(({ error }) => error !== undefined)) {
			io.log(annotate('error', 'Some schema files could not be compared'));
			return 1;
		}
		if (breaking && env.INPUT_FAIL_ON_BREAKING !== 'false') {
			io.log(annotate('error', `Breaking schema changes: ${breaking}`));
			return 1;
		}
		io.log(`Breaking schema changes: ${breaking}`);
		return 0;
	} catch (error) {
		io.log(annotate('error', (error as Error).message));
		return 1;
	}
};
