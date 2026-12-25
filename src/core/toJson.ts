import { JSONObject, JSONType } from '../../common/types/type.common';
import { Field, TypeNode } from './types';

/**
 * Convert a type tree to compact JSON: structs become objects and arrays
 * become one-element arrays. Comments and nullability are left out.
 * @throws Error when a struct has duplicate or missing field names, because
 * an object can't represent them
 */
export const toJson = (type: TypeNode): JSONType => {
	switch (type.kind) {
	case 'primitive': {
		// The precision goes after the first word: timestamp(3) with time zone.
		const [first, ...rest] = type.name.split(' ');
		const params = type.params.length ? `(${type.params.join(',')})` : '';
		return [first + params, ...rest].join(' ');
	}
	case 'array':
		return [toJson(type.element)];
	case 'map':
		return { $map: { key: toJson(type.key), value: toJson(type.value) } };
	case 'union':
		return {
			$union: type.members.every(({ name }) => name !== undefined)
				? fieldsToJson(type.members)
				: type.members.map((member: Field) => toJson(member.type))
		};
	case 'struct':
		return fieldsToJson(type.fields);
	}
};

const fieldsToJson = (fields: Array<Field>): JSONObject => {
	const result: JSONObject = {};

	for (const { name, type } of fields) {
		if (name === undefined) {
			throw new Error('Cannot convert a struct field without a name to JSON');
		}
		if (Object.prototype.hasOwnProperty.call(result, name)) {
			throw new Error(`Duplicate field name "${name}" cannot be kept in JSON`);
		}
		// Plain assignment would not create a "__proto__" key.
		Object.defineProperty(result, name, {
			value: toJson(type),
			configurable: true,
			enumerable: true,
			writable: true
		});
	}

	return result;
};
