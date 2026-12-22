const { BrowserWindow, MessageChannelMain, ipcMain } = require('electron');
const path = require('node:path');

function registerNativeExport({ getWindow, logger, reclaimMemory, devUrl }) {
  let active = null;
  const verifyOwner = event => {
    if (event.sender !== getWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Invalid native export sender');
    }
  };
  const dispose = () => {
    const job = active;
    active = null;
    if (!job) return;
    job.owner.removeListener('destroyed', job.cancel);
    job.owner.removeListener('did-start-navigation', job.navigate);
    if (!job.window.isDestroyed()) job.window.destroy();
  };
  ipcMain.handle('native-export:open', async (event, id) => {
    verifyOwner(event);
    if (typeof id !== 'string' || !/^[\da-f-]{36}$/.test(id) || active) throw new Error('Invalid native export session');
    const owner = event.sender;
    const window = new BrowserWindow({
      show: false, width: 64, height: 64, skipTaskbar: true,
      webPreferences: {
        preload: path.join(__dirname, 'native-export-preload.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        backgroundThrottling: false, spellcheck: false
      }
    });
    const fail = message => {
      if (active?.window !== window) return;
      logger.error('export.background_failed', new Error(message), { id });
      if (!owner.isDestroyed()) owner.send('native-export:error', { id, message });
      dispose();
    };
    const cancel = () => dispose();
    const navigate = (_event, _url, _inPlace, mainFrame) => { if (mainFrame) dispose(); };
    active = { id, owner, window, cancel, navigate };
    owner.once('destroyed', cancel);
    owner.on('did-start-navigation', navigate);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('render-process-gone', (_event, details) => fail(`地图导出进程已停止（${details.reason}），原文件未被替换。`));
    window.on('closed', () => fail('地图导出进程意外关闭，原文件未被替换。'));
    try {
      if (devUrl) await window.loadURL(new URL('export.html', devUrl).href);
      else await window.loadFile(path.join(__dirname, '../../dist/web/export.html'));
      if (active?.window !== window) throw new Error('Native export session was canceled');
      const { port1, port2 } = new MessageChannelMain();
      window.webContents.postMessage('native-export:port', { id }, [port1]);
      owner.postMessage('native-export:port', { id }, [port2]);
      logger.info('export.background_started', 'Export renderer ready', {
        id, ownerPid: owner.getOSProcessId(), exportPid: window.webContents.getOSProcessId()
      });
    } catch (error) {
      if (active?.window === window) dispose();
      throw error;
    }
  });
  ipcMain.handle('native-export:close', (event, id) => {
    verifyOwner(event);
    if (active?.owner === event.sender && active.id === id) dispose();
  });
  ipcMain.handle('native-export:reclaim', async (event, pressure) => {
    if (event.sender !== active?.window.webContents || event.senderFrame !== event.sender.mainFrame
      || typeof pressure !== 'boolean') throw new Error('Invalid native export memory request');
    await reclaimMemory(event.sender, pressure);
  });
}

module.exports = { registerNativeExport };
