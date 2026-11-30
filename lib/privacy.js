'use strict';

// Private request categories.
//
// A request type with visibility "private" turns its category into a private
// request category: every topic in it is visible only to
//   - the person who opened it (the reporter),
//   - administrators and global moderators,
//   - the category's moderators,
//   - members of the portal's agent groups, and
//   - members of a Shotef team that works the category (asked over a hook, so
//     there is no hard dependency on Shotef).
//
// NodeBB's category privileges are all-or-nothing (anyone who may read the
// category sees every topic), so the rule is enforced on every path NodeBB
// funnels reads through:
//   filter:privileges.topics.get     the topic page, its API, sockets, RSS (canRead)
//   filter:privileges.topics.filter  recent / popular / unread / tags / profiles
//   filter:privileges.posts.filter   search, post lists, teasers
//   filter:category.topics.get       the category page (core lists without filtering)
//   filter:category.get              the category page's topic/post counters
//   filter:notification.push         watchers and followers of the category or user
// Federation (ActivityPub), guests and spiders lose the category's read
// privileges entirely when it becomes private (see enforceCategoryPrivileges).

const nbb = require('./nbb');
const Store = require('./store');

const winston = nbb('winston');
const user = nbb('./src/user');
const groups = nbb('./src/groups');
const topics = nbb('./src/topics');
const posts = nbb('./src/posts');
const plugins = nbb('./src/plugins');
const privileges = nbb('./src/privileges');
const db = nbb('./src/database');

const Privacy = module.exports;

const AGENT_TTL = 30 * 1000;
let privateCache = null; // { gen, cids: Set, portalGroupsByCid: { cid: [group] } }
const agentCache = new Map(); // uid -> { gen, at, cids: Set }

Store.onChange(() => { privateCache = null; agentCache.clear(); });
Privacy.clearCache = () => { privateCache = null; agentCache.clear(); };

async function loadPrivate() {
	if (privateCache && privateCache.gen === Store.generation()) return privateCache;
	const [types, portals] = await Promise.all([Store.getTypes(), Store.getPortals()]);
	const portalById = {};
	portals.forEach((p) => { portalById[p.id] = p; });
	const cids = new Set();
	const groupsByCid = {};
	types.forEach((t) => {
		const p = portalById[t.portalId];
		const list = (groupsByCid[t.cid] = groupsByCid[t.cid] || []);
		(p ? p.agentGroups : []).forEach((g) => { if (!list.includes(g)) list.push(g); });
		if (t.visibility === 'private') cids.add(t.cid);
	});
	privateCache = { gen: Store.generation(), cids, groupsByCid };
	return privateCache;
}

Privacy.privateCids = async () => [...(await loadPrivate()).cids];
Privacy.isPrivateCid = async cid => (await loadPrivate()).cids.has(parseInt(cid, 10));

// The categories (of the given ones) whose requests `uid` works as an agent.
Privacy.agentCids = async function (uid, cids) {
	uid = parseInt(uid, 10);
	const list = [...new Set((cids || []).map(c => parseInt(c, 10)).filter(Boolean))];
	if (!(uid > 0) || !list.length) return new Set();
	if (await user.isAdminOrGlobalMod(uid)) return new Set(list);
	const { groupsByCid } = await loadPrivate();
	const [mods, shotef] = await Promise.all([
		user.isModerator(uid, list),
		plugins.hooks.fire('filter:shotef.query.agentCids', { uid, cids: list, allowed: [] })
			.catch((err) => { winston.warn(`[servicedesk] shotef agent lookup: ${err.message}`); return { allowed: [] }; }),
	]);
	const out = new Set();
	list.forEach((cid, i) => { if (mods[i]) out.add(cid); });
	((shotef && shotef.allowed) || []).forEach(c => out.add(parseInt(c, 10)));
	const groupNames = [...new Set(list.flatMap(c => groupsByCid[c] || []))];
	if (groupNames.length) {
		const member = await groups.isMemberOfGroups(uid, groupNames);
		const inGroup = new Set(groupNames.filter((g, i) => member[i]));
		list.forEach((cid) => { if ((groupsByCid[cid] || []).some(g => inGroup.has(g))) out.add(cid); });
	}
	return out;
};

