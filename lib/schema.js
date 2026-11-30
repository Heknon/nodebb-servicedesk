'use strict';

// Request-type schemas: the "form template" a portal offers.
//
// Pure functions only (no NodeBB, no db) so the whole form contract — what a
// valid type looks like, what a valid submission looks like, how answers turn
// into a topic title/body, and the JSON Schema agents fill in — is unit-tested
// in isolation and shared by the HTTP API, the portal and the MCP tools.

const Schema = module.exports;

Schema.FIELD_TYPES = ['text', 'textarea', 'number', 'select', 'multiselect', 'checkbox', 'date', 'email', 'url'];
Schema.PRIORITIES = ['low', 'normal', 'high', 'urgent'];
Schema.VISIBILITIES = ['public', 'private'];
// Who may see a field's answer. `public`: in the topic body, like any post.
// `agents`: kept out of the topic; only the reporter and the people working the
// request see it (request panel, Shotef card/modal, API).
Schema.FIELD_AUDIENCES = ['public', 'agents'];

const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_FIELDS = 40;
const MAX_OPTIONS = 60;
const LIMITS = { text: 300, textarea: 20000, email: 254, url: 2000 };

function bad(message) {
	const err = new Error(message);
	err.status = 400;
	return err;
}

// Translator args are comma-separated: keep commas/brackets in labels from splitting them.
function arg(s) {
	return String(s).replace(/,/g, '&#44;').replace(/[[\]]/g, '');
}

function str(v, max) {
	const s = v == null ? '' : String(v).trim();
	return max ? s.slice(0, max) : s;
}

Schema.isId = id => typeof id === 'string' && ID_RE.test(id);

Schema.slugify = function (s) {
	return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 48) || '';
};

