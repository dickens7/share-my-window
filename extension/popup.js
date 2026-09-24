import { serverOrigin } from './core.js';
const $ = id => document.getElementById(id);
let busy = false, tabId;
async function request(command, extra = {}) {
  const response = await chrome.runtime.sendMessage({ target: 'worker', command, ...extra });
  if (!response?.ok) throw new Error(response?.error || '扩展不可用。'); return response.value;
}
function render(state) {
  $('setup').hidden = state.active; $('session').hidden = !state.active;
  if (!state.active) { if (!busy) $('message').textContent = state.reason || ''; return; }
  $('title').textContent = state.title;
  $('state').textContent = ({ starting: '正在准备…', waiting: '分享已开始，等待对方打开链接', connecting: '对方正在连接…', connected: '已连接 · 对方正在使用共享页面' })[state.status] || state.status;
  $('invite').value = state.invite;
}
async function refresh() { if (!busy) { try { render(await request('status')); } catch (e) { $('message').textContent = e.message; } } }
async function action(fn) {
  if (busy) return; busy = true; $('message').textContent = '';
  document.querySelectorAll('button:not(#stop)').forEach(b => b.disabled = true);
  try { const state = await fn(); if (state) render(state); }
  catch (e) { $('message').textContent = e.message; }
  finally { busy = false; document.querySelectorAll('button').forEach(b => b.disabled = false); }
}
$('start').onclick = () => action(async () => {
  const server = serverOrigin($('server').value.trim()), url = new URL(server);
  const granted = await chrome.permissions.request({ origins: [`${url.protocol}//${url.hostname}/*`] });
  if (!granted) throw new Error('浏览器未允许连接配对服务。');
  const admin = $('admin').value.trim();
  await chrome.storage.local.set({ server }); await chrome.storage.session.set({ admin });
  return request('start', { server, admin, tabId });
});
$('stop').onclick = async () => { try { render(await request('stop')); } catch (e) { $('message').textContent = e.message; } };
$('copy').onclick = () => action(async () => {
  try { await navigator.clipboard.writeText($('invite').value); $('message').textContent = '链接已复制。'; }
  catch { $('invite').focus(); $('invite').select(); document.execCommand('copy'); $('message').textContent = '链接已选中，可按 Ctrl+C 复制。'; }
});
const [config, secret, tabs] = await Promise.all([chrome.storage.local.get('server'), chrome.storage.session.get('admin'), chrome.tabs.query({ active: true, currentWindow: true })]);
if (config.server) $('server').value = config.server;
if (secret.admin) $('admin').value = secret.admin;
tabId = tabs[0]?.id;
await refresh(); setInterval(refresh, 900);
