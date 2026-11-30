#!/usr/bin/env node
/**
 * Seed a running dev forum with a demo service desk: two portals (IT, People),
 * request types with real forms, demo people, Shotef teams working the request
 * categories, and a few submitted requests.
 *
 *   SD_MASTER_TOKEN=<master token> NODEBB_URL=http://127.0.0.1:4567 node dev/seed-demo.mjs
 *
 * Everything goes through the live server's HTTP APIs (a master token acting as
 * `_uid`), so hooks fire (Shotef enqueues the new topics) and caches stay right.
 * Mint a master token with nodebb-mcp's e2e/mint-tokens.cjs (uid 0).
 */

const URL_BASE = (process.env.NODEBB_URL || 'http://127.0.0.1:4567').replace(/\/+$/, '');
const MASTER = process.env.SD_MASTER_TOKEN;
const PASSWORD = process.env.SD_DEMO_PASSWORD || 'Demo-pass-1234!';
if (!MASTER) { console.error('SD_MASTER_TOKEN is required'); process.exit(2); }

const log = (...a) => process.stderr.write(`[seed] ${a.join(' ')}\n`);

async function call(uid, method, path, body) {
	const url = new URL(`${URL_BASE}${path}`);
	url.searchParams.set('_uid', String(uid));
	const res = await fetch(url, {
		method,
		headers: { authorization: `Bearer ${MASTER}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	});
	const json = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${json.status && json.status.message}`);
	return json.response;
}

const ADMIN = 1;

async function user(username, fullname) {
	const found = await fetch(`${URL_BASE}/api/user/username/${encodeURIComponent(username)}`).then(r => (r.ok ? r.json() : null));
	if (found && found.uid) return found.uid;
	const r = await call(ADMIN, 'POST', '/api/v3/users', { username, password: PASSWORD, fullname });
	return r.uid;
}

async function category(name, description, icon, bgColor) {
	const all = await call(ADMIN, 'GET', '/api/v3/categories');
	const hit = (all.categories || []).find(c => c.name === name);
	if (hit) return hit.cid;
	const r = await call(ADMIN, 'POST', '/api/v3/categories', { name, description, icon, bgColor, color: '#ffffff' });
	return r.cid;
}

(async () => {
	const uids = {
		dana: await user('dana', 'Dana Levi'),
		yossi: await user('yossi', 'Yossi Cohen'),
		omer: await user('omer', 'Omer Katz'),
		maya: await user('maya', 'Maya Rosen'),
		noa: await user('noa', 'Noa Peretz'),
	};
	log('users', JSON.stringify(uids));

	const cids = {
		it: await category('IT Help', 'Laptops, accounts, network and software. Answers here are public so others can find them.', 'fa-laptop', '#3b6fd8'),
		access: await category('Access Requests', 'Private requests for accounts and permissions.', 'fa-key', '#8a5cf6'),
		people: await category('People Requests', 'Private HR requests.', 'fa-user-group', '#e05d7b'),
	};
	log('categories', JSON.stringify(cids));

	// Shotef teams working the request categories (when Shotef is installed).
	try {
		await call(ADMIN, 'PUT', '/api/v3/plugins/shotef/teams/it-ops', {
			name: 'IT Operations', members: [uids.omer, uids.maya, ADMIN].join(','), managers: [uids.maya, ADMIN].join(','),
			roster: [uids.omer, uids.maya].join(','), categories: [cids.it, cids.access].join(','),
		});
		await call(ADMIN, 'PUT', '/api/v3/plugins/shotef/teams/people-ops', {
			name: 'People Ops', members: [uids.noa, ADMIN].join(','), managers: [uids.noa].join(','),
			roster: [uids.noa].join(','), categories: [cids.people].join(','),
		});
		log('shotef teams saved');
	} catch (err) { log(`(shotef teams skipped: ${err.message})`); }

	await call(ADMIN, 'PUT', '/api/v3/plugins/servicedesk/admin/portals/it', {
		name: 'IT Help', keyPrefix: 'IT', icon: 'fa-laptop', color: '#3b6fd8', order: 1,
		description: 'Laptops, accounts, VPN, software and anything with a power cable.',
	});
	await call(ADMIN, 'PUT', '/api/v3/plugins/servicedesk/admin/portals/people', {
		name: 'People & HR', keyPrefix: 'HR', icon: 'fa-user-group', color: '#e05d7b', order: 2,
		description: 'Leave, payroll, onboarding and workplace questions. Always private.',
	});

	const types = [
		{
			id: 'it-problem', portalId: 'it', order: 1, name: 'Something is broken', icon: 'fa-bug', cid: cids.it, visibility: 'public',
			description: 'Report a problem with a laptop, an app or the network.',
			titleTemplate: '{{summary}}', tags: ['it-problem'], teamId: 'it-ops',
			fields: [
				{ key: 'summary', type: 'text', label: 'What went wrong?', required: true, placeholder: 'e.g. Outlook keeps asking for my password' },
				{ key: 'system', type: 'select', label: 'Affected system', required: true, onCard: true, options: [{ label: 'Laptop / desktop' }, { label: 'Email & calendar' }, { label: 'VPN' }, { label: 'Wi-Fi / network' }, { label: 'Printer' }, { label: 'Other software' }] },
				{ key: 'impact', type: 'select', label: 'How badly does it affect you?', required: true, onCard: true, options: [{ label: 'Minor annoyance', priority: 'low' }, { label: 'Slows me down' }, { label: 'I can\'t work', priority: 'urgent' }] },
				{ key: 'os', type: 'select', label: 'Operating system', options: [{ label: 'Windows' }, { label: 'macOS' }, { label: 'Linux' }], showIf: { field: 'system', equals: 'Laptop / desktop' } },
				{ key: 'details', type: 'textarea', label: 'Details', help: 'What were you doing, what did you expect, what happened instead? Error messages help a lot.' },
				{ key: 'asset_tag', type: 'text', label: 'Asset tag', audience: 'agents', onCard: true, placeholder: 'On the sticker under the laptop, e.g. LT-04512', help: 'Kept out of the public post.' },
				{ key: 'phone', type: 'text', label: 'Phone we can call you on', audience: 'agents' },
			],
		},
		{
			id: 'access', portalId: 'it', order: 2, name: 'Access to a system', icon: 'fa-key', cid: cids.access, visibility: 'private',
			description: 'Accounts, permissions, shared drives and VPN access.', titleTemplate: 'Access: {{system}} for {{user}}', priority: 'normal', teamId: 'it-ops',
			fields: [
				{ key: 'system', type: 'select', label: 'System', required: true, onCard: true, options: [{ label: 'VPN' }, { label: 'GitHub' }, { label: 'Production database', priority: 'high' }, { label: 'Shared drive' }, { label: 'Salesforce' }] },
				{ key: 'level', type: 'select', label: 'Access level', required: true, onCard: true, options: [{ label: 'Read only' }, { label: 'Read & write' }, { label: 'Admin', priority: 'high' }] },
				{ key: 'until', type: 'date', label: 'Needed until', help: 'Leave empty for permanent access.' },
				{ key: 'manager', type: 'text', label: 'Approving manager', required: true },
				{ key: 'reason', type: 'textarea', label: 'Why do you need it?', required: true },
			],
		},
		{
			id: 'new-hardware', portalId: 'it', order: 3, name: 'New equipment', icon: 'fa-mobile-screen', cid: cids.it, visibility: 'public',
			description: 'Monitors, keyboards, headsets, phones.', titleTemplate: 'Equipment request: {{items}}', teamId: 'it-ops',
			fields: [
				{ key: 'items', type: 'multiselect', label: 'What do you need?', required: true, onCard: true, options: [{ label: 'Monitor' }, { label: 'Keyboard' }, { label: 'Mouse' }, { label: 'Headset' }, { label: 'Docking station' }, { label: 'Phone' }] },
				{ key: 'quantity', type: 'number', label: 'How many of each?', min: 1, max: 5 },
				{ key: 'by', type: 'date', label: 'Needed by' },
				{ key: 'notes', type: 'textarea', label: 'Anything else?' },
			],
		},
		{
			id: 'leave', portalId: 'people', order: 1, name: 'Leave question', icon: 'fa-calendar', cid: cids.people, visibility: 'private', teamId: 'people-ops',
			description: 'Vacation balance, sick leave, parental leave.', titleTemplate: '{{topic}} question from {{user}}',
			fields: [
				{ key: 'topic', type: 'select', label: 'About', required: true, onCard: true, options: [{ label: 'Vacation balance' }, { label: 'Sick leave' }, { label: 'Parental leave' }, { label: 'Other' }] },
				{ key: 'start', type: 'date', label: 'From', showIf: { field: 'topic', equals: 'Parental leave' } },
				{ key: 'question', type: 'textarea', label: 'Your question', required: true },
				{ key: 'urgent', type: 'checkbox', label: 'This is time-sensitive', placeholder: 'Yes, I need an answer this week' },
			],
		},
		{
			id: 'payroll', portalId: 'people', order: 2, name: 'Payroll issue', icon: 'fa-file-invoice', cid: cids.people, visibility: 'private', teamId: 'people-ops', priority: 'high',
			description: 'Something wrong with a payslip or a reimbursement.', titleTemplate: 'Payroll: {{month}}',
			fields: [
				{ key: 'month', type: 'text', label: 'Which payslip?', required: true, placeholder: 'e.g. November 2026' },
				{ key: 'kind', type: 'select', label: 'Problem', required: true, onCard: true, options: [{ label: 'Missing payment', priority: 'urgent' }, { label: 'Wrong amount' }, { label: 'Expense reimbursement' }] },
				{ key: 'details', type: 'textarea', label: 'Details', required: true },
			],
		},
	];
	for (const t of types) {
		// eslint-disable-next-line no-await-in-loop
		await call(ADMIN, 'PUT', `/api/v3/plugins/servicedesk/admin/types/${t.id}`, t);
	}
	log('types', types.map(t => t.id).join(', '));

	const submit = (uid, typeId, values) => call(uid, 'POST', '/api/v3/plugins/servicedesk/requests', { typeId, values });
	const made = [];
	made.push(await submit(uids.dana, 'it-problem', { summary: 'VPN disconnects every 10 minutes', system: 'VPN', impact: 'I can\'t work', details: 'Since Monday the VPN client drops the connection roughly every 10 minutes, at home and in the office.\n\nError: "Tunnel keepalive timed out".', asset_tag: 'LT-04512', phone: '054-555-0188' }));
	made.push(await submit(uids.yossi, 'it-problem', { summary: 'Printer on floor 3 prints blank pages', system: 'Printer', impact: 'Slows me down', details: 'Every job comes out blank. Tried two different laptops.' }));
	made.push(await submit(uids.dana, 'access', { system: 'Production database', level: 'Read only', manager: 'Maya Rosen', until: '2027-01-31', reason: 'Investigating the billing discrepancy reported by finance (ticket FIN-221).' }));
	made.push(await submit(uids.yossi, 'new-hardware', { items: ['Monitor', 'Docking station'], quantity: 1, by: '2026-12-15', notes: 'Moving to the new desk on floor 2.' }));
	made.push(await submit(uids.dana, 'leave', { topic: 'Parental leave', start: '2027-03-01', question: 'How do I split parental leave into two blocks, and who do I tell first?', urgent: true }));
	made.push(await submit(uids.yossi, 'payroll', { month: 'November 2026', kind: 'Expense reimbursement', details: 'My train pass for October was not reimbursed.' }));
	log('requests', made.map(m => `${m.key}#${m.tid}`).join(' '));

	// A bit of life on the board: claim + move a couple through Shotef's API.
	try {
		await call(uids.omer, 'PUT', `/api/v3/plugins/shotef/tickets/${made[0].tid}/claim`, {});
		await call(uids.omer, 'PUT', `/api/v3/plugins/shotef/tickets/${made[0].tid}/status`, { status: 'in_work' });
		await call(uids.omer, 'POST', `/api/v3/plugins/shotef/tickets/${made[0].tid}/replies`, { body: 'Thanks Dana, we see keepalive drops on the VPN gateway too. Can you try the 5.2 client from the software centre?' });
		await call(uids.maya, 'PUT', `/api/v3/plugins/shotef/tickets/${made[2].tid}/claim`, {});
		log('shotef activity done');
	} catch (err) { log(`(shotef activity skipped: ${err.message})`); }

	console.log(JSON.stringify({ uids, cids, requests: made, password: PASSWORD }, null, 2));
})().catch((err) => { console.error(err); process.exit(1); });
