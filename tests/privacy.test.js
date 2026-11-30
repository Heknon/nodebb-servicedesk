'use strict';

// The private-request rule against a stubbed NodeBB (no forum, no Redis).

const test = require('node:test');
const assert = require('node:assert');

const db = { hashes: {}, zsets: {} };
const TOPICS = {
	1: { tid: 1, cid: 10, uid: 100 }, // private category, reporter 100
	2: { tid: 2, cid: 10, uid: 101 }, // private category, reporter 101
	3: { tid: 3, cid: 20, uid: 101 }, // public category
};
const POSTS = { 11: { pid: 11, tid: 1 }, 12: { pid: 12, tid: 2 }, 13: { pid: 13, tid: 3 } };
const ADMINS = new Set([1]);
const MODS = { 10: new Set([200]) }; // uid 200 moderates cid 10
const GROUPS = { 'IT Support': new Set([300]) };
const SHOTEF = { 400: [10] }; // uid 400 is on a Shotef team owning cid 10
let pushed = [];

global.nodebb = {
	require(p) {
		switch (p) {
			case 'winston': return { error() {}, warn() {}, verbose() {} };
			case './src/database': return {
				getSortedSetRange: async key => (db.zsets[key] || []).slice(),
				getObjects: async keys => keys.map(k => db.hashes[k] || null),
				getObject: async k => db.hashes[k] || null,
				setObject: async (k, v) => { db.hashes[k] = Object.assign({}, db.hashes[k], v); },
				sortedSetAdd: async (k, s, v) => { db.zsets[k] = [...new Set([...(db.zsets[k] || []), v])]; },
				sortedSetRemove: async () => {},
				delete: async () => {},
			};
			case './src/user': return {
				isAdminOrGlobalMod: async uid => ADMINS.has(uid),
				isModerator: async (uid, cids) => cids.map(c => !!(MODS[c] && MODS[c].has(uid))),
			};
			case './src/groups': return { isMemberOfGroups: async (uid, names) => names.map(n => !!(GROUPS[n] && GROUPS[n].has(uid))) };
			case './src/topics': return {
				getTopicFields: async tid => TOPICS[tid],
				getTopicsFields: async tids => tids.map(t => TOPICS[t]),
			};
			case './src/posts': return {
				getPostsFields: async pids => pids.map(p => POSTS[p]),
				getPostField: async (pid, f) => POSTS[pid] && POSTS[pid][f],
			};
			case './src/plugins': return {
				hooks: {
					fire: async (hook, data) => {
						if (hook === 'filter:shotef.query.agentCids') {
							data.allowed = data.allowed.concat((SHOTEF[data.uid] || []).filter(c => data.cids.includes(c)));
						}
						return data;
					},
				},
			};
			case './src/privileges': return { categories: { rescind: async (privs, cid, g) => { pushed.push([cid, g]); } }, posts: {}, topics: {} };
			default: return {};
		}
	},
};

const Store = require('../lib/store');
const Privacy = require('../lib/privacy');

test.before(async () => {
	await Store.savePortal({ id: 'it', name: 'IT', keyPrefix: 'IT', agentGroups: ['IT Support'] });
	await Store.saveType({ id: 'access', portalId: 'it', name: 'Access', cid: 10, visibility: 'private', fields: [{ label: 'Why', type: 'text' }] });
	await Store.saveType({ id: 'broken', portalId: 'it', name: 'Broken', cid: 20, visibility: 'public', fields: [{ label: 'What', type: 'text' }] });
	Privacy.clearCache();
});

const rows = [TOPICS[1], TOPICS[2], TOPICS[3]];
const see = async uid => [...(await Privacy.visibleTids(uid, rows))].sort();

test('reporters see their own private requests and every public topic', async () => {
	assert.deepStrictEqual(await see(100), [1, 3]);
	assert.deepStrictEqual(await see(101), [2, 3]);
	assert.deepStrictEqual(await see(0), [3], 'guests never see private requests');
	assert.deepStrictEqual(await see(999), [3]);
});

test('admins, category moderators, portal agent groups and Shotef teams see all of them', async () => {
	for (const uid of [1, 200, 300, 400]) {
		// eslint-disable-next-line no-await-in-loop
		assert.deepStrictEqual(await see(uid), [1, 2, 3], `uid ${uid}`);
	}
});

test('topic privileges are switched off for outsiders only', async () => {
	const priv = () => ({ tid: 1, uid: 0, 'topics:read': true, read: true, 'topics:reply': true, disabled: false });
	const out = await Privacy.onTopicPrivileges(Object.assign(priv(), { uid: 999 }));
	assert.strictEqual(out['topics:read'], false);
	assert.strictEqual(out['topics:reply'], false);
	assert.strictEqual(out.disabled, false);
	assert.strictEqual((await Privacy.onTopicPrivileges(Object.assign(priv(), { uid: 100 })))['topics:read'], true);
});

test('post lists, topic lists and notifications are filtered', async () => {
	assert.deepStrictEqual((await Privacy.onFilterPids({ uid: 101, pids: [11, 12, 13] })).pids, [12, 13]);
	assert.deepStrictEqual((await Privacy.onFilterTids({ uid: 100, tids: [1, 2, 3] })).tids, [1, 3]);
	const n = await Privacy.onNotificationPush({ notification: { tid: 1 }, uids: [100, 101, 300, 999] });
	assert.deepStrictEqual(n.uids, [100, 300]);
	const pub = await Privacy.onNotificationPush({ notification: { pid: 13 }, uids: [100, 999] });
	assert.deepStrictEqual(pub.uids, [100, 999]);
});

test('the category page lists only what the viewer may see', async () => {
	const out = await Privacy.onCategoryTopics({ cid: 10, uid: 101, topics: [TOPICS[1], TOPICS[2]] });
	assert.deepStrictEqual(out.topics.map(t => t.tid), [2]);
});

test('making a category private removes guest, spider and fediverse access', async () => {
	pushed = [];
	await Privacy.enforceCategoryPrivileges(10);
	assert.deepStrictEqual(pushed.map(p => p[1][0]), ['guests', 'spiders', 'fediverse']);
});
