const { crc32 } = require("node:zlib");

async function verifyArchiveEntries(entries, entryLimit, totalLimit) {
  let total = 0;
  for (const entry of entries) {
    const size = entry._data?.uncompressedSize;
    if (!Number.isSafeInteger(size) || size < 0 || size > entryLimit(entry.name)) {
      throw new Error(`Invalid archive entry size: ${entry.name}`);
    }
    total += size;
    if (!Number.isSafeInteger(total) || total > totalLimit) throw new Error("Archive expanded size limit exceeded");
  }
  for (const entry of entries) {
    await new Promise((resolve, reject) => {
      const stream = entry.internalStream("nodebuffer");
      let size = 0, crc = 0, settled = false;
      const fail = error => {
        if (settled) return;
        settled = true;
        stream.pause();
        reject(error);
      };
      stream.on("data", chunk => {
        if (settled) return;
        size += chunk.byteLength;
        if (size > entry._data.uncompressedSize) {
          fail(new Error(`Archive entry size exceeded: ${entry.name}`));
          return;
        }
        crc = crc32(chunk, crc);
      });
      stream.on("error", fail);
      stream.on("end", () => {
        if (settled) return;
        if (size !== entry._data.uncompressedSize || crc !== (entry._data.crc32 >>> 0)) {
          fail(new Error(`Archive CRC32 / size mismatch: ${entry.name}`));
          return;
        }
        settled = true;
        resolve();
      });
      stream.resume();
    });
  }
}

module.exports = { verifyArchiveEntries };