Schema.fieldKey = function (label) {
	const k = String(label || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
	const key = /^[a-z]/.test(k) ? k : `f_${k}`;
	return key.slice(0, 40);
};

// ---------------------------------------------------------------------------
// Type definitions
// ---------------------------------------------------------------------------

function normalizeOptions(raw) {
	const list = Array.isArray(raw) ? raw : String(raw || '').split('\n');
	const seen = new Set();
	const out = [];
	list.forEach((o) => {
		const label = str(typeof o === 'object' && o ? (o.label != null ? o.label : o.value) : o, 120);
		if (!label || seen.has(label)) return;
		seen.add(label);
		const opt = { label };
		const p = o && typeof o === 'object' ? str(o.priority) : '';
		if (Schema.PRIORITIES.includes(p)) opt.priority = p;
		out.push(opt);
	});
	return out.slice(0, MAX_OPTIONS);
}

Schema.normalizeField = function (raw, index) {
	if (!raw || typeof raw !== 'object') throw bad(`[[servicedesk:err-bad-field, ${arg(index + 1)}]]`);
	const label = str(raw.label, 120);
	if (!label) throw bad(`[[servicedesk:err-field-label, ${arg(index + 1)}]]`);
	const type = Schema.FIELD_TYPES.includes(raw.type) ? raw.type : 'text';
	const key = str(raw.key) || Schema.fieldKey(label);
	if (!KEY_RE.test(key)) throw bad(`[[servicedesk:err-field-key, ${arg(label)}]]`);
	const field = {
		key,
		type,
		label,
		help: str(raw.help, 500),
		placeholder: str(raw.placeholder, 200),
		required: !!raw.required && type !== 'checkbox',
		audience: Schema.FIELD_AUDIENCES.includes(raw.audience) ? raw.audience : 'public',
		onCard: !!raw.onCard,
	};
	if (type === 'select' || type === 'multiselect') {
		field.options = normalizeOptions(raw.options);
		if (!field.options.length) throw bad(`[[servicedesk:err-field-options, ${arg(label)}]]`);
	}
	if (type === 'number') {
		const min = raw.min === '' || raw.min == null ? null : Number(raw.min);
		const max = raw.max === '' || raw.max == null ? null : Number(raw.max);
		if (Number.isFinite(min)) field.min = min;
		if (Number.isFinite(max)) field.max = max;
	}
	if (raw.showIf && typeof raw.showIf === 'object' && str(raw.showIf.field)) {
		field.showIf = { field: str(raw.showIf.field), equals: str(raw.showIf.equals, 120) };
	}
	return field;
};

// Validate and canonicalize a request type coming from the ACP / API.
Schema.normalizeType = function (raw) {
	if (!raw || typeof raw !== 'object') throw bad('[[error:invalid-data]]');
	const name = str(raw.name, 120);
	if (!name) throw bad('[[servicedesk:err-type-name]]');
	const id = str(raw.id) || Schema.slugify(name);
	if (!Schema.isId(id)) throw bad('[[servicedesk:err-type-id]]');
	const cid = parseInt(raw.cid, 10);
	if (!cid) throw bad('[[servicedesk:err-type-category]]');

	const rawFields = Array.isArray(raw.fields) ? raw.fields : [];
	if (!rawFields.length) throw bad('[[servicedesk:err-no-fields]]');
	if (rawFields.length > MAX_FIELDS) throw bad('[[servicedesk:err-too-many-fields]]');
	const fields = rawFields.map(Schema.normalizeField);
	const keys = new Set();
	fields.forEach((f) => {
		if (keys.has(f.key)) throw bad(`[[servicedesk:err-duplicate-key, ${arg(f.key)}]]`);
		keys.add(f.key);
	});
	// A condition may only look at an earlier field, so the form can never loop.
	fields.forEach((f, i) => {
		if (!f.showIf) return;
		const target = fields.slice(0, i).find(g => g.key === f.showIf.field);
		if (!target) throw bad(`[[servicedesk:err-bad-condition, ${arg(f.label)}]]`);
	});

	const titleTemplate = str(raw.titleTemplate, 300) || `{{${fields[0].key}}}`;
	const unknown = Schema.templateKeys(titleTemplate).filter(k => !keys.has(k) && !TEMPLATE_BUILTINS.includes(k));
	if (unknown.length) throw bad(`[[servicedesk:err-template-key, ${arg(unknown[0])}]]`);

	const priority = Schema.PRIORITIES.includes(raw.priority) ? raw.priority : 'normal';
	const tags = (Array.isArray(raw.tags) ? raw.tags : String(raw.tags || '').split(','))
		.map(t => str(t, 40).toLowerCase()).filter(Boolean).slice(0, 5);

	return {
		id,
		portalId: str(raw.portalId),
		name,
		description: str(raw.description, 500),
		icon: /^fa-[a-z0-9-]+$/.test(str(raw.icon)) ? str(raw.icon) : 'fa-ticket',
		cid,
		visibility: Schema.VISIBILITIES.includes(raw.visibility) ? raw.visibility : 'public',
		teamId: str(raw.teamId, 64),
		priority,
		tags,
		titleTemplate,
		fields,
		deflect: raw.deflect === undefined ? true : !!raw.deflect,
		enabled: raw.enabled === undefined ? true : !!raw.enabled,
		order: parseInt(raw.order, 10) || 0,
	};
};

Schema.normalizePortal = function (raw) {
	if (!raw || typeof raw !== 'object') throw bad('[[error:invalid-data]]');
	const name = str(raw.name, 80);
	if (!name) throw bad('[[servicedesk:err-portal-name]]');
	const id = str(raw.id) || Schema.slugify(name);
	if (!Schema.isId(id)) throw bad('[[servicedesk:err-portal-id]]');
	const keyPrefix = (str(raw.keyPrefix) || name.replace(/[^A-Za-z]/g, '').slice(0, 3) || 'SD').toUpperCase();
	if (!/^[A-Z][A-Z0-9]{0,9}$/.test(keyPrefix)) throw bad('[[servicedesk:err-portal-prefix]]');
	const groups = (Array.isArray(raw.agentGroups) ? raw.agentGroups : String(raw.agentGroups || '').split(','))
		.map(g => str(g, 120)).filter(Boolean);
	return {
		id,
		name,
		description: str(raw.description, 500),
		icon: /^fa-[a-z0-9-]+$/.test(str(raw.icon)) ? str(raw.icon) : 'fa-life-ring',
		color: /^#[0-9a-fA-F]{6}$/.test(str(raw.color)) ? str(raw.color) : '#3b6fd8',
		keyPrefix,
		agentGroups: groups,
		order: parseInt(raw.order, 10) || 0,
	};
};

// ---------------------------------------------------------------------------
// Submissions
// ---------------------------------------------------------------------------

// Is a field shown given the answers so far? A field hidden by its condition is
// neither required nor stored.
Schema.isVisible = function (field, values, fieldsByKey) {
	if (!field.showIf) return true;
	const parent = fieldsByKey && fieldsByKey[field.showIf.field];
	if (parent && !Schema.isVisible(parent, values, fieldsByKey)) return false;
	const v = values[field.showIf.field];
	if (Array.isArray(v)) return v.includes(field.showIf.equals);
	if (typeof v === 'boolean') return String(v) === field.showIf.equals || (v && field.showIf.equals === 'yes');
	return String(v == null ? '' : v) === field.showIf.equals;
};

function isEmpty(v) {
	return v == null || v === '' || (Array.isArray(v) && !v.length);
}

function coerce(field, v) {
	const label = field.label;
	switch (field.type) {
		case 'checkbox':
			return v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';
		case 'number': {
			if (isEmpty(v)) return null;
			const n = Number(v);
			if (!Number.isFinite(n)) throw bad(`[[servicedesk:err-value-number, ${arg(label)}]]`);
			if (field.min != null && n < field.min) throw bad(`[[servicedesk:err-value-min, ${arg(label)}, ${arg(field.min)}]]`);
			if (field.max != null && n > field.max) throw bad(`[[servicedesk:err-value-max, ${arg(label)}, ${arg(field.max)}]]`);
			return n;
		}
		case 'select': {
			if (isEmpty(v)) return null;
			const s = str(v);
			if (!field.options.some(o => o.label === s)) throw bad(`[[servicedesk:err-value-option, ${arg(label)}]]`);
			return s;
		}
		case 'multiselect': {
			if (isEmpty(v)) return [];
			const list = (Array.isArray(v) ? v : [v]).map(x => str(x));
			const allowed = new Set(field.options.map(o => o.label));
			if (list.some(x => !allowed.has(x))) throw bad(`[[servicedesk:err-value-option, ${arg(label)}]]`);
			return field.options.map(o => o.label).filter(o => list.includes(o));
		}
		case 'date': {
			if (isEmpty(v)) return null;
			const s = str(v);
			if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw bad(`[[servicedesk:err-value-date, ${arg(label)}]]`);
			return s;
		}
		case 'email': {
			if (isEmpty(v)) return null;
			const s = str(v, LIMITS.email);
			if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw bad(`[[servicedesk:err-value-email, ${arg(label)}]]`);
			return s;
		}
		case 'url': {
			if (isEmpty(v)) return null;
			const s = str(v, LIMITS.url);
			if (!/^https?:\/\/[^\s]+$/i.test(s)) throw bad(`[[servicedesk:err-value-url, ${arg(label)}]]`);
			return s;
		}
		case 'textarea':
			return isEmpty(v) ? null : String(v).replace(/\r\n/g, '\n').trim().slice(0, LIMITS.textarea) || null;
		default:
			return isEmpty(v) ? null : str(v, LIMITS.text) || null;
	}
}

// Validate answers against a type. Returns only the answers of visible fields,
// coerced to their canonical types. `partial` (field edits after submission)
// keeps previous answers for fields not in `input`.
Schema.validateValues = function (type, input, { previous, partial } = {}) {
	const src = Object.assign({}, partial ? (previous || {}) : {}, input || {});
	const byKey = {};
	type.fields.forEach((f) => { byKey[f.key] = f; });
	const out = {};
	// Coerce first (in order), then check visibility against coerced answers.
	type.fields.forEach((f) => { out[f.key] = coerce(f, src[f.key]); });
	const values = {};
	type.fields.forEach((f) => {
		if (!Schema.isVisible(f, out, byKey)) return;
		const v = out[f.key];
		if (f.required && (isEmpty(v) || v === false)) throw bad(`[[servicedesk:err-value-required, ${arg(f.label)}]]`);
		// An unticked checkbox is "no answer": it isn't stored or rendered.
		if (!isEmpty(v) && v !== false) values[f.key] = v;
	});
	return values;
};

// ---------------------------------------------------------------------------
// Rendering answers into a topic
// ---------------------------------------------------------------------------

const TEMPLATE_BUILTINS = ['type', 'portal', 'key', 'user'];

Schema.templateKeys = function (tpl) {
	const keys = [];
	String(tpl || '').replace(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g, (m, k) => { keys.push(k); return m; });
	return keys;
};

Schema.displayValue = function (field, v) {
	if (isEmpty(v)) return '';
	if (field && field.type === 'checkbox') return v ? 'Yes' : 'No';
	if (Array.isArray(v)) return v.join(', ');
	return String(v);
};

Schema.renderTitle = function (type, values, ctx = {}) {
	const byKey = {};
	type.fields.forEach((f) => { byKey[f.key] = f; });
	const title = String(type.titleTemplate || '').replace(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g, (m, k) => {
		if (k === 'type') return type.name;
		if (k === 'portal') return ctx.portalName || '';
		if (k === 'key') return ctx.key || '';
		if (k === 'user') return ctx.username || '';
		// An agent-only answer never goes into the public title.
		if (byKey[k] && byKey[k].audience === 'agents') return '';
		return Schema.displayValue(byKey[k], values[k]).replace(/\s+/g, ' ');
	}).replace(/\s+/g, ' ').replace(/\s*[-–:·|]\s*$/, '').trim();
	return (title || `${type.name} request`).slice(0, 255);
};

function mdCell(s) {
	return String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n+/g, ' ');
}

