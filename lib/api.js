'use strict';

// /api/v3/plugins/servicedesk/... — every route through setupApiRoute, so API
// tokens (scripts, nodebb-mcp) authenticate and cookie writes are CSRF-checked.

const nbb = require('./nbb');
const Store = require('./store');
const Requests = require('./requests');
const Privacy = require('./privacy');
const Schema = require('./schema');

const winston = nbb('winston');
const routeHelpers = nbb('./src/routes/helpers');
const apiHelpers = nbb('./src/controllers/helpers');
const user = nbb('./src/user');

const Api = module.exports;

const STATUS = {
	'[[error:not-logged-in]]': 401,
	'[[error:no-privileges]]': 403,
	'[[servicedesk:err-no-type]]': 404,
	'[[servicedesk:err-not-a-request]]': 404,
};

Api.statusFor = function (err) {
	if (err && Number.isInteger(err.status)) return err.status;
	const m = (err && err.message) || '';
	if (STATUS[m]) return STATUS[m];
	if (m.startsWith('[[servicedesk:err-') || m.startsWith('[[error:')) return 400;
	return 500;
};

function wrap(fn) {
	return async (req, res) => {
		try {
			const out = await fn(req, res);
			if (!res.headersSent) await apiHelpers.formatApiResponse(200, res, out);
		} catch (err) {
			const status = Api.statusFor(err);
			if (status === 500) {
				winston.error(`[plugin/servicedesk] ${req.method} ${req.originalUrl}: ${(err && err.stack) || err}`);
				await apiHelpers.formatApiResponse(500, res, new Error('[[error:api.500]]'));
				return;
			}
			await apiHelpers.formatApiResponse(status, res, err);
		}
	};
}

async function requireAdmin(req) {
	if (!(req.uid > 0)) throw Object.assign(new Error('[[error:not-logged-in]]'), { status: 401 });
	if (!await user.isAdministrator(req.uid)) throw Object.assign(new Error('[[error:no-privileges]]'), { status: 403 });
}

Api.adminModel = async function () {
	const [portals, types] = await Promise.all([Store.getPortals(), Store.getTypes()]);
	return { portals, types, fieldTypes: Schema.FIELD_TYPES, priorities: Schema.PRIORITIES };
};

Api.register = function (router) {
	const r = (verb, path, fn) => routeHelpers.setupApiRoute(router, verb, `/servicedesk${path}`, [], wrap(fn));

	r('get', '/ping', async req => ({ ok: 1, uid: req.uid || 0 }));

	// Catalog + forms
	r('get', '/portals', async req => ({ portals: await Requests.catalog(req.uid) }));
	r('get', '/types/:id', async req => Requests.form(req.uid, req.params.id));
	r('get', '/suggest', async req => ({ topics: await Requests.suggest(req.uid, req.query.q) }));

	// Requests
	r('post', '/requests', async req => Requests.submit(req.uid, { typeId: req.body.typeId, values: req.body.values }));
	r('get', '/requests', async req => ({ requests: await Requests.mine(req.uid) }));
	r('get', '/requests/key/:key', async (req) => {
		const tid = await Store.tidForKey(String(req.params.key).toUpperCase());
		const out = tid && await Requests.get(req.uid, tid);
		if (!out) throw Object.assign(new Error('[[servicedesk:err-not-a-request]]'), { status: 404 });
		return out;
	});
	r('get', '/requests/:tid', async (req) => {
		const out = await Requests.get(req.uid, req.params.tid);
		if (!out) throw Object.assign(new Error('[[servicedesk:err-not-a-request]]'), { status: 404 });
		return out;
	});
	r('put', '/requests/:tid/fields', async req => Requests.updateFields(req.uid, req.params.tid, req.body.values));

	// Admin
	r('get', '/admin', async (req) => { await requireAdmin(req); return Api.adminModel(); });
	r('put', '/admin/portals/:id', async (req) => {
		await requireAdmin(req);
		return Store.savePortal(Object.assign({}, req.body, { id: req.params.id }));
	});
	r('delete', '/admin/portals/:id', async (req) => { await requireAdmin(req); await Store.deletePortal(req.params.id); return {}; });
	r('put', '/admin/types/:id', async (req) => {
		await requireAdmin(req);
		const t = await Store.saveType(Object.assign({}, req.body, { id: req.params.id }));
		if (t.visibility === 'private') await Privacy.enforceCategoryPrivileges(t.cid);
		return t;
	});
	r('delete', '/admin/types/:id', async (req) => { await requireAdmin(req); await Store.deleteType(req.params.id); return {}; });
};
