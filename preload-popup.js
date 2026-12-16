// Minimal bridge for the small "away" popup window. It can only talk about chats, not settings, keys or files.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('popupApi', {
  send: (payload) => ipcRenderer.invoke('chat:send', payload),
  stop: (id) => ipcRenderer.invoke('chat:stop', id),
  respondApproval: (id, decision) => ipcRenderer.invoke('approval:respond', { id, decision }),
  openChat: (convoId) => ipcRenderer.invoke('popup:open', convoId),
  resize: (height) => ipcRenderer.invoke('popup:resize', height),
  hide: () => ipcRenderer.invoke('popup:hide'),
  ready: () => ipcRenderer.invoke('popup:ready'),
  onEvent: (cb) => { ipcRenderer.on('chat:event', (_e, d) => cb(d)); },
  onCard: (cb) => { ipcRenderer.on('popup:card', (_e, d) => cb(d)); },
  onClear: (cb) => { ipcRenderer.on('popup:clear', () => cb()); },
});
