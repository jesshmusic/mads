// The only bridge between the Studio page and the app: a session token, a folder picker and the system browser.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studioHost', {
  kind: 'app',
  frame: process.platform === 'darwin' ? 'inset' : 'overlay',   // the page draws the title bar
  menu: (at) => ipcRenderer.invoke('studio:menu', at),
  titleBar: (colors) => ipcRenderer.invoke('studio:title-bar', colors),
  version: process.env.npm_package_version || '0.1.0',
  reveal: () => ipcRenderer.invoke('studio:reveal'),
  newSession: () => ipcRenderer.invoke('studio:new-session'),
  chooseFolder: (opts) => ipcRenderer.invoke('studio:choose-folder', opts),
  providerLogin: (id) => ipcRenderer.invoke('studio:provider-login', id),
  openExternal: (url) => ipcRenderer.invoke('studio:open-external', url),
});
