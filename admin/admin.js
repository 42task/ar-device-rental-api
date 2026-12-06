const API = '/api/v2';
const AUTH = '/rental/admin/auth';
const WIKI_PROJECTS = AUTH + '/wiki-projects';
const WIKI_PROJECT_FILES = '/api/v2/rental/admin/wiki-projects/';
const wikiProjectIdPattern = /^[a-z][a-z0-9-]{0,47}$/;
let wikiChannel = null;
const CLIENT_PROTOCOL = 2;
let clientBuild = 'admin-protocol2-dev', clientCapabilities = null, capabilitiesRequest = null;
async function requireClientProtocol() {
  if (!clientCapabilities) {
    if (!capabilitiesRequest) capabilitiesRequest = fetch(API + '/rental/capabilities', { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Client-Protocol': String(CLIENT_PROTOCOL), 'X-Client-Version': clientBuild } }).then(async response => {
      if (!response.ok) throw new Error('无法核对后台版本，请刷新后重试');
      const value = await response.json();
      if (!Number.isSafeInteger(value.minClientProtocol) || !Number.isSafeInteger(value.currentClientProtocol)) throw new Error('后台版本响应无效，请刷新后重试');
      clientCapabilities = value;
    }).finally(() => { capabilitiesRequest = null; });
    await capabilitiesRequest;
  }
  if (CLIENT_PROTOCOL < clientCapabilities.minClientProtocol) { const error = new Error('当前后台需要更新，请刷新页面后重试。历史订单仍可查询。'); error.status = 426; error.code = 'CLIENT_UPGRADE_REQUIRED'; throw error; }
}
const app = document.querySelector('#app');
const state = { user: null, merchant: null, managementMerchant: null, wikiProjects: [], wikiRequest: null, wikiProjectId: null, merchants: [], merchantId: null, merchantGeneration: 0, merchantRefreshGeneration: 0, deviceVenue: { scope: '', items: [], selectedId: null }, page: 'overview', sequence: 0, timer: null, challenge: null, loginGeneration: 0, filters: { devices: { page: 1, search: '' }, orders: { page: 1, search: '', status: '' }, users: { page: 1, search: '', scope: 'employees' } } };
function resetRentalRecordFilters() {
  state.filters['rental-events'] = { page: 1, search: '', event: '', rentalId: '' };
  state.filters.renters = { page: 1, search: '', deviceUuid: '', deviceSn: '' };
}
resetRentalRecordFilters();
let userLookupPhone = '';
const deviceLabels = { AVAILABLE: ['可租赁', 'green'], RESERVED: ['待支付占用', 'amber'], RENTED: ['租赁中', 'blue'], SETTLING: ['结算中', 'amber'], DISABLED: ['已停租', ''] };
const orderLabels = { PENDING_PAYMENT: ['待支付', 'amber'], ACTIVE: ['租赁中', 'blue'], ENDED: ['已结束', 'green'], CANCELLED: ['已取消', ''], COMPENSATING: ['补偿退款中', 'amber'] };
const refundLabels = { PENDING: '待退款', PROCESSING: '退款处理中', SUCCESS: '退款成功', ABNORMAL: '退款异常', CLOSED: '退款关闭' };
const paymentLabels = { NOTPAY: '未支付', USERPAYING: '支付中', SUCCESS: '已支付', CLOSED: '已关闭', REVOKED: '已撤销', PAYERROR: '支付失败', REFUND: '转入退款' };
const rentalEventLabels = {
  RESERVED: ['预留设备', 'amber'],
  PAYMENT_CONFIRMED: ['支付确认', 'blue'],
  PAYMENT_CLOSED: ['支付关闭', ''],
  LOCAL_ORDER_CANCELLED: ['订单取消', ''],
  RENTAL_ENDED: ['确认归还', 'blue'],
  LATE_PAYMENT_REFUND: ['迟到支付转退款', 'amber'],
  REFUND_SUCCESS: ['退款成功', 'green'],
  REFUND_EXCEPTION: ['退款异常', 'amber'],
};
let dialogSequence = 0;
const pages = { wiki: ['Wiki', 'WIKI', '选择项目，查找点位、吉祥物和制作资料。'], overview: ['运营总览', 'OVERVIEW', '设备与租赁状态，一目了然。'], venues: ['场地', 'VENUES', '场地隶属当前商户，设备按所属场地的租金与押金收费。'], devices: ['设备管理', 'DEVICES', '设备绑定本商户场地，商户归属由场地继承；管理设备租赁开关。'], orders: ['租赁订单', 'RENTALS', '查看当前商户租赁记录及服务端确认的支付、退款状态。'], 'rental-events': ['租赁日志', 'RENTAL LOG', '查看当前商户的设备预留、支付、归还和退款事件。'], renters: ['历史租客', 'RENTERS', '查看在当前商户开始过租赁的用户。'], users: ['权限管理', 'ACCESS', '按当前商户及权限管理用户身份。'], merchants: ['商户管理', 'MERCHANTS', '管理商户资料及收款配置，统一使用平台小程序入口。'], branding: ['品牌设置', 'BRANDING', '设置本商户通用的小程序显示名称与 Logo。'] };
const roles = {
  user: { label: '普通用户', rank: 0, description: '可以租赁设备、查询自己的订单与退款进度，不能管理设备或办理退款。' },
  developer: { label: '开发者', rank: 0.5, description: '可在 Web 后台查看全部 Wiki 内容，无需归属商户。' },
  manager: { label: '设备管理员', rank: 1, description: '可在所属商户选择景点并查看该景点设备；在小程序管理设备、确认归还及退款。' },
  adminer: { label: '商户管理员', rank: 2, description: '管理所属商户的设备和业务，可授权普通用户成为设备管理员或商户管理员，也可撤销本商户设备管理员的权限。' },
  root: { label: 'ROOT · 超级管理员', rank: 3, description: '最高管理权限，可将其他非 ROOT 账号设为普通用户、开发者、设备管理员或商户管理员。ROOT 身份仅由指定手机号验证确认，此页面不能授予或修改。' },
};
const roleLabel = role => (Object.hasOwn(roles, role) ? roles[role] : roles.user).label;
const canUseAdmin = role => ['manager', 'adminer', 'root'].includes(role);
const canEnterAdmin = role => role === 'developer' || canUseAdmin(role);
const canManageUsers = role => ['adminer', 'root'].includes(role);
const canManageVenues = role => ['adminer', 'root'].includes(role);
const canManageBranding = role => ['adminer', 'root'].includes(role);
const canViewRenters = role => ['adminer', 'root'].includes(role);
const brandingThemes = { aero: ['晴空蓝', '清爽明亮，轻盈科技感'], forest: ['森林绿', '自然安静，适合户外场景'], sunset: ['落日橙', '温暖活力，适合文旅体验'], ink: ['曜石黑', '深色界面，简洁沉稳'] };
function isRentalRecordsPage(page) { return page === 'rental-events' || page === 'renters'; }
function canOpenPage(page) {
  if (state.user?.role === 'developer') return page === 'wiki';
  if (!Object.hasOwn(pages, page)) return false;
  if (page === 'wiki') return canOpenWiki();
  if (page === 'rental-events') return canUseAdmin(state.user?.role);
  if (page === 'renters') return canViewRenters(state.user?.role);
  if (page === 'users') return canManageUsers(state.user?.role);
  if (page === 'branding') return canManageBranding(state.user?.role);
  return true;
}
function defaultPage() { return state.user?.role === 'developer' ? 'wiki' : 'overview'; }
function wikiProjectFromUrl() {
  return location.hash.match(/^#wiki\/([a-z][a-z0-9-]{0,47})$/)?.[1] || null;
}
function pageFromUrl() {
  const page = wikiProjectFromUrl() ? 'wiki' : location.hash.slice(1);
  return canOpenPage(page) ? page : defaultPage();
}
function isPhoneLookup(page) { return page === 'users' && state.user?.role === 'adminer' && state.filters.users.scope === 'phone'; }
function managementMerchantId() {
  const value = state.user?.role === 'root' ? state.merchantId : ['manager', 'adminer'].includes(state.user?.role) ? state.managementMerchant?.id ?? state.user.merchantId : null;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}
function managementMerchant() {
  const id = managementMerchantId(); if (!id) return null;
  if (state.user?.role !== 'root' && state.managementMerchant?.id === id) return state.managementMerchant;
  const listed = state.merchants.find(value => value.id === id);
  return listed || (state.merchant?.id === id && (!state.merchants.length || state.user?.role !== 'root') ? state.merchant : null);
}
function urlMerchantId() {
  const values = new URLSearchParams(location.search).getAll('merchantId');
  if (!values.length) return undefined;
  const id = Number(values[0]);
  return values.length === 1 && /^[1-9]\d*$/.test(values[0]) && Number.isSafeInteger(id) ? id : null;
}
function syncAdminUrl() {
  const id = managementMerchant()?.id;
  const url = new URL(location.href);
  const values = url.searchParams.getAll('merchantId');
  const merchantMatches = id ? values.length === 1 && values[0] === String(id) : !values.length;
  const needsWikiHash = state.user?.role === 'developer' && url.hash !== '#wiki' && !wikiProjectFromUrl();
  if (merchantMatches && !needsWikiHash) return;
  if (id) url.searchParams.set('merchantId', String(id));
  else url.searchParams.delete('merchantId');
  if (needsWikiHash) url.hash = '#wiki';
  history.replaceState(history.state, '', url);
}
function merchantLabel(merchant) { return (merchant.name || '商户 #' + merchant.id) + '（' + (merchant.code ? merchant.code + ' / ' : '') + 'ID ' + merchant.id + '）'; }
function managementContextScope() { return state.user ? [state.user.id, state.user.role, state.user.authVersion ?? state.user.auth_version ?? '', managementMerchantId(), state.loginGeneration, state.merchantGeneration].join(':') : ''; }
function managerDeviceScope() { return state.user?.role === 'manager' ? managementContextScope() : ''; }
function managerDeviceVenue() {
  return state.deviceVenue.scope === managerDeviceScope() ? state.deviceVenue.items.find(venue => venue.id === state.deviceVenue.selectedId) || null : null;
}
function renderManagerVenuePrompt(content) {
  const card = el('div', 'card'), empty = el('div', 'empty');
  card.append(renderToolbar('devices', { total: 0 }));
  append(empty, el('h3', '', state.deviceVenue.items.length ? '请选择当前景点' : '当前商户暂无景点'), el('p', '', state.deviceVenue.items.length ? '选择后仅显示该景点的设备，可随时切换当前商户下的其他景点。' : '请由商户管理员先创建景点，再管理该景点的设备。'));
  card.append(empty); content.replaceChildren(card);
}
function merchantParentTitle() { return state.user?.role === 'root' ? '商户管理' : '我的商户'; }
function applyManagementSession(session) {
  state.user = session.user;
  state.wikiProjects = []; state.wikiRequest = null; state.wikiProjectId = null;
  userLookupPhone = '';
  resetRentalRecordFilters();
  if (state.filters.users.scope === 'phone' || session.user.role !== 'root') state.filters.users.scope = 'employees';
  // Root has no staff membership; the session merchant is the entry's default scope.
  let merchant = null;
  if (session.user.role === 'root') merchant = session.merchant;
  else if (session.user.role !== 'developer') merchant = Object.hasOwn(session, 'managementMerchant') ? session.managementMerchant : session.merchant;
  state.managementMerchant = session.user.role === 'root' ? null : merchant || null;
  state.merchants = [];
  state.merchant = merchant || null; state.merchantId = merchant?.id || null; state.merchantGeneration++;
}
function changeManagementMerchant(merchant) {
  state.sequence++; state.merchantGeneration++;
  document.querySelectorAll('dialog').forEach(dialog => dialog.close());
  state.merchant = merchant; state.merchantId = merchant?.id ?? null;
  for (const filters of Object.values(state.filters)) filters.page = 1;
  resetRentalRecordFilters();
  syncAdminUrl(); renderMerchantContext();
}
function selectManagementMerchant(merchant) {
  if (state.user?.role !== 'root' || !state.merchants.some(value => value.id === merchant?.id) || !Number.isSafeInteger(merchant?.id) || merchant.id < 1) return false;
  changeManagementMerchant(merchant);
  return true;
}
function openMerchantVenues(merchant = managementMerchant()) {
  if (state.user?.role === 'root') { if (!selectManagementMerchant(merchant)) { toast('请先选择场地所属商户'); return; } }
  else if (!managementMerchant() || merchant?.id !== managementMerchantId()) { toast('只能查看自己所属商户的场地'); return; }
  navigate('venues');
}
function assignableRoles(actor, target) {
  if (!actor || !target || String(actor.id) === String(target.id) || target.role === 'root' || !Object.hasOwn(roles, target.role)) return [];
  let allowed = [];
  if (actor.role === 'root') allowed = ['user', 'manager', 'adminer', 'developer'];
  if (actor.role === 'adminer' && target.role === 'manager') allowed = ['user', 'manager'];
  if (actor.role === 'adminer' && target.role === 'user' && Array.isArray(target.allowedRoles)) allowed = ['manager', 'adminer'];
  return Array.isArray(target.allowedRoles) ? allowed.filter(role => target.allowedRoles.includes(role)) : allowed;
}
const money = cents => Number.isSafeInteger(Number(cents)) ? (Number(cents) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const time = value => { const date = new Date(value); return value && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }) : '—'; };
function el(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = String(text); return node; }
function icon(name, tone = 'muted', className = '') { const node = el('img', 'icon ' + className); node.src = '/admin/assets/icons/' + name + '-' + tone + '.svg'; node.alt = ''; node.setAttribute('aria-hidden', 'true'); node.width = node.height = 20; return node; }
function button(label, action, className = '', iconName) { const node = el('button', className); node.type = 'button'; if (iconName) node.append(icon(iconName, className.includes('secondary') || className.includes('text-button') ? 'blue' : 'white')); node.append(el('span', '', label)); if (action) node.addEventListener('click', action); return node; }
function append(parent, ...nodes) { for (const node of nodes) if (node) parent.append(node); return parent; }
function badge(value, labels) { const pair = labels[value] || [value || '—', '']; return el('span', 'status ' + pair[1], pair[0]); }
function textCell(primary, secondary) { const cell = el('td'); append(cell, el('div', 'cell-main', primary)); if (secondary) append(cell, el('div', 'cell-sub', secondary)); return cell; }
function userAvatarUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\x7f]/.test(value)) return '';
  if (/^\/api\/v2\/rental\/profile\/avatars\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?$/.test(value)) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash ? url.href : '';
  } catch { return ''; }
}
function userAvatar(user, className = '') {
  const node = el('span', 'user-avatar ' + className); node.setAttribute('aria-hidden', 'true'); node.append(icon('user'));
  const source = userAvatarUrl(user.avatar);
  if (source) {
    const image = el('img', 'user-avatar-image'); image.alt = ''; image.width = image.height = 36; image.loading = 'lazy'; image.decoding = 'async'; image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => image.remove(), { once: true }); image.setAttribute('src', source); node.append(image);
  }
  return node;
}
function userCell(user, includePhone = true) {
  const cell = el('td'), identity = el('div', 'user-identity'), copy = el('div', 'user-copy');
  const name = el('div', 'cell-main', userName(user, includePhone)); name.title = name.textContent;
  append(copy, name, el('div', 'cell-sub', 'ID ' + user.id)); append(identity, userAvatar(user), copy); cell.append(identity); return cell;
}
function message(text, className = 'error') { const node = el('div', className, text); node.setAttribute('role', 'alert'); return node; }
function toast(text) { document.querySelector('.toast')?.remove(); const node = el('div', 'toast', text); node.setAttribute('role', 'status'); document.body.append(node); setTimeout(() => node.remove(), 4500); }
function stopPolling() { clearTimeout(state.timer); state.timer = null; }
async function api(path, options = {}) {
  if (options.method && options.method !== 'GET' && !path.startsWith(AUTH)) await requireClientProtocol();
  const { beforeDispatch, requestCurrent, merchantScoped = true, ...requestOptions } = options;
  if (beforeDispatch) beforeDispatch();
  let response;
    try { response = await fetch(API + path, { credentials: 'same-origin', cache: 'no-store', ...requestOptions, headers: { Accept: 'application/json', 'X-Client-Protocol': String(CLIENT_PROTOCOL), 'X-Client-Version': clientBuild, ...(options.method ? { 'Content-Type': 'application/json' } : {}), ...(merchantScoped && managementMerchantId() && !path.startsWith(AUTH) && !path.startsWith('/rental/admin/merchants') ? { 'X-Merchant-Id': String(managementMerchantId()) } : {}), ...options.headers } }); }
  catch { throw new Error('网络连接失败，请检查网络后重试'); }
  let data;
  try { data = await response.json(); } catch { throw new Error('服务响应无效，请稍后重试'); }
  if (!response.ok) {
    const error = new Error(data.message || '操作未完成，请稍后重试');
    error.status = response.status;
    error.code = data.code || '';
    if (data.code === 'CLIENT_UPGRADE_REQUIRED') clientCapabilities = { minClientProtocol: data.minClientProtocol || CLIENT_PROTOCOL + 1, currentClientProtocol: data.currentClientProtocol || CLIENT_PROTOCOL + 1 };
    if (response.status === 401 && state.user && (!requestCurrent || requestCurrent())) {
      state.user = null;
      document.querySelectorAll('dialog').forEach(dialog => dialog.close());
      showLogin('登录已过期，请重新扫码登录');
    }
    throw error;
  }
  return data;
}
const write = (path, body = {}, method = 'POST') => api(path, { method, body: JSON.stringify(body) });
function brand() {
  const node = el('div', 'brand');
  const label = el('div');
  append(label, el('div', 'brand-name', 'AR设备租赁'), el('small', '', 'RENTAL CONSOLE'));
  return append(node, el('div', 'brand-mark', 'AR'), label);
}
async function boot() {
  stopPolling();
  state.loginGeneration++;
  app.replaceChildren(el('div', 'boot', '正在连接管理后台…'));
  fetch('/admin/version.json', { cache: 'no-store' }).then(response => response.ok ? response.json() : null).then(value => { if (/^[a-f0-9]{40}$/.test(value?.gitCommit || '')) clientBuild = value.gitCommit; }).catch(() => {});
  requireClientProtocol().catch(error => toast(error.message));
  try {
    const result = await api(AUTH + '/session');
    if (!result.user || !canEnterAdmin(result.user.role)) throw new Error('当前账号没有管理权限');
    await enterManagementSession(result);
  } catch (error) {
    if (error.status === 401) return showLogin();
    if (error.status === 403) return showLogin(error.message || '请使用已授权的微信账号重新扫码');
    showConnectionError(error);
  }
}
function showConnectionError(error) {
  const outer = el('div', 'boot');
  const box = el('div', 'session-error');
  append(box, el('h2', '', '暂时无法连接管理后台'), el('p', '', error.message), button('重新连接', boot));
  append(outer, box); app.replaceChildren(outer);
}
async function enterManagementSession(session) {
  applyManagementSession(session);
  if (state.user.role === 'adminer' && managementMerchantId()) {
    const wikiLogin = state.loginGeneration;
    try { await refreshWikiProjects(); } catch { /* Keep the rest of Admin available. */ }
    if (wikiLogin !== state.loginGeneration || !state.user) return;
  }
  if (state.user.role !== 'root' || urlMerchantId() === undefined) return shell();
  const generation = state.loginGeneration;
  app.replaceChildren(el('div', 'boot', '正在确认当前商户…'));
  try { await refreshMerchants({ restoreFromUrl: true }); }
  catch (error) {
    if (generation === state.loginGeneration) {
      state.user = null;
      showConnectionError(error);
    }
    return;
  }
  if (generation !== state.loginGeneration) return;
  const unavailable = urlMerchantId() !== undefined && !managementMerchant();
  shell(true);
  if (unavailable) toast('链接中的商户不可用，请重新选择');
}
function showLogin(reason = '') {
  state.wikiProjects = []; state.wikiRequest = null; state.wikiProjectId = null;
  userLookupPhone = '';
  resetRentalRecordFilters();
  document.title = '微信扫码登录 · AR设备租赁';
  state.user = null; state.merchant = null; state.managementMerchant = null; state.merchantId = null; state.merchants = []; state.merchantGeneration++; state.sequence++; stopPolling();
  const generation = ++state.loginGeneration;
  const login = el('main', 'login');
  const story = el('section', 'login-story');
  const intro = el('div', 'login-message');
  const title = el('h1'); append(title, document.createTextNode('让每一台设备，'), el('br'), document.createTextNode('有序流转。'));
  const features = el('div', 'login-features'); for (const label of ['设备配置', '租赁记录', '权限管理']) append(features, append(el('span'), icon('check', 'blue'), document.createTextNode(label)));
  const product = el('img', 'login-product'); product.src = '/admin/assets/aero-glasses.png'; product.alt = 'AR 智能眼镜'; product.width = 1881; product.height = 836;
  append(intro, el('div', 'eyebrow', 'AR RENTAL · MANAGEMENT'), title, el('p', '', '连接设备、租赁与运营。\n在一个清晰的工作台，掌握业务当前状态。'), product, features);
  append(story, brand(), intro, el('div', 'login-foot', 'AR设备租赁  /  管理工作台'));
  const side = el('section', 'login-side');
  const card = el('div', 'login-card');
  const qrFrame = el('div', 'qr-frame');
  const fallback = el('div', 'qr-fallback');
  const spinner = el('span', 'spin'); append(fallback, spinner, el('span', '', '正在生成微信小程序码…'));
  const image = el('img'); image.alt = '使用微信扫一扫，进入AR设备租赁小程序确认登录'; image.hidden = true;
  append(qrFrame, fallback, image);
  const status = el('p', 'qr-status', '使用微信扫一扫，在手机上确认登录'); status.setAttribute('role', 'status');
  const code = el('div', 'confirmation-code'); code.hidden = true;
  const refresh = button('刷新二维码', () => startChallenge(generation, controls), 'text-button'); refresh.disabled = true;
  const errorBox = message(reason, 'error login-error');
  append(card, el('h2', '', '微信扫码登录'), el('p', 'muted', '使用已授权的管理员微信账号'), qrFrame, status, code, refresh, errorBox, el('p', 'login-help', '扫码后在小程序确认手机号，再核对两端确认码。\n首次使用需完成管理员授权。'));
  append(side, card); append(login, story, side); app.replaceChildren(login);
  const controls = { image, fallback, status, code, refresh, errorBox };
  startChallenge(generation, controls);
}
async function startChallenge(generation, ui) {
  if (generation !== state.loginGeneration) return;
  stopPolling();
  const attempt = Symbol('challenge'); state.challenge = attempt;
  ui.refresh.disabled = true; ui.errorBox.textContent = ''; ui.image.hidden = true; ui.image.removeAttribute('src'); ui.fallback.hidden = false;
  ui.fallback.replaceChildren(el('span', 'spin'), el('span', '', '正在生成微信小程序码…'));
  ui.status.textContent = '使用微信扫一扫，在手机上确认登录'; ui.code.hidden = true;
  const current = () => generation === state.loginGeneration && state.challenge === attempt;
  try {
    const result = await write(AUTH + '/challenges');
    if (!current()) return;
    if (typeof result.id !== 'string' || !/^[a-f0-9]{32}$/.test(result.id) || typeof result.qrcodeUrl !== 'string') throw new Error('登录二维码响应无效，请重试');
    const url = new URL(result.qrcodeUrl, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith(API + AUTH + '/challenges/')) throw new Error('登录二维码地址无效');
    ui.code.replaceChildren(el('span', '', '登录确认码'), el('strong', '', result.confirmationCode || '—')); ui.code.hidden = false;
    ui.image.onload = () => {
      if (!current()) return;
      ui.image.hidden = false; ui.fallback.hidden = true; ui.refresh.disabled = false;
      pollChallenge(result, current, ui);
    };
    ui.image.onerror = () => {
      if (!current()) return;
      ui.fallback.replaceChildren(el('span', '', '二维码暂时无法生成')); ui.image.hidden = true; ui.refresh.disabled = false;
      ui.errorBox.textContent = '请确认微信服务和小程序发布状态，或刷新重试'; ui.status.textContent = '二维码加载失败';
    };
    ui.image.src = url.href;
  } catch (error) {
    if (!current()) return;
    ui.fallback.replaceChildren(el('span', '', '暂时无法生成登录码')); ui.errorBox.textContent = error.message; ui.refresh.disabled = false; ui.status.textContent = '请刷新二维码重试';
  }
}
function completeLogin(session, current) {
  if (!current()) return;
  if (!session.user || !canEnterAdmin(session.user.role)) throw new Error('当前账号没有管理权限');
  stopPolling(); state.loginGeneration++;
  return enterManagementSession(session);
}
async function recoverLogin(current) {
  let session;
  try { session = await api(AUTH + '/session'); }
  catch (error) {
    if (error.status === 401 || error.status === 403) return false;
    throw new Error('暂时无法确认登录状态，请刷新页面重新连接');
  }
  if (!current()) return true;
  await completeLogin(session, current);
  return true;
}
async function pollChallenge(challenge, current, ui) {
  if (!current()) return;
  if (Date.parse(challenge.expiresAt) <= Date.now()) { ui.status.textContent = '二维码已过期，请刷新'; ui.image.hidden = true; ui.fallback.replaceChildren(el('span', '', '二维码已过期')); ui.fallback.hidden = false; return; }
  try {
    const result = await api(AUTH + '/challenges/' + encodeURIComponent(challenge.id));
    if (!current()) return;
    if (result.status === 'confirmed') {
      ui.status.textContent = '已确认，正在安全登录…'; ui.refresh.disabled = true;
      try {
        const session = await write(AUTH + '/challenges/' + encodeURIComponent(challenge.id) + '/consume');
        return completeLogin(session, current);
      } catch (error) {
        if (!current()) return;
        // A lost response or another tab may have already established the cookie.
        // Read the session once; never retry this one-time consume operation.
        if (await recoverLogin(current)) return;
        throw error;
      }
    }
    if (result.status === 'consumed' && await recoverLogin(current)) return;
    if (!current()) return;
    if (['cancelled', 'expired', 'consumed'].includes(result.status)) {
      ui.status.textContent = result.status === 'cancelled' ? '手机已取消登录，请刷新二维码' : '二维码已失效，请刷新';
      ui.image.hidden = true; ui.fallback.hidden = false; ui.fallback.replaceChildren(el('span', '', ui.status.textContent)); ui.refresh.disabled = false; return;
    }
    ui.status.textContent = result.status === 'scanned' ? '已扫码，请在手机上核对确认码并确认' : '使用微信扫一扫，在手机上确认登录';
    state.timer = setTimeout(() => pollChallenge(challenge, current, ui), 3000);
  } catch (error) {
    if (!current()) return;
    ui.errorBox.textContent = error.message; ui.status.textContent = '登录状态暂时不可用，请刷新重试'; ui.refresh.disabled = false;
  }
}
function shell(merchantsReady = false) {
  state.loginGeneration++; stopPolling();
  const wikiOnly = state.user.role === 'developer';
  const shellNode = el('div', 'shell');
  const sidebar = el('aside', 'sidebar');
  const nav = el('nav', 'nav'); nav.setAttribute('aria-label', '管理后台导航');
  const navLink = (key, name, label = pages[key][0]) => {
    const link = el('a', 'nav-link'); link.href = '#' + key; link.dataset.page = key;
    const image = icon(name, 'white', 'nav-icon'); image.dataset.icon = name;
    append(link, image, el('span', '', label));
    link.addEventListener('click', event => {
      event.preventDefault();
      if (key === 'venues' && !managementMerchant()) { toast('请先选择场地所属商户'); navigate('merchants'); return; }
      navigate(key);
    }); return link;
  };
  for (const [key, name] of [['overview', 'home'], ['devices', 'cube'], ['orders', 'clipboard'], ['rental-events', 'clipboard'], ['renters', 'user'], ['users', 'shield']]) {
    if (canOpenPage(key)) nav.append(navLink(key, name));
  }
  if (wikiEligibleRole(state.user.role)) {
    const wikiLink = navLink('wiki', 'clipboard');
    wikiLink.id = 'wiki-nav';
    wikiLink.hidden = !canOpenWiki();
    nav.append(wikiLink);
  }
  if (!wikiOnly) {
    const merchantGroup = el('div', 'nav-group'); merchantGroup.setAttribute('aria-label', merchantParentTitle());
    const merchantLink = navLink('merchants', 'settings', merchantParentTitle()); merchantLink.classList.add('nav-parent');
    const subnav = el('div', 'subnav'); subnav.setAttribute('aria-label', merchantParentTitle() + '子导航');
    const venuesLink = navLink('venues', 'chevron-right', '场地'); venuesLink.classList.add('venue-nav'); venuesLink.dataset.parent = 'merchants';
    append(subnav, el('span', 'nav-merchant-scope'), venuesLink);
    if (canManageBranding(state.user.role)) { const link = navLink('branding', 'settings', '品牌设置'); link.classList.add('venue-nav'); subnav.append(link); }
    append(merchantGroup, merchantLink, subnav); nav.append(merchantGroup);
  }
  const sidebarFoot = el('div', 'sidebar-foot'); append(sidebarFoot, icon('shield', 'white'), el('span', '', roleLabel(state.user.role)));
  append(sidebar, brand(), el('div', 'nav-label', '管理工作台'), nav, sidebarFoot);
  const work = el('div', 'workspace');
  const top = el('header', 'topbar');
  const crumb = el('div', 'topbar-title'); append(crumb, el('span', 'topbar-brand', 'AR设备租赁'), el('strong', 'breadcrumb', '运营总览'));
  const account = el('div', 'account');
  const date = el('time', 'topbar-date', new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())); date.dateTime = date.textContent;
  const accountName = el('div', 'account-name');
  append(accountName, el('div', '', state.user.nickname || '管理员 #' + state.user.id), el('div', '', roleLabel(state.user.role)));
  if (!wikiOnly) {
    const merchantContext = el('div', 'merchant-context'); merchantContext.id = 'merchant-context';
    account.append(merchantContext);
  }
  append(account, date, userAvatar(state.user, 'account-avatar'), accountName, button('退出', logout, 'text-button', 'logout'));
  const main = el('main', 'content'); main.id = 'main-content';
  append(top, crumb, account); append(work, top, main); append(shellNode, sidebar, work); app.replaceChildren(shellNode);
  state.page = pageFromUrl();
  syncAdminUrl(); renderMerchantContext();
  if (state.user.role === 'root' && !merchantsReady && state.page !== 'merchants') refreshMerchants().catch(() => { if (state.user) toast('商户列表暂时无法加载，请在商户管理中重试'); });
  loadPage({ merchantsReady });
}
async function logout(event) {
  const target = event?.currentTarget; if (target) target.disabled = true;
  try { await write(AUTH + '/logout'); showLogin('已安全退出'); }
  catch (error) { if (state.user) toast(error.message); }
  finally { if (target) target.disabled = false; }
}
function handleLocationChange() {
  if (!state.user || !document.querySelector('#main-content')) return;
  const page = pageFromUrl();
  const id = urlMerchantId();
  const merchantChanged = state.user.role === 'root' && id !== undefined && id !== managementMerchantId();
  if (merchantChanged) {
    const merchant = state.merchants.find(value => value.id === id) || null;
    changeManagementMerchant(merchant);
    if (!merchant) toast('链接中的商户不可用，请重新选择');
  } else syncAdminUrl();
  if (state.page === page && !merchantChanged &&
    (page !== 'wiki' || state.wikiProjectId === wikiProjectFromUrl())) return;
  state.page = page;
  return loadPage();
}
window.addEventListener('hashchange', handleLocationChange);
window.addEventListener('popstate', handleLocationChange);
function navigate(page) { if (!canOpenPage(page)) return; if (location.hash === '#' + page) { state.page = page; loadPage(); } else location.hash = page; }

