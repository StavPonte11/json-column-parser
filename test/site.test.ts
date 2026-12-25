import { parseType } from '../src/index';
import { EXAMPLE, fromHash, State, toHash } from '../site/state';
import { buildTree, countItems, filterTree, TreeItem } from '../site/tree';

describe('playground links', () => {
	it('restore the shared state, with any characters in the type', () => {
		const state: State = {
			view: 'compare',
			from: 'spark',
			to: 'zod',
			type: 'struct<`a&b=#%+ שם`:int>\n',
			after: 'int'
		};
		expect(fromHash(toHash(state))).toEqual(state);
	});

	it('leave out the second type when it is not visible', () => {
		expect(toHash({ ...EXAMPLE, after: 'secret' })).not.toContain('secret');
	});

	it('fall back to valid values', () => {
		expect(fromHash('')).toEqual(EXAMPLE);
		expect(fromHash('#type=int&view=x&from=constructor&to=y')).toMatchObject({
			type: 'int',
			view: 'explore',
			from: 'hive',
			to: 'trino'
		});
	});
});

describe('playground tree', () => {
	const tree = buildTree(
		parseType('array<struct<a:array<array<struct<x:int comment \'note\'>>>,m:map<string,int>>>'),
		'hive'
	);
	const names = (item?: TreeItem): unknown =>
		item && [item.name, ...item.children.map(names)];

	it('shows lists without a level of their own', () => {
		expect(tree).toMatchObject({
			path: '[]',
			type: 'list of struct',
			children: [
				{
					path: '[].a[][]',
					type: 'list of list of struct',
					children: [{ path: '[].a[][].x', comment: 'note' }]
				},
				{ path: '[].m', type: 'map of string to int' }
			]
		});
		expect(countItems(tree)).toBe(4);
	});

	it('finds fields by name, type or comment, and keeps their parents', () => {
		expect(names(filterTree(tree, 'NOTE'))).toEqual(['column', ['a', ['x']]]);
		expect(names(filterTree(tree, 'map'))).toEqual(['column', ['m']]);
		expect(filterTree(tree, 'zzz')).toBeUndefined();
		expect(filterTree(tree, ' ')).toBe(tree);
	});
});
