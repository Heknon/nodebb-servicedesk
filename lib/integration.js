'use strict';

// Soft integration with Shotef (and Q&A). Nothing here requires either plugin:
// every call goes over NodeBB hooks, and a hook nobody listens to just returns
// what it was given.
//
// Hooks Service Desk FIRES (Shotef answers them):
//   filter:shotef.query.publicStatuses  { tids, statuses: {} } -> statuses[tid] = { stage, label }
//   filter:shotef.query.agentCids       { uid, cids, allowed: [] } (see privacy.js)
//   action:shotef.external.event        { tid, uid, action, note } -> lands in the ticket's audit
//
// Hooks Shotef FIRES (Service Desk answers them):
//   filter:shotef.enqueue  { tid, cid, uid, teamId, priority } -> route + prioritise a new request
//   filter:shotef.cards    { cards, teamId, uid }   -> request badges and key fields on cards
//   filter:shotef.ticket   { ticket, tid, uid }     -> the request's answers in the ticket modal

const nbb = require('./nbb');
const Schema = require('./schema');
const Store = require('./store');

const winston = nbb('winston');
const db = nbb('./src/database');
const plugins = nbb('./src/plugins');
const topics = nbb('./src/topics');

const Integration = module.exports;

async function fire(hook, data) {
	try {
		if (!plugins.hooks || typeof plugins.hooks.fire !== 'function') return data;
		return (await plugins.hooks.fire(hook, data)) || data;
	} catch (err) {
		winston.warn(`[servicedesk] ${hook}: ${err.message}`);
		return data;
	}
}

// Reporter-facing stage per tid: Shotef's public status when it tracks the
// topic; otherwise Q&A solved -> closed, else open.
Integration.statuses = async function (tids) {
	const list = (tids || []).map(t => parseInt(t, 10)).filter(Boolean);
	if (!list.length) return {};
	const res = await fire('filter:shotef.query.publicStatuses', { tids: list, statuses: {} });
	const out = Object.assign({}, res.statuses || {});
	const missing = list.filter(t => !out[t]);
	if (missing.length) {
		const rows = await topics.getTopicsFields(missing, ['tid', 'isSolved', 'locked']);
		rows.forEach((r) => {
			if (!r || !r.tid) return;
			const closed = parseInt(r.isSolved, 10) === 1 || parseInt(r.locked, 10) === 1;
			out[r.tid] = { stage: closed ? 'closed' : 'open', source: 'forum' };
		});
	}
	return out;
};

Integration.noteFieldChange = async function (tid, uid, labels) {
	if (!labels || !labels.length) return;
	plugins.hooks.fire('action:shotef.external.event', {
		tid: parseInt(tid, 10),
		uid: parseInt(uid, 10),
		action: 'fields',
		note: `Request fields edited: ${labels.join(', ')}`,
		source: 'servicedesk',
	});
};

// --- Answering Shotef ------------------------------------------------------

Integration.onShotefEnqueue = async function (data) {
	try {
		if (!data || !data.tid) return data;
		const h = await db.getObjectFields(`topic:${data.tid}`, ['sdType', 'sdPriority', 'sdTeam']);
		if (!h || !h.sdType) return data;
		if (Schema.PRIORITIES.includes(h.sdPriority)) data.priority = h.sdPriority;
		if (h.sdTeam) data.teamId = h.sdTeam;
		data.source = 'servicedesk';
	} catch (err) {
		winston.warn(`[servicedesk] shotef enqueue: ${err.message}`);
	}
	return data;
};

async function typesFor(reqs) {
	const out = {};
	const want = [...new Set(reqs.filter(Boolean).map(r => `${r.typeId}@${r.version}`))];
	await Promise.all(want.map(async (k) => {
		const [id, v] = k.split('@');
		out[k] = await Store.getType(id, v);
	}));
	return out;
}

function badgesFor(r, t, portal) {
	const badges = [{ text: r.key, icon: 'fa-hashtag', color: portal ? portal.color : '#3b6fd8', title: `${portal ? portal.name : 'Service desk'} request` }];
	if (t) badges.push({ text: t.name, icon: t.icon, title: 'Request type' });
	if (r.private) badges.push({ text: 'Private', icon: 'fa-lock', color: '#8a5cf6', title: 'Visible only to the reporter and the support team' });
	return badges;
}

Integration.onShotefCards = async function (data) {
	try {
		const cards = (data && data.cards) || [];
		if (!cards.length) return data;
		const reqs = await Store.getRequests(cards.map(c => c.tid));
		if (!reqs.some(Boolean)) return data;
		const [types, portals] = await Promise.all([typesFor(reqs), Store.getPortals()]);
		const portalById = {};
		portals.forEach((p) => { portalById[p.id] = p; });
		cards.forEach((card, i) => {
			const r = reqs[i];
			if (!r) return;
			const t = types[`${r.typeId}@${r.version}`];
			const fields = t ? Schema.describeValues(t, r.values, { includeAgents: true }).filter(f => f.onCard).slice(0, 4) : [];
			card.extra = card.extra || {};
			card.extra.badges = (card.extra.badges || []).concat(badgesFor(r, t, portalById[r.portalId]));
			card.extra.fields = (card.extra.fields || []).concat(fields.map(f => ({ label: f.label, value: f.display, agentsOnly: f.audience === 'agents' })));
			card.extra.searchText = `${card.extra.searchText || ''} ${r.key} ${t ? t.name : ''} ${fields.map(f => f.display).join(' ')}`.trim();
		});
	} catch (err) {
		winston.warn(`[servicedesk] shotef cards: ${err.message}`);
	}
	return data;
};

Integration.onShotefTicket = async function (data) {
	try {
		const r = data && data.tid && await Store.getRequest(data.tid);
		if (!r) return data;
		const [t, portal] = await Promise.all([Store.getType(r.typeId, r.version), Store.getPortal(r.portalId)]);
		const fields = t ? Schema.describeValues(t, r.values, { includeAgents: true }) : [];
		const ticket = data.ticket;
		ticket.extra = ticket.extra || {};
		ticket.extra.badges = (ticket.extra.badges || []).concat(badgesFor(r, t, portal));
		ticket.extra.sections = (ticket.extra.sections || []).concat([{
			title: `${t ? t.name : 'Request'} · ${r.key}`,
			icon: (t && t.icon) || 'fa-ticket',
			fields: fields.map(f => ({ label: f.label, value: f.display, long: f.type === 'textarea', agentsOnly: f.audience === 'agents' })),
			link: { href: `/servicedesk/r/${r.key}`, text: 'Open request' },
		}]);
	} catch (err) {
		winston.warn(`[servicedesk] shotef ticket: ${err.message}`);
	}
	return data;
};
