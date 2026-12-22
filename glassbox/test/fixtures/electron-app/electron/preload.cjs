const { contextBridge, ipcRenderer } = require('electron');

// Only the search function is exposed to the page. ipcRenderer stays private.
contextBridge.exposeInMainWorld('vaultApi', {
  searchFiles: (query) => ipcRenderer.invoke('search-files', query),
});
