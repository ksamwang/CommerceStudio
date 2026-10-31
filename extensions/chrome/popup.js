import { connectionError } from './connection-error.js';

let state;
async function refresh(message = { type: 'status' }) {
  state = await chrome.runtime.sendMessage(message);
  document.querySelector('#status').textContent = state.connected
    ? '已连接 CommerceStudio'
    : state.connecting
      ? '正在等待桌面应用…'
      : '未连接';
  if (document.activeElement.id !== 'name')
    document.querySelector('#name').value = state.profile?.name ?? '';
  document.querySelector('#extension').textContent = state.extensionId ?? chrome.runtime.id;
  document.querySelector('#connect').disabled = state.connected || state.connecting;
  document.querySelector('#error').textContent = connectionError(state.error);
  document.querySelector('#error-detail').textContent = state.error ?? '';
  document.querySelector('#pause').textContent = state.paused ? '恢复当前标签' : '暂停当前标签';
}
document.querySelector('#connect').onclick = () => void refresh({ type: 'connect' });
document.querySelector('#rename').onclick = () =>
  void refresh({ type: 'rename', name: document.querySelector('#name').value });
document.querySelector('#pause').onclick = () =>
  void refresh({ type: state.paused ? 'resume' : 'pause' });
void refresh();
setInterval(() => void refresh(), 1500);
