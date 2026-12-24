import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGuard } from '../src/action/runGuard';

const MARKER = '<!-- json-column-parser-schema-guard -->';
type Request = { method: string; url: string; body?: { body: string } };

describe('schema guard action', () => {
	let directory: string;
	const git = (...args: Array<string>) =>
		execFileSync(
			'git',
			['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
			{ cwd: directory, encoding: 'utf8' }
		).trim();
	const commit = (files: Record<string, string | null>) => {
		for (const [name, content] of Object.entries(files)) {
			if (content === null) {
				git('rm', '-q', name);
			} else {
				writeFileSync(join(directory, name), content);
				git('add', name);
			}
		}
		git('commit', '-q', '--allow-empty', '-m', 'x');
		return git('rev-parse', 'HEAD');
	};

	beforeEach(() => {
		directory = mkdtempSync(join(tmpdir(), 'jcp-guard-'));
		git('init', '-q');
	});
	afterEach(() => rmSync(directory, { recursive: true }));

	const guard = async (
		before: Record<string, string>,
		after: Record<string, string | null>,
		{
			env = {},
			comments = [],
			status = 200
		}: { env?: Record<string, string>; comments?: Array<object>; status?: number } = {}
	) => {
		const base = commit(before);
		commit(after);
		const event = join(directory, 'event.json');
		const summary = join(directory, 'summary.md');
		const output = join(directory, 'output.txt');
		writeFileSync(summary, '');
		writeFileSync(output, '');
		writeFileSync(
			event,
			JSON.stringify({ pull_request: { number: 7, base: { sha: base } } })
		);
		const requests: Array<Request> = [];
		const logs: Array<string> = [];
		const code = await runGuard(
			{
				GITHUB_EVENT_PATH: event,
				GITHUB_REPOSITORY: 'o/r',
				GITHUB_API_URL: 'https://api.test',
				GITHUB_STEP_SUMMARY: summary,
				GITHUB_OUTPUT: output,
				GITHUB_WORKSPACE: directory,
				INPUT_FILES: '*.schema',
				INPUT_FROM: 'hive',
				INPUT_FAIL_ON_BREAKING: 'true',
				INPUT_TOKEN: 'secret',
				...env
			},
			{
				log: text => logs.push(text),
				fetch: async (url, init) => {
					const { method = 'GET', body } = init ?? {};
					requests.push({ method, url: String(url), body: body && JSON.parse(String(body)) });
					return new Response(JSON.stringify(method === 'GET' ? comments : {}), { status });
				}
			}
		);
		return {
			code,
			requests,
			logs: logs.join('\n'),
			summary: readFileSync(summary, 'utf8'),
			output: readFileSync(output, 'utf8')
		};
	};

	it('comments on breaking changes and fails', async () => {
		const result = await guard(
			{ 'a.schema': 'struct<id:int,price:decimal(10,2)>', 'other.txt': 'x' },
			{ 'a.schema': 'struct<id:bigint,price:string>', 'other.txt': 'y' }
		);
		expect(result.code).toBe(1);
		expect(result.requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
			'GET https://api.test/repos/o/r/issues/7/comments?per_page=100&page=1',
			'POST https://api.test/repos/o/r/issues/7/comments'
		]);
		expect(result.requests[1].body?.body).toBe(`${MARKER}
### Schema changes

1 breaking change

**\`a.schema\`**

- ⚠️ **Breaking:** type of \`price\` changed from \`decimal(10,2)\` to \`string\`
- type of \`id\` changed from \`int\` to \`bigint\`
`);
		expect(result.summary).toContain('Schema changes');
		expect(result.output).toBe('breaking=1\n');
	});

	it('updates its own comment, and not one that only copies the marker', async () => {
		const { code, requests } = await guard(
			{ 'a.schema': 'struct<id:int>' },
			{ 'a.schema': 'struct<id:int,b:int>' },
			{
				comments: [
					{ id: 1, body: MARKER, user: { type: 'User' } },
					{ id: 2, body: `${MARKER}\nold`, user: { type: 'Bot' } }
				]
			}
		);
		expect(code).toBe(0);
		expect(requests[1]).toMatchObject({
			method: 'PATCH',
			url: 'https://api.test/repos/o/r/issues/comments/2'
		});
		expect(requests[1].body?.body).toContain('No breaking changes');
	});

	it('stays quiet without changes, but corrects an old comment', async () => {
		const before = { 'a.schema': 'struct<id:int>' };
		const after = { 'a.schema': 'STRUCT<id: INTEGER>' };
		expect((await guard(before, after)).requests).toHaveLength(1);
		const { code, requests } = await guard(before, after, {
			comments: [{ id: 2, body: MARKER, user: { type: 'Bot' } }]
		});
		expect(code).toBe(0);
		expect(requests[1].body?.body).toContain('No schema changes');
	});

	it('reports deleted and invalid files, and ignores new ones', async () => {
		const { code, summary } = await guard(
			{ 'gone.schema': 'int', 'bad.schema': 'int' },
			{ 'gone.schema': null, 'bad.schema': 'struct<a', 'new.schema': 'int' }
		);
		expect(code).toBe(1);
		expect(summary).toContain('**Breaking:** the file was deleted');
		expect(summary).toContain('**Error:** `Expected ":"');
		expect(summary).not.toContain('new.schema');
	});

	it('can report without failing', async () => {
		const run = await guard(
			{ 'a.schema': 'struct<a:int,b:int>' },
			{ 'a.schema': 'struct<a:int>' },
			{ env: { INPUT_FAIL_ON_BREAKING: 'false' } }
		);
		expect([run.code, run.output]).toEqual([0, 'breaking=1\n']);
	});

	it('still reports when it may not comment, as in pull requests from forks', async () => {
		const { code, logs, summary } = await guard(
			{ 'a.schema': 'struct<a:int,b:int>' },
			{ 'a.schema': 'struct<a:int>' },
			{ status: 403 }
		);
		expect(code).toBe(1);
		expect(logs).toContain('::warning::');
		expect(logs).not.toContain('secret');
		expect(summary).toContain('Breaking');
	});

	it('shows names as plain text, whatever they contain', async () => {
		const { summary, logs } = await guard(
			{ 'a.schema': 'struct<a:int>' },
			{ 'a.schema': 'struct<a:int,`x``@someone\n::error::<img>`:int>' }
		);
		expect(summary).toContain('``` `x``@someone ::error::<img>` ```');
		expect(logs).not.toMatch(/^::error::<img>/m);
	});

	it('reads Avro files, and limits the size of the comment', async () => {
		const record = (names: Array<string>) =>
			JSON.stringify({
				type: 'record',
				name: 'R',
				fields: names.map(name => ({ name, type: 'int' }))
			});
		const many = Array.from({ length: 3000 }, (_, i) => `field_number_${i}`);
		const { code, requests } = await guard(
			{ 'a.schema': record(['a', ...many]) },
			{ 'a.schema': record(['a']) },
			{ env: { INPUT_FROM: 'avro' } }
		);
		expect(code).toBe(1);
		const body = requests[1].body?.body ?? '';
		expect(body.length).toBeLessThan(65536);
		expect(body).toContain('3000 breaking changes');
		expect(body).toMatch(/\d+ more changes/);
	});

	it('explains when it runs outside a pull request', async () => {
		const event = join(directory, 'e.json');
		writeFileSync(event, '{}');
		const logs: Array<string> = [];
		expect(
			await runGuard(
				{ GITHUB_EVENT_PATH: event },
				{ log: text => logs.push(text), fetch }
			)
		).toBe(1);
		expect(logs.join()).toContain('pull_request');
	});
});
