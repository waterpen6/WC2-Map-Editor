const { randomUUID } = require("node:crypto");

const DEFAULT_PENDING_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_REVEAL_TTL_MS = 24 * 60 * 60 * 1000;

function createSaveTargetRegistry(options = {}) {
  const now = options.now ?? Date.now;
  const createToken = options.createToken ?? randomUUID;
  const pendingTtlMs = options.pendingTtlMs ?? DEFAULT_PENDING_TTL_MS;
  const revealTtlMs = options.revealTtlMs ?? DEFAULT_REVEAL_TTL_MS;
  const pendingTargets = new Map();
  const revealedFiles = new Map();

  function pruneExpired() {
    const currentTime = now();
    for (const [token, entry] of pendingTargets) {
      if (entry.expiresAt <= currentTime) pendingTargets.delete(token);
    }
    for (const [token, entry] of revealedFiles) {
      if (entry.expiresAt <= currentTime) revealedFiles.delete(token);
    }
  }

  function uniqueToken(allocationErrorMessage) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const token = String(createToken());
      if (token && !pendingTargets.has(token) && !revealedFiles.has(token)) return token;
    }
    throw new Error(allocationErrorMessage);
  }

  function registerTarget(ownerId, filePath, allocationErrorMessage = "") {
    pruneExpired();
    const token = uniqueToken(allocationErrorMessage);
    pendingTargets.set(token, { ownerId, filePath, expiresAt: now() + pendingTtlMs });
    return token;
  }

  function consumeTarget(ownerId, token) {
    pruneExpired();
    const entry = pendingTargets.get(token);
    if (!entry || entry.ownerId !== ownerId) return null;
    pendingTargets.delete(token);
    return entry.filePath;
  }

  function discardTarget(ownerId, token) {
    pruneExpired();
    const entry = pendingTargets.get(token);
    if (!entry || entry.ownerId !== ownerId) return false;
    return pendingTargets.delete(token);
  }

  function registerReveal(ownerId, filePath, allocationErrorMessage = "") {
    pruneExpired();
    const token = uniqueToken(allocationErrorMessage);
    revealedFiles.set(token, { ownerId, filePath, expiresAt: now() + revealTtlMs });
    return token;
  }

  function resolveReveal(ownerId, token) {
    pruneExpired();
    const entry = revealedFiles.get(token);
    return entry?.ownerId === ownerId ? entry.filePath : null;
  }

  function clearOwner(ownerId) {
    for (const [token, entry] of pendingTargets) {
      if (entry.ownerId === ownerId) pendingTargets.delete(token);
    }
    for (const [token, entry] of revealedFiles) {
      if (entry.ownerId === ownerId) revealedFiles.delete(token);
    }
  }

  return Object.freeze({
    registerTarget,
    consumeTarget,
    discardTarget,
    registerReveal,
    resolveReveal,
    clearOwner
  });
}

module.exports = {
  DEFAULT_PENDING_TTL_MS,
  DEFAULT_REVEAL_TTL_MS,
  createSaveTargetRegistry
};
