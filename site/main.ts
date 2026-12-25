import { importAny, InputFormat } from '../src/convert/importAny';
import { TypeParseError } from '../src/core/errors';
import { unnestSql } from '../src/query/unnestSql';
import { diff, SchemaChange } from '../src/schema/diff';
import { convertTo, detectFormat, Loaded, switchFormat } from './formats';
import { fromHash, State, Target, toHash, View, VIEWS } from './state';
import { buildTree, countItems, filterTree, TreeItem } from './tree';

const MAX_VISIBLE = 2000;

const find = <T extends HTMLElement>(id: string): T =>
	document.getElementById(id) as T;

const result = find('result');
const typeInput = find<HTMLTextAreaElement>('type');
const afterInput = find<HTMLTextAreaElement>('after');
const fromSelect = find<HTMLSelectElement>('from');
const toSelect = find<HTMLSelectElement>('to');
const status = find('status');

let state: State = fromHash(location.hash);
let query = '';
let selectedPath: string | undefined;
let collapsed = new Set<string>();

type Child = Node | string | undefined;

/** Create an element. Text is always added as text, never as HTML. */
const element = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	attributes: Record<string, string> = {},
	...children: Array<Child>
): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	for (const [name, value] of Object.entries(attributes)) {
		node.setAttribute(name, value);
	}
	node.append(...children.filter((child): child is Node | string => !!child));
	return node;
};

const button = (
	attributes: Record<string, string>,
	onClick: () => void,
	...children: Array<Child>
): HTMLButtonElement => {
	const node = element('button', { type: 'button', ...attributes }, ...children);
	node.addEventListener('click', onClick);
	return node;
};

let statusTimer: ReturnType<typeof setTimeout> | undefined;
const announce = (text: string): void => {
	status.textContent = text;
	clearTimeout(statusTimer);
	statusTimer = setTimeout(() => (status.textContent = ''), 2500);
};

const copy = async (text: string, name: string): Promise<void> => {
	try {
		await navigator.clipboard.writeText(text);
		announce(`Copied ${name}`);
	} catch {
		announce('The browser didn’t allow copying. Select the text to copy it');
	}
};

const codeBlock = (text: string, name: string): HTMLElement =>
	element(
		'div',
		{ class: 'code' },
		element('pre', {}, text),
		button({ class: 'action' }, () => copy(text, name), 'Copy')
	);

const formatName = (format: InputFormat): string =>
	fromSelect.querySelector(`option[value="${format}"]`)?.textContent ?? format;

const showProblem = (
	input: HTMLTextAreaElement,
	error: Error | undefined
): void => {
	const box = find(`${input.id}-problem`);
	box.replaceChildren();
	box.hidden = !error;
	input.toggleAttribute('aria-invalid', !!error);
	if (!error) {
		return;
	}
	const format = detectFormat(input.value, state.from);
	if (format) {
		const name = formatName(format);
		box.append(
			`This looks like ${name}, not ${formatName(state.from)}. `,
			button({}, () => changeFormat(format), `Read it as ${name}`)
		);
		return;
	}
	if (!(error instanceof TypeParseError)) {
		box.append(error.message);
		return;
	}
	const { position, expected, found } = error;
	const text = input.value;
	box.append(
		`Expected ${expected} but found ${found}.`,
		element(
			'pre',
			{},
			position > 30 ? '…' : '',
			text.slice(Math.max(0, position - 30), position),
			element('mark', {}, text[position]?.trim() || '\u00a0'),
			text.slice(position + 1, position + 30)
		),
		button(
			{},
			() => {
				input.focus();
				input.setSelectionRange(position, position + 1);
			},
			'Go to this place'
		)
	);
};

const load = (input: HTMLTextAreaElement): Loaded | undefined => {
	if (!input.value.trim()) {
		showProblem(input, undefined);
		return undefined;
	}
	try {
		const loaded = importAny(input.value, state.from);
		showProblem(input, undefined);
		return loaded;
	} catch (error) {
		showProblem(input, error as Error);
		return undefined;
	}
};

const chevron = (): SVGElement => {
	const namespace = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(namespace, 'svg');
	svg.setAttribute('width', '10');
	svg.setAttribute('height', '10');
	svg.setAttribute('aria-hidden', 'true');
	const path = document.createElementNS(namespace, 'path');
	path.setAttribute('d', 'M2 1l6 4-6 4z');
	path.setAttribute('fill', 'currentColor');
	svg.append(path);
	return svg;
};