function wikiEligibleRole(role) {
  return role === 'root' || role === 'adminer' || role === 'developer';
}
function canOpenWiki() {
  const role = state.user?.role;
  return role === 'root' || wikiEligibleRole(role) && state.wikiProjects.length > 0;
}
function wikiAccessNotice() {
  return el('p', 'notice', '当前账号暂无 Wiki 访问权限。请联系管理员核对授权，或刷新后重试。');
}
function renderWikiNav() {
  const link = document.querySelector('#wiki-nav');
  const allowed = canOpenWiki();
  if (link) link.hidden = !allowed;
  const main = document.querySelector('#main-content');
  if (state.page !== 'wiki' || allowed || !state.user || !main) return;
  if (state.user.role === 'developer') {
    const content = main.querySelector('.wiki-page');
    if (content) content.replaceChildren(wikiAccessNotice());
    return;
  }
  state.sequence++;
  main.replaceChildren();
  navigate('overview');
}
function refreshWikiProjects() {
  const actor = state.user;
  if (!wikiEligibleRole(actor?.role)) return Promise.resolve([]);
  const login = state.loginGeneration;
  if (state.wikiRequest?.login === login) return state.wikiRequest.promise;
  const request = { login };
  const current = () => state.wikiRequest === request && state.user === actor && state.loginGeneration === login;
  state.wikiRequest = request;
  request.promise = api(WIKI_PROJECTS, { requestCurrent: current }).then(result => {
    if (!current()) return null;
    const projects = result?.items;
    if (!Array.isArray(projects) || projects.some(item =>
      !wikiProjectIdPattern.test(item?.id || '') || typeof item.title !== 'string' || typeof item.subtitle !== 'string') ||
      new Set(projects.map(item => item.id)).size !== projects.length) {
      throw new Error('Wiki 项目列表响应无效，请重试。');
    }
    state.wikiProjects = projects;
    renderWikiNav();
    return projects;
  }).catch(error => {
    if (!current()) return null;
    state.wikiProjects = [];
    renderWikiNav();
    throw error;
  }).finally(() => {
    if (state.wikiRequest === request) state.wikiRequest = null;
  });
  return request.promise;
}
function refreshWikiInOpenShell() {
  const role = state.user?.role;
  if (document.visibilityState === 'hidden' || !wikiEligibleRole(role) || role === 'root' && state.page !== 'wiki' ||
    !document.querySelector('#main-content')) return;
  const before = state.wikiProjects.map(project => project.id).join(',');
  const sequence = state.sequence;
  return refreshWikiProjects().then(projects => {
    if (!projects || state.page !== 'wiki' || sequence !== state.sequence) return;
    if (state.wikiProjectId && !projects.some(project => project.id === state.wikiProjectId) ||
      before !== projects.map(project => project.id).join(',')) return loadPage({ wikiProjects: projects });
  }).catch(() => {
    if (state.page !== 'wiki' || sequence !== state.sequence) return;
    const content = document.querySelector('#main-content .wiki-page');
    if (content) content.replaceChildren(wikiAccessNotice());
  });
}
function startWikiRefresh() {
  if (!wikiChannel && typeof BroadcastChannel === 'function') {
    wikiChannel = new BroadcastChannel('ar-rental-wiki-access');
    wikiChannel.addEventListener('message', event => {
      if (event.data === 'assignment-changed') refreshWikiInOpenShell();
    });
  }
  window.addEventListener('focus', refreshWikiInOpenShell);
  document.addEventListener?.('visibilitychange', refreshWikiInOpenShell);
  window.setInterval?.(refreshWikiInOpenShell, 30_000);
}
function checkedWikiLinkPath(value) {
  if (typeof value !== 'string' || !/^\/api\/v2\/rental\/wiki-share\/(?:[a-z][a-z0-9-]{0,47}\/)?[0-9a-f]{64}\/$/.test(value)) {
    throw new Error('分享链接响应无效，请重试。');
  }
  const url = new URL(value, location.origin);
  if (url.origin !== location.origin) throw new Error('分享链接响应无效，请重试。');
  return url;
}
function renderWikiAssignment(access, current, projectUrl) {
  const card = el('section', 'card wiki-card'), form = el('form', 'wiki-form');
  const label = el('label', 'wiki-field'), select = el('select');
  label.append(el('span', '', 'Wiki 所属商户'), select);
  const empty = el('option', '', '未指派');
  empty.value = '';
  select.append(empty);
  const statuses = { draft: '待配置', paused: '已暂停' };
  for (const merchant of access.merchants) {
    const active = merchant.status === 'active';
    if (!active && merchant.id !== access.merchantId) continue;
    const option = el('option', '', merchantLabel(merchant) + (active ? '' : ' · ' + (statuses[merchant.status] || '未启用')));
    option.value = String(merchant.id);
    option.disabled = !active;
    select.append(option);
  }
  select.value = access.merchantId === null ? '' : String(access.merchantId);
  const save = button('保存归属');
  save.type = 'submit';
  const status = el('div', 'wiki-status');
  status.setAttribute('aria-live', 'polite');
  const refreshSave = () => { save.disabled = select.disabled || select.value === (access.merchantId === null ? '' : String(access.merchantId)); };
  select.addEventListener('change', refreshSave);
  refreshSave();
  append(form, label, save);
  append(card, el('h2', '', 'Wiki 访问归属'), el('p', '', '指派后，该商户的商户管理员可访问本项目。更改或清除归属会使本项目现有的分享链接失效。'), form, status);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!current() || state.user?.role !== 'root' || save.disabled) return;
    const merchantId = select.value === '' ? null : Number(select.value);
    if (merchantId !== null && !access.merchants.some(item => item.id === merchantId && item.status === 'active')) return;
    select.disabled = true;
    refreshSave();
    status.replaceChildren();
    try {
      await api(projectUrl + '/access', { method: 'PUT', body: JSON.stringify({ merchantId }), requestCurrent: current });
      wikiChannel?.postMessage('assignment-changed');
      if (!current()) return;
      toast('Wiki 归属已保存');
      await loadPage();
    } catch (error) {
      if (current()) status.replaceChildren(message(error.message));
    } finally {
      if (current()) { select.disabled = false; refreshSave(); }
    }
  });
  return card;
}
function renderWikiSharing(current, projectUrl) {
  const linksPath = projectUrl + '/links';
  const card = el('section', 'card wiki-card'), header = el('div', 'wiki-card-heading');
  const list = el('ul', 'wiki-link-list'), created = el('div', 'wiki-created-link'), status = el('div', 'wiki-status');
  list.tabIndex = 0;
  list.setAttribute('aria-label', '已创建的分享链接');
  status.setAttribute('aria-live', 'polite');
  let revision = 0;
  const showError = error => { if (current()) status.replaceChildren(message(error.message)); };
  const refresh = async () => {
    const call = ++revision;
    try {
      const result = await api(linksPath, { requestCurrent: current });
      if (!current() || call !== revision) return;
      if (!Array.isArray(result?.items)) throw new Error('分享链接列表响应无效，请重试。');
      list.replaceChildren(...result.items.map(item => {
        const row = el('li', 'wiki-link-row');
        const id = String(item.id);
        const description = el('div');
        append(description, el('strong', '', '分享链接 ' + id), el('div', 'cell-sub', '创建于 ' + time(item.createdAt) + '，到期于 ' + time(item.expiresAt)));
        const revoke = button('撤销', async event => {
          if (!current()) return;
          const control = event.currentTarget;
          control.disabled = true;
          status.replaceChildren();
          try {
            const result = await api(linksPath + '/' + encodeURIComponent(id), { method: 'DELETE', requestCurrent: current });
            if (!current()) return;
            if (result?.success !== true) throw new Error('分享链接撤销结果无效，请刷新后重试。');
            if (created.dataset.wikiLinkId === id) { created.replaceChildren(); delete created.dataset.wikiLinkId; }
            status.textContent = '分享链接已撤销。';
            await refresh();
          } catch (error) {
            if (current()) { control.disabled = false; showError(error); }
          }
        }, 'secondary');
        revoke.setAttribute('aria-label', '撤销分享链接 ' + id);
        append(row, description, revoke);
        return row;
      }));
      if (!result.items.length) list.append(el('li', 'cell-sub', '暂无分享链接。'));
    } catch (error) { if (call === revision) showError(error); }
  };
  const create = button('创建 24 小时只读链接', async event => {
    if (!current()) return;
    const control = event.currentTarget;
    control.disabled = true;
    status.replaceChildren();
    try {
      const result = await api(linksPath, { method: 'POST', body: '{}', requestCurrent: current });
      if (!current()) return;
      const url = checkedWikiLinkPath(result?.urlPath);
      if (result?.id === undefined || result?.id === null || !Number.isFinite(new Date(result.expiresAt).getTime())) {
        throw new Error('分享链接响应无效，请重试。');
      }
      const field = el('input');
      field.readOnly = true;
      field.value = url.href;
      field.setAttribute('aria-label', '只读分享链接地址');
      const open = el('a', 'secondary', '打开分享链接');
      open.href = url.href;
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      open.setAttribute('referrerpolicy', 'no-referrer');
      const copy = button('复制链接', async () => {
        try {
          await navigator.clipboard.writeText(url.href);
          status.textContent = '已复制只读分享链接。';
        } catch {
          field.select?.();
          status.textContent = '请复制上方链接地址。';
        }
      }, 'secondary');
      created.dataset.wikiLinkId = String(result.id);
      created.replaceChildren(el('p', '', '链接到期时间：' + time(result.expiresAt)), field, rowActions(copy, open));
      status.textContent = '只读分享链接已创建。';
      await refresh();
    } catch (error) { showError(error); }
    finally { if (current()) control.disabled = false; }
  });
  const reread = button('刷新链接列表', refresh, 'secondary');
  append(header, el('h2', '', '只读分享'), rowActions(reread, create));
  append(card, header, el('p', '', '持链接的访客可在 24 小时内浏览、搜索和查看预览。原件需在后台下载。'), created, status, list);
  void refresh();
  return card;
}
function rowActions(...children) {
  return append(el('div', 'wiki-actions'), ...children);
}
function renderWikiCatalog(projects) {
  const list = el('ul', 'wiki-projects');
  list.setAttribute('aria-label', '可访问的项目');
  for (const project of projects) {
    const link = el('a', 'wiki-project-card');
    link.href = '#wiki/' + project.id;
    link.dataset.projectId = project.id;
    const cover = el('img', 'wiki-project-cover');
    cover.src = WIKI_PROJECT_FILES + project.id + '/media/assets/cover.webp';
    cover.alt = '';
    cover.decoding = 'async';
    const text = append(el('div', 'wiki-project-text'), el('h2', '', project.title),
      el('p', '', project.subtitle), el('span', 'wiki-project-action', '打开项目 Wiki'));
    append(list, append(el('li'), append(link, cover, text)));
  }
  return projects.length ? list : wikiAccessNotice();
}
async function renderWikiPage(content, sequence, cachedProjects) {
  const actor = state.user;
  const isOpen = () => sequence === state.sequence && state.page === 'wiki' && state.user === actor;
  const selectedId = state.wikiProjectId;
  content.classList.add('wiki-page');
  const projects = cachedProjects ?? await refreshWikiProjects();
  if (!projects || !isOpen()) return;
  const project = projects.find(item => item.id === selectedId);
  if (!project) {
    if (selectedId) {
      const url = new URL(location.href);
      url.hash = '#wiki';
      history.replaceState(history.state, '', url);
      state.wikiProjectId = null;
    }
    const title = document.querySelector('#main-content .page-heading');
    if (title) title.hidden = false;
    content.replaceChildren(renderWikiCatalog(projects));
    return;
  }
  const current = () => isOpen() && state.wikiProjects.some(item => item.id === project.id);
  const back = el('a', 'secondary wiki-back', '返回项目列表');
  back.href = '#wiki';
  const bar = append(el('div', 'wiki-detail-bar'), back);
  const frame = el('iframe', 'wiki-frame');
  frame.setAttribute('title', project.title + ' 项目 Wiki');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('src', WIKI_PROJECT_FILES + project.id + '/');
  if (actor.role !== 'root' && actor.role !== 'adminer') {
    content.replaceChildren(bar, frame);
    return;
  }
  const projectUrl = WIKI_PROJECTS + '/' + project.id;
  const settings = append(el('details', 'wiki-project-settings'), el('summary', '', '项目访问与分享'));
  content.replaceChildren(bar, settings, frame);
  try {
    const access = await api(projectUrl + '/access', { requestCurrent: current });
    if (!current()) return;
    if (access?.canRead !== true) {
      const allowed = state.wikiProjects.filter(item => item.id !== project.id);
      state.wikiProjects = allowed;
      renderWikiNav();
      if (isOpen()) return loadPage({ wikiProjects: allowed });
      return;
    }
    if (actor.role === 'root') {
      const merchants = Array.isArray(access.merchants) ? access.merchants.filter(item => item && Number.isSafeInteger(item.id) && item.id > 0) : null;
      if (!merchants || access.merchantId !== null && (!Number.isSafeInteger(access.merchantId) || access.merchantId < 1)) {
        throw new Error('项目权限响应无效，请重试。');
      }
      settings.append(renderWikiAssignment({ ...access, merchants }, current, projectUrl));
    }
    settings.append(renderWikiSharing(current, projectUrl));
  } catch (error) {
    if (current()) settings.append(message(error.message));
  }
}

