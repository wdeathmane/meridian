'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = new Set([
  'state:get',
  'entity:save', 'entity:delete', 'settings:save',
  'sim:static', 'sim:route', 'sim:pause', 'sim:resume', 'sim:speed', 'sim:stop',
  'devices:refresh', 'devices:pair', 'devices:tunnel',
  'geo:search', 'me:refresh',
  'sync:set', 'sync:pairing', 'contact:update', 'contact:remove',
  'log:clear', 'diag:info', 'diag:open', 'diag:clear', 'data:erase',
]);
const EVENTS = new Set(['state', 'sim']);

contextBridge.exposeInMainWorld('meridian', {
  invoke(channel, payload) {
    if (!CHANNELS.has(channel)) return Promise.reject(new Error(`blocked channel: ${channel}`));
    return ipcRenderer.invoke(channel, payload);
  },
  on(event, handler) {
    if (!EVENTS.has(event)) return;
    ipcRenderer.on(event, (_e, data) => handler(data));
  },
});