const renderItem = (
	item: TreeItem,
	budget: { left: number },
	refresh: (focusPath?: string) => void
): HTMLElement | undefined => {
	if (budget.left <= 0) {
		return undefined;
	}
	budget.left--;
	const isOpen = !collapsed.has(item.path) || query.trim() !== '';
	const row = element('div', { class: 'row' });
	if (item.children.length) {
		row.append(
			button(
				{
					class: 'toggle',
					'aria-expanded': String(isOpen),
					'aria-label': `Fields of ${item.name}`
				},
				() => {
					if (!collapsed.delete(item.path)) {
						collapsed.add(item.path);
					}
					refresh();
				},
				chevron()
			)
		);
	}
	const field = button(
		{
			class: 'field',
			'aria-pressed': String(item.path === selectedPath),
			'data-path': item.path
		},
		() => {
			selectedPath = item.path;
			if (item.path) {
				copy(item.path, item.path);
			}
			refresh(item.path);
		},
		element('span', { class: 'name' }, item.name),
		element(
			'span',
			{ class: 'type' },
			item.type + (item.required ? ', required' : '')
		),
		item.comment && element('span', { class: 'note' }, item.comment)
	);
	row.append(field);

	const children = isOpen
		? item.children
			.map((child: TreeItem) => renderItem(child, budget, refresh))
			.filter((child): child is HTMLElement => child !== undefined)
		: [];
	return element(
		'li',
		{},
		row,
		children.length ? element('ul', {}, ...children) : undefined
	);
};

const renderSelected = ({ type, dialect }: Loaded): HTMLElement => {
	if (selectedPath === undefined) {
		return element(
			'p',
			{ class: 'hint' },
			'Choose a field to copy its path and get a query for it.'
		);
	}
	let sql: HTMLElement;
	try {
		sql = codeBlock(
			unnestSql(type, selectedPath, {
				dialect,
				table: 'my_table',
				column: 'my_column'
			}),
			'the query'
		);
	} catch (error) {
		sql = element('p', { class: 'hint' }, (error as Error).message);
	}
	return element(
		'div',
		{},
		element('h2', {}, 'Path'),
		codeBlock(selectedPath || '(the whole column)', 'the path'),
		element('h2', {}, 'Query'),
		sql
	);
};

const renderExplore = (loaded: Loaded): void => {
	const root = buildTree(loaded.type, loaded.dialect);
	const total = countItems(root) - 1;
	const search = element('input', { type: 'search', id: 'search' });
	search.value = query;
	const count = element('span');
	const tree = element('ul', { class: 'tree' });
	const selected = element('div', { class: 'selected' });

	const refresh = (focusPath?: string): void => {
		const visible = filterTree(root, query);
		const budget = { left: MAX_VISIBLE };
		const focused = (document.activeElement as HTMLElement | null)?.closest('.row')
			?.querySelector<HTMLElement>('.field')?.dataset.path;
		const onToggle = document.activeElement?.classList.contains('toggle');
		const item = visible && renderItem(visible, budget, refresh);
		tree.replaceChildren(...(item ? [item] : []));
		tree.hidden = !item;
		count.textContent = !visible
			? 'No field matches'
			: budget.left <= 0
				? `Showing the first ${MAX_VISIBLE} of ${total} fields`
				: query.trim()
					? ''
					: `${total} field${total === 1 ? '' : 's'}`;
		selected.replaceChildren(renderSelected(loaded));

		// Rendering replaces the buttons, so keyboard focus has to be restored.
		const target = focusPath ?? focused;
		const newField = [...tree.querySelectorAll<HTMLElement>('.field')].find(
			({ dataset }) => dataset.path === target
		);
		if (target !== undefined && newField) {
			const toggle = newField.previousElementSibling as HTMLElement | null;
			(focusPath === undefined && onToggle && toggle ? toggle : newField).focus();
		}
	};
	search.addEventListener('input', () => {
		query = search.value;
		refresh();
	});

	result.replaceChildren(
		element(
			'div',
			{ class: 'search' },
			element('label', { for: 'search' }, 'Find a field'),
			search,
			count
		),
		tree,
		selected
	);
	refresh();
};

const describeChange = (change: SchemaChange): HTMLElement => {
	const { from = '', to = '' } = change;
	const code = (text: string) => element('code', {}, text);
	const details: Array<Child> = {
		added: ['Added as ', code(to)],
		removed: ['Removed. It was ', code(from)],
		type: ['Changed from ', code(from), ' to ', code(to)],
		nullability: [`Changed from ${from} to ${to}`],
		order: ['Fields are now in the order ', code(to)]
	}[change.change];
	return element(
		'li',
		{ class: change.breaking ? 'breaking' : 'safe' },
		element('code', { class: 'path' }, change.path || 'The whole column'),
		element('br'),
		element(
			'span',
			{ class: 'effect' },
			change.breaking ? 'Breaking. ' : 'Safe. '
		),
		...details
	);
};

const renderCompare = (before: Loaded, after: Loaded): void => {
	const changes = diff(before.type, after.type, { dialect: before.dialect });
	const sorted = [
		...changes.filter(({ breaking }) => breaking),
		...changes.filter(({ breaking }) => !breaking)
	];
	const breaking = changes.filter(change => change.breaking).length;
	const verdict = !changes.length
		? 'Nothing changed'
		: breaking
			? `${breaking} breaking change${breaking === 1 ? '' : 's'}`
			: 'No breaking changes';
	const hidden = sorted.length - MAX_VISIBLE;
	result.replaceChildren(
		element(
			'p',
			{ class: `verdict ${breaking ? 'breaking' : 'safe'}` },
			verdict
		),
		element(
			'ul',
			{ class: 'changes' },
			...sorted.slice(0, MAX_VISIBLE).map(describeChange)
		),
		hidden > 0
			? element('p', { class: 'hint' }, `${hidden} more changes aren’t shown`)
			: ''
	);
};

