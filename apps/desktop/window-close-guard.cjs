function installWindowCloseGuard(window, ipcMain) {
  const contents = window.webContents;
  let enabled = false;
  let approved = false;
  let pending = null;
  let sequence = 0;
  let closeAction = null;
  let actionRunning = false;
  const owns = (event) => !window.isDestroyed() && !contents.isDestroyed()
    && event.sender === contents && event.senderFrame === contents.mainFrame;
  const register = (event, value) => {
    if (!owns(event) || typeof value !== "boolean") return;
    enabled = value;
    pending = null;
  };
  const result = async (event, requestId, saved) => {
    if (!owns(event) || pending === null || requestId !== pending) return;
    pending = null;
    if (saved !== true) {
      closeAction?.reject(new Error('当前地图未能保存，未启动更新。'));
      closeAction = null;
      return;
    }
    if (closeAction) {
      const action = closeAction;
      actionRunning = true;
      try { await action.run(); action.resolve(); }
      catch (error) { action.reject(error); return; }
      finally { closeAction = null; actionRunning = false; }
    }
    approved = true;
    window.close();
  };
  const close = (event) => {
    if (!enabled || approved) return;
    event.preventDefault();
    if (actionRunning) return;
    if (pending !== null) return;
    pending = ++sequence;
    contents.send("app:prepare-close", pending);
  };
  const rendererGone = () => {
    closeAction?.reject(new Error('地图窗口已失去响应，未启动更新。'));
    closeAction = null;
    enabled = false;
    approved = false;
    pending = null;
  };
  ipcMain.on("app:close-guard", register);
  ipcMain.on("app:close-result", result);
  window.on("close", close);
  contents.on("render-process-gone", rendererGone);
  window.once("closed", () => {
    closeAction?.reject(new Error('窗口已关闭，更新已取消。'));
    ipcMain.removeListener("app:close-guard", register);
    ipcMain.removeListener("app:close-result", result);
    window.removeListener("close", close);
    
    contents.removeListener("render-process-gone", rendererGone);
  });
  return {
    requestClose(run) {
      if (!enabled || approved || pending !== null || closeAction || actionRunning) return Promise.reject(new Error('正在保存或关闭，请稍后重试。'));
      return new Promise((resolve, reject) => {
        closeAction = { run, resolve, reject };
        window.close();
      });
    }
  };
}

module.exports = { installWindowCloseGuard };
