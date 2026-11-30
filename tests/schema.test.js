'use strict';

const test = require('node:test');
const assert = require('node:assert');

const Schema = require('../lib/schema');

const TYPE = Schema.normalizeType({
	name: 'Something is broken',
	portalId: 'it',
	cid: 5,
	titleTemplate: '{{summary}} ({{system}})',
	priority: 'normal',
	fields: [
		{ label: 'Summary', type: 'text', required: true },
		{ key: 'system', label: 'System', type: 'select', required: true, options: [{ label: 'VPN' }, { label: 'Laptop' }] },
		{ key: 'impact', label: 'Impact', type: 'select', options: [{ label: 'Low', priority: 'low' }, { label: 'Blocking', priority: 'urgent' }] },
		{ key: 'os', label: 'OS', type: 'select', required: true, options: [{ label: 'macOS' }, { label: 'Windows' }], showIf: { field: 'system', equals: 'Laptop' } },
		{ key: 'details', label: 'Details', type: 'textarea' },
		{ key: 'asset', label: 'Asset tag', type: 'text', audience: 'agents' },
		{ key: 'count', label: 'Count', type: 'number', min: 1, max: 5 },
		{ key: 'when', label: 'When', type: 'date' },
		{ key: 'items', label: 'Items', type: 'multiselect', options: ['Mouse', 'Monitor'] },
		{ key: 'urgent', label: 'Urgent', type: 'checkbox' },
	],
});

test('normalizeType derives ids and keys, keeps option priorities', () => {
	assert.strictEqual(TYPE.id, 'something-is-broken');
	assert.strictEqual(TYPE.fields[0].key, 'summary');
	assert.deepStrictEqual(TYPE.fields[2].options[1], { label: 'Blocking', priority: 'urgent' });
	assert.deepStrictEqual(TYPE.fields[8].options.map(o => o.label), ['Mouse', 'Monitor']);
	assert.strictEqual(TYPE.visibility, 'public');
	assert.strictEqual(TYPE.fields[9].required, false, 'a checkbox is never required');
});

test('normalizeType rejects broken forms', () => {
	const base = { name: 'X', cid: 1, portalId: 'p', fields: [{ label: 'A', type: 'text' }] };
	assert.throws(() => Schema.normalizeType(Object.assign({}, base, { fields: [] })), /err-no-fields/);
	assert.throws(() => Schema.normalizeType(Object.assign({}, base, { cid: '' })), /err-type-category/);
	assert.throws(() => Schema.normalizeType(Object.assign({}, base, { fields: [{ label: 'A' }, { label: 'A' }] })), /err-duplicate-key/);
	assert.throws(() => Schema.normalizeType(Object.assign({}, base, { titleTemplate: '{{nope}}' })), /err-template-key/);
	assert.throws(() => Schema.normalizeType(Object.assign({}, base, { fields: [{ label: 'S', type: 'select', options: [] }] })), /err-field-options/);
	// a condition must point at an EARLIER field
	assert.throws(() => Schema.normalizeType(Object.assign({}, base, {
		fields: [{ label: 'A', showIf: { field: 'b', equals: 'x' } }, { label: 'B' }],
	})), /err-bad-condition/);
});

