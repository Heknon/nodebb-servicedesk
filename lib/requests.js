'use strict';

// Requests: a submitted form becomes a real forum topic (so Shotef, the chat
// bridge, search and MCP all see it) plus a structured copy of the answers.

const nbb = require('./nbb');
const Schema = require('./schema');
const Store = require('./store');
const Privacy = require('./privacy');
const Integration = require('./integration');

const winston = nbb('winston');
const validator = nbb('validator');
const topics = nbb('./src/topics');
const posts = nbb('./src/posts');
const user = nbb('./src/user');
const categories = nbb('./src/categories');
const privileges = nbb('./src/privileges');
const notifications = nbb('./src/notifications');

const Requests = module.exports;

function fail(message, status) {
	const err = new Error(message);
	err.status = status;
	return err;
}

function requireUser(uid) {
	if (!(parseInt(uid, 10) > 0)) throw fail('[[error:not-logged-in]]', 401);
}

// Portals and the request types `uid` can open in them.
Requests.catalog = async function (uid, { portalId } = {}) {
	const [portals, types] = await Promise.all([Store.getPortals(), Store.getTypes()]);
	const enabled = types.filter(t => t.enabled);
	const cids = [...new Set(enabled.map(t => t.cid))];
	const canCreate = cids.length ? await privileges.categories.isUserAllowedTo('topics:create', cids, parseInt(uid, 10) || 0) : [];
	const isAdmin = parseInt(uid, 10) > 0 && await user.isAdministrator(uid);
	const allowed = {};
	cids.forEach((cid, i) => { allowed[cid] = !!canCreate[i] || isAdmin; });
	const loggedIn = parseInt(uid, 10) > 0;
	return portals
		.filter(p => !portalId || p.id === portalId)
		.map(p => Object.assign({}, p, {
			types: enabled
				.filter(t => t.portalId === p.id && (allowed[t.cid] || !loggedIn))
				.map(t => publicType(t)),
		}))
		.filter(p => p.types.length || portalId);
};

function publicType(t) {
	return {
		id: t.id,
		portalId: t.portalId,
		name: t.name,
		description: t.description,
		icon: t.icon,
		visibility: t.visibility,
		deflect: t.deflect,
		fieldCount: t.fields.length,
	};
}

// The full form of one type (the portal form page, the API, MCP).
Requests.form = async function (uid, typeId) {
	const t = await Store.getType(typeId);
	if (!t || !t.enabled) throw fail('[[servicedesk:err-no-type]]', 404);
	const portal = await Store.getPortal(t.portalId);
	const can = parseInt(uid, 10) > 0 && (await privileges.categories.can('topics:create', t.cid, uid));
	const [cat] = await categories.getCategoriesFields([t.cid], ['cid', 'name', 'slug']);
	return {
		type: {
			id: t.id,
			name: t.name,
			description: t.description,
			icon: t.icon,
			visibility: t.visibility,
			deflect: t.deflect,
			fields: t.fields,
			version: t.version,
			jsonSchema: Schema.toJsonSchema(t),
		},
		portal: portal && { id: portal.id, name: portal.name, icon: portal.icon, color: portal.color, keyPrefix: portal.keyPrefix },
		category: cat && cat.cid ? { cid: cat.cid, name: validator.unescape(String(cat.name || '')), slug: cat.slug } : null,
		canSubmit: !!can,
	};
};