function heading(page) {
  const node = el('div', 'page-heading' + (page === 'devices' ? ' device-hero' : ''));
  const scope = managementMerchant();
  const title = page === 'merchants' ? merchantParentTitle() : page === 'venues' ? (scope ? scope.name || '商户 #' + scope.id : '请选择商户') + ' / 场地' : pages[page][0];
  const text = el('div'); append(text, el('h1', '', title), el('p', '', pages[page][2])); node.append(text);
  if (page === 'devices') {
    const product = el('img', 'device-hero-image'); product.src = '/admin/assets/aero-glasses.png'; product.alt = 'AR 智能眼镜'; product.width = 1881; product.height = 836; node.append(product);
  } else if (page === 'merchants' && state.user.role === 'root') node.append(button('新建商户', () => merchantDialog(), '', 'plus'));
  else if (page === 'venues' || page === 'branding') {
    const actions = el('div', 'page-heading-actions');
    actions.append(button(state.user.role === 'root' ? '返回商户列表' : '返回我的商户', () => navigate('merchants'), 'secondary', 'arrow-left'));
    if (page === 'venues' && scope && canManageVenues(state.user.role)) actions.append(button('新建场地', () => venueDialog(), '', 'plus'));
    if (page === 'branding' && scope) actions.append(button('重新加载', () => loadPage(), 'secondary', 'refresh'));
    node.append(actions);
  } else node.append(button(page === 'wiki' ? '刷新项目' : '刷新数据', () => loadPage(), 'secondary', 'refresh'));
  return node;
}
function renderPageBreadcrumb(page) {
  const breadcrumb = document.querySelector('.breadcrumb'); if (!breadcrumb) return;
  if (!['venues', 'branding'].includes(page)) { breadcrumb.textContent = page === 'merchants' ? merchantParentTitle() : pages[page][0]; return; }
  const parent = el('a', '', merchantParentTitle()); parent.href = '#merchants';
  parent.addEventListener('click', event => { event.preventDefault(); navigate('merchants'); });
  breadcrumb.replaceChildren(parent, document.createTextNode(' / ' + (managementMerchant()?.name || '请选择商户') + ' / ' + pages[page][0]));
}