test('error arguments cannot split the translator on commas', () => {
	const t = Schema.normalizeType({ name: 'X', cid: 1, portalId: 'p', fields: [{ label: 'Name, please', type: 'text', required: true }] });
	assert.throws(() => Schema.validateValues(t, {}), (err) => {
		assert.match(err.message, /err-value-required, Name&#44; please\]\]/);
		return true;
	});
});

test('validateValues coerces, checks options and drops hidden fields', () => {
	const v = Schema.validateValues(TYPE, {
		summary: '  VPN drops  ', system: 'VPN', impact: 'Blocking', os: 'macOS', count: '3', items: ['Monitor', 'Mouse'], urgent: 'on', extra: 'ignored',
	});
	assert.deepStrictEqual(v, { summary: 'VPN drops', system: 'VPN', impact: 'Blocking', count: 3, items: ['Mouse', 'Monitor'], urgent: true });
	assert.ok(!('os' in v), 'os is hidden unless system = Laptop');
	assert.throws(() => Schema.validateValues(TYPE, { summary: 'x', system: 'Laptop' }), /err-value-required, OS/);
	assert.throws(() => Schema.validateValues(TYPE, { summary: 'x', system: 'Fax' }), /err-value-option/);
	assert.throws(() => Schema.validateValues(TYPE, { summary: 'x', system: 'VPN', count: 9 }), /err-value-max/);
	assert.throws(() => Schema.validateValues(TYPE, { summary: 'x', system: 'VPN', when: '31/12/2026' }), /err-value-date/);
	assert.throws(() => Schema.validateValues(TYPE, { system: 'VPN' }), /err-value-required, Summary/);
});

test('partial edits keep earlier answers and allow clearing', () => {
	const prev = { summary: 'A', system: 'VPN', asset: 'LT-1' };
	assert.deepStrictEqual(Schema.validateValues(TYPE, { asset: 'LT-2' }, { previous: prev, partial: true }), { summary: 'A', system: 'VPN', asset: 'LT-2' });
	assert.deepStrictEqual(Schema.validateValues(TYPE, { asset: null }, { previous: prev, partial: true }), { summary: 'A', system: 'VPN' });
});

test('priority is the highest any chosen option maps to', () => {
	assert.strictEqual(Schema.priorityFor(TYPE, { impact: 'Blocking' }), 'urgent');
	assert.strictEqual(Schema.priorityFor(TYPE, { impact: 'Low' }), 'normal', 'an option never lowers below the type default');
	assert.strictEqual(Schema.priorityFor(Object.assign({}, TYPE, { priority: 'low' }), { impact: 'Low' }), 'low');
});

test('title and body leave agent-only answers out', () => {
	const t = Object.assign({}, TYPE, { titleTemplate: '{{summary}} {{asset}} – {{key}}' });
	const values = { summary: 'VPN drops', system: 'VPN', details: 'Since Monday | always', asset: 'LT-99' };
	assert.strictEqual(Schema.renderTitle(t, values, { key: 'IT-7' }), 'VPN drops – IT-7');
	const body = Schema.renderBody(TYPE, values, { key: 'IT-7', portalName: 'IT Help' });
	assert.match(body, /^\| Request \| \*\*IT-7\*\* · Something is broken \|/);
	assert.match(body, /\| System \| VPN \|/);
	assert.match(body, /\*\*Details\*\*\n\nSince Monday \| always/);
	assert.ok(!body.includes('LT-99'), 'agent-only answer must not reach the topic');
	assert.ok(!body.includes('<'), 'no raw HTML (the markdown sanitizer would show it as text)');
});

test('describeValues hides agent-only answers unless asked', () => {
	const values = { summary: 'x', system: 'VPN', asset: 'LT-1', urgent: true };
	assert.deepStrictEqual(Schema.describeValues(TYPE, values).map(f => f.key), ['summary', 'system', 'urgent']);
	assert.deepStrictEqual(Schema.describeValues(TYPE, values, { includeAgents: true }).map(f => f.key), ['summary', 'system', 'asset', 'urgent']);
	assert.strictEqual(Schema.describeValues(TYPE, values).find(f => f.key === 'urgent').display, 'Yes');
	assert.ok(!('urgent' in Schema.validateValues(TYPE, { summary: 'x', system: 'VPN', urgent: false })), 'unticked is not stored');
});

test('JSON Schema mirrors the form', () => {
	const js = Schema.toJsonSchema(TYPE);
	assert.deepStrictEqual(js.required, ['summary', 'system'], 'conditional fields are not unconditionally required');
	assert.deepStrictEqual(js.properties.system.enum, ['VPN', 'Laptop']);
	assert.strictEqual(js.properties.items.type, 'array');
	assert.strictEqual(js.properties.count.maximum, 5);
	assert.strictEqual(js.properties.urgent.type, 'boolean');
	assert.match(js.properties.os.description, /Only asked when "system" is "Laptop"/);
	assert.strictEqual(js.additionalProperties, false);
});

test('portals get a key prefix', () => {
	assert.strictEqual(Schema.normalizePortal({ name: 'IT Help' }).keyPrefix, 'ITH');
	assert.strictEqual(Schema.normalizePortal({ name: 'People', keyPrefix: 'hr' }).keyPrefix, 'HR');
	assert.throws(() => Schema.normalizePortal({ name: 'X', keyPrefix: '1A' }), /err-portal-prefix/);
});