Requests.submit = async function (uid, { typeId, values } = {}) {
	requireUser(uid);
	const t = await Store.getType(typeId);
	if (!t || !t.enabled) throw fail('[[servicedesk:err-no-type]]', 404);
	const portal = await Store.getPortal(t.portalId);
	if (!portal) throw fail('[[servicedesk:err-no-type]]', 404);
	if (!await privileges.categories.can('topics:create', t.cid, uid)) throw fail('[[error:no-privileges]]', 403);
	const clean = Schema.validateValues(t, values || {});
	const username = await user.getUserField(uid, 'username');
	const key = await Store.nextKey(portal);
	const ctx = { key, portalName: portal.name, username };
	const title = Schema.renderTitle(t, clean, ctx);
	const content = Schema.renderBody(t, clean, ctx);
	const priority = Schema.priorityFor(t, clean);

	// The request's routing rides on the topic hash (written in filter:topic.create)
	// so Shotef's enqueue — which runs off action:topic.save, before topics.post
	// returns — can already read it.
	const result = await topics.post({
		uid,
		cid: t.cid,
		title,
		content,
		servicedesk: { typeId: t.id, key, priority, teamId: t.teamId },
	});
	const tid = result.topicData.tid;
	await Store.saveRequest({
		tid,
		typeId: t.id,
		version: t.version,
		portalId: portal.id,
		key,
		values: clean,
		reporterUid: parseInt(uid, 10),
		private: t.visibility === 'private',
	});
	if (t.tags.length) {
		try { await topics.updateTopicTags(tid, t.tags); } catch (err) { winston.warn(`[servicedesk] tags on ${tid}: ${err.message}`); }
	}
	await notifyReceived(uid, tid, key, title);
	return { tid, key, slug: result.topicData.slug, title, private: t.visibility === 'private', priority };
};

// Copy the request's routing onto the topic hash as it is created.
Requests.onTopicCreate = async function (data) {
	const sd = data && data.data && data.data.servicedesk;
	if (sd && data.topic) {
		data.topic.sdType = sd.typeId;
		data.topic.sdKey = sd.key;
		data.topic.sdPriority = sd.priority;
		if (sd.teamId) data.topic.sdTeam = sd.teamId;
	}
	return data;
};

async function notifyReceived(uid, tid, key, title) {
	try {
		const n = await notifications.create({
			type: 'servicedesk',
			bodyShort: `[[servicedesk:notif-received, ${key}, ${validator.escape(String(title))}]]`,
			path: `/topic/${tid}`,
			nid: `servicedesk:received:${tid}`,
			tid,
			from: uid,
		});
		if (n) await notifications.push(n, [uid]);
	} catch (err) {
		winston.warn(`[servicedesk] notify ${tid}: ${err.message}`);
	}
}

// One request as `uid` may see it, or null when it is not a request / not visible.
Requests.get = async function (uid, tid) {
	const r = await Store.getRequest(tid);
	if (!r) return null;
	if (!await privileges.topics.canRead(tid, uid)) throw fail('[[error:no-privileges]]', 403);
	const [t, portal, topic] = await Promise.all([
		Store.getType(r.typeId, r.version),
		Store.getPortal(r.portalId),
		topics.getTopicFields(tid, ['tid', 'cid', 'uid', 'title', 'slug', 'locked']),
	]);
	const isAgent = await Privacy.isAgent(uid, topic.cid);
	const isReporter = parseInt(uid, 10) === r.reporterUid;
	const type = t || { id: r.typeId, name: r.typeId, fields: [] };
	const status = (await Integration.statuses([r.tid]))[r.tid] || null;
	const closed = !!(status && status.stage === 'closed');
	const reporter = (await user.getUsersFields([r.reporterUid], ['uid', 'username', 'userslug', 'picture']))[0];
	return {
		tid: r.tid,
		key: r.key,
		title: validator.unescape(String(topic.title || '')),
		slug: topic.slug,
		private: r.private,
		createdAt: r.createdAt,
		updatedAt: r.updatedAt,
		reporter,
		type: { id: type.id, name: type.name, icon: type.icon || 'fa-ticket', version: r.version },
		portal: portal && { id: portal.id, name: portal.name, color: portal.color, icon: portal.icon },
		status,
		fields: Schema.describeValues(type, r.values, { includeAgents: isAgent || isReporter }),
		values: (isAgent || isReporter) ? r.values : undefined,
		form: (isAgent || isReporter) ? type.fields : undefined,
		viewer: { isAgent, isReporter },
		canEdit: isAgent || (isReporter && !closed && !parseInt(topic.locked, 10)),
	};
};