// The first post: readable on its own (forum, search hit, email, chat excerpt).
// Agent-only answers are left out; the structured copy stays authoritative.
Schema.renderBody = function (type, values, ctx = {}) {
	const rows = [];
	const sections = [];
	type.fields.forEach((f) => {
		if (f.audience === 'agents') return;
		const v = values[f.key];
		if (isEmpty(v)) return;
		if (f.type === 'textarea') sections.push(`**${f.label}**\n\n${v}`);
		else rows.push(`| ${mdCell(f.label)} | ${mdCell(Schema.displayValue(f, v))} |`);
	});
	const out = [];
	const head = `| Request | ${mdCell(ctx.key ? `**${ctx.key}** · ${type.name}` : type.name)} |\n| --- | --- |`;
	out.push(rows.length ? `${head}\n${rows.join('\n')}` : head);
	if (sections.length) out.push(sections.join('\n\n'));
	out.push(`*Submitted through the ${ctx.portalName ? `${ctx.portalName} ` : ''}service desk.*`);
	return out.join('\n\n');
};

// Priority: the highest one any chosen option maps to, else the type default.
Schema.priorityFor = function (type, values) {
	let best = Schema.PRIORITIES.indexOf(type.priority || 'normal');
	type.fields.forEach((f) => {
		if (!f.options) return;
		const chosen = [].concat(values[f.key] == null ? [] : values[f.key]);
		f.options.forEach((o) => {
			if (o.priority && chosen.includes(o.label)) best = Math.max(best, Schema.PRIORITIES.indexOf(o.priority));
		});
	});
	return Schema.PRIORITIES[Math.max(0, best)];
};

