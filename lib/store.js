'use strict';

// Persistence, through NodeBB's db abstraction (Redis / Mongo / Postgres).
//
//   servicedesk:portals                zset  portalId (score = order)
//   servicedesk:portal:<id>            hash  portal (agentGroups JSON)
//   servicedesk:types                  zset  typeId (score = order)
//   servicedesk:type:<id>              hash  type (fields/tags JSON), version
//   servicedesk:type:<id>:v<n>         hash  frozen copy of version n (old requests render against it)
//   servicedesk:request:<tid>          hash  { tid, typeId, version, portalId, key, values JSON, reporterUid, createdAt, updatedAt }
//   servicedesk:requests               zset  tid (score = createdAt)
//   servicedesk:requests:uid:<uid>     zset  tid (score = createdAt) — "My requests"
//   servicedesk:requests:type:<id>     zset  tid
//   servicedesk:key:<KEY-n>            string-ish hash { tid } — key lookup
//   servicedesk:portal:<id>:seq        hash  { n } — per-portal key counter

const nbb = require('./nbb');
const Schema = require('./schema');

const db = nbb('./src/database');

const Store = module.exports;

function parseJSON(s, fallback) {
	if (s == null || s === '') return fallback;
	if (typeof s !== 'string') return s;
	try { return JSON.parse(s); } catch (e) { return fallback; }
}

// Bumped on every portal/type write so in-memory caches (privacy) drop stale views.
let generation = 0;
const listeners = [];
Store.onChange = (fn) => { listeners.push(fn); };
function changed() {
	generation += 1;
	listeners.forEach((fn) => { try { fn(generation); } catch (e) { /* ignore */ } });
}
Store.generation = () => generation;

// ---------------------------------------------------------------------------
// Portals
// ---------------------------------------------------------------------------

function decodePortal(h) {
	if (!h || !h.id) return null;
	return {
		id: h.id,
		name: h.name || h.id,
		description: h.description || '',
		icon: h.icon || 'fa-life-ring',
		color: h.color || '#3b6fd8',
		keyPrefix: h.keyPrefix || 'SD',
		agentGroups: parseJSON(h.agentGroups, []),
		order: parseInt(h.order, 10) || 0,
	};
}

Store.getPortals = async function () {
	const ids = await db.getSortedSetRange('servicedesk:portals', 0, -1);
	if (!ids.length) return [];
	const rows = await db.getObjects(ids.map(id => `servicedesk:portal:${id}`));
	return rows.map(decodePortal).filter(Boolean);
};

Store.getPortal = async function (id) {
	if (!Schema.isId(String(id || ''))) return null;
	return decodePortal(await db.getObject(`servicedesk:portal:${id}`));
};

Store.savePortal = async function (raw) {
	const p = Schema.normalizePortal(raw);
	await db.setObject(`servicedesk:portal:${p.id}`, Object.assign({}, p, { agentGroups: JSON.stringify(p.agentGroups) }));
	await db.sortedSetAdd('servicedesk:portals', p.order, p.id);
	changed();
	return p;
};

Store.deletePortal = async function (id) {
	const types = (await Store.getTypes()).filter(t => t.portalId === id);
	if (types.length) {
		const err = new Error('[[servicedesk:err-portal-has-types]]');
		err.status = 409;
		throw err;
	}
	await db.delete(`servicedesk:portal:${id}`);
	await db.sortedSetRemove('servicedesk:portals', id);
	changed();
};

// ---------------------------------------------------------------------------
// Request types
// ---------------------------------------------------------------------------

function decodeType(h) {
	if (!h || !h.id) return null;
	return {
		id: h.id,
		portalId: h.portalId || '',
		name: h.name || h.id,
		description: h.description || '',
		icon: h.icon || 'fa-ticket',
		cid: parseInt(h.cid, 10) || 0,
		visibility: h.visibility === 'private' ? 'private' : 'public',
		teamId: h.teamId || '',
		priority: h.priority || 'normal',
		tags: parseJSON(h.tags, []),
		titleTemplate: h.titleTemplate || '',
		fields: parseJSON(h.fields, []),
		deflect: String(h.deflect) !== '0',
		enabled: String(h.enabled) !== '0',
		order: parseInt(h.order, 10) || 0,
		version: parseInt(h.version, 10) || 1,
	};
}

function encodeType(t) {
	return Object.assign({}, t, {
		tags: JSON.stringify(t.tags || []),
		fields: JSON.stringify(t.fields || []),
		deflect: t.deflect ? 1 : 0,
		enabled: t.enabled ? 1 : 0,
	});
}

Store.getTypes = async function () {
	const ids = await db.getSortedSetRange('servicedesk:types', 0, -1);
	if (!ids.length) return [];
	const rows = await db.getObjects(ids.map(id => `servicedesk:type:${id}`));
	return rows.map(decodeType).filter(Boolean);
};

Store.getType = async function (id, version) {
	if (!Schema.isId(String(id || ''))) return null;
	const current = decodeType(await db.getObject(`servicedesk:type:${id}`));
	if (!current || !version || parseInt(version, 10) === current.version) return current;
	const frozen = decodeType(await db.getObject(`servicedesk:type:${id}:v${parseInt(version, 10)}`));
	return frozen || current;
};

