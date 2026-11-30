'use strict';

const nbb = require('./lib/nbb');

const routeHelpers = nbb('./src/routes/helpers');

const controllers = require('./lib/controllers');
const api = require('./lib/api');
const requests = require('./lib/requests');
const privacy = require('./lib/privacy');
const integration = require('./lib/integration');

const plugin = module.exports;

plugin.init = async function ({ router, middleware }) {
	privacy.patchCore();
	routeHelpers.setupPageRoute(router, '/servicedesk', [], controllers.renderHome);
	routeHelpers.setupPageRoute(router, '/servicedesk/portal/:portal', [], controllers.renderHome);
	routeHelpers.setupPageRoute(router, '/servicedesk/new/:type', [middleware.ensureLoggedIn], controllers.renderForm);
	routeHelpers.setupPageRoute(router, '/servicedesk/requests', [middleware.ensureLoggedIn], controllers.renderMine);
	router.get('/servicedesk/r/:key', controllers.redirectKey);
	routeHelpers.setupAdminPageRoute(router, '/admin/plugins/servicedesk', controllers.renderAdmin);
};

plugin.apiRoutes = async function ({ router }) {
	api.register(router);
};

plugin.adminMenu = async function (header) {
	header.plugins.push({ route: '/plugins/servicedesk', icon: 'fa-life-ring', name: 'Service Desk' });
	return header;
};

plugin.navigation = async function (items) {
	items.push({
		route: '/servicedesk',
		title: 'Service desk',
		enabled: false,
		iconClass: 'fa-life-ring',
		textClass: 'd-lg-none',
		text: 'Service desk',
	});
	return items;
};

plugin.notificationTypes = async function (data) {
	data.types.push('notificationType_servicedesk');
	return data;
};

// Requests
plugin.onTopicCreate = requests.onTopicCreate;
plugin.onTopicPurge = requests.onTopicPurge;

// Private request categories
plugin.onTopicPrivileges = privacy.onTopicPrivileges;
plugin.onFilterTids = privacy.onFilterTids;
plugin.onFilterPids = privacy.onFilterPids;
plugin.onCategoryTopics = privacy.onCategoryTopics;
plugin.onCategoryGet = privacy.onCategoryGet;
plugin.onNotificationPush = privacy.onNotificationPush;

// Shotef
plugin.onShotefEnqueue = integration.onShotefEnqueue;
plugin.onShotefCards = integration.onShotefCards;
plugin.onShotefTicket = integration.onShotefTicket;