// Fields as a viewer may see them: [{ key, label, value, display, audience }].
Schema.describeValues = function (type, values, { includeAgents } = {}) {
	return type.fields
		.filter(f => includeAgents || f.audience !== 'agents')
		.filter(f => !isEmpty(values[f.key]))
		.map(f => ({
			key: f.key,
			label: f.label,
			type: f.type,
			value: values[f.key],
			display: Schema.displayValue(f, values[f.key]),
			audience: f.audience,
			onCard: !!f.onCard,
		}));
};

// ---------------------------------------------------------------------------
// JSON Schema, for API clients and MCP agents
// ---------------------------------------------------------------------------

Schema.toJsonSchema = function (type) {
	const properties = {};
	const required = [];
	type.fields.forEach((f) => {
		const p = { title: f.label };
		const notes = [];
		if (f.help) notes.push(f.help);
		if (f.showIf) notes.push(`Only asked when "${f.showIf.field}" is "${f.showIf.equals}".`);
		if (f.audience === 'agents') notes.push('Seen only by the reporter and the support team.');
		switch (f.type) {
			case 'number':
				p.type = 'number';
				if (f.min != null) p.minimum = f.min;
				if (f.max != null) p.maximum = f.max;
				break;
			case 'checkbox': p.type = 'boolean'; break;
			case 'select': p.type = 'string'; p.enum = f.options.map(o => o.label); break;
			case 'multiselect':
				p.type = 'array';
				p.items = { type: 'string', enum: f.options.map(o => o.label) };
				p.uniqueItems = true;
				break;
			case 'date': p.type = 'string'; p.format = 'date'; break;
			case 'email': p.type = 'string'; p.format = 'email'; break;
			case 'url': p.type = 'string'; p.format = 'uri'; break;
			case 'textarea': p.type = 'string'; notes.push('Markdown.'); break;
			default: p.type = 'string';
		}
		if (notes.length) p.description = notes.join(' ');
		properties[f.key] = p;
		if (f.required && !f.showIf) required.push(f.key);
	});
	return { type: 'object', properties, required, additionalProperties: false };
};