// Saving a changed form bumps its version and freezes the previous one, so
// requests filed against the old form still render their answers correctly.
Store.saveType = async function (raw) {
	const t = Schema.normalizeType(raw);
	if (!t.portalId || !await Store.getPortal(t.portalId)) {
		const err = new Error('[[servicedesk:err-type-portal]]');
		err.status = 400;
		throw err;
	}
	const prev = await Store.getType(t.id);
	let version = 1;
	if (prev) {
		version = prev.version;
		const formChanged = JSON.stringify(prev.fields) !== JSON.stringify(t.fields) ||
			prev.titleTemplate !== t.titleTemplate;
		if (formChanged) {
			await db.setObject(`servicedesk:type:${t.id}:v${prev.version}`, encodeType(prev));
			version = prev.version + 1;
		}
	}
	t.version = version;
	await db.setObject(`servicedesk:type:${t.id}`, encodeType(t));
	await db.sortedSetAdd('servicedesk:types', t.order, t.id);
	changed();
	return Object.assign({}, t);
};

Store.deleteType = async function (id) {
	// Requests keep their own copy of the answers; their type disappears from the
	// portal and renders against the last frozen version if one exists.
	const t = await Store.getType(id);
	if (t) await db.setObject(`servicedesk:type:${id}:v${t.version}`, encodeType(t));
	await db.delete(`servicedesk:type:${id}`);
	await db.sortedSetRemove('servicedesk:types', id);
	changed();
};

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

function decodeRequest(h) {
	if (!h || !h.tid) return null;
	return {
		tid: parseInt(h.tid, 10),
		typeId: h.typeId,
		version: parseInt(h.version, 10) || 1,
		portalId: h.portalId || '',
		key: h.key || '',
		values: parseJSON(h.values, {}),
		reporterUid: parseInt(h.reporterUid, 10) || 0,
		private: String(h.private) === '1',
		createdAt: parseInt(h.createdAt, 10) || 0,
		updatedAt: parseInt(h.updatedAt, 10) || 0,
	};
}

Store.nextKey = async function (portal) {
	const n = await db.incrObjectField(`servicedesk:portal:${portal.id}:seq`, 'n');
	return `${portal.keyPrefix}-${n}`;
};

Store.saveRequest = async function (r) {
	const now = Date.now();
	const row = {
		tid: r.tid,
		typeId: r.typeId,
		version: r.version,
		portalId: r.portalId,
		key: r.key,
		values: JSON.stringify(r.values || {}),
		reporterUid: r.reporterUid,
		private: r.private ? 1 : 0,
		createdAt: r.createdAt || now,
		updatedAt: now,
	};
	await db.setObject(`servicedesk:request:${r.tid}`, row);
	await Promise.all([
		db.sortedSetAdd('servicedesk:requests', row.createdAt, r.tid),
		db.sortedSetAdd(`servicedesk:requests:uid:${r.reporterUid}`, row.createdAt, r.tid),
		db.sortedSetAdd(`servicedesk:requests:type:${r.typeId}`, row.createdAt, r.tid),
		r.key ? db.setObject(`servicedesk:key:${r.key}`, { tid: r.tid }) : null,
	]);
	return decodeRequest(row);
};

Store.updateValues = async function (tid, values) {
	await db.setObject(`servicedesk:request:${tid}`, { values: JSON.stringify(values), updatedAt: Date.now() });
};

Store.getRequest = async function (tid) {
	tid = parseInt(tid, 10);
	if (!tid) return null;
	return decodeRequest(await db.getObject(`servicedesk:request:${tid}`));
};

Store.getRequests = async function (tids) {
	const list = (tids || []).map(t => parseInt(t, 10)).filter(Boolean);
	if (!list.length) return [];
	const rows = await db.getObjects(list.map(t => `servicedesk:request:${t}`));
	return rows.map(decodeRequest);
};

Store.tidForKey = async function (key) {
	if (!/^[A-Z][A-Z0-9]{0,9}-\d+$/.test(String(key || ''))) return 0;
	return parseInt(await db.getObjectField(`servicedesk:key:${key}`, 'tid'), 10) || 0;
};

Store.requestTidsFor = async function (uid, start = 0, stop = 49) {
	return (await db.getSortedSetRevRange(`servicedesk:requests:uid:${uid}`, start, stop)).map(Number);
};

Store.countFor = async function (uid) {
	return db.sortedSetCard(`servicedesk:requests:uid:${uid}`);
};

Store.removeRequest = async function (tid) {
	const r = await Store.getRequest(tid);
	if (!r) return;
	await Promise.all([
		db.delete(`servicedesk:request:${tid}`),
		db.sortedSetRemove('servicedesk:requests', tid),
		db.sortedSetRemove(`servicedesk:requests:uid:${r.reporterUid}`, tid),
		db.sortedSetRemove(`servicedesk:requests:type:${r.typeId}`, tid),
		r.key ? db.delete(`servicedesk:key:${r.key}`) : null,
	]);
};
