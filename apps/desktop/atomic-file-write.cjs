const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { desktopText } = require("./i18n.cjs");

async function beginAtomicFileWrite(filePath, io = fs, locale = "zh-CN") {
  const temporaryPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.partial`);
  const handle = await io.open(temporaryPath, "wx");
  let closed = false;
  let state = "open";
  let bytesWritten = 0;
  let tail = Promise.resolve();

  function enqueue(action) {
    const result = tail.then(action);
    
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async function cleanup() {
    const errors = [];
    if (!closed) {
      try { await handle.close(); closed = true; } catch (error) { errors.push(error); }
    }
    try { await io.unlink(temporaryPath); } catch (error) { if (error.code !== "ENOENT") errors.push(error); }
    if (errors.length) throw new AggregateError(errors, desktopText(locale, "error.outputCleanup", { path: temporaryPath }));
  }

  async function fail(error) {
    state = "failed";
    try { await cleanup(); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], desktopText(locale, "error.outputFailedCleanup"), { cause: error });
    }
    throw error;
  }

  function requireOpen() {
    if (state !== "open") throw new Error(desktopText(locale, "error.outputClosed"));
  }

  return {
    write(bytes) {
      return enqueue(async () => {
        requireOpen();
        try {
          let offset = 0;
          while (offset < bytes.byteLength) {
            const result = await handle.write(bytes, offset, bytes.byteLength - offset, bytesWritten);
            if (!Number.isInteger(result.bytesWritten) || result.bytesWritten <= 0 || result.bytesWritten > bytes.byteLength - offset) {
              throw Object.assign(new Error(desktopText(locale, "error.outputNoProgress")), { code: "EIO" });
            }
            offset += result.bytesWritten;
            bytesWritten += result.bytesWritten;
          }
          return bytesWritten;
        } catch (error) { return fail(error); }
      });
    },
    finish() {
      return enqueue(async () => {
        requireOpen();
        try {
          await handle.sync();
          await handle.close();
          closed = true;
          
          
          for (let attempt = 0; ; attempt++) {
            try {
              await io.rename(temporaryPath, filePath);
              break;
            } catch (error) {
              if (attempt === 3 || !["EBUSY", "EACCES", "EPERM"].includes(error.code)) throw error;
              await delay(50 * 3 ** attempt);
            }
          }
          state = "committed";
          return filePath;
        } catch (error) { return fail(error); }
      });
    },
    abort() {
      return enqueue(async () => {
        if (state === "committed" || state === "aborted") return false;
        state = "failed";
        await cleanup();
        state = "aborted";
        return true;
      });
    }
  };
}

async function writeAtomicFile(filePath, bytes, io = fs, locale = "zh-CN") {
  const transaction = await beginAtomicFileWrite(filePath, io, locale);
  await transaction.write(bytes);
  await transaction.finish();
}

module.exports = { beginAtomicFileWrite, writeAtomicFile };
