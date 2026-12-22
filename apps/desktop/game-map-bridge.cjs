const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFile } = require("node:child_process");

async function exchangeGameMaps(action, projectRoot, archivePath, expectedFingerprint) {
  const executableRoot = __dirname.replace(/([\\/])app\.asar([\\/])/, "$1app.asar.unpacked$2");
  const executable = path.join(executableRoot, "bin", process.platform === "win32" ? "wc2-map-bridge.exe" : "wc2-map-bridge");
  await fs.access(executable).catch(() => { throw new Error("地图工程交换组件缺失，请重新构建或安装完整地图编辑器。"); });
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "wc2-game-map-"));
  const requestPath = path.join(temporary, "request.json");
  const responsePath = path.join(temporary, "response.json");
  const output = action === "read" ? path.join(temporary, "maps.zip") : archivePath;
  try {
    await fs.writeFile(requestPath, JSON.stringify({ action, projectRoot, archivePath: output, expectedFingerprint }), { flag: "wx" });
    let processError;
    await new Promise(resolve => {
      execFile(executable, [requestPath, responsePath], { windowsHide: true, maxBuffer: 1024 * 1024 }, error => {
        processError = error;
        resolve();
      });
    });
    let response;
    try { response = JSON.parse(await fs.readFile(responsePath, "utf8")); }
    catch (error) { throw new Error(`地图工程交换没有完成，原件和事务备份已保留：${processError?.message || error.message}`); }
    if (!response.ok) throw new Error(response.error?.message || "地图工程交换失败，原数据已保留。");
    if (processError) throw processError;
    if (action === "read") {
      const stat = await fs.stat(output);
      if (stat.size <= 0 || stat.size > require("../../packages/archive-limits.json").maxArchiveBytes) {
        throw new Error("地图交换归档大小无效，来源工程已保留。");
      }
      return { ...response.value, archive: await fs.readFile(output) };
    }
    return response.value;
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

module.exports = { exchangeGameMaps };
