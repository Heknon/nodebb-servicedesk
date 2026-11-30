'use strict';

const nbb = require('./nbb');
const Store = require('./store');
const Requests = require('./requests');
const Api = require('./api');

const helpers = nbb('./src/controllers/helpers');
const categories = nbb('./src/categories');
const validator = nbb('validator');

const Controllers = module.exports;

Controllers.renderHome = async function (req, res) {
	const portalId = req.params.portal || '';
	const portals = await Requests.catalog(req.uid, { portalId });
	if (portalId && !portals.length) return helpers.notAllowed(req, res);
	const mine = req.uid > 0 ? await Store.countFor(req.uid) : 0;
	const title = portalId ? portals[0].name : 'Service desk';
	res.render('servicedesk/home', {
		title,
		portals,
		portalId,
		focused: portalId ? portals[0] : null,
		loggedIn: req.uid > 0,
		myCount: mine,
		breadcrumbs: helpers.buildBreadcrumbs(portalId ? [
			{ text: 'Service desk', url: '/servicedesk' }, { text: title },
		] : [{ text: 'Service desk' }]),
	});
};

Controllers.renderForm = async function (req, res, next) {
	let form;
	try {
		form = await Requests.form(req.uid, req.params.type);
	} catch (err) {
		return next();
	}
	res.render('servicedesk/form', Object.assign({
		title: form.type.name,
		breadcrumbs: helpers.buildBreadcrumbs([
			{ text: 'Service desk', url: '/servicedesk' },
			form.portal ? { text: form.portal.name, url: `/servicedesk/portal/${form.portal.id}` } : null,
			{ text: form.type.name },
		].filter(Boolean)),
	}, form));
};

Controllers.renderMine = async function (req, res) {
	const requests = await Requests.mine(req.uid);
	res.render('servicedesk/requests', {
		title: 'My requests',
		requests,
		breadcrumbs: helpers.buildBreadcrumbs([{ text: 'Service desk', url: '/servicedesk' }, { text: 'My requests' }]),
	});
};

Controllers.redirectKey = async function (req, res, next) {
	const tid = await Store.tidForKey(String(req.params.key || '').toUpperCase());
	if (!tid) return next();
	helpers.redirect(res, `/topic/${tid}`);
};

Controllers.renderAdmin = async function (req, res) {
	const model = await Api.adminModel();
	const cats = await categories.getAllCategoryFields(['cid', 'name', 'parentCid', 'disabled']);
	model.categories = cats.filter(c => c && c.cid && !parseInt(c.disabled, 10))
		.map(c => ({ cid: c.cid, name: validator.unescape(String(c.name || '')) }));
	res.render('admin/plugins/servicedesk', Object.assign({ title: 'Service Desk' }, model));
};
