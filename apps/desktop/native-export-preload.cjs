const { contextBridge, ipcRenderer } = require('electron');

ipcRenderer.on('native-export:port', (event, data) => {
  window.postMessage({ type: 'wc2-native-export-port', id: data.id }, '*', event.ports);
});
contextBridge.exposeInMainWorld('wc2Desktop', Object.freeze({
  getMemoryUsage: () => ipcRenderer.invoke('app:get-memory-usage'),
  reclaimExportMemory: pressure => ipcRenderer.invoke('native-export:reclaim', pressure),
  writeLog: body => ipcRenderer.send('logs:write', body)
}));
