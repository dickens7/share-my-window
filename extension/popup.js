import { serverOrigin } from './core.js';
const $ = id => document.getElementById(id);
let busy = false, tabId;
async function request(command, extra = {}) {
  const response = await chrome.runtime.sendMessage({ target: 'worker', command, ...extra });
  if (!response?.ok) throw new Error(response?.error || '扩展控制器不可用。');
  return response.value;
}
function render(state) {
  $('setup').hidden = state.active; $('session').hidden = !state.active;
  if (!state.active) { if (!busy && state.reason) $('message').textContent = state.reason; return; }
  $('title').textContent = state.title; $('origin').textContent = state.origin;
  $('state').textContent = ({ starting: '正在准备捕获…', waiting: '等待接收者打开邀请', pending: '有接收者等待批准', viewing: '已批准观看 · 不允许操作', controlling: '已授权远程操作 · 可随时撤销' })[state.status] || state.status;
  $('invite').value = state.invite;
  $('expires').textContent = state.expiresAt ? `授权截至 ${new Date(state.expiresAt).toLocaleTimeString()}` : '';
  $('pending').hidden = !state.pendingName;
  $('guest').textContent = state.pendingName ? `接入请求：${state.pendingName}` : '';
  $('permissions').hidden = !state.approved; $('grant').hidden = state.control; $('revoke').hidden = !state.control;
}
async function refresh() { if (!busy) { try { render(await request('status')); } catch (error) { $('message').textContent = error.message; } } }
async function action(fn) {
  if (busy) return;
  busy = true; $('message').textContent = '';
  document.querySelectorAll('button:not(#stop)').forEach(button => button.disabled = true);
  try { const state = await fn(); if (state) render(state); }
  catch (error) { $('message').textContent = error.message; }
  finally { busy = false; document.querySelectorAll('button').forEach(button => button.disabled = false); }
}
$('start').onclick = () => action(async () => {
  const server = serverOrigin($('server').value.trim());
  const url = new URL(server);
  // Match-pattern host permissions cover this host; the worker pins the exact origin/port.
  const granted = await chrome.permissions.request({ origins: [`${url.protocol}//${url.hostname}/*`] });
  if (!granted) throw new Error('未授予连接配对服务的权限。');
  const admin = $('admin').value.trim();
  await chrome.storage.local.set({ server }); await chrome.storage.session.set({ admin });
  return request('start', { server, admin, tabId });
});
for (const command of ['approve', 'reject', 'grant', 'revoke']) $(command).onclick = () => action(() => request(command));
$('stop').onclick = async () => {
  try { render(await request('stop')); } catch (error) { $('message').textContent = error.message; }
};
$('copy').onclick = () => action(async () => {
  try { await navigator.clipboard.writeText($('invite').value); $('message').textContent = '邀请已复制。'; }
  catch { $('invite').focus(); $('invite').select(); $('message').textContent = '请按 Ctrl+C 复制选中的邀请。'; }
});
const [config, secret, tabs] = await Promise.all([chrome.storage.local.get('server'), chrome.storage.session.get('admin'), chrome.tabs.query({ active: true, currentWindow: true })]);
if (config.server) $('server').value = config.server;
if (secret.admin) $('admin').value = secret.admin;
tabId = tabs[0]?.id;
await refresh();
setInterval(refresh, 700);
