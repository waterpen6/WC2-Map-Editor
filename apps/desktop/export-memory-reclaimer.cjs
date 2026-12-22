const pending = new WeakMap();

function reclaimExportMemory(contents, pressure) {
  const existing = pending.get(contents);
  if (existing) return existing;
  const task = (async () => {
    const transport = contents.debugger;
    const owned = !transport.isAttached();
    if (owned) transport.attach("1.3");
    try {
      if (pressure) await transport.sendCommand("Memory.simulatePressureNotification", { level: "critical" });
      
      await transport.sendCommand("HeapProfiler.collectGarbage");
    } finally {
      if (owned && !contents.isDestroyed() && transport.isAttached()) transport.detach();
    }
  })().finally(() => pending.delete(contents));
  pending.set(contents, task);
  return task;
}

module.exports = { reclaimExportMemory };