const renderConvert = (loaded: Loaded): void => {
	const name = toSelect.selectedOptions[0].text;
	try {
		const { text, warnings } = convertTo(loaded, state.to);
		result.replaceChildren(
			element(
				'div',
				{ class: 'output' },
				element('h2', {}, name),
				codeBlock(text.trimEnd(), 'the result'),
				warnings.length ? element('h2', {}, 'What gets lost') : undefined,
				warnings.length
					? element(
						'ul',
						{ class: 'warnings' },
						...warnings
							.slice(0, MAX_VISIBLE)
							.map((warning: string) => element('li', {}, warning))
					)
					: undefined
			)
		);
	} catch (error) {
		result.replaceChildren(
			element(
				'p',
				{ class: 'hint' },
				`This type can’t be written as ${name}. ${(error as Error).message}.`
			)
		);
	}
};

const render = (): void => {
	const { view } = state;
	document.body.className = view;
	find('after-input').hidden = view !== 'compare';
	find('to-label').hidden = view !== 'convert';
	find('type-label').textContent =
		view === 'compare' ? 'Old version' : 'Column type';
	for (const name of VIEWS) {
		const tab = find(`tab-${name}`);
		tab.setAttribute('aria-selected', String(name === view));
		tab.tabIndex = name === view ? 0 : -1;
	}
	result.setAttribute('aria-labelledby', `tab-${view}`);

	const loaded = load(typeInput);
	const after = view === 'compare' ? load(afterInput) : loaded;
	if (!loaded || !after) {
		result.replaceChildren(
			element(
				'p',
				{ class: 'hint' },
				typeInput.value.trim() && (view !== 'compare' || afterInput.value.trim())
					? 'Fix the marked place to see the result.'
					: 'Paste a column type to start.'
			)
		);
		return;
	}
	if (view === 'explore') {
		renderExplore(loaded);
	} else if (view === 'compare') {
		renderCompare(loaded, after);
	} else {
		renderConvert(loaded);
	}
};

const applyState = (next: State): void => {
	state = next;
	typeInput.value = state.type;
	afterInput.value = state.after;
	fromSelect.value = state.from;
	toSelect.value = state.to;
	resetTree();
	render();
};

const resetTree = (): void => {
	query = '';
	selectedPath = undefined;
	collapsed = new Set();
};

let inputTimer: ReturnType<typeof setTimeout> | undefined;
for (const input of [typeInput, afterInput]) {
	input.addEventListener('input', () => {
		state = { ...state, type: typeInput.value, after: afterInput.value };
		clearTimeout(inputTimer);
		inputTimer = setTimeout(() => {
			resetTree();
			render();
		}, 150);
	});
}
/** Where a rewritten text came from, so that switching again loses nothing. */
const origins = new Map<
	HTMLTextAreaElement,
	{ text: string; format: InputFormat; rewritten: string }
>();

const changeFormat = (format: InputFormat): void => {
	let rewritten = false;
	const lost = new Set<string>();
	for (const input of [typeInput, afterInput]) {
		const saved = origins.get(input);
		const origin =
			saved?.rewritten === input.value
				? saved
				: { text: input.value, format: state.from };
		const { text, warnings } = switchFormat(origin.text, origin.format, format);
		if (text === origin.text) {
			origins.delete(input);
		} else {
			origins.set(input, { ...origin, rewritten: text });
		}
		// The second text is visible only in the comparison.
		if (input === typeInput || state.view === 'compare') {
			rewritten = rewritten || text !== input.value;
			warnings.forEach((warning: string) => lost.add(warning));
		}
		input.value = text;
	}
	state = {
		...state,
		from: format,
		type: typeInput.value,
		after: afterInput.value
	};
	fromSelect.value = format;
	resetTree();
	render();
	if (rewritten) {
		announce(
			`Rewrote the type for ${formatName(format)}` +
				(lost.size ? `. ${[...lost][0]}` : '') +
				(lost.size > 1 ? `, and ${lost.size - 1} more differences` : '')
		);
	}
};
fromSelect.addEventListener('change', () =>
	changeFormat(fromSelect.value as InputFormat)
);
toSelect.addEventListener('change', () => {
	state = { ...state, to: toSelect.value as Target };
	render();
});

const tabs = VIEWS.map((view: View) => find(`tab-${view}`));
tabs.forEach((tab: HTMLElement, index: number) => {
	tab.addEventListener('click', () => {
		state = { ...state, view: VIEWS[index] };
		render();
	});
	tab.addEventListener('keydown', (event: KeyboardEvent) => {
		const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
		if (step) {
			const next = tabs[(index + step + tabs.length) % tabs.length];
			next.click();
			next.focus();
		}
	});
});

find('share').addEventListener('click', () => {
	history.replaceState(null, '', toHash(state));
	copy(location.href, 'a link to this type');
});
window.addEventListener('hashchange', () => applyState(fromHash(location.hash)));

applyState(state);
