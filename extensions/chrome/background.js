const HOST = 'org.commercestudio.browser';
const attached = new Set(),
  paused = new Set(),
  inputUntil = new Map();
const active = new Map(),
  seen = new Set(),
  chunks = new Map();
let port,
  connected = false,
  connecting = false,
  lastError = '',
  profile;
let downloadsDisabled = false;

function send(message) {
  if (!port) return;
  const json = JSON.stringify(message);
  if (json.length <= 60000) port.postMessage(message);
  else {
    const id = crypto.randomUUID(),
      total = Math.ceil(json.length / 60000);
    for (let index = 0; index < total; index++)
      port.postMessage({
        type: 'chunk',
        id,
        index,
        total,
        data: json.slice(index * 60000, (index + 1) * 60000),
      });
  }
}
const target = (tabId, sessionId) => ({ tabId, ...(sessionId ? { sessionId } : {}) });
const tabs = async () => {
  const focused = await chrome.windows.getLastFocused();
  return (await chrome.tabs.query({})).map((tab) => ({
    id: tab.id,
    windowId: tab.windowId,
    url: tab.url ?? '',
    title: tab.title ?? '',
    active: tab.active,
    focused: Boolean(focused.focused && focused.id === tab.windowId),
    status: tab.status,
    paused: paused.has(tab.id),
  }));
};
async function ensure(tabId) {
  if (attached.has(tabId)) return;
  if (paused.has(tabId)) throw new Error('用户已暂停此浏览器标签，请从扩展恢复。');
  await chrome.debugger.attach({ tabId }, '1.3');
  attached.add(tabId);
}
async function detachAll() {
  for (const tabId of attached) await chrome.debugger.detach({ tabId }).catch(() => {});
  attached.clear();
}
async function connect() {
  if (port || connecting) return;
  connecting = true;
  lastError = '';
  const local = await chrome.storage.local.get(['profileId', 'profileName']);
  const session = await chrome.storage.session.get(['instanceId', 'pausedTabs']);
  profile = {
    profileId: local.profileId ?? crypto.randomUUID(),
    instanceId: session.instanceId ?? crypto.randomUUID(),
    name: local.profileName ?? '我的 Chrome',
    browser: /Edg\//.test(navigator.userAgent) ? 'Edge' : 'Chrome',
  };
  for (const id of session.pausedTabs ?? []) paused.add(id);
  await chrome.storage.local.set({ profileId: profile.profileId });
  await chrome.storage.session.set({ instanceId: profile.instanceId });
  try {
    port = chrome.runtime.connectNative(HOST);
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(() => {
      lastError = chrome.runtime.lastError?.message ?? '桌面应用已断开';
      port = undefined;
      connected = false;
      downloadsDisabled = false;
      chunks.clear();
      for (const request of active.values()) request.cancelled = true;
      active.clear();
      seen.clear();
      void detachAll();
    });
    send({ type: 'hello', protocol: 1, ...profile, tabs: await tabs() });
  } catch (error) {
    port = undefined;
    lastError = String(error);
  } finally {
    connecting = false;
  }
}
async function run(op, args) {
  const tabId = args.tabId;
  if (op === 'tabs') return tabs();
  if (op === 'tab') {
    const tab = (await tabs()).find((tab) => tab.id === tabId);
    if (!tab) throw new Error('标签已关闭。');
    return tab;
  }
  if (op === 'open') return chrome.tabs.create({ url: args.url, active: args.background !== true });
  if (op === 'close') {
    await chrome.tabs.remove(tabId);
    return {};
  }
  if (op === 'focus') {
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    await ensure(tabId);
    await chrome.debugger.sendCommand(target(tabId), 'Page.bringToFront');
    return tab;
  }
  if (op === 'attached') return { attached: attached.has(tabId) };
  if (op === 'takeover') {
    if (args.paused) paused.add(tabId);
    else paused.delete(tabId);
    await chrome.storage.session.set({ pausedTabs: [...paused] });
    return {};
  }
  if (op === 'attach') {
    await ensure(tabId);
    return {};
  }
  if (op === 'cdp') {
    await ensure(tabId);
    if (args.method.startsWith('Input.')) inputUntil.set(tabId, Date.now() + 250);
    return chrome.debugger.sendCommand(
      target(tabId, args.sessionId),
      args.method,
      args.params ?? {},
    );
  }
  if (op === 'downloads') {
    if (args.op === 'configure') downloadsDisabled = false;
    if (args.op === 'disable') downloadsDisabled = true;
    if (args.op === 'cancel') await chrome.downloads.cancel(Number(args.downloadId));
    if (args.op === 'reveal') await chrome.downloads.show(Number(args.downloadId));
    const items = await chrome.downloads.search({ limit: 100, orderBy: ['-startTime'] });
    return {
      enabled: !downloadsDisabled,
      disableBehavior: 'cancel-new-downloads-for-profile-while-connected',
      directoryName: '浏览器默认下载目录',
      scope: 'browser-profile',
      managedByBrowser: true,
      downloads: items.map((item) => ({
        downloadId: String(item.id),
        name: item.filename.split(/[\\/]/).pop(),
        state:
          item.state === 'complete'
            ? 'completed'
            : item.state === 'in_progress'
              ? 'progressing'
              : item.error === 'USER_CANCELED'
                ? 'cancelled'
                : item.state,
        bytes: item.bytesReceived,
        total: item.totalBytes,
      })),
    };
  }
  throw new Error(`Unknown browser operation: ${op}`);
}
function receive(message) {
  if (message?.type === 'chunk') {
    if (
      !Number.isInteger(message.total) ||
      message.total < 1 ||
      message.total > 300 ||
      !Number.isInteger(message.index) ||
      message.index < 0 ||
      message.index >= message.total ||
      typeof message.data !== 'string' ||
      message.data.length > 60000
    ) {
      port?.disconnect();
      return;
    }
    let row = chunks.get(message.id);
    if (!row) {
      row = { parts: [], count: 0, total: message.total, size: 0 };
      chunks.set(message.id, row);
    }
    if (row.total !== message.total || row.parts[message.index] !== undefined) {
      port?.disconnect();
      return;
    }
    row.parts[message.index] = message.data;
    row.count++;
    row.size += message.data.length;
    if (row.size > 18000000) {
      port?.disconnect();
      return;
    }
    if (row.count === row.total) {
      chunks.delete(message.id);
      receive(JSON.parse(row.parts.join('')));
    }
    return;
  }
  if (message?.type === 'welcome') {
    connected = true;
    return;
  }
  if (message?.type === 'cancel') {
    const request = active.get(message.id);
    if (request) {
      request.cancelled = true;
      if (
        request.args.method &&
        /^Runtime\.(evaluate|callFunctionOn|awaitPromise|runScript)$/.test(request.args.method)
      )
        void chrome.debugger
          .sendCommand(
            target(request.args.tabId, request.args.sessionId),
            'Runtime.terminateExecution',
          )
          .catch(() => {});
    }
    return;
  }
  if (message?.type !== 'request') return;
  if (seen.has(message.id)) {
    send({ type: 'response', id: message.id, error: 'Duplicate command was not replayed.' });
    return;
  }
  seen.add(message.id);
  if (seen.size > 1000) seen.delete(seen.values().next().value);
  const sourcePort = port;
  const request = { args: message.args ?? {}, cancelled: false };
  active.set(message.id, request);
  void run(message.op, request.args)
    .then(
      (result) => {
        if (!request.cancelled && port === sourcePort)
          send({ type: 'response', id: message.id, result });
      },
      (error) => {
        if (!request.cancelled && port === sourcePort)
          send({ type: 'response', id: message.id, error: String(error.message ?? error) });
      },
    )
    .finally(() => active.delete(message.id));
}
chrome.debugger.onEvent.addListener((source, method, params) => {
  send({
    type: 'event',
    event: 'cdp',
    tabId: source.tabId,
    sessionId: source.sessionId ?? '',
    method,
    params,
  });
});
chrome.downloads.onCreated.addListener((item) => {
  if (connected && downloadsDisabled) void chrome.downloads.cancel(item.id).catch(() => {});
});
chrome.debugger.onDetach.addListener((source, reason) => {
  attached.delete(source.tabId);
  if (reason === 'canceled_by_user') {
    paused.add(source.tabId);
    void chrome.storage.session.set({ pausedTabs: [...paused] });
    send({ type: 'event', event: 'paused', tabId: source.tabId, paused: true });
  }
  send({ type: 'event', event: 'detach', tabId: source.tabId, reason });
});
async function changed() {
  if (connected) send({ type: 'tabs', tabs: await tabs() });
}
chrome.tabs.onCreated.addListener(() => void changed());
chrome.tabs.onUpdated.addListener(() => void changed());
chrome.tabs.onRemoved.addListener((tabId) => {
  attached.delete(tabId);
  paused.delete(tabId);
  send({ type: 'event', event: 'closed', tabId });
  void changed();
});
chrome.tabs.onActivated.addListener(() => void changed());
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === 'user-input' && sender.tab) {
    if (Date.now() > (inputUntil.get(sender.tab.id) ?? 0))
      send({ type: 'event', event: 'input', tabId: sender.tab.id, kind: message.kind });
    return;
  }
  const respond = async () => {
    if (message?.type === 'connect') await connect();
    if (message?.type === 'rename') {
      await chrome.storage.local.set({ profileName: String(message.name).slice(0, 80) });
      if (profile) {
        profile.name = String(message.name).slice(0, 80);
        send({ type: 'name', name: profile.name });
      }
    }
    if (message?.type === 'pause' || message?.type === 'resume') {
      const list = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabId = list[0]?.id;
      if (tabId !== undefined) {
        if (message.type === 'pause') {
          paused.add(tabId);
          if (attached.has(tabId)) await chrome.debugger.detach({ tabId }).catch(() => {});
        } else paused.delete(tabId);
        await chrome.storage.session.set({ pausedTabs: [...paused] });
        send({ type: 'event', event: 'paused', tabId, paused: paused.has(tabId) });
      }
    }
    const current = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    return {
      connected,
      connecting: Boolean(port) && !connected,
      error: lastError,
      profile,
      paused: current ? paused.has(current.id) : false,
      tabs: await tabs(),
      extensionId: chrome.runtime.id,
    };
  };
  void respond().then(reply, (error) => reply({ error: String(error) }));
  return true;
});
chrome.alarms.onAlarm.addListener(() => {
  if (!port) void connect();
  else send({ type: 'ping' });
});
chrome.alarms.create('commerce-reconnect', { periodInMinutes: 0.5 });
chrome.runtime.onStartup.addListener(() => void connect());
chrome.runtime.onInstalled.addListener(() => void connect());
void connect();
