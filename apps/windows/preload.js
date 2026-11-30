const { contextBridge, ipcRenderer } = require('electron');
// The KDS page calls window.servupApp.changeServer() when ⚙ is held; the launcher saves the address.
contextBridge.exposeInMainWorld('servupApp', {
  platform: 'windows',
  saveServer: (s) => ipcRenderer.invoke('kds:save-server', s),
  getServer: () => ipcRenderer.invoke('kds:get-server'),
  changeServer: () => ipcRenderer.invoke('kds:change-server'),
});