// Agent cids among the private ones, cached briefly per uid (hot path: every list).
async function privateAgentCids(uid) {
	const gen = Store.generation();
	const hit = agentCache.get(uid);
	if (hit && hit.gen === gen && Date.now() - hit.at < AGENT_TTL) return hit.cids;
	const cids = await Privacy.agentCids(uid, await Privacy.privateCids());
	agentCache.set(uid, { gen, at: Date.now(), cids });
	if (agentCache.size > 5000) agentCache.delete(agentCache.keys().next().value);
	return cids;
}

Privacy.isAgent = async (uid, cid) => (await Privacy.agentCids(uid, [cid])).has(parseInt(cid, 10));

// Given topics ({ tid, cid, uid }), the tids `uid` may see.
Privacy.visibleTids = async function (uid, topicRows) {
	const { cids } = await loadPrivate();
	const rows = (topicRows || []).filter(Boolean);
	if (!cids.size || !rows.some(t => cids.has(parseInt(t.cid, 10)))) return new Set(rows.map(t => parseInt(t.tid, 10)));
	uid = parseInt(uid, 10) || 0;
	const agentOf = uid > 0 ? await privateAgentCids(uid) : new Set();
	return new Set(rows.filter((t) => {
		const cid = parseInt(t.cid, 10);
		if (!cids.has(cid)) return true;
		return agentOf.has(cid) || (uid > 0 && parseInt(t.uid, 10) === uid);
	}).map(t => parseInt(t.tid, 10)));
};

Privacy.canSeeTopic = async function (uid, tid) {
	const t = await topics.getTopicFields(tid, ['tid', 'cid', 'uid']);
	if (!t || !t.tid) return true; // not ours to decide
	return (await Privacy.visibleTids(uid, [t])).has(parseInt(tid, 10));
};

async function filterTids(uid, tids) {
	if (!tids || !tids.length || !(await loadPrivate()).cids.size) return tids;
	const rows = await topics.getTopicsFields(tids, ['tid', 'cid', 'uid']);
	const ok = await Privacy.visibleTids(uid, rows);
	return tids.filter(tid => ok.has(parseInt(tid, 10)));
}

// ---------------------------------------------------------------------------
// Hook handlers
// ---------------------------------------------------------------------------

Privacy.onTopicPrivileges = async function (priv) {
	try {
		if (!priv || !priv.tid || !(await loadPrivate()).cids.size) return priv;
		if (await Privacy.canSeeTopic(priv.uid, priv.tid)) return priv;
		Object.keys(priv).forEach((k) => {
			if (typeof priv[k] === 'boolean' && k !== 'disabled') priv[k] = false;
		});
		return priv;
	} catch (err) {
		winston.error(`[servicedesk] topic privileges: ${err.stack}`);
		return Object.assign(priv, { 'topics:read': false, read: false });
	}
};

Privacy.onFilterTids = async function (data) {
	if (data && Array.isArray(data.tids)) data.tids = await filterTids(data.uid, data.tids);
	return data;
};

Privacy.onFilterPids = async function (data) {
	if (!data || !Array.isArray(data.pids) || !data.pids.length || !(await loadPrivate()).cids.size) return data;
	const postRows = await posts.getPostsFields(data.pids, ['pid', 'tid']);
	const tids = [...new Set(postRows.map(p => p && parseInt(p.tid, 10)).filter(Boolean))];
	const visible = new Set((await filterTids(data.uid, tids)).map(t => parseInt(t, 10)));
	data.pids = data.pids.filter((pid, i) => postRows[i] && visible.has(parseInt(postRows[i].tid, 10)));
	return data;
};

Privacy.onCategoryTopics = async function (data) {
	if (!data || !Array.isArray(data.topics) || !(await Privacy.isPrivateCid(data.cid))) return data;
	const ok = await Privacy.visibleTids(data.uid, data.topics);
	data.topics = data.topics.filter(t => t && ok.has(parseInt(t.tid, 10)));
	return data;
};

// The category page's counters: someone who isn't an agent counts only their own requests.
Privacy.onCategoryGet = async function (data) {
	try {
		const c = data && data.category;
		if (!c || !(await Privacy.isPrivateCid(c.cid))) return data;
		const uid = parseInt(data.uid, 10) || 0;
		if (uid > 0 && (await privateAgentCids(uid)).has(parseInt(c.cid, 10))) return data;
		const tids = uid > 0 ? await db.getSortedSetRange(`cid:${c.cid}:uid:${uid}:tids`, 0, -1) : [];
		const rows = tids.length ? await topics.getTopicsFields(tids, ['postcount']) : [];
		const postCount = rows.reduce((n, t) => n + (parseInt(t && t.postcount, 10) || 0), 0);
		c.topic_count = tids.length;
		c.totalTopicCount = tids.length;
		c.post_count = postCount;
		c.totalPostCount = postCount;
	} catch (err) {
		winston.error(`[servicedesk] category counts: ${err.stack}`);
	}
	return data;
};