// Edit answers after submission: the reporter (while open) or an agent. The
// first post is re-rendered so the forum copy never goes stale.
Requests.updateFields = async function (uid, tid, values) {
	requireUser(uid);
	const view = await Requests.get(uid, tid);
	if (!view) throw fail('[[servicedesk:err-not-a-request]]', 404);
	if (!view.canEdit) throw fail('[[error:no-privileges]]', 403);
	const r = await Store.getRequest(tid);
	const t = await Store.getType(r.typeId, r.version);
	if (!t) throw fail('[[servicedesk:err-no-type]]', 404);
	const clean = Schema.validateValues(t, values || {}, { previous: r.values, partial: true });
	await Store.updateValues(tid, clean);
	const portal = await Store.getPortal(r.portalId);
	const username = await user.getUserField(r.reporterUid, 'username');
	const ctx = { key: r.key, portalName: portal ? portal.name : '', username };
	const mainPid = await topics.getTopicField(tid, 'mainPid');
	const changedKeys = t.fields.filter(f => JSON.stringify(r.values[f.key]) !== JSON.stringify(clean[f.key])).map(f => f.label);
	await posts.edit({
		uid,
		pid: mainPid,
		title: Schema.renderTitle(t, clean, ctx),
		content: Schema.renderBody(t, clean, ctx),
		req: { ip: '127.0.0.1' },
	});
	await Integration.noteFieldChange(tid, uid, changedKeys);
	return Requests.get(uid, tid);
};

Requests.mine = async function (uid, { start = 0, stop = 49 } = {}) {
	requireUser(uid);
	const tids = await Store.requestTidsFor(uid, start, stop);
	const [reqs, rows, statuses, types, portals] = await Promise.all([
		Store.getRequests(tids),
		topics.getTopicsFields(tids, ['tid', 'title', 'slug', 'postcount', 'lastposttime', 'deleted']),
		Integration.statuses(tids),
		Store.getTypes(),
		Store.getPortals(),
	]);
	const typeById = {};
	types.forEach((t) => { typeById[t.id] = t; });
	const portalById = {};
	portals.forEach((p) => { portalById[p.id] = p; });
	return reqs.map((r, i) => {
		if (!r || !rows[i] || !rows[i].tid || parseInt(rows[i].deleted, 10)) return null;
		const t = typeById[r.typeId];
		const p = portalById[r.portalId];
		return {
			tid: r.tid,
			key: r.key,
			title: validator.unescape(String(rows[i].title || '')),
			slug: rows[i].slug,
			type: t ? { id: t.id, name: t.name, icon: t.icon } : { id: r.typeId, name: r.typeId, icon: 'fa-ticket' },
			portal: p ? { id: p.id, name: p.name, color: p.color } : null,
			private: r.private,
			replies: Math.max(0, (parseInt(rows[i].postcount, 10) || 1) - 1),
			createdAt: r.createdAt,
			lastActivity: parseInt(rows[i].lastposttime, 10) || r.updatedAt,
			status: statuses[r.tid] || null,
		};
	}).filter(Boolean);
};

// "Before you ask": existing topics that may already answer the request.
Requests.suggest = async function (uid, q) {
	const query = String(q || '').trim().slice(0, 200);
	if (query.length < 3) return [];
	let search;
	try { search = nbb('./src/search'); } catch (e) { return []; }
	try {
		const res = await search.search({
			query,
			searchIn: 'titlesposts',
			matchWords: 'any',
			uid: parseInt(uid, 10) || 0,
			paginate: false,
			sortBy: 'relevance',
			itemsPerPage: 20,
		});
		const seen = new Set();
		const out = [];
		(res.posts || []).forEach((p) => {
			const tp = p && p.topic;
			if (!tp || seen.has(tp.tid) || out.length >= 5) return;
			seen.add(tp.tid);
			out.push({
				tid: tp.tid,
				title: validator.unescape(String(tp.title || '')),
				slug: tp.slug,
				solved: !!parseInt(tp.isSolved, 10),
				category: p.category ? validator.unescape(String(p.category.name || '')) : '',
			});
		});
		const solvedFirst = out.filter(x => x.solved).concat(out.filter(x => !x.solved));
		return solvedFirst;
	} catch (err) {
		winston.verbose(`[servicedesk] suggest: ${err.message}`);
		return [];
	}
};

Requests.onTopicPurge = async function (data) {
	const list = (data && data.topics) || (data && data.topic ? [data.topic] : []);
	await Promise.all(list.map(t => t && t.tid && Store.removeRequest(t.tid)));
};