async function loadPage({ merchantsReady = false, wikiProjects } = {}) {
  if (!state.user) return;
  if (!canOpenPage(state.page)) state.page = defaultPage();
  const page = state.page;
  state.wikiProjectId = page === 'wiki' ? wikiProjectFromUrl() : null;
  if (page !== 'users') userLookupPhone = '';
  const sequence = ++state.sequence;
  const selectedMerchantId = managementMerchantId();
  const rentalRecords = isRentalRecordsPage(page);
  const rentalRecordsScope = rentalRecords ? managementContextScope() : '';
  const currentRentalRecords = () => sequence === state.sequence && state.page === page && rentalRecordsScope === managementContextScope() && canOpenPage(page);
  const phoneLookup = isPhoneLookup(page), phone = phoneLookup ? userLookupPhone : '';
  const currentPhoneLookup = () => sequence === state.sequence && isPhoneLookup(state.page) && phone === userLookupPhone && selectedMerchantId === managementMerchantId();
  const deviceScope = page === 'devices' ? managementContextScope() : '';
  const currentDevices = () => sequence === state.sequence && deviceScope && deviceScope === managementContextScope();
  const managerScope = page === 'devices' ? managerDeviceScope() : '';
  const currentManagerDevices = () => currentDevices() && managerScope && managerScope === managerDeviceScope();
  const main = document.querySelector('#main-content'); if (!main) return;
  for (const link of document.querySelectorAll('.nav a')) {
    link.classList.toggle('active', link.dataset.page === page || link.classList.contains('nav-parent') && ['venues', 'branding'].includes(page));
    if (link.dataset.page === page) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    const image = link.querySelector('.nav-icon'); if (image) image.src = '/admin/assets/icons/' + image.dataset.icon + '-white.svg';
  }
  renderPageBreadcrumb(page); document.title = (page === 'venues' ? merchantParentTitle() + ' / ' + merchantName() + ' / 场地' : page === 'merchants' ? merchantParentTitle() : pages[page][0]) + ' · AR设备租赁';
  const content = el('section'); content.setAttribute('aria-label', pages[page][0]);
  const loading = el('div', 'loading'); loading.setAttribute('role', 'status'); append(loading, el('span', 'spin'), document.createTextNode('正在加载数据…'));
  const title = heading(page);
  title.hidden = page === 'wiki' && state.wikiProjectId !== null;
  main.replaceChildren(title, content);
  content.append(loading);
  if (!['merchants', 'wiki'].includes(page) && !managementMerchant()) { content.replaceChildren(el('p', 'notice', rentalRecords ? '请先选择要查询的商户。' : '请先选择所属商户；场地与设备必须在商户下管理。'), button('前往' + merchantParentTitle(), () => navigate('merchants'), 'secondary')); return; }
  try {
    if (page === 'wiki') {
      await renderWikiPage(content, sequence, wikiProjects);
    } else if (page === 'merchants') {
      if (state.user.role === 'root' && !merchantsReady) await refreshMerchants();
      if (sequence === state.sequence && state.user) renderMerchants(content);
    } else if (page === 'venues') {
      const result = await api('/rental/admin/venues', { headers: { 'X-Merchant-Id': String(selectedMerchantId) } });
      if (sequence === state.sequence && state.user && selectedMerchantId === managementMerchantId()) renderVenues(content, result);
    } else if (page === 'branding') {
      const scope = managementContextScope();
      const result = await api('/rental/admin/branding', { headers: { 'X-Merchant-Id': String(selectedMerchantId) } });
      if (sequence === state.sequence && state.user && scope === managementContextScope() && canManageBranding(state.user.role)) renderBranding(content, result);
    } else if (rentalRecords) {
      const query = new URLSearchParams(Object.entries(state.filters[page]).filter(([, value]) => value !== ''));
      const result = await api('/rental/admin/' + page + '?' + query, { headers: { 'X-Merchant-Id': String(selectedMerchantId) }, requestCurrent: currentRentalRecords });
      if (currentRentalRecords()) renderList(content, page, result, null);
    } else if (page === 'overview') {
      const result = await api('/rental/admin/overview');
      if (sequence === state.sequence && result.merchant && result.merchant.id !== selectedMerchantId) throw new Error('商户范围已变化，请重新选择后加载');
      if (sequence === state.sequence && result.merchant) { state.merchant = result.merchant; state.merchantId = result.merchant.id; renderMerchantContext(); }
      if (sequence === state.sequence && state.user) renderOverview(content, result);
    } else if (page === 'devices' && managerScope) {
      if (state.deviceVenue.scope !== managerScope) {
        state.deviceVenue = { scope: managerScope, items: [], selectedId: null };
        state.filters.devices.page = 1;
      }
      const venues = await api('/rental/admin/venues', { headers: { 'X-Merchant-Id': String(selectedMerchantId) }, requestCurrent: currentManagerDevices });
      if (!currentManagerDevices()) return;
      if (!Array.isArray(venues.items) || venues.items.some(venue => !Number.isSafeInteger(venue.id) || venue.id < 1 || venue.merchantId !== selectedMerchantId || !['active', 'paused'].includes(venue.status))) throw new Error('景点列表暂时不可用，请重新加载');
      state.deviceVenue.items = venues.items;
      if (!managerDeviceVenue()) { state.deviceVenue.selectedId = venues.items.length === 1 ? venues.items[0].id : null; state.filters.devices.page = 1; }
      const venue = managerDeviceVenue();
      if (!venue) { renderManagerVenuePrompt(content); return; }
      const query = new URLSearchParams({ ...state.filters.devices, venueId: String(venue.id), 'per-page': '20' });
      const currentVenueDevices = () => currentManagerDevices() && managerDeviceVenue()?.id === venue.id;
      const result = await api('/rental/admin/devices?' + query, { headers: { 'X-Merchant-Id': String(selectedMerchantId) }, requestCurrent: currentVenueDevices });
      if (!currentVenueDevices()) return;
      if (!Array.isArray(result.items) || result.items.some(item => (item.device?.venueId ?? item.venue?.id) !== venue.id)) throw new Error('设备景点范围已变化，请重新加载');
      renderList(content, page, result, null);
    } else if (phoneLookup) {
      const result = phone ? await api('/rental/admin/users/lookup-phone', {
        method: 'POST', body: JSON.stringify({ phone }), beforeDispatch: () => { if (!currentPhoneLookup()) throw new Error('搜索范围已变化，请重新查询'); },
      }) : { items: [], total: 0 };
      if (!currentPhoneLookup()) return;
      if (!Array.isArray(result.items) || result.items.length > 1 || result.items.some(user => user.role !== 'user' || user.merchantId != null || !Number.isSafeInteger(user.id) || user.id < 1)) throw new Error('查询响应无效，请重新查询');
      renderList(content, page, { ...result, total: result.items.length }, null);
    } else {
      const filters = state.filters[page]; const query = new URLSearchParams({ ...filters, 'per-page': '20' });
      const requestCurrent = page === 'devices' ? currentDevices : undefined;
      const [result, snapshot] = await Promise.all([api('/rental/admin/' + page + '?' + query, { requestCurrent }), requestCurrent ? api('/rental/admin/overview', { requestCurrent }).catch(() => null) : Promise.resolve(null)]);
      if (sequence === state.sequence && state.user && (page !== 'devices' || currentDevices())) renderList(content, page, result, snapshot);
    }
  } catch (error) {
    if (sequence !== state.sequence || !state.user || page === 'devices' && !currentDevices() || phoneLookup && !currentPhoneLookup() || rentalRecords && !currentRentalRecords()) return;
    const empty = el('div', 'empty'); append(empty, el('h3', '', phoneLookup ? '查询未完成' : '数据暂时无法加载'), el('p', '', error.message), button('重新加载', () => loadPage(), 'secondary'));
    const card = el('div', 'card');
    if (phoneLookup) card.append(renderToolbar(page, { total: 0 }));
    if (rentalRecords) card.append(renderToolbar(page, {}));
    content.replaceChildren(append(card, empty));
  }
}
function renderOverview(content, data) {
  const devices = data.devices || {}, orders = data.orders || {};
  const metrics = el('div', 'metrics');
  for (const [label, value, foot] of [['设备总数', devices.total, '已登记的全部设备'], ['租赁中', devices.rented, '正在使用的设备'], ['可租赁', devices.available, '已开放且当前空闲'], ['租赁订单', orders.total, '全部历史租赁记录']]) {
    const metric = el('div', 'metric'); append(metric, el('div', 'metric-label', label), el('div', 'metric-value', value ?? '—'), el('div', 'metric-foot', foot)); metrics.append(metric);
  }
  const grid = el('div', 'overview-grid');
  const statusCard = el('section', 'card'); append(statusCard, append(el('div', 'card-heading'), el('h2', '', '设备状态'), el('span', 'snapshot-label', '本次查询')));
  const list = el('div', 'state-list card-body');
  for (const [key, value] of [['AVAILABLE', devices.available], ['RENTED', devices.rented], ['RESERVED', devices.reserved], ['SETTLING', devices.settling], ['DISABLED', devices.disabled]]) append(list, append(el('div', 'state-row'), badge(key, deviceLabels), el('strong', '', value ?? '—')));
  statusCard.append(list);
  const quick = el('section', 'card'); append(quick, append(el('div', 'card-heading'), el('h2', '', '管理入口')));
  const quickBody = el('div', 'card-body');
  for (const [title, description, page] of [['场地与收费', '查看场地信息、租金与押金。', 'venues'], ['设备与场地', '绑定设备场地、管理租赁开关。', 'devices'], ['租赁记录', '查看租赁详情与支付、退款进度。', 'orders'], ...(canManageUsers(state.user.role) ? [['用户身份与授权', '在当前权限范围内管理用户身份。', 'users']] : [])]) {
    const copy = el('div'); append(copy, el('h3', '', title), el('p', '', description));
    append(quickBody, append(el('div', 'shortcut'), copy, button('查看', () => navigate(page), 'text-button', 'chevron-right')));
  }
  const refunds = el('div', 'refund-summary');
  const refundsCopy = el('div');
  append(refundsCopy, el('h3', '', '待完成退款'), el('p', '', '尚未确认退款成功的订单'));
  append(refunds, refundsCopy, el('strong', '', String(orders.refunding ?? '—') + ' 笔'));
  append(quickBody, refunds, el('div', 'notice', data.paymentsEnabled ? '微信支付已启用。订单和退款状态以服务端确认结果为准。' : '微信支付当前未开放。设备管理可正常使用，租赁支付暂不可用。'));
  quick.append(quickBody); append(grid, statusCard, quick);
  content.replaceChildren(metrics, grid, el('p', 'footer-note', '状态为本次查询结果。退款未结算的设备会保持占用；办理归还与退款请使用小程序管理页面。'));
}
function renderToolbar(page, result) {
  const bar = el('div', 'toolbar'); const form = el('form', 'search-form'); form.setAttribute('role', 'search');
  const phoneLookup = isPhoneLookup(page);
  const filters = state.filters[page];
  const search = el('input'); search.type = phoneLookup ? 'tel' : 'search'; search.maxLength = 100; search.value = phoneLookup ? userLookupPhone : filters.search;
  const placeholders = { devices: '搜索设备名称、UUID 或 SN', orders: '搜索订单编号、设备名称、UUID 或 SN', 'rental-events': '搜索订单编号、设备名称、UUID 或 SN', renters: '搜索昵称或账号编号', users: '搜索手机号或昵称' };
  search.placeholder = phoneLookup ? '输入完整手机号' : placeholders[page];
  search.setAttribute('aria-label', search.placeholder);
  const searchField = el('div', 'search-field'); append(searchField, icon('search'), search);
  form.append(searchField);
  const deviceIdentifier = page === 'renters' ? el('input') : null;
  const identifierKind = deviceIdentifier ? el('select') : null;
  if (deviceIdentifier) {
    form.classList.add('renters-search-form');
    identifierKind.setAttribute('aria-label', '设备标识类型');
    for (const [key, caption] of [['deviceUuid', 'UUID'], ['deviceSn', 'SN']]) {
      const option = el('option', '', caption); option.value = key; identifierKind.append(option);
    }
    identifierKind.value = filters.deviceSn ? 'deviceSn' : 'deviceUuid';
    deviceIdentifier.type = 'search'; deviceIdentifier.maxLength = 255; deviceIdentifier.value = filters[identifierKind.value];
    const describeIdentifier = () => {
      const caption = identifierKind.value === 'deviceSn' ? 'SN' : 'UUID';
      deviceIdentifier.placeholder = '完整设备 ' + caption + '（可选）';
      deviceIdentifier.setAttribute('aria-label', '按完整设备 ' + caption + ' 筛选租客');
    };
    describeIdentifier(); identifierKind.addEventListener('change', describeIdentifier);
    form.append(append(el('div', 'renters-device-filter'), identifierKind, append(el('div', 'search-field'), icon('cube'), deviceIdentifier)));
  }
  const submit = button(phoneLookup ? '查找用户' : '搜索', null, 'secondary'); submit.type = 'submit'; form.append(submit);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (phoneLookup) userLookupPhone = search.value.trim(); else filters.search = search.value.trim();
    if (deviceIdentifier) {
      filters.deviceUuid = identifierKind.value === 'deviceUuid' ? deviceIdentifier.value.trim() : '';
      filters.deviceSn = identifierKind.value === 'deviceSn' ? deviceIdentifier.value.trim() : '';
    }
    filters.page = 1;
    return loadPage();
  });
  bar.append(form);
  if (page === 'devices' && state.user.role === 'manager') {
    const scope = managerDeviceScope(), venue = el('select'); venue.setAttribute('aria-label', '选择当前景点');
    const placeholder = el('option', '', state.deviceVenue.items.length ? '请选择当前景点' : '当前商户暂无景点'); placeholder.value = ''; venue.append(placeholder);
    for (const value of state.deviceVenue.items) { const option = el('option', '', value.name + (value.status === 'paused' ? '（已暂停）' : '')); option.value = String(value.id); venue.append(option); }
    venue.value = managerDeviceVenue() ? String(state.deviceVenue.selectedId) : ''; venue.disabled = !state.deviceVenue.items.length;
    venue.addEventListener('change', async () => {
      if (!scope || scope !== managerDeviceScope() || state.page !== 'devices') return;
      const id = Number(venue.value);
      state.deviceVenue.selectedId = state.deviceVenue.items.some(value => value.id === id) ? id : null;
      state.filters.devices.page = 1;
      await loadPage();
    });
    bar.append(venue);
  }
  if (page === 'orders' || page === 'rental-events') {
    const [key, caption, labels] = page === 'orders' ? ['status', '订单状态', orderLabels] : ['event', '事件类型', rentalEventLabels];
    const select = el('select'); select.setAttribute('aria-label', '筛选' + caption);
    for (const [value, label] of [['', '全部' + caption], ...Object.entries(labels).map(([value, pair]) => [value, pair[0]])]) {
      const option = el('option', '', label); option.value = value; select.append(option);
    }
    select.value = filters[key];
    select.addEventListener('change', () => { filters[key] = select.value; filters.page = 1; return loadPage(); }); bar.append(select);
  }
  if (page === 'rental-events' && filters.rentalId) {
    const clearOrder = button('清除订单 #' + filters.rentalId + ' 筛选', () => { filters.rentalId = ''; filters.page = 1; return loadPage(); }, 'secondary');
    bar.append(clearOrder);
  }
  if (page === 'users' && canManageUsers(state.user.role)) {
    const scope = el('select'); scope.setAttribute('aria-label', '用户管理范围');
    const alternative = state.user.role === 'root' ? ['platform', '平台账号（普通用户和开发者）'] : ['phone', '按手机号查找普通用户'];
    for (const [value, label] of [['employees', '本商户员工'], alternative]) { const option = el('option', '', label); option.value = value; scope.append(option); }
    scope.value = state.filters.users.scope;
    scope.addEventListener('change', () => {
      if (!['employees', alternative[0]].includes(scope.value)) return;
      userLookupPhone = '';
      state.filters.users.scope = scope.value; state.filters.users.page = 1;
      return loadPage();
    });
    bar.append(scope);
  }
  if (page === 'devices') { const create = button('登记设备', createDeviceDialog, '', 'plus'); create.disabled = state.user.role === 'manager' && !managerDeviceVenue(); bar.append(create); }
  else if (result.total != null) bar.append(el('span', 'muted', '共 ' + Number(result.total || 0) + ' 条记录'));
  return bar;
}
function deviceSummary(snapshot) {
  const group = el('section', 'device-summary'); group.setAttribute('aria-label', '本次查询设备统计');
  const list = el('dl', 'summary-strip');
  for (const [label, key] of [['总设备', 'total'], ['可租', 'available'], ['租赁中', 'rented'], ['结算中', 'settling']]) append(list, append(el('div', 'summary-item'), el('dt', '', label), el('dd', '', snapshot?.devices?.[key] ?? '—')));
  const note = el('div', 'snapshot-label', snapshot ? '本次查询 · ' + new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()) : '统计暂时不可用');
  return append(group, list, note);
}
const listTables = {
  devices: { columns: ['设备', 'UUID', 'SN', '设备型号', '所属场地', '租赁状态', '场地租金', '场地押金', '操作'], row: deviceRow, icon: 'cube', empty: '尚未登记设备' },
  orders: { columns: ['订单 / 设备 / 场地', '租赁状态', '订单金额', '退款状态', '创建时间', '操作'], row: orderRow, icon: 'clipboard', empty: '暂无租赁订单' },
  'rental-events': { columns: ['发生时间', '事件', '订单 / 设备', '操作人', '详情'], row: rentalEventRow, icon: 'clipboard', empty: '暂无租赁日志' },
  renters: { columns: ['租客', '已验证手机号', '租赁次数', '首次租赁', '最近租赁'], row: renterRow, icon: 'user', empty: '暂无历史租客' },
  users: { columns: ['用户', '手机号', '当前身份', '操作'], row: userRow, icon: 'user', empty: '暂无可管理的用户' },
};
function renderList(content, page, result, snapshot) {
  if (!Array.isArray(result.items)) throw new Error('列表响应格式无效');
  const phoneLookup = isPhoneLookup(page);
  const list = listTables[page];
  const card = el('div', 'card'); card.append(renderToolbar(page, result));
  if (result.items.length) {
    const hint = append(el('div', 'table-scroll-hint'), document.createTextNode('左右滑动查看完整信息'), icon('chevron-right'));
    hint.id = 'table-scroll-hint-' + page;
    const wrap = el('div', 'table-wrap ' + page + '-table'); wrap.tabIndex = 0; wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', pages[page][0] + '表格'); wrap.setAttribute('aria-describedby', hint.id);
    const table = el('table'); table.setAttribute('aria-label', pages[page][0]);
    const thead = el('thead'), tr = el('tr');
    for (const label of phoneLookup ? ['用户', '当前身份', '操作'] : list.columns) { const th = el('th', '', label); th.scope = 'col'; tr.append(th); }
    thead.append(tr); const body = el('tbody');
    for (const item of result.items) body.append(phoneLookup ? userRow(item, userLookupPhone) : list.row(item));
    append(table, thead, body); append(wrap, table); append(card, hint, wrap);
  } else if (phoneLookup) {
    const empty = el('div', 'empty');
    append(empty, icon('user', 'muted', 'empty-symbol'), el('h3', '', userLookupPhone ? '没有找到可授权的普通用户' : '按手机号查找普通用户'), el('p', '', '请使用用户在本小程序已授权的完整手机号。'));
    card.append(empty);
  } else {
    const filters = state.filters[page];
    const filtered = filters.search || filters.status || filters.event || filters.rentalId || filters.deviceUuid || filters.deviceSn;
    const empty = el('div', 'empty');
    append(empty, icon(list.icon, 'muted', 'empty-symbol'), el('h3', '', filtered ? '没有找到匹配的记录' : list.empty));
    if (page === 'devices') empty.append(el('p', '', '先创建场地并设置租金、押金，再登记设备并绑定场地。'));
    else if (!isRentalRecordsPage(page)) empty.append(el('p', '', '新的记录会在这里显示。'));
    if (page === 'devices' && !state.filters.devices.search) empty.append(button('登记第一台设备', createDeviceDialog, 'secondary'));
    card.append(empty);
  }
  if (!phoneLookup) card.append(pagination(page, result));
  const deviceScope = state.user.role === 'manager' ? el('p', 'notice', '当前景点：' + (managerDeviceVenue()?.name || '未选择') + ' · 本次查询 ' + Number(result.total || 0) + ' 台设备') : deviceSummary(snapshot);
  content.replaceChildren(...(page === 'devices' ? [deviceScope, card] : [card]));
  if (page === 'orders') content.append(el('p', 'footer-note', '此处仅查看订单。办理归还、退款和异常处理请使用小程序；支付与退款状态以服务端校验为准。'));
  if (page === 'users') {
    const note = state.user.role === 'root' ? '你可以将其他非 ROOT 账号设为普通用户、开发者、设备管理员或商户管理员。当前账号不能修改自己的身份。' : phoneLookup ? '查到的普通用户可授权为本商户的设备管理员或商户管理员。' : '你可以撤销本商户设备管理员的权限。当前账号及其他商户管理员的身份受保护。';
    content.append(el('p', 'footer-note', note));
  }
}
function pagination(page, result) {
  const row = el('div', 'pagination'); const number = Number(result.page || 1), size = Number(result.pageSize || 20), total = Number(result.total || 0), pagesCount = Math.max(1, Math.ceil(total / size));
  row.append(el('span', '', '共 ' + total + ' 条 · 第 ' + number + ' / ' + pagesCount + ' 页 · 每页 ' + size + ' 条'));
  const controls = el('div', 'pagination-actions');
  const previous = button('上一页', () => { state.filters[page].page = number - 1; loadPage(); }, 'secondary'); previous.disabled = number <= 1;
  const next = button('下一页', () => { state.filters[page].page = number + 1; loadPage(); }, 'secondary'); next.disabled = number * size >= total;
  append(controls, previous, next); append(row, controls); return row;
}
function deviceIdentifiers(device) {
  // The schema 22 API can expose a legacy SN alias in uuid.
  const uuid = Object.hasOwn(device, 'registeredUuid') ? device.registeredUuid : device.uuid;
  return { uuid: typeof uuid === 'string' ? uuid : '', sn: typeof device.sn === 'string' ? device.sn : '' };
}
function deviceRow(item) {
  const row = el('tr'); const pricing = item.pricing || {}; const device = item.device || {};
  const { uuid, sn } = deviceIdentifiers(device);
  const identity = append(el('td', 'device-identity'), el('div', 'cell-main', device.name || '—'));
  const status = append(el('td'), badge(item.state, deviceLabels)); if (!pricing.enabled) status.append(el('div', 'cell-sub', '租赁未开放'));
  const actions = el('td', 'row-actions'); actions.append(button('配置', () => configureDialog(item), 'table-action'));
  if (canUseAdmin(state.user?.role)) actions.append(button('编辑', () => editDeviceDialog(item), 'table-action'));
  actions.append(button('二维码', () => deviceQrDialog(item), 'table-action'));
  if (state.user.role === 'root') actions.append(button('调拨', () => transferDialog('devices', device), 'text-button'));
  if (item.actions?.canDelete && canUseAdmin(state.user.role)) actions.append(button('删除', () => deleteDeviceDialog(item), 'table-action'));
  append(row, identity, el('td', 'device-uuid', uuid || '—'), el('td', 'device-sn', sn || '—'), el('td', 'device-model', device.type || '—'), textCell(device.venueName || item.venue?.name || '待绑定场地'), status, el('td', 'numeric', '¥' + money(pricing.useFeeCents)), el('td', 'numeric', '¥' + money(pricing.depositCents)), actions);
  return row;
}
function orderRow(order) {
  const row = el('tr');
  const { uuid, sn } = deviceIdentifiers(order);
  const device = order.deviceName || uuid || sn || '设备';
  const caption = [order.venueName, uuid && 'UUID：' + uuid, sn && 'SN：' + sn].filter(Boolean).join(' · ');
  const refund = refundSummary(order);
  const refundCell = textCell(refund.title, refund.detail); refundCell.className = 'order-refund';
  append(row, textCell('#' + order.id + '  ·  ' + device, caption), append(el('td'), badge(order.status, orderLabels)), textCell('¥' + money(order.totalCents), '租金 ¥' + money(order.useFeeCents) + ' · 押金 ¥' + money(order.depositCents)), refundCell, el('td', 'numeric', time(order.createdAt)), append(el('td'), button('详情', () => orderDialog(order.id), 'text-button')));
  return row;
}
function rentalEventRow(event) {
  const row = el('tr');
  const order = button('订单 #' + event.rentalId, () => orderDialog(event.rentalId), 'text-button');
  const { uuid, sn } = deviceIdentifiers(event);
  const device = append(el('td', 'device-identity'), order, el('div', 'cell-main', event.deviceName || '设备'));
  if (uuid) device.append(el('div', 'cell-sub device-uuid', 'UUID：' + uuid));
  if (sn) device.append(el('div', 'cell-sub device-sn', 'SN：' + sn));
  const details = event.details || {}, descriptions = [];
  if (Number.isSafeInteger(details.useFeeCents) && Number.isSafeInteger(details.depositCents)) descriptions.push('租金 ¥' + money(details.useFeeCents) + ' · 押金 ¥' + money(details.depositCents));
  if (Number.isSafeInteger(details.refundAmountCents)) {
    const mode = details.refundMode === 'full' ? '全额退款' : details.refundMode === 'deposit' ? '仅退押金' : '退款金额';
    descriptions.push(mode + ' ¥' + money(details.refundAmountCents));
  }
  if (details.status && Object.hasOwn(refundLabels, details.status)) descriptions.push(refundLabels[details.status]);
  if (details.reason) descriptions.push(details.reason);
  const detailCell = el('td', 'rental-event-details');
  for (const line of descriptions.length ? descriptions : ['—']) detailCell.append(el('div', '', line));
  const actor = event.actorUserId ? '账号 #' + event.actorUserId : '系统';
  return append(row, el('td', 'numeric', time(event.createdAt)), append(el('td'), badge(event.event, rentalEventLabels)), device, el('td', '', actor), detailCell);
}
function renterRow(renter) {
  const user = { id: renter.id, nickname: renter.nickname, avatar: renter.avatarUrl };
  const phone = verifiedUserPhone({ phoneVerified: true, phoneNumber: renter.phone });
  return append(el('tr'), userCell(user, false), el('td', 'numeric', phone || '—'), el('td', 'numeric', renter.rentalCount), el('td', 'numeric', time(renter.firstRentalAt)), el('td', 'numeric', time(renter.lastRentalAt)));
}
function refundSummary(order) {
  const mode = order.refundMode === 'deposit' ? '仅退押金' : order.refundMode === 'full' ? '全额退款' : order.refundStatus ? '退款方式未记录' : '—';
  const status = order.refundStatus === 'SUCCESS' && order.refundAmountCents === 0 ? '无需退款' : refundLabels[order.refundStatus] || (order.refundStatus ? '退款状态未知' : '—');
  if (!order.refundStatus) return { mode, status, title: '—', detail: '' };
  const amount = (status === '无需退款' ? '退款金额 ' : order.refundStatus === 'SUCCESS' ? '已退 ' : '应退 ') + '¥' + money(order.refundAmountCents);
  const scope = order.refundMode === 'deposit' ? '保留租金 ¥' + money(order.useFeeCents) : order.refundMode === 'full' ? '含租金和押金' : '';
  return { mode, status, title: mode + ' · ' + status, detail: amount + (scope ? ' · ' + scope : '') };
}
function verifiedUserPhone(user) {
  return user.phoneVerified === true && typeof user.phoneNumber === 'string' && /^\+[1-9][0-9]{6,14}$/.test(user.phoneNumber) ? user.phoneNumber : '';
}
function userName(user, includePhone = true) { return user.nickname || (includePhone && verifiedUserPhone(user)) || '用户 #' + user.id; }
function userIdentity(user, includePhone = true) {
  const identity = '目标账号：' + userName(user, includePhone) + '（ID ' + user.id + '）。';
  if (!includePhone) return identity;
  const phone = verifiedUserPhone(user);
  return identity + (phone ? '手机号：' + phone + '（微信已验证）。' : '未授权手机号，请由用户本人在小程序授权。');
}
function userRow(user, lookupPhone = '') {
  const row = el('tr');
  const phone = verifiedUserPhone(user);
  const phoneCell = lookupPhone ? null : textCell(phone || '未授权手机号', phone ? '微信已验证' : '需本人在小程序授权');
  append(row, userCell(user, !lookupPhone), phoneCell, append(el('td'), badge(user.role, { root: [roleLabel('root'), 'green'], adminer: [roleLabel('adminer'), 'blue'], manager: [roleLabel('manager'), 'blue'], developer: [roleLabel('developer'), 'blue'], user: [roleLabel('user'), ''] })));
  const actions = el('td');
  const protectedLabel = user.role === 'root' ? 'ROOT 身份受保护' : String(user.id) === String(state.user.id) ? '当前账号' : user.role === 'adminer' ? '同级身份受保护' : '不可修改';
  const hasLookup = state.user.role !== 'adminer' || user.role !== 'user' || Boolean(lookupPhone);
  actions.append(hasLookup && assignableRoles(state.user, user).length ? button('管理身份', () => roleDialog(user, lookupPhone), 'text-button') : el('span', 'muted', protectedLabel));
  row.append(actions); return row;
}
function dialog(title) {
  const node = el('dialog'); const head = el('div', 'dialog-head'); const titleNode = el('h2', '', title); titleNode.id = 'dialog-title-' + ++dialogSequence; node.setAttribute('aria-labelledby', titleNode.id);
  const close = button('关闭', () => node.close(), 'text-button dialog-close', 'x'); close.setAttribute('aria-label', '关闭'); append(head, titleNode, close);
  const body = el('div', 'dialog-body'); append(node, head, body); document.body.append(node); node.addEventListener('close', () => node.remove(), { once: true }); node.showModal();
  return { node, body, close };
}
function deviceQrSvg(qr, identifier, kind, name) {
  if (!Number.isInteger(qr?.size) || qr.size < 21 || qr.size > 177 || (qr.size - 21) % 4 !== 0
    || typeof qr.modules !== 'string' || qr.modules.length !== qr.size * qr.size || /[^01]/.test(qr.modules)) throw new Error('二维码响应无效，请重试');
  const ns = 'http://www.w3.org/2000/svg', extent = qr.size + 8;
  const scale = Math.ceil(1024 / extent), width = extent * scale;
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'device-qr-code'); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '设备 ' + kind + ' ' + identifier + ' 的租赁二维码' + (name ? '，设备名称：' + name : ''));
  const background = document.createElementNS(ns, 'rect'); background.setAttribute('width', width); background.setAttribute('fill', '#fff');
  svg.append(background);
  const measure = el('canvas').getContext('2d');
  if (!measure) throw new Error('无法排版二维码标签，请重试');
  let height = 0;
  function addText(text, className, fontSize, fontFamily, fontWeight) {
    const lineHeight = Math.ceil(fontSize * 1.4);
    measure.font = fontWeight + ' ' + fontSize + 'px ' + fontFamily;
    const lines = [];
    let line = '';
    for (const character of text) {
      if (line && measure.measureText(line + character).width > width - 64) {
        lines.push(line);
        line = '';
      }
      line += character;
    }
    lines.push(line);
    const block = document.createElementNS(ns, 'text');
    block.setAttribute('class', className); block.setAttribute('fill', '#000');
    block.setAttribute('text-anchor', 'middle'); block.setAttribute('font-family', fontFamily);
    block.setAttribute('font-size', fontSize); block.setAttribute('font-weight', fontWeight);
    block.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    for (const value of lines) {
      const row = document.createElementNS(ns, 'tspan');
      row.setAttribute('x', width / 2); row.setAttribute('y', height + fontSize);
      // Keep the measured width when the SVG renderer uses different fallback fonts.
      const lineWidth = measure.measureText(value).width;
      if (lineWidth > 0) {
        row.setAttribute('textLength', lineWidth);
        row.setAttribute('lengthAdjust', 'spacingAndGlyphs');
      }
      row.textContent = value;
      block.append(row);
      height += lineHeight;
    }
    svg.append(block);
  }
  if (name) {
    height = 32;
    addText(name, 'device-qr-name', 68, 'system-ui, sans-serif', 700);
  }
  const runs = [];
  for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size;) {
    if (qr.modules[y * qr.size + x] !== '1') { x++; continue; }
    const start = x; while (x < qr.size && qr.modules[y * qr.size + x] === '1') x++;
    runs.push('M' + (start + 4) + ' ' + (y + 4) + 'h' + (x - start) + 'v1h-' + (x - start) + 'z');
  }
  const path = document.createElementNS(ns, 'path'); path.setAttribute('fill', '#000'); path.setAttribute('d', runs.join(''));
  path.setAttribute('shape-rendering', 'crispEdges');
  path.setAttribute('transform', 'translate(0 ' + height + ') scale(' + scale + ')');
  svg.append(path);
  height += width;
  addText(kind + '：' + identifier, 'device-qr-identifier', 56, 'monospace', 400);
  height += 24;
  background.setAttribute('height', height);
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  svg.setAttribute('width', width); svg.setAttribute('height', height);
  return svg;
}
function downloadQrFile(blob, filename) {
  const url = URL.createObjectURL(blob), link = el('a'); link.href = url; link.download = filename;
  document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function deviceQrDialog(item) {
  const ui = dialog('设备二维码'); ui.node.classList.add('device-qr-dialog');
  const scope = managementContextScope();
  const current = () => ui.node.open && !!scope && scope === managementContextScope();
  const identifiers = deviceIdentifiers(item.device);
  const defaultKind = identifiers.uuid ? 'uuid' : 'sn';
  // The API exposing registeredUuid only generates the default identifier's code.
  const canChooseKind = !Object.hasOwn(item.device, 'registeredUuid');
  const kindSelect = canChooseKind && identifiers.uuid && identifiers.sn ? field(ui.body, '二维码使用的标识', { tag: 'select' }) : null;
  if (kindSelect) {
    for (const [kind, caption] of [['uuid', 'UUID'], ['sn', 'SN']]) {
      const option = el('option', '', caption); option.value = kind; kindSelect.append(option);
    }
    kindSelect.value = defaultKind;
    kindSelect.addEventListener('change', () => load());
  }
  const status = el('p', 'muted', '正在生成设备二维码…'); status.setAttribute('role', 'status');
  const error = message(''), label = el('section', 'device-qr-label'); label.hidden = true;
  const linkField = el('label', 'field device-qr-link'); append(linkField, el('span', '', '扫码链接'));
  const linkInput = el('input'); linkInput.readOnly = true; linkInput.setAttribute('aria-label', '设备扫码链接'); linkField.append(linkInput); linkField.hidden = true;
  const help = el('p', 'notice device-qr-help', '标签上方显示设备名称，下方显示扫码使用的 UUID 或 SN。打印时保留二维码四周白边，建议使用原始大小。');
  let preview = null, requestSequence = 0;
  const fileName = () => 'device-' + item.device.id + '-' + preview.kind.toLowerCase() + '-' + preview.identifier.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 60);
  const svgBlob = () => new Blob([new XMLSerializer().serializeToString(preview.svg)], { type: 'image/svg+xml;charset=utf-8' });
  const originalTitle = document.title;
  const cleanPrint = () => { document.body.classList.remove('printing-device-qr'); ui.node.classList.remove('device-qr-print-target'); document.title = originalTitle; };
  ui.node.addEventListener('close', cleanPrint, { once: true });
  const print = button('打印标签', () => {
    if (!preview || !current()) return;
    document.body.classList.add('printing-device-qr'); ui.node.classList.add('device-qr-print-target');
    document.title = '设备标签 · ' + preview.kind + '：' + preview.identifier;
    window.addEventListener('afterprint', cleanPrint, { once: true });
    try { window.print(); } catch { cleanPrint(); error.textContent = '无法打开打印，请下载 SVG 后打印'; }
  });
  const svgDownload = button('下载 SVG', () => {
    if (!preview || !current()) return;
    try { downloadQrFile(svgBlob(), fileName() + '.svg'); }
    catch { error.textContent = 'SVG 下载失败，请重试'; }
  }, 'secondary');
  const pngDownload = button('下载 PNG', async () => {
    if (!preview || !current()) return;
    const selected = preview;
    const samePreview = () => current() && preview === selected;
    const filename = fileName() + '.png';
    let source;
    try {
      const canvas = el('canvas');
      canvas.width = Number(preview.svg.getAttribute('width')); canvas.height = Number(preview.svg.getAttribute('height'));
      const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas unavailable');
      source = URL.createObjectURL(svgBlob());
      const image = new Image(); image.src = source;
      await image.decode();
      if (!samePreview()) return;
      context.drawImage(image, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('PNG unavailable');
      if (samePreview()) downloadQrFile(blob, filename);
    } catch { if (samePreview()) error.textContent = 'PNG 下载失败，请重试，或下载 SVG'; }
    finally { if (source) URL.revokeObjectURL(source); }
  }, 'secondary');
  const retry = button('重新生成', () => load(), 'secondary'); retry.hidden = true;
  const tools = append(el('div', 'device-qr-tools'), print, pngDownload, svgDownload, retry);
  const actions = [print, pngDownload, svgDownload];
  append(ui.body, status, label, linkField, help, error, tools);
  async function load() {
    const sequence = ++requestSequence;
    const latest = () => current() && sequence === requestSequence;
    const selectedKind = kindSelect?.value || defaultKind;
    preview = null; label.hidden = linkField.hidden = true; status.hidden = false; error.textContent = ''; retry.hidden = true;
    for (const action of actions) action.disabled = true;
    try {
      const value = await api('/rental/admin/devices/' + encodeURIComponent(item.device.id) + '/qrcode?identifier=' + selectedKind + '&format=typed', { requestCurrent: latest });
      if (!latest()) return;
      if (!value.device || value.device.id !== item.device.id || typeof value.url !== 'string') throw new Error('设备二维码响应无效，请重试');
      const identifier = deviceIdentifiers(value.device)[selectedKind];
      const isUuid = selectedKind === 'uuid';
      if (!identifier || (isUuid && !validDeviceUuid(identifier))) throw new Error('设备二维码响应无效，请重试');
      const url = new URL(value.url);
      const parameter = isUuid ? 'i' : 's';
      const [linkedIdentifier, duplicate] = url.searchParams.getAll(parameter);
      if (url.protocol !== 'https:' || url.pathname !== '/d' || linkedIdentifier !== identifier || duplicate !== undefined
        || url.searchParams.has(parameter === 'i' ? 's' : 'i')) throw new Error('设备扫码链接无效，请重试');
      const name = value.device.name ?? item.device.name;
      const kind = isUuid ? 'UUID' : 'SN';
      const svg = deviceQrSvg(value.qr, identifier, kind, typeof name === 'string' ? name.trim() : '');
      label.replaceChildren(el('p', 'device-qr-brand', 'AR设备租赁'), el('h3', 'device-qr-heading', '微信扫一扫租赁'), svg, el('p', 'device-qr-model', value.device.type || ''));
      const location = [value.device.merchantName, value.device.venueName].filter(Boolean).join(' · '); if (location) label.append(el('p', 'device-qr-location', location));
      preview = { svg, identifier, kind };
      linkInput.value = value.url; label.hidden = linkField.hidden = false; status.hidden = true;
      for (const action of actions) action.disabled = false;
    } catch (failure) { if (!latest()) return; status.hidden = true; error.textContent = failure.message || '二维码生成失败，请重试'; retry.hidden = false; }
  }
  await load();
}
function field(form, label, options = {}) {
  const wrapper = el('label', 'field'); wrapper.append(el('span', '', label)); const input = el(options.tag || 'input');
  for (const [key, value] of Object.entries(options)) { if (['help', 'tag'].includes(key)) continue; input[key] = value; }
  wrapper.append(input); if (options.help) wrapper.append(el('small', '', options.help)); form.append(wrapper); return input;
}
function formDialog(title, saveLabel = '保存') {
  const base = dialog(title); const form = el('form', 'dialog-form'); const error = message('');
  const actions = el('div', 'dialog-actions');
  const cancel = button('取消', () => base.node.close(), 'secondary'); const submit = button(saveLabel); submit.type = 'submit';
  append(actions, cancel, submit); base.body.append(form);
  const ready = () => append(form, error, actions);
  const busy = value => { submit.disabled = value; cancel.disabled = value; base.close.disabled = value; for (const input of form.querySelectorAll('input,select,textarea')) input.disabled = value; };
  base.node.addEventListener('cancel', event => { if (submit.disabled) event.preventDefault(); });
  return { ...base, form, error, ready, busy, submit };
}
function parseCents(value) {
  const text = value.trim();
  if (!/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(text)) throw new Error('金额须为非负数字，最多保留两位小数');
  const [whole, decimal = ''] = text.split('.'); const result = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  if (!Number.isSafeInteger(result) || result > 2147483647) throw new Error('金额超出有效范围'); return result;
}
function renderVenues(content, result) {
  const scope = managementMerchant();
  if (!scope) { content.replaceChildren(el('p', 'notice', '请先选择场地所属商户')); return; }
  if (!Array.isArray(result.items)) throw new Error('场地列表响应无效');
  const list = el('div', 'merchant-grid');
  for (const venue of result.items) {
    const card = el('article', 'card merchant-card');
    append(card, append(el('div', 'card-heading'), el('h2', '', venue.name), badge(venue.status, { active: ['已启用', 'green'], paused: ['已暂停', 'amber'] })));
    const details = el('dl', 'details');
    for (const [label, value] of [['地址', venue.address || '未填写'], ['联系人', venue.contactName || '未填写'], ['联系电话', venue.contactPhone || '未填写'], ['场地说明', venue.description || '未填写'], ['每次租金', '¥' + money(venue.useFeeCents)], ['押金', '¥' + money(venue.depositCents)]]) append(details, el('dt', '', label), el('dd', '', value));
    card.append(details);
    if (canManageVenues(state.user.role)) card.append(append(el('div', 'merchant-actions'), button('编辑场地与收费', () => venueDialog(venue), 'secondary', 'settings'), button('样式设置', () => venueAppearanceDialog(venue), 'secondary', 'settings')));
    list.append(card);
  }
  content.replaceChildren(el('p', 'venue-owner', '所属商户：' + merchantLabel(scope)), el('p', 'notice', canManageVenues(state.user.role) ? '场地归属当前商户。设备绑定场地后使用该场地的租金与押金；调整收费仅影响新订单。' : '你可以查看本商户场地及收费。创建或编辑场地请联系商户管理员。'), list);
  if (!result.items.length) content.append(el('p', 'empty', canManageVenues(state.user.role) ? '暂无场地，请先新建场地、设置租金与押金，再登记设备。' : '本商户暂无场地，请联系商户管理员创建并启用场地。'));
}
function venueDialog(venue) {
  if (!canManageVenues(state.user?.role)) return;
  const selectedMerchant = managementMerchant();
  if (!selectedMerchant) { toast('请先选择场地所属商户'); return; }
  const selectedMerchantId = selectedMerchant.id, selectedGeneration = state.merchantGeneration, actorId = state.user.id;
  if (venue?.merchantId && venue.merchantId !== selectedMerchantId) { toast('该场地不属于当前商户，请重新加载'); return; }
  const ui = formDialog(venue ? '编辑场地与收费' : '新建场地', '保存场地');
  const sameScope = () => state.user?.id === actorId && canManageVenues(state.user?.role) && managementMerchantId() === selectedMerchantId && state.merchantGeneration === selectedGeneration;
  const assertDraftScope = () => { if (!ui.node.open || !sameScope()) throw new Error('当前商户已变化，请关闭后重新编辑场地'); };
  ui.form.append(el('p', 'notice venue-owner', '所属商户：' + merchantLabel(selectedMerchant) + '。场地内设备的款项由该商户收取。'));
  const name = field(ui.form, '场地名称', { required: true, maxLength: 128, value: venue?.name || '' });
  const address = field(ui.form, '场地地址', { maxLength: 512, value: venue?.address || '' });
  const contactName = field(ui.form, '联系人', { maxLength: 64, value: venue?.contactName || '' });
  const contactPhone = field(ui.form, '联系电话', { type: 'tel', maxLength: 64, value: venue?.contactPhone || '' });
  const description = field(ui.form, '场地说明', { tag: 'textarea', rows: 3, maxLength: 2000, value: venue?.description || '' });
  const prices = el('div', 'field-row');
  const use = field(prices, '每次租金（元）', { required: true, inputMode: 'decimal', maxLength: 13, value: venue ? money(venue.useFeeCents).replaceAll(',', '') : '' });
  const deposit = field(prices, '押金（元）', { required: true, inputMode: 'decimal', maxLength: 13, value: venue ? money(venue.depositCents).replaceAll(',', '') : '' });
  ui.form.append(prices);
  const status = field(ui.form, '场地状态', { tag: 'select' });
  for (const [value, label] of [['active', '已启用'], ['paused', '已暂停']]) { const option = el('option', '', label); option.value = value; status.append(option); }
  status.value = venue?.status || 'active';
  ui.form.append(el('p', 'notice', '租金与押金在场地统一设置。已有订单保留下单时的金额；暂停场地后不再接受新租赁。')); ui.ready();
  ui.form.addEventListener('submit', async event => {
    event.preventDefault(); if (ui.submit.disabled || !canManageVenues(state.user?.role)) return; ui.error.textContent = '';
    try { assertDraftScope(); } catch (error) { ui.error.textContent = error.message; return; }
    let payload;
    try {
      payload = { name: name.value.trim(), address: address.value.trim(), contactName: contactName.value.trim(), contactPhone: contactPhone.value.trim(), description: description.value.trim(), status: status.value, useFeeCents: parseCents(use.value), depositCents: parseCents(deposit.value), ...(venue ? { version: venue.version } : {}) };
      if (!payload.name || !['active', 'paused'].includes(payload.status)) throw new Error('请核对场地名称与状态');
      if (payload.useFeeCents + payload.depositCents > 2147483647) throw new Error('租金与押金合计超出有效范围');
    } catch (error) { ui.error.textContent = error.message; return; }
    ui.busy(true);
    try {
      await api('/rental/admin/venues' + (venue ? '/' + encodeURIComponent(venue.id) : ''), { method: venue ? 'PATCH' : 'POST', body: JSON.stringify(payload), headers: { 'X-Merchant-Id': String(selectedMerchantId) }, beforeDispatch: assertDraftScope });
      if (state.user?.id !== actorId) return;
      if (!sameScope() || !ui.node.open) { toast(selectedMerchant.name + '的场地已保存，请在该商户下查看。'); return; }
      ui.node.close(); toast(selectedMerchant.name + '的场地与收费已保存'); if (state.page === 'venues') loadPage(); else navigate('venues');
    } catch (error) { if (ui.node.open) ui.error.textContent = error.status === 409 ? '场地已被更新，请关闭后刷新场地列表再编辑。' : error.message; }
    finally { if (ui.node.open) ui.busy(false); }
  });
}
async function activeVenues(merchantId, currentVenueId, requestCurrent) {
  const result = await api('/rental/admin/venues', { requestCurrent, ...(merchantId ? { headers: { 'X-Merchant-Id': String(merchantId) } } : {}) });
  if (!Array.isArray(result.items)) throw new Error('场地列表响应无效');
  return result.items.filter(venue => (venue.status === 'active' || venue.id === currentVenueId) && Number.isSafeInteger(venue.id) && venue.id > 0);
}
function venueOptions(form, venues, currentId) {
  const select = field(form, '所属场地', { tag: 'select', required: true });
  const placeholder = el('option', '', '请选择本商户场地'); placeholder.value = ''; select.append(placeholder);
  for (const venue of venues) { const option = el('option', '', venue.name + (venue.status === 'paused' ? '（已暂停）' : '')); option.value = String(venue.id); select.append(option); }
  select.value = venues.some(venue => venue.id === currentId) ? String(currentId) : venues.length === 1 ? String(venues[0].id) : '';
  return select;
}
function noVenueGuidance(ui) {
  ui.form.replaceChildren(el('p', 'notice', '当前商户暂无可用场地。请先由商户管理员在「' + merchantParentTitle() + ' / ' + merchantName() + ' / 场地」中创建并启用场地、设置租金与押金，再登记设备。'));
  if (canManageVenues(state.user?.role)) ui.form.append(button('前往场地管理', () => { ui.node.close(); navigate('venues'); }, 'secondary'));
}
function deviceFields(form, device) {
  const { uuid, sn } = deviceIdentifiers(device || {});
  const name = field(form, '设备名称', { value: device?.name || '', required: true, maxLength: 255, placeholder: '例如：02 号机', help: '用于租赁页面、新订单和新生成的二维码标签。' });
  const identifiers = append(el('fieldset', 'device-identifiers'), el('legend', '', 'UUID 和 SN 至少填写一项'));
  const identifierFields = el('div', 'field-row');
  const uuidField = field(identifierFields, '设备 UUID', { value: uuid, maxLength: 255, spellcheck: false, placeholder: '输入带连字符的 UUID', help: '格式为 8-4-4-4-12 位十六进制字符。' });
  const snField = field(identifierFields, '设备 SN', { value: sn, maxLength: 255, spellcheck: false, inputMode: 'numeric', placeholder: '输入设备铭牌上的 SN', help: '16 位数字，保留前导零。' });
  form.append(append(identifiers, identifierFields));
  const type = field(form, '设备类型', { tag: 'select', required: true, help: '请选择设备实际型号。' });
  const models = ['Rokid Studio', 'Rokid Studio2', 'Rokid Studio3'];
  if (device?.type && !models.includes(device.type)) models.unshift(device.type);
  for (const model of models) { const option = el('option', '', model); option.value = model; type.append(option); }
  type.value = device?.type || 'Rokid Studio2';
  return { name, uuid: uuidField, sn: snField, type };
}
function deviceFormValues(fields) {
  const name = fields.name.value.trim(), type = fields.type.value.trim();
  const uuid = fields.uuid.value.trim() || null, sn = fields.sn.value.trim() || null;
  return { name, type, uuid, sn };
}
function validDeviceUuid(value) {
  return /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
}
function deviceFormPayload(fields, initial) {
  const values = deviceFormValues(fields), { name, type, uuid, sn } = values;
  if (!uuid && !sn) throw new Error('设备 UUID 和 SN 至少填写一项');
  if (uuid && uuid !== initial?.uuid && !validDeviceUuid(uuid)) throw new Error('设备 UUID 格式无效，请输入带连字符的 UUID');
  if (sn && sn !== initial?.sn && !/^[0-9]{16}$/.test(sn)) throw new Error('设备 SN 格式无效，请输入 16 位数字');
  if (!name || !type) throw new Error('请填写设备名称并选择设备类型');
  return Object.fromEntries(Object.entries(values).filter(([key, value]) => initial ? value !== initial[key] : value));
}
async function createDeviceDialog() {
  if (!canUseAdmin(state.user?.role)) return;
  const ui = formDialog('登记新设备', '确认登记');
  const selectedMerchantId = managementMerchantId(), scope = managementContextScope();
  const current = () => ui.node.open && !!selectedMerchantId && scope === managementContextScope();
  const assertDraftScope = () => { if (!current()) throw new Error('账号或绑定商户已变化，请关闭后重新登记'); };
  ui.form.append(el('div', 'loading', '正在读取本商户场地…'));
  let venues;
  try { venues = await activeVenues(selectedMerchantId, undefined, current); if (!ui.node.open) return; assertDraftScope(); }
  catch (error) { if (ui.node.open) ui.form.replaceChildren(message(error.message)); return; }
  if (!venues.length) { noVenueGuidance(ui); return; }
  ui.form.replaceChildren();
  ui.form.append(el('p', 'notice', '所属商户：' + merchantName() + '。设备绑定场地，商户归属由所选场地继承；该商户收取租赁款。'));
  const venue = venueOptions(ui.form, venues);
  const fields = deviceFields(ui.form);
  ui.form.append(el('p', 'notice', '租金与押金使用所选场地的设置。新设备默认未开放租赁，核对场地后再开放。')); ui.ready();
  ui.form.addEventListener('submit', async event => {
    event.preventDefault(); if (ui.submit.disabled) return; ui.error.textContent = '';
    try {
      const payload = { ...deviceFormPayload(fields), venueId: Number(venue.value) };
      if (!venues.some(item => item.id === payload.venueId)) throw new Error('请选择本商户的有效场地');
      assertDraftScope();
      ui.busy(true);
      const result = await api('/rental/devices', { method: 'POST', body: JSON.stringify(payload), requestCurrent: current, beforeDispatch: assertDraftScope });
      if (!current()) return;
      ui.node.close(); toast(result.created === false ? '该设备已登记，请在列表中查看' : '设备已登记并绑定场地，请核对后开放租赁'); state.filters.devices = { page: 1, search: '' }; if (state.page === 'devices') loadPage(); else navigate('devices');
    } catch (error) { if (ui.node.open) ui.error.textContent = error.message; }
    finally { if (ui.node.open) ui.busy(false); }
  });
}
function editDeviceDialog(item) {
  if (!canUseAdmin(state.user?.role)) return;
  const device = item.device, merchantId = managementMerchantId(), venueId = managerDeviceVenue()?.id;
  if (!Number.isSafeInteger(device?.id) || device.id < 1 || !merchantId || device.merchantId !== merchantId
    || (state.user.role === 'manager' && (!venueId || device.venueId !== venueId))) { toast('当前设备不在管理范围内，请刷新列表'); return; }
  const scope = managementContextScope(), ui = formDialog('编辑设备 #' + device.id);
  const current = () => ui.node.open && state.page === 'devices' && scope === managementContextScope() && venueId === managerDeviceVenue()?.id;
  const assertDraftScope = () => { if (!current()) throw new Error('当前管理范围已变化，请刷新列表后重新编辑'); };
  ui.form.append(el('p', 'notice', [merchantName(), device.venueName || item.venue?.name].filter(Boolean).join(' · ')));
  const fields = deviceFields(ui.form, device), initial = deviceFormValues(fields);
  ui.ready();
  ui.form.addEventListener('submit', async event => {
    event.preventDefault(); if (ui.submit.disabled) return; ui.error.textContent = '';
    try {
      const payload = deviceFormPayload(fields, initial);
      assertDraftScope();
      if (!Object.keys(payload).length) { ui.node.close(); return; }
      ui.busy(true);
      const result = await api('/rental/devices/' + encodeURIComponent(device.id), {
        method: 'PATCH', body: JSON.stringify(payload), headers: { 'X-Merchant-Id': String(merchantId) }, requestCurrent: current, beforeDispatch: assertDraftScope,
      });
      if (!current()) return;
      if (result.device?.id !== device.id) throw new Error('暂时无法确认设备已保存，请刷新列表');
      ui.node.close(); toast(result.requiresNewQr ? '设备资料已保存，可重新生成设备二维码' : '设备资料已保存'); loadPage();
    } catch (error) { if (ui.node.open) ui.error.textContent = error.message; }
    finally { if (ui.node.open) ui.busy(false); }
  });
}
function deleteDeviceDialog(item) {
  if (!item.actions?.canDelete || !canUseAdmin(state.user?.role)) return;
  const device = item.device, merchantId = managementMerchantId();
  if (!merchantId || device.merchantId !== merchantId) { toast('当前设备不属于所选商户，请刷新列表'); return; }
  const scope = managementContextScope(), venueId = managerDeviceVenue()?.id;
  const ui = formDialog('删除设备', '确认删除');
  const current = () => ui.node.open && state.page === 'devices' && scope === managementContextScope() && venueId === managerDeviceVenue()?.id;
  const details = el('dl', 'details');
  const { uuid, sn } = deviceIdentifiers(device);
  for (const [label, value] of [['设备', device.name], ['设备 UUID', uuid], ['设备 SN', sn], ['所属商户', merchantName()], ['所属场地', device.venueName || item.venue?.name]]) {
    if (value) append(details, el('dt', '', label), el('dd', '', value));
  }
  ui.form.append(details, el('p', 'notice', '删除后设备将从设备列表移除，历史租赁订单仍可查询。'));
  ui.submit.classList.add('danger-button');
  ui.ready();
  ui.form.addEventListener('submit', async event => {
    event.preventDefault();
    if (ui.submit.disabled) return;
    ui.error.textContent = '';
    ui.busy(true);
    try {
      const result = await api('/rental/devices/' + encodeURIComponent(device.id), {
        method: 'DELETE', headers: { 'X-Merchant-Id': String(merchantId) }, requestCurrent: current,
        beforeDispatch: () => { if (!current()) throw new Error('当前管理范围已变化，请刷新列表后重新操作'); },
      });
      if (!current()) return;
      if (result.deleted !== true) throw new Error('暂时无法确认设备已删除，请刷新列表');
      ui.node.close();
      toast('设备已删除');
      state.filters.devices.page = 1;
      loadPage();
    } catch (error) { if (ui.node.open) ui.error.textContent = error.message; }
    finally { if (ui.node.open) ui.busy(false); }
  });
}
async function configureDialog(item) {
  const { uuid, sn } = deviceIdentifiers(item.device);
  const ui = formDialog('租赁配置 · ' + (item.device.name || uuid || sn)); const pricing = item.pricing || {};
  const selectedMerchantId = managementMerchantId(); ui.form.append(el('div', 'loading', '正在读取本商户场地…'));
  let venues;
  try { venues = await activeVenues(undefined, item.device.venueId); if (!ui.node.open) return; if (!selectedMerchantId || managementMerchantId() !== selectedMerchantId) throw new Error('当前商户已变化，请关闭后重新配置'); }
  catch (error) { if (ui.node.open) ui.form.replaceChildren(message(error.message)); return; }
  if (!venues.length) { noVenueGuidance(ui); return; }
  ui.form.replaceChildren();
  const venue = venueOptions(ui.form, venues, item.device.venueId);
  const priceSummary = el('p', 'notice'); ui.form.append(priceSummary);
  const enabledLabel = el('label', 'checkbox-field'); const enabled = el('input'); enabled.type = 'checkbox'; enabled.checked = Boolean(pricing.deviceEnabled ?? pricing.enabled); append(enabledLabel, enabled, document.createTextNode('开放设备租赁')); ui.form.append(enabledLabel);
  const updateVenue = () => { const selected = venues.find(item => String(item.id) === venue.value); priceSummary.textContent = selected ? '场地租金 ¥' + money(selected.useFeeCents) + ' · 押金 ¥' + money(selected.depositCents) + '。收费请在场地管理中调整。' + (selected.status === 'paused' ? '当前场地已暂停，只能关闭设备或选择其他已启用场地。' : '') : '请选择有效场地。'; enabled.disabled = !!selected && (selected.id !== item.device.venueId || selected.status !== 'active'); if (enabled.disabled) enabled.checked = false; };
  venue.addEventListener('change', updateVenue); updateVenue();
  ui.form.append(el('p', 'notice', '设备有租赁占用或未完成退款时不能变更场地。变更后设备会暂停开放，核对新场地后再次开放租赁。')); ui.ready();
  ui.form.addEventListener('submit', async event => {
    event.preventDefault(); if (ui.submit.disabled) return; ui.error.textContent = '';
    if (!selectedMerchantId || managementMerchantId() !== selectedMerchantId) { ui.error.textContent = '当前商户已变化，请关闭后重新配置'; return; }
    const payload = { enabled: enabled.checked, venueId: Number(venue.value), version: Number(pricing.version || 0) };
    if (!venues.some(item => item.id === payload.venueId)) { ui.error.textContent = '请选择本商户的有效场地'; return; }
    ui.busy(true);
    try { await write('/rental/devices/' + encodeURIComponent(item.device.id) + '/config', payload, 'PATCH'); ui.node.close(); toast(payload.venueId !== item.device.venueId ? '设备场地已变更并停租，请核对后重新开放' : '租赁开关已保存'); loadPage(); }
    catch (error) { ui.error.textContent = error.status === 409 ? '设备配置已变化，请关闭此窗口并刷新列表后重新配置。' : error.message; }
    finally { ui.busy(false); updateVenue(); }
  });
}
async function orderDialog(id) {
  const scope = managementContextScope();
  const ui = dialog('租赁订单 #' + id); ui.body.append(el('div', 'loading', '正在加载订单详情…'));
  const current = () => ui.node.open && scope === managementContextScope();
  try {
    const result = await api('/rentals/' + encodeURIComponent(id), { requestCurrent: current }); const order = result.rental;
    if (!current()) return;
    if (!order || (order.merchantId != null && order.merchantId !== managementMerchantId())) throw new Error('订单详情暂时无法确认，请重新加载');
    const details = el('dl', 'details');
    const refund = refundSummary(order);
    const { uuid, sn } = deviceIdentifiers(order);
    const entries = [['订单编号', '#' + order.id], ['商户', order.merchantName || merchantName()], ['场地', order.venueName || '—'], ['设备名称', order.deviceName || '—'], ['设备 UUID', uuid || '—'], ['设备 SN', sn || '—'], ['租赁状态', orderLabels[order.status]?.[0] || order.status], ['支付状态', paymentLabels[order.paymentStatus] || order.paymentStatus], ['租金', '¥' + money(order.useFeeCents)], ['押金', '¥' + money(order.depositCents)], ['订单合计', '¥' + money(order.totalCents)], ['退款方式', refund.mode], ['退款金额', '¥' + money(order.refundAmountCents)], ['退款状态', refund.status], ...(order.refundStatus && order.refundMode === 'deposit' ? [['保留租金', '¥' + money(order.useFeeCents)]] : []), ['创建时间', time(order.createdAt)], ['支付时间', time(order.paidAt)], ['开始时间', time(order.startedAt)], ['结束时间', time(order.endedAt)], ['结算时间', time(order.settledAt)]];
    for (const [label, value] of entries) append(details, el('dt', '', label), el('dd', '', value ?? '—'));
    ui.body.replaceChildren(details, el('p', 'notice', '订单状态以服务端验证结果为准。办理归还和退款请使用小程序管理页面。'));
    if (state.page !== 'rental-events' && canOpenPage('rental-events')) {
      ui.body.append(button('查看该订单的租赁日志', () => {
        if (!current() || !canOpenPage('rental-events')) return;
        state.filters['rental-events'] = { page: 1, search: '', event: '', rentalId: String(id) };
        ui.node.close();
        navigate('rental-events');
      }, 'secondary', 'clipboard'));
    }
  } catch (error) { if (current()) ui.body.replaceChildren(message(error.message)); }
}
function merchantName() { return managementMerchant()?.name || '请先选择商户'; }
function brandingLogoUrl(value, uploaded = false, label = 'Logo') {
  if (!value) return '';
  if (uploaded && /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/]+={0,2}$/i.test(value)) return value;
  try {
    const url = new URL(value);
    if (value.length > 2048 || /[\x00-\x20\x7f]/.test(value) || url.protocol !== 'https:' || url.username || url.password || url.hash) throw Error();
    return url.href;
  } catch { throw new Error(label + '地址须为完整 HTTPS 图片地址'); }
}
function checkedBranding(result, merchantId) {
  const value = result?.branding;
  if (result?.merchant?.id !== merchantId || !value || typeof value.displayName !== 'string' || !value.displayName.trim() || typeof value.logoUrl !== 'string' || !Number.isSafeInteger(value.version) || value.version < 0) throw new Error('品牌配置响应无效，请重新加载');
  brandingLogoUrl(value.logoUrl); return { ...value };
}
function checkedVenueAppearance(result, merchantId, venueId) {
  const value = result?.appearance;
  if (result?.venue?.id !== venueId || result.venue.merchantId !== merchantId || !value || typeof value.heroImageUrl !== 'string' || !Object.hasOwn(brandingThemes, value.theme) || !Number.isSafeInteger(value.version) || value.version < 0) throw new Error('景点样式响应无效，请重新加载');
  brandingLogoUrl(value.heroImageUrl, false, 'AR 眼镜主图'); return { ...value };
}
function brandingPreview() {
  const node = el('aside', 'branding-preview'); node.setAttribute('aria-label', '小程序效果预览');
  append(node, el('p', 'eyebrow', 'LIVE PREVIEW'), el('h2', '', '小程序效果预览'));
  const phone = el('div', 'branding-phone'), nav = el('div', 'branding-phone-nav'), title = el('strong'); append(nav, title, el('span', 'branding-capsule', '•••  ◉'));
  const body = el('div', 'branding-phone-body'), identity = el('div', 'branding-preview-identity'), mark = el('div', 'branding-preview-logo'), image = el('img'), initials = el('span'); image.alt = '商户 Logo 预览'; image.referrerPolicy = 'no-referrer'; append(mark, image, initials);
  const name = el('h3'), subtitle = el('p'); append(identity, mark, name, subtitle);
  const hero = el('img', 'branding-preview-product'); hero.alt = 'AR 眼镜主图预览'; hero.referrerPolicy = 'no-referrer';
  append(body, identity, hero, el('div', 'branding-preview-scan', '扫一扫 · 开始体验'), el('div', 'branding-preview-tip', '扫描设备二维码，查看场地与租赁信息'), append(el('div', 'branding-preview-order'), el('span', '', '我的租赁'), el('span', '', '查看订单 ›')));
  append(phone, nav, body); const status = el('p', 'branding-preview-state'); status.setAttribute('role', 'status'); append(node, phone, status);
  let failedLogo = '', failedHero = ''; const defaultHero = '/admin/assets/aero-glasses.png';
  image.addEventListener('error', () => { failedLogo = image.getAttribute('src'); image.hidden = true; initials.hidden = false; });
  hero.addEventListener('error', () => { const source = hero.getAttribute('src'); if (source === defaultHero) { hero.hidden = true; return; } failedHero = source; hero.setAttribute('src', defaultHero); });
  return { node, update(brand, appearance = {}, changed = false, venueName = '') {
    const label = brand.displayName?.trim() || '你的品牌名称'; title.textContent = name.textContent = label; initials.textContent = [...label].slice(0, 2).join(''); subtitle.textContent = venueName || '欢迎体验 AR 设备租赁';
    phone.className = 'branding-phone branding-preview-theme-' + (Object.hasOwn(brandingThemes, appearance.theme) ? appearance.theme : 'aero');
    const logo = brand.logoUrl || ''; if (logo && logo !== failedLogo) { image.hidden = false; initials.hidden = true; if (image.getAttribute('src') !== logo) image.setAttribute('src', logo); } else { image.hidden = true; image.removeAttribute('src'); initials.hidden = false; }
    const source = appearance.heroImageUrl && appearance.heroImageUrl !== failedHero ? appearance.heroImageUrl : defaultHero; if (hero.getAttribute('src') !== source) { hero.hidden = false; hero.setAttribute('src', source); }
    status.textContent = changed ? '预览中 · 有未保存的修改' : '当前已保存的配置';
  } };
}
/** Image drafts have independent read generations and never replace an uploaded URL with itself. */
function brandingImageEditor(form, options) {
  let dataUrl = null, revision = 0, reading = false;
  const upload = field(form, options.uploadLabel, { type: 'file', accept: 'image/png,image/jpeg,image/webp', help: '支持 PNG、JPG、WebP，最大 ' + options.maxKB + ' KB。' });
  const url = field(form, options.urlLabel, { type: 'url', maxLength: 2048, value: options.value, placeholder: 'https://…', help: options.help });
  const actions = el('div', 'branding-logo-actions'), status = el('span', 'muted'); status.setAttribute('role', 'status');
  const clear = button(options.clearLabel, () => { if (!options.current() || options.locked()) return; control.reset(''); options.report(''); options.changed(); }, 'text-button'); append(actions, clear, status); form.append(actions);
  const control = { upload, url, get reading() { return reading; }, source() { try { return brandingLogoUrl(dataUrl || url.value.trim(), Boolean(dataUrl), options.label); } catch { return ''; } }, dirty(saved) { return dataUrl !== null || url.value.trim() !== saved; }, reset(value) { revision++; reading = false; dataUrl = null; url.value = value; upload.value = ''; status.textContent = ''; }, payload(saved, urlKey, dataKey) { if (dataUrl !== null) return { [dataKey]: dataUrl }; return url.value.trim() !== saved ? { [urlKey]: brandingLogoUrl(url.value.trim(), false, options.label) } : {}; } };
  url.addEventListener('input', () => { if (!options.current() || options.locked()) return; revision++; reading = false; dataUrl = null; upload.value = ''; status.textContent = ''; options.changed(); });
  upload.addEventListener('change', async () => {
    if (!options.current() || options.locked()) return; const file = upload.files?.[0]; if (!file) return;
    const generation = ++revision; options.report('');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > options.maxKB * 1024) { options.report('请选择不超过 ' + options.maxKB + ' KB 的 PNG、JPG 或 WebP 图片'); upload.value = ''; reading = false; status.textContent = ''; options.changed(); return; }
    reading = true; status.textContent = '正在读取图片…'; options.changed();
    try {
      const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('图片读取失败，请重新选择')); reader.onabort = () => reject(new Error('图片读取已取消')); reader.readAsDataURL(file); });
      if (!options.current() || generation !== revision) return;
      if (typeof data !== 'string' || !data.startsWith('data:' + file.type + ';base64,')) throw new Error('图片格式无效，请重新选择');
      brandingLogoUrl(data, true, options.label); dataUrl = data; url.value = ''; status.textContent = '图片已就绪，保存后生效';
    } catch (failure) { if (options.current() && generation === revision) { options.report(failure.message || '图片读取失败，请重试'); upload.value = ''; status.textContent = ''; } }
    finally { if (options.current() && generation === revision) { reading = false; options.changed(); } }
  }); return control;
}
function renderBranding(content, result) {
  const merchantId = managementMerchantId(); if (!merchantId || !canManageBranding(state.user?.role)) return;
  let saved = checkedBranding(result, merchantId), saving = false, forbidden = false;
  const scope = managementContextScope(), sequence = state.sequence, current = () => state.page === 'branding' && sequence === state.sequence && scope === managementContextScope() && canManageBranding(state.user?.role);
  const layout = el('div', 'branding-layout'), card = el('section', 'card branding-editor'), form = el('form', 'branding-form'), error = message(''), success = el('p', 'branding-status'); success.setAttribute('role', 'status');
  const name = field(form, '小程序显示名称', { required: true, maxLength: 32, value: saved.displayName, placeholder: '输入面向用户的品牌名称', help: '最多 32 个字符，本商户下的景点共用此名称与 Logo。' });
  const logo = brandingImageEditor(form, { value: saved.logoUrl, uploadLabel: '上传 Logo', urlLabel: 'Logo 图片地址', label: 'Logo', maxKB: 256, clearLabel: '移除 Logo', help: '也可填写 HTTPS 图片地址。建议使用方形图片。', current, locked: () => saving || forbidden, report: text => { error.textContent = text; }, changed: () => refresh() });
  form.append(el('p', 'notice', '各景点的小程序风格与 AR 眼镜主图可在「场地」中分别设置。'));
  const preview = brandingPreview(); preview.node.append(el('p', 'muted', '此处预览商户通用名称与 Logo，景点样式由各景点自行设置。'));
  const submit = button('保存品牌设置', null, '', 'check'); submit.type = 'submit';
  const reset = button('撤销未保存修改', () => { if (!current() || saving || forbidden) return; name.value = saved.displayName; logo.reset(saved.logoUrl); error.textContent = success.textContent = ''; refresh(); }, 'secondary');
  const reload = button('重新加载最新配置', () => { if (current() && !saving) loadPage(); }, 'secondary'); reload.hidden = true;
  append(form, error, reload, append(el('div', 'branding-actions'), reset, submit), success);
  form.append(el('p', 'footer-note', '微信客户端显示的小程序注册名称和图标需在微信公众平台维护。'));
  append(card, append(el('div', 'card-heading'), el('h2', '', '商户通用品牌')), el('p', 'venue-owner', '所属商户：' + merchantLabel(result.merchant)), form); append(layout, card, preview.node); content.replaceChildren(layout);
  function refresh() { preview.update({ displayName: name.value, logoUrl: logo.source() }, {}, name.value.trim() !== saved.displayName || logo.dirty(saved.logoUrl)); for (const input of form.querySelectorAll('input,button')) input.disabled = saving || forbidden; submit.disabled = saving || forbidden || logo.reading; }
  name.addEventListener('input', () => { if (current() && !saving && !forbidden) refresh(); });
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (saving || forbidden || !current()) return; error.textContent = success.textContent = '';
    if (logo.reading) { error.textContent = '图片正在读取，请稍后保存'; return; }
    const displayName = name.value.trim(); if (!displayName || [...displayName].length > 32 || /[\x00-\x1f\x7f]/.test(displayName)) { error.textContent = '请填写 1 至 32 个字符的显示名称'; return; }
    let payload; try { payload = { displayName, version: saved.version, ...logo.payload(saved.logoUrl, 'logoUrl', 'logoDataUrl') }; } catch (failure) { error.textContent = failure.message; return; }
    saving = true; refresh();
    try {
      const response = await api('/rental/admin/branding', { method: 'PATCH', headers: { 'X-Merchant-Id': String(merchantId) }, body: JSON.stringify(payload), beforeDispatch: () => { if (!current()) throw new Error('登录或商户范围已变化，请重新打开品牌设置'); } });
      if (!current()) return; saved = checkedBranding(response, merchantId); name.value = saved.displayName; logo.reset(saved.logoUrl); success.textContent = '品牌设置已保存' + (saved.updatedAt ? ' · ' + time(saved.updatedAt) : ''); reload.hidden = true;
    } catch (failure) { if (!current()) return; error.textContent = failure.status === 409 ? '品牌设置已被其他管理员修改。请重新加载最新配置后再编辑。' : failure.message; if (failure.status === 409) reload.hidden = false; if (failure.status === 403) forbidden = true; }
    finally { if (current()) { saving = false; refresh(); } }
  }); refresh();
}
async function venueAppearanceDialog(venue) {
  if (!canManageVenues(state.user?.role)) return;
  const merchant = managementMerchant(); if (!merchant || !Number.isSafeInteger(venue?.id) || venue.id < 1 || venue.merchantId !== merchant.id) { toast('请选择当前商户的景点'); return; }
  const merchantId = merchant.id, venueId = venue.id, scope = managementContextScope(), sequence = state.sequence;
  const ui = formDialog('景点样式设置 · ' + venue.name, '保存景点样式'); ui.node.classList.add('venue-appearance-dialog');
  const current = () => ui.node.open && scope === managementContextScope() && sequence === state.sequence && canManageVenues(state.user?.role);
  const path = '/rental/admin/venues/' + encodeURIComponent(venueId) + '/appearance', headers = { 'X-Merchant-Id': String(merchantId) };
  ui.submit.disabled = true; ui.form.append(el('p', 'loading', '正在读取景点样式…'));
  let saved, brand;
  try { const [appearance, branding] = await Promise.all([api(path, { headers }), api('/rental/admin/branding', { headers })]); if (!current()) return; saved = checkedVenueAppearance(appearance, merchantId, venueId); brand = checkedBranding(branding, merchantId); }
  catch (failure) { if (!current()) return; ui.form.replaceChildren(message(failure.message), button('重新加载', () => { if (current()) { ui.node.close(); venueAppearanceDialog(venue); } }, 'secondary')); return; }
  if (!current()) return; ui.form.replaceChildren(); let saving = false, forbidden = false;
  const layout = el('div', 'branding-layout'), preview = brandingPreview(); ui.body.replaceChildren(layout); append(layout, ui.form, preview.node); ui.form.classList.add('branding-form');
  ui.form.append(el('p', 'venue-owner', '所属商户：' + merchantLabel(merchant) + ' / 景点：' + venue.name), el('p', 'notice', '此配置仅用于当前景点。显示名称与 Logo 使用所属商户的通用品牌。'));
  const themes = el('fieldset', 'branding-themes'); themes.append(el('legend', '', '景点小程序风格')); const choices = [];
  for (const [key, [label, description]] of Object.entries(brandingThemes)) { const wrapper = el('label', 'branding-theme-option branding-theme-' + key), radio = el('input'); radio.type = 'radio'; radio.name = 'venue-theme'; radio.value = key; radio.checked = key === saved.theme; choices.push(radio); append(wrapper, radio, el('span', 'branding-swatch'), append(el('span'), el('strong', '', label), el('small', '', description))); themes.append(wrapper); radio.addEventListener('change', () => { if (!current() || saving || forbidden) return; if (radio.checked) for (const other of choices) if (other !== radio) other.checked = false; refresh(); }); } ui.form.append(themes);
  const hero = brandingImageEditor(ui.form, { value: saved.heroImageUrl, uploadLabel: 'AR 眼镜主图', urlLabel: '主图图片地址', label: 'AR 眼镜主图', maxKB: 512, clearLabel: '恢复默认主图', help: '填写 HTTPS 图片地址，或上传景点主图。留空使用默认 AR 眼镜图片。', current, locked: () => saving || forbidden, report: text => { ui.error.textContent = text; }, changed: () => refresh() });
  const success = el('p', 'branding-status'); success.setAttribute('role', 'status');
  const reset = button('撤销未保存修改', () => { if (!current() || saving || forbidden) return; hero.reset(saved.heroImageUrl); for (const radio of choices) radio.checked = radio.value === saved.theme; ui.error.textContent = success.textContent = ''; refresh(); }, 'secondary');
  const reload = button('重新加载最新配置', () => { if (current() && !saving) { ui.node.close(); venueAppearanceDialog(venue); } }, 'secondary'); reload.hidden = true; append(ui.form, reset, reload, success); ui.ready();
  const selectedTheme = () => choices.find(radio => radio.checked)?.value || '';
  function refresh() { preview.update(brand, { theme: selectedTheme(), heroImageUrl: hero.source() }, selectedTheme() !== saved.theme || hero.dirty(saved.heroImageUrl), venue.name); ui.busy(saving); for (const input of ui.form.querySelectorAll('input,button')) input.disabled = saving || forbidden; ui.submit.disabled = saving || forbidden || hero.reading; }
  ui.form.addEventListener('submit', async event => {
    event.preventDefault(); if (!current() || saving || forbidden) return; ui.error.textContent = success.textContent = '';
    if (hero.reading) { ui.error.textContent = '图片正在读取，请稍后保存'; return; }
    const theme = selectedTheme(); if (!Object.hasOwn(brandingThemes, theme)) { ui.error.textContent = '请选择有效景点风格'; return; }
    let payload; try { payload = { theme, version: saved.version, ...hero.payload(saved.heroImageUrl, 'heroImageUrl', 'heroDataUrl') }; } catch (failure) { ui.error.textContent = failure.message; return; }
    saving = true; refresh();
    try { const response = await api(path, { method: 'PATCH', headers, body: JSON.stringify(payload), beforeDispatch: () => { if (!current()) throw new Error('登录或景点所属商户已变化，请重新打开景点样式'); } }); if (!current()) return; saved = checkedVenueAppearance(response, merchantId, venueId); hero.reset(saved.heroImageUrl); for (const radio of choices) radio.checked = radio.value === saved.theme; success.textContent = '景点样式已保存' + (saved.updatedAt ? ' · ' + time(saved.updatedAt) : ''); reload.hidden = true; }
    catch (failure) { if (!current()) return; ui.error.textContent = failure.status === 409 ? '景点样式已被其他管理员修改。请重新加载最新配置后再编辑。' : failure.message; if (failure.status === 409) reload.hidden = false; if (failure.status === 403) forbidden = true; }
    finally { if (current()) { saving = false; refresh(); } }
  }); refresh();
}
function renderMerchantContext() {
  const container = document.querySelector('#merchant-context'); if (!container || !state.user) return;
  const scope = managementMerchant();
  for (const label of document.querySelectorAll('.nav-merchant-scope')) label.textContent = scope ? (scope.name || '商户 #' + scope.id) + ' · ' + (scope.code || 'ID ' + scope.id) : '请先选择所属商户';
  for (const link of document.querySelectorAll('.venue-nav')) {
    const unavailable = !managementMerchant(); link.classList.toggle('nav-unavailable', unavailable);
    if (unavailable) link.setAttribute('aria-disabled', 'true'); else link.removeAttribute('aria-disabled');
  }
  container.replaceChildren();
  if (state.user.role !== 'root' || !state.merchants.length) { container.append(el('span', 'merchant-name', merchantName())); return; }
  const select = el('select'); select.setAttribute('aria-label', '当前操作商户');
  const placeholder = el('option', '', '请选择商户'); placeholder.value = ''; placeholder.disabled = true; select.append(placeholder);
  for (const merchant of state.merchants) { const option = el('option', '', merchant.name + ' · ' + (merchant.code || 'ID ' + merchant.id)); option.value = String(merchant.id); select.append(option); }
  select.value = String(state.merchantId || '');
  select.addEventListener('change', () => {
    const merchant = state.merchants.find(value => String(value.id) === select.value); if (!merchant || !selectManagementMerchant(merchant)) return;
    loadPage();
  });
  append(container, el('span', 'merchant-context-label', '当前商户'), select);
}
async function refreshMerchants({ restoreFromUrl = false } = {}) {
  if (state.user?.role !== 'root') return;
  const generation = ++state.merchantRefreshGeneration, actorId = state.user.id, loginGeneration = state.loginGeneration, merchantGeneration = state.merchantGeneration;
  const current = () => state.user?.role === 'root' && state.user.id === actorId && loginGeneration === state.loginGeneration && generation === state.merchantRefreshGeneration && merchantGeneration === state.merchantGeneration;
  const response = await api('/rental/admin/merchants', { requestCurrent: current });
  if (!current()) return;
  if (!Array.isArray(response.items)) throw new Error('商户列表响应无效');
  state.merchants = response.items;
  if (restoreFromUrl) {
    const id = urlMerchantId();
    state.merchant = state.merchants.find(value => value.id === (id === undefined ? state.merchantId : id)) || null;
    state.merchantId = state.merchant?.id ?? null;
    return;
  }
  const merchant = state.merchants.find(value => String(value.id) === String(state.merchantId));
  if (merchant) state.merchant = merchant;
  else {
    const lostRentalScope = state.merchantId && isRentalRecordsPage(state.page);
    if (state.merchantId) { if (state.page !== 'merchants') state.sequence++; state.merchantGeneration++; }
    state.merchant = null; state.merchantId = null;
    syncAdminUrl();
    if (lostRentalScope) {
      resetRentalRecordFilters();
      document.querySelectorAll('dialog').forEach(dialog => dialog.close());
      renderMerchantContext();
      return loadPage();
    }
  }
  renderMerchantContext();
}
function renderMerchants(content) {
  const list = el('div', 'merchant-grid');
  const statuses = { draft: ['待配置', 'amber'], active: ['已启用', 'green'], paused: ['已暂停', ''] };
  const merchants = state.user?.role === 'root' ? state.merchants : managementMerchant() ? [managementMerchant()] : [];
  for (const merchant of merchants) {
    const card = el('article', 'card merchant-card'); const head = el('div', 'card-heading');
    append(head, el('h2', '', merchant.name), badge(merchant.status, statuses));
    const details = el('dl', 'details');
    for (const [label, value] of [['商户编号', merchant.code], ['收款商户号', merchant.mchId || '待配置'], ['支付功能', merchant.paymentReady ? '已就绪' : '未就绪']]) append(details, el('dt', '', label), el('dd', '', value));
    const actions = el('div', 'merchant-actions');
    if (state.user.role === 'root') actions.append(button('编辑配置', () => merchantDialog(merchant.id), 'secondary', 'settings'));
    if (canManageBranding(state.user.role)) actions.append(button('品牌设置', () => { if (state.user.role === 'root' && !selectManagementMerchant(merchant)) return; navigate('branding'); }, 'secondary', 'settings'));
    actions.append(button(canManageVenues(state.user.role) ? '管理场地' : '查看场地', () => openMerchantVenues(merchant), 'secondary', 'home'));
    actions.append(button('进入商户', () => {
      if (state.user.role === 'root' && !selectManagementMerchant(merchant)) return;
      navigate('overview');
    }, 'text-button', 'chevron-right'));
    append(card, head, details, actions); list.append(card);
  }
  content.replaceChildren(el('p', 'notice', state.user.role === 'root' ? '商户下设场地，场地下绑定设备。请从商户卡片进入管理场地；各商户独立维护收款配置，统一使用平台小程序入口 d.4mr.cn。' : '这里只显示你所属商户。场地与设备均归属该商户，请在其下查看或管理场地。'), list);
  if (!merchants.length) content.append(el('p', 'empty', state.user.role === 'root' ? '尚未创建商户，请点击「新建商户」。' : '暂未取得所属商户，请重新登录后重试。'));
}
async function merchantDialog(id) {
  if (state.user?.role !== 'root') return;
  const ui = formDialog(id ? '编辑商户配置' : '新建商户', '保存商户');
  const actorId = state.user.id, loginGeneration = state.loginGeneration, merchantGeneration = state.merchantGeneration;
  const sameContext = () => state.user?.role === 'root' && state.user.id === actorId && state.loginGeneration === loginGeneration && state.merchantGeneration === merchantGeneration;
  const currentDraft = () => ui.node.open && sameContext();
  let merchant = {};
  if (id) {
    ui.form.append(el('div', 'loading', '正在读取商户配置…'));
    try { merchant = (await api('/rental/admin/merchants/' + encodeURIComponent(id))).merchant; if (!merchant) throw new Error('商户配置响应无效'); }
    catch (error) { ui.form.replaceChildren(message(error.message)); return; }
    if (!currentDraft()) return; ui.form.replaceChildren();
  }
  const name = field(ui.form, '商户名称', { required: true, maxLength: 128, value: merchant.name || '' });
  const code = field(ui.form, '商户编号', { required: true, maxLength: 64, value: merchant.code || '', placeholder: '例如 merchant2', help: '使用小写字母、数字、下划线或短横线。' });
  // Entry settings belong to an existing entry owner, never a business merchant
  // using that entry. Do not create irrelevant inputs or required constraints.
  const canManageEntry = Boolean(id) && !merchant.miniappOwnerId;
  const owners = canManageEntry ? state.merchants.filter(value => !value.miniappOwnerId && String(value.id) !== String(id)) : [];
  let entry, origin, appId, entryName, entryStatus;
  if (canManageEntry) {
    if (String(id) !== '1' && !owners.some(value => Number(value.id) === 1)) owners.unshift({ id: 1, name: '平台小程序', origin: 'https://d.4mr.cn', appId: 'wx03dbf50c15cac06f' });
    entry = field(ui.form, '小程序入口', { tag: 'select', help: '保留现有入口的维护能力；共用入口按设备绑定商户付款。' });
    for (const owner of owners) { const option = el('option', '', '共用：' + owner.name); option.value = String(owner.id); entry.append(option); }
    const independent = el('option', '', '独立小程序及域名（历史兼容）'); independent.value = ''; entry.append(independent); entry.value = '';
    origin = field(ui.form, '入口域名', { required: true, type: 'url', value: merchant.origin || '', placeholder: 'https://d.4mr.cn', help: '填写完整 HTTPS 来源，不含路径。' });
    appId = field(ui.form, '小程序 AppID', { required: true, maxLength: 32, value: merchant.appId || '', autoComplete: 'off' });
    entryName = field(ui.form, '入口名称', { maxLength: 128, value: merchant.entry?.name || merchant.name || '', placeholder: '默认使用商户名称，可独立维护' });
    entryStatus = field(ui.form, '新用户注册', { tag: 'select', help: '暂停仅限制新身份注册；已有身份仍可登录并查看历史。入口设置独立于商户经营状态。' });
    for (const [value, label] of [['active', '开放'], ['paused', '暂停']]) { const option = el('option', '', label); option.value = value; entryStatus.append(option); }
    entryStatus.value = merchant.entry?.status || 'active';
  } else {
    const sharedHost = (merchant.entry?.origin || merchant.origin || 'https://d.4mr.cn').replace(/^https:\/\//, '').replace(/\/$/, '');
    ui.form.append(el('p', 'notice', '共用平台小程序及 ' + sharedHost + '，无需配置域名、AppID、AppSecret。'));
  }
  const mchId = field(ui.form, '微信支付商户号', { maxLength: 32, value: merchant.mchId || '', autoComplete: 'off', help: '填写商户自己的收款账户。' });
  let status;
  if (id) {
    status = field(ui.form, '商户经营状态', { tag: 'select', help: '控制本商户经营服务，不影响平台小程序设置。' });
    for (const [value, label] of [['draft', '待配置'], ['active', '已启用'], ['paused', '已暂停']]) { const option = el('option', '', label); option.value = value; status.append(option); } status.value = merchant.status;
  }
  const enabledLabel = el('label', 'checkbox-field'); const enabled = el('input'); enabled.type = 'checkbox'; enabled.checked = Boolean(merchant.payEnabled ?? merchant.paymentReady); append(enabledLabel, enabled, document.createTextNode('开放本商户微信支付')); ui.form.append(enabledLabel);
  const flags = merchant.configuration || {};
  ui.form.append(el('h3', '', canManageEntry ? '小程序入口与商户收款凭据' : '商户自己的收款账户及凭据'), el('p', 'notice', '支付商户号与支付凭据属于商户自己的收款账户。敏感凭据仅提交到服务端保存，页面不回显。编辑时留空保留原值；支付配置齐全后才能收款。'));
  const replacementLabel = el('label', 'checkbox-field'); const replacement = el('input'); replacement.type = 'checkbox'; append(replacementLabel, replacement, document.createTextNode('完整替换支付凭据（用于旧配置无法读取时恢复）')); ui.form.append(replacementLabel);
  const secretFields = {}, credentialFiles = [];
  let pendingCredentialFiles = 0;
  for (const [key, label, configured, multiline] of [
    ['appSecret', '小程序 AppSecret', flags.hasAppSecret],
    ['privateKey', '商户私钥（PEM）', flags.hasPrivateKey, true],
    ['apiV3Key', 'API v3 密钥', flags.hasApiV3Key],
    ['serialNo', '商户证书序列号', false],
    ['platformKeyId', '微信支付公钥 ID / 平台证书序列号', false],
    ['platformPublicKey', '微信支付公钥 / 平台证书（PEM）', flags.hasPlatformKeys, true],
  ]) {
    if (key === 'appSecret' && !canManageEntry) continue;
    secretFields[key] = field(ui.form, label, { ...(multiline ? { tag: 'textarea', rows: 4 } : { type: 'password' }), autoComplete: 'new-password', maxLength: multiline ? 16000 : 256, placeholder: configured ? '已配置；留空保留' : '填写配置值', help: configured ? '服务端已有配置。' : '' });
    if (!multiline) continue;
    const input = secretFields[key], upload = el('div', 'credential-upload'), fileInput = el('input'), feedback = el('small');
    fileInput.type = 'file'; fileInput.accept = key === 'privateKey' ? '.pem,.key' : '.pem,.crt,.cer';
    fileInput.setAttribute('aria-label', '从文件导入' + label);
    feedback.textContent = key === 'privateKey' ? '选择 apiclient_key.pem，或在上方粘贴私钥。' : '选择微信支付公钥或平台证书 PEM，并填写对应的 ID / 序列号。';
    feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    append(upload, fileInput, feedback); ui.form.append(upload); credentialFiles.push(fileInput);
    let readGeneration = 0;
    input.addEventListener('input', () => { readGeneration++; feedback.textContent = ''; fileInput.value = ''; });
    fileInput.addEventListener('change', async () => {
      const generation = ++readGeneration, file = fileInput.files?.[0];
      if (!file || !currentDraft() || ui.submit.disabled) return;
      const stillCurrent = () => generation === readGeneration && currentDraft() && !ui.submit.disabled;
      pendingCredentialFiles++; feedback.textContent = '正在读取文件…';
      try {
        if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > 16000) throw new Error('请选择不超过 16 KB 的 PEM 文本文件。');
        let value;
        try { value = await file.text(); } catch { throw new Error('无法读取文件，请重新选择或直接粘贴内容。'); }
        if (!stillCurrent()) return;
        value = value.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
        const pem = /^-----BEGIN ([A-Z ]+)-----\n([A-Za-z0-9+/=\n]+)\n-----END \1-----$/.exec(value);
        const allowed = key === 'privateKey' ? ['PRIVATE KEY', 'RSA PRIVATE KEY'] : ['PUBLIC KEY', 'RSA PUBLIC KEY', 'CERTIFICATE'];
        if (value.length > 16000 || !pem || !allowed.includes(pem[1])) throw new Error(key === 'privateKey' ? '请选择商户私钥 PEM 文件（apiclient_key.pem）。' : '请选择微信支付公钥或平台证书 PEM 文件。');
        input.value = value; feedback.textContent = '文件已读入，点击「保存商户」后提交。';
      } catch (error) { if (stillCurrent()) feedback.textContent = error.message; }
      finally { pendingCredentialFiles--; if (generation === readGeneration) fileInput.value = ''; }
    });
  }
  let updateEntry = () => {};
  if (canManageEntry) {
    const entryNotice = el('p', 'notice'); ui.form.append(entryNotice);
    let ownOrigin = origin.value, ownAppId = appId.value, ownEntryName = entryName.value, ownEntryStatus = entryStatus.value, shared = false;
    updateEntry = () => {
      if (!shared) { ownOrigin = origin.value; ownAppId = appId.value; ownEntryName = entryName.value; ownEntryStatus = entryStatus.value; }
      shared = entry.value !== '';
      const owner = owners.find(value => String(value.id) === entry.value);
      origin.disabled = appId.disabled = secretFields.appSecret.disabled = entryName.disabled = entryStatus.disabled = shared;
      origin.required = appId.required = !shared;
      origin.value = shared ? owner?.entry?.origin || owner?.origin || '' : ownOrigin;
      appId.value = shared ? owner?.entry?.appId || owner?.appId || '' : ownAppId;
      entryName.value = shared ? owner?.entry?.name || owner?.name || '' : ownEntryName;
      entryStatus.value = shared ? owner?.entry?.status || 'active' : ownEntryStatus;
      if (shared) secretFields.appSecret.value = '';
      entryNotice.textContent = shared ? '小程序登录由所选平台入口统一提供；商户自己的收款账户仍需单独配置。' : '入口 AppID、AppSecret 和域名仅由入口所属商户维护；收款账户仍按设备绑定的商户确定。';
    };
    entry.addEventListener('change', updateEntry); updateEntry();
  }
  ui.ready();
  ui.form.addEventListener('submit', async event => {
    event.preventDefault(); if (ui.submit.disabled || state.user?.role !== 'root') return; ui.error.textContent = '';
    if (!currentDraft()) { ui.error.textContent = '登录或商户范围已变化，请关闭后重新打开商户配置。'; return; }
    if (pendingCredentialFiles) { ui.error.textContent = '文件正在读取，请稍后保存。'; return; }
    const miniappOwnerId = canManageEntry ? entry.value === '' ? null : Number(entry.value) : id ? merchant.miniappOwnerId : 1;
    if (canManageEntry && miniappOwnerId !== null && (!Number.isSafeInteger(miniappOwnerId) || !owners.some(value => Number(value.id) === miniappOwnerId))) { ui.error.textContent = '请选择有效的小程序入口'; return; }
    let normalizedOrigin;
    if (miniappOwnerId === null) {
      try { const parsed = new URL(origin.value.trim()); if (parsed.protocol !== 'https:' || parsed.origin !== origin.value.trim() || parsed.username || parsed.password) throw Error(); normalizedOrigin = parsed.origin; }
      catch { ui.error.textContent = '入口域名须为完整 HTTPS 来源，例如 https://d.4mr.cn'; return; }
      if (!['active', 'paused'].includes(entryStatus.value)) { ui.error.textContent = '请选择有效的新用户注册状态'; return; }
    }
    if (!name.value.trim() || !/^[a-z][a-z0-9_-]{0,63}$/.test(code.value.trim()) || miniappOwnerId === null && !/^wx[a-f0-9]{16}$/.test(appId.value.trim())) { ui.error.textContent = miniappOwnerId === null ? '请核对商户名称、编号和小程序 AppID' : '请核对商户名称和编号'; return; }
    const credentials = {}; for (const [key, input] of Object.entries(secretFields)) if (!(miniappOwnerId !== null && key === 'appSecret') && input.value.trim()) credentials[key] = input.value.trim();
    if (replacement.checked && ['privateKey', 'apiV3Key', 'serialNo', 'platformKeyId', 'platformPublicKey'].some(key => !credentials[key])) { ui.error.textContent = '完整替换时请填写全部私钥、API v3密钥、证书序列号和微信支付验签公钥配置。'; return; }
    const payload = { name: name.value.trim(), code: code.value.trim(), miniappOwnerId, ...(miniappOwnerId === null ? { origin: normalizedOrigin, appId: appId.value.trim(), entryName: entryName.value.trim() || name.value.trim(), entryStatus: entryStatus.value } : {}), mchId: mchId.value.trim(), payEnabled: enabled.checked, ...(replacement.checked ? { replaceCredentials: true } : {}), ...(status ? { status: status.value } : {}), ...(Object.keys(credentials).length ? { credentials } : {}) };
    ui.busy(true);
    try {
      await api('/rental/admin/merchants' + (id ? '/' + encodeURIComponent(id) : ''), { method: id ? 'PATCH' : 'POST', body: JSON.stringify(payload), beforeDispatch: () => { if (!currentDraft()) throw new Error('登录或商户范围已变化，请重新打开商户配置。'); } });
      for (const input of Object.values(secretFields)) input.value = '';
      if (!currentDraft()) return;
      ui.node.close(); toast(id ? '商户配置已保存' : '商户已创建，请完成商户自己收款账户的授权与支付配置'); await refreshMerchants(); if (!sameContext()) return; if (state.page === 'merchants') loadPage(); else navigate('merchants');
    } catch (error) { if (currentDraft()) ui.error.textContent = error.message; }
    finally { ui.busy(false); updateEntry(); }
  });
  ui.node.addEventListener('close', () => { for (const input of [...Object.values(secretFields), ...credentialFiles]) input.value = ''; }, { once: true });
}
async function transferDialog(kind, target) {
  if (kind !== 'devices' || state.user?.role !== 'root') return;
  const ui = formDialog('调拨设备', '确认分配');
  try { await refreshMerchants(); } catch (error) { ui.form.append(message(error.message)); return; }
  if (!ui.node.open || state.user?.role !== 'root') return;
  const sourceMerchant = state.merchantId;
  ui.form.append(el('p', 'notice', '当前商户：' + merchantName() + '。历史订单与资金记录保留原商户归属。'));
  const merchant = field(ui.form, '目标商户', { tag: 'select', required: true });
  for (const value of state.merchants.filter(value => String(value.id) !== String(sourceMerchant))) { const option = el('option', '', value.name + ' · ' + value.code); option.value = String(value.id); merchant.append(option); }
  merchant.value = merchant.querySelectorAll('option')[0]?.value || '';
  const venue = field(ui.form, '目标场地', { tag: 'select', required: true }), venueMessage = el('p', 'notice'); ui.form.append(venueMessage);
  let venueItems = [], venueGeneration = 0, venueLoading = false, loadedMerchantId = null;
  const loadTargetVenues = async () => {
    const generation = ++venueGeneration, targetId = Number(merchant.value); venueLoading = true; loadedMerchantId = null; venueItems = [];
    venue.replaceChildren(); venue.disabled = true; ui.submit.disabled = true;
    const placeholder = el('option', '', '正在读取目标商户场地…'); placeholder.value = ''; venue.append(placeholder); venue.value = ''; venueMessage.textContent = '';
    try {
      const items = await activeVenues(targetId);
      if (!ui.node.open || generation !== venueGeneration || Number(merchant.value) !== targetId) return;
      loadedMerchantId = targetId; venueItems = items; venue.replaceChildren();
      const empty = el('option', '', items.length ? '请选择目标商户场地' : '目标商户暂无可用场地'); empty.value = ''; venue.append(empty);
      for (const item of items) { const option = el('option', '', item.name); option.value = String(item.id); venue.append(option); }
      venue.value = items.length === 1 ? String(items[0].id) : '';
      venueMessage.textContent = items.length ? '设备调入所选场地，使用该场地的租金与押金。' : '请先切换至目标商户，在场地管理中创建并启用场地，再调拨设备。';
    } catch (error) { if (ui.node.open && generation === venueGeneration) venueMessage.textContent = error.message; }
    finally { if (ui.node.open && generation === venueGeneration) { venueLoading = false; venue.disabled = !venueItems.length; ui.submit.disabled = !venueItems.length; } }
  };
  merchant.addEventListener('change', loadTargetVenues);
  ui.form.append(el('p', 'notice', '设备须无进行中的租赁、待确认支付或未完成退款。调拨后暂停开放；共用同一小程序入口可保留二维码，切换独立入口需更换二维码。核对目标商户及费用后重新开放。'));
  const reason = field(ui.form, '分配原因', { tag: 'textarea', rows: 3, required: true, maxLength: 255 }); ui.ready();
  ui.submit.disabled = !merchant.querySelectorAll('option').length;
  ui.form.addEventListener('submit', async event => {
    event.preventDefault(); if (ui.submit.disabled || state.user?.role !== 'root') return; ui.error.textContent = '';
    if (String(state.merchantId) !== String(sourceMerchant)) { ui.error.textContent = '当前商户已变化，请关闭后重新操作'; return; }
    const merchantId = Number(merchant.value), venueId = Number(venue.value);
    if (!Number.isSafeInteger(merchantId) || merchantId <= 0 || merchantId === Number(sourceMerchant) || !reason.value.trim()) { ui.error.textContent = '请选择目标商户并填写原因'; return; }
    if (venueLoading || loadedMerchantId !== merchantId || !venueItems.some(item => item.id === venueId)) { ui.error.textContent = '请选择目标商户的有效场地'; return; }
    ui.busy(true);
    try {
      const result = await write('/rental/admin/devices/' + encodeURIComponent(target.id) + '/merchant', { merchantId, venueId, reason: reason.value.trim() });
      ui.node.close(); toast(result.requiresNewQr === false ? '设备已调拨并暂停开放，原二维码可继续使用；请核对目标商户及费用后重新开放' : '设备已调拨并暂停开放，请更换目标入口二维码、核对费用后重新开放'); loadPage();
    } catch (error) { ui.error.textContent = error.message; }
    finally { ui.busy(false); venue.disabled = !venueItems.length; ui.submit.disabled = venueLoading || !venueItems.length; }
  });
  if (merchant.value) await loadTargetVenues();
}
function roleDialog(user, lookupPhone = '') {
  const allowed = assignableRoles(state.user, user);
  const promotingUser = state.user?.role === 'adminer' && user.role === 'user';
  const validLookup = () => isPhoneLookup(state.page) && lookupPhone && lookupPhone === userLookupPhone;
  if (!allowed.length || promotingUser && !validLookup()) { toast('当前身份不能修改该账号'); return; }
  const root = state.user.role === 'root', actorId = state.user.id, actorRole = state.user.role, loginGeneration = state.loginGeneration, merchantGeneration = state.merchantGeneration;
  const assignedMerchant = managementMerchant();
  const ui = formDialog('管理用户身份', '确认变更');
  const currentDraft = () => ui.node.open && state.user?.id === actorId && state.user?.role === actorRole && state.loginGeneration === loginGeneration && state.merchantGeneration === merchantGeneration && (!promotingUser || validLookup() && assignedMerchant?.id === managementMerchantId());
  const roleCopy = root ? '身份变更确认后直接生效。设备管理员与商户管理员需选择所属商户。历史订单与资金记录保留原商户归属。' : promotingUser ? '请选择要授予的本商户身份。' : '设为普通用户后将撤销本商户的设备管理权限。';
  ui.form.append(el('p', 'role-copy', userIdentity(user, !promotingUser) + '当前身份：' + roleLabel(user.role) + '。' + roleCopy));
  const target = field(ui.form, '目标身份', { tag: 'select', required: true });
  if (promotingUser) { const option = el('option', '', '请选择目标身份'); option.value = ''; target.append(option); }
  for (const role of allowed) { const option = el('option', '', roleLabel(role)); option.value = role; target.append(option); }
  target.value = promotingUser ? '' : user.role;
  let merchant;
  const merchantChoices = (state.merchants.length ? state.merchants : state.merchant ? [state.merchant] : []).filter(value => value.status === 'active');
  if (root) {
    merchant = field(ui.form, '所属商户', { tag: 'select', required: true, help: '设备管理员与商户管理员归属所选商户。' });
    const placeholder = el('option', '', merchantChoices.length ? '请选择所属商户' : '暂无可用商户，请先启用商户'); placeholder.value = ''; merchant.append(placeholder);
    for (const value of merchantChoices) { const option = el('option', '', merchantLabel(value)); option.value = String(value.id); merchant.append(option); }
    const preferred = merchantChoices.find(value => value.id === user.merchantId) || merchantChoices.find(value => value.id === state.merchantId);
    merchant.value = preferred ? String(preferred.id) : '';
  } else if (promotingUser && assignedMerchant) ui.form.append(el('p', 'role-copy', '所属商户：' + merchantLabel(assignedMerchant)));
  const permission = el('p', 'role-copy'); ui.form.append(permission);
  const effect = el('p', 'notice role-change-notice'); ui.form.append(effect);
  const reason = field(ui.form, '变更原因', { tag: 'textarea', maxLength: 255, rows: 3, required: true, placeholder: '填写授权、调整归属或撤销原因，将记录到操作审计' });
  const acknowledgement = el('label', 'checkbox-field'); const checked = el('input'); checked.type = 'checkbox'; checked.required = true;
  const acknowledgementText = el('span');
  append(acknowledgement, checked, acknowledgementText); ui.form.append(acknowledgement); ui.ready();
  const globalRoleChange = () => root && (target.value === 'developer' || target.value === 'user' && user.role === 'developer');
  const requiresMerchant = () => root && (target.value === 'manager' || target.value === 'adminer');
  const validMerchant = () => !requiresMerchant() || merchantChoices.some(value => value.id === Number(merchant.value));
  const changed = () => allowed.includes(target.value) && (target.value !== user.role || requiresMerchant() && Number(merchant.value) !== Number(user.merchantId));
  const update = () => {
    const next = Object.hasOwn(roles, target.value) ? roles[target.value] : null, hasChange = changed();
    const demotion = hasChange && next.rank < roles[user.role].rank;
    permission.textContent = next ? next.description : '请选择当前权限允许的身份。';
    const needsMerchant = requiresMerchant();
    const global = globalRoleChange();
    if (merchant) {
      merchant.parentElement.hidden = global;
      merchant.disabled = !needsMerchant;
      merchant.required = needsMerchant;
    }
    acknowledgementText.textContent = root && !global ? '我已核对目标账号、所属商户及身份权限。' : '我已核对目标账号及所选身份的权限范围。';
    const selected = needsMerchant && merchantChoices.find(value => value.id === Number(merchant.value));
    let scope = '';
    if (target.value === 'developer' && root) scope = '可访问全部 Wiki 内容。';
    else if (global) scope = '确认后撤销开发者身份。';
    else if (root && target.value === 'user') scope = '确认后撤销员工归属。';
    else if (needsMerchant) scope = '所属商户：' + (selected ? selected.name : '待选择') + '。';
    if (hasChange) {
      const consequence = demotion ? '确认后，该账号的后续请求将立即按降低后的权限校验。' : '确认后直接生效，请只向可信任人员授权。';
      effect.textContent = '将从「' + roleLabel(user.role) + '」调整为「' + roleLabel(target.value) + '」。' + scope + consequence;
    } else {
      effect.textContent = root && !global ? '选择新的身份或所属商户后，核对权限范围并填写变更原因。' : '选择目标身份后，核对权限范围并填写变更原因。';
    }
    ui.submit.querySelector('span').textContent = hasChange ? demotion ? '确认降低权限' : global ? '确认开发者授权' : root ? '确认商户与身份' : '确认提升权限' : '确认变更';
    ui.submit.classList.toggle('danger-button', demotion);
    ui.submit.disabled = !currentDraft() || !hasChange || !validMerchant() || !checked.checked;
  };
  const change = () => { checked.checked = false; update(); };
  target.addEventListener('change', change); if (merchant) merchant.addEventListener('change', change); checked.addEventListener('change', update); update();
  ui.form.addEventListener('submit', async event => {
    event.preventDefault(); if (ui.submit.disabled) return; ui.error.textContent = '';
    const nextRole = target.value;
    if (!currentDraft()) { ui.error.textContent = '登录或商户范围已变化，请重新打开身份管理。'; return; }
    if (!assignableRoles(state.user, user).includes(nextRole) || !changed() || !validMerchant() || !checked.checked) { ui.error.textContent = '请重新核对所属商户、目标身份与权限范围'; return; }
    if (!reason.value.trim()) { ui.error.textContent = '请填写权限变更原因'; return; }
    const global = globalRoleChange();
    const merchantAssignment = root && !global;
    const path = '/rental/admin/users/' + encodeURIComponent(user.id) + (merchantAssignment ? '/merchant' : '/role');
    const payload = { role: nextRole, reason: reason.value.trim() };
    if (merchantAssignment) payload.merchantId = nextRole === 'user' ? Number(user.merchantId || state.merchantId) : Number(merchant.value);
    if (promotingUser) payload.phone = lookupPhone;
    ui.busy(true);
    try {
      await api(path, { method: merchantAssignment ? 'POST' : 'PUT', merchantScoped: !global, body: JSON.stringify(payload), beforeDispatch: () => { if (!currentDraft()) throw new Error('登录或商户范围已变化，请重新打开身份管理。'); } });
      if (!currentDraft()) return;
      if (promotingUser) userLookupPhone = '';
      ui.node.close(); toast(merchantAssignment ? nextRole === 'user' ? '已撤销员工身份' : '所属商户与身份已更新' : '已调整为' + roleLabel(nextRole)); loadPage();
    } catch (error) { if (currentDraft()) ui.error.textContent = error.message; }
    finally { ui.busy(false); update(); }
  });
}
startWikiRefresh();
boot();