Privacy.onNotificationPush = async function (data) {
	try {
		const n = data && data.notification;
		if (!n || !Array.isArray(data.uids) || !data.uids.length || !(await loadPrivate()).cids.size) return data;
		let tid = parseInt(n.tid, 10);
		if (!tid && n.pid && /^\d+$/.test(String(n.pid))) tid = parseInt(await posts.getPostField(n.pid, 'tid'), 10);
		if (!tid) return data;
		const t = await topics.getTopicFields(tid, ['tid', 'cid', 'uid']);
		if (!t || !(await Privacy.isPrivateCid(t.cid))) return data;
		const allowed = [];
		await Promise.all(data.uids.map(async (u) => {
			if ((await Privacy.visibleTids(u, [t])).has(tid)) allowed.push(u);
		}));
		data.uids = data.uids.filter(u => allowed.includes(u));
		return data;
	} catch (err) {
		winston.error(`[servicedesk] notification filter: ${err.stack}`);
		return data;
	}
};

// Single-post and single-topic checks have no topic-aware hook: privileges.posts.get,
// privileges.posts.can and privileges.topics.can only look at the category. They
// back GET /api/v3/posts/:pid (+ /summary, /raw), the post sockets, the /post/:pid
// redirect (which would leak the slug, i.e. the title) and more. Wrap them once so
// every caller gets the private-request rule. Only ever narrows: a privilege the
// category denies stays denied.
Privacy.patchCore = function () {
	const pp = privileges.posts;
	const tp = privileges.topics;
	if (pp.__servicedesk) return;
	pp.__servicedesk = true;

	const origPostsGet = pp.get;
	pp.get = async function (pids, uid) {
		const result = await origPostsGet.apply(this, arguments);
		try {
			if (!Array.isArray(pids) || !pids.length || !(await loadPrivate()).cids.size) return result;
			const rows = await posts.getPostsFields(pids, ['tid']);
			const tids = [...new Set(rows.map(r => r && parseInt(r.tid, 10)).filter(Boolean))];
			const visible = new Set((await filterTids(uid, tids)).map(t => parseInt(t, 10)));
			(result || []).forEach((priv, i) => {
				const tid = rows[i] && parseInt(rows[i].tid, 10);
				if (!priv || !tid || visible.has(tid)) return;
				Object.keys(priv).forEach((k) => { if (typeof priv[k] === 'boolean' && k !== 'disabled') priv[k] = false; });
			});
		} catch (err) {
			winston.error(`[servicedesk] posts.get: ${err.stack}`);
		}
		return result;
	};

	const origPostsCan = pp.can;
	pp.can = async function (privilege, pid, uid) {
		const allowed = await origPostsCan.apply(this, arguments);
		if (!allowed || Array.isArray(allowed) || !(await loadPrivate()).cids.size) return allowed;
		const tid = await posts.getPostField(pid, 'tid');
		return tid ? Privacy.canSeeTopic(uid, tid) : allowed;
	};

	const origTopicsCan = tp.can;
	tp.can = async function (privilege, tid, uid) {
		const allowed = await origTopicsCan.apply(this, arguments);
		if (!allowed || Array.isArray(allowed) || !(await loadPrivate()).cids.size) return allowed;
		return Privacy.canSeeTopic(uid, tid);
	};
};

// When a category becomes private: guests, spiders and the fediverse lose read
// access to it outright (no federation of private requests, no crawling).
Privacy.enforceCategoryPrivileges = async function (cid) {
	const privs = ['groups:find', 'groups:read', 'groups:topics:read'];
	for (const g of ['guests', 'spiders', 'fediverse']) {
		try {
			// eslint-disable-next-line no-await-in-loop
			await privileges.categories.rescind(privs, cid, [g]);
		} catch (err) {
			winston.verbose(`[servicedesk] rescind ${g} on cid ${cid}: ${err.message}`);
		}
	}
};
