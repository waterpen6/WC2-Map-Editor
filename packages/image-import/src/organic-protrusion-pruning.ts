import { neighboringCell } from "./organic-boundary-moves";
import { markOrganicThinBranches, type OrganicProtrusionWorkspace } from "./organic-shape-opening";
import type { Component } from "./types";

const UNVISITED_BODY = -1;
const ABSORBED_BRANCH = -2;
const THIN_PENDING = 1;
const THIN_VISITED = 2;
const CURRENT_BRANCH = 3;

function directNeighbors(cell: number, width: number, height: number, wrapX: boolean, result: Int32Array): void {
  const x = cell % width, y = Math.floor(cell / width);
  result[0] = neighboringCell(x - 1, y, width, height, wrapX);
  result[1] = neighboringCell(x + 1, y, width, height, wrapX);
  result[2] = neighboringCell(x, y - 1, width, height, wrapX);
  result[3] = neighboringCell(x, y + 1, width, height, wrapX);
}

function labelBodies(
  component: Component, areaIds: Int16Array, membership: Uint8Array,
  thin: Uint8Array, labels: Int32Array, queue: Int32Array,
  width: number, height: number, wrapX: boolean
): void {
  for (const cell of component.cells) labels[cell] = UNVISITED_BODY;
  const neighbors = new Int32Array(4);
  let label = 0;
  for (const start of component.cells) {
    if (thin[start] || labels[start] !== UNVISITED_BODY) continue;
    const owner = areaIds[start]!;
    let head = 0, tail = 0;
    queue[tail++] = start;
    labels[start] = label;
    while (head < tail) {
      const cell = queue[head++]!;
      directNeighbors(cell, width, height, wrapX, neighbors);
      for (const candidate of neighbors) {
        if (candidate < 0 || !membership[candidate] || thin[candidate]
          || labels[candidate] !== UNVISITED_BODY || areaIds[candidate] !== owner) continue;
        labels[candidate] = label;
        queue[tail++] = candidate;
      }
    }
    label++;
  }
}

 
export function pruneOrganicProtrusions(
  component: Component, areaIds: Int16Array, membership: Uint8Array,
  areaCount: number, width: number, height: number, wrapX: boolean,
  protectedCells: Uint8Array, workspace: OrganicProtrusionWorkspace
): void {
  if (areaCount < 2) return;
  const { bodyLabels, thin, queue: branch, frontier, distances } = workspace;
  const neighbors = new Int32Array(4);
  const targetOwners = new Int16Array(4), targetContacts = new Uint8Array(4);
  for (let pass = 0; pass < 3; pass++) {
    const coreDepths = markOrganicThinBranches(
      component, areaIds, membership, areaCount, width, height, wrapX, protectedCells, workspace
    );
    labelBodies(component, areaIds, membership, thin, bodyLabels, branch, width, height, wrapX);
    let changed = 0;
    for (const start of component.cells) {
      if (thin[start] !== THIN_PENDING) continue;
      const owner = areaIds[start]!;
      let head = 0, tail = 0, attachedBody = UNVISITED_BODY, bridgesBodies = false, receivingContacts = 0;
      let attachedContacts = 0, maximumDepth = 0;
      thin[start] = CURRENT_BRANCH;
      branch[tail++] = start;
      while (head < tail) {
        const cell = branch[head++]!;
        maximumDepth = Math.max(maximumDepth, distances[cell]! - 1);
        directNeighbors(cell, width, height, wrapX, neighbors);
        for (const candidate of neighbors) {
          if (candidate < 0 || !membership[candidate]) continue;
          if (areaIds[candidate] !== owner) {
            if (bodyLabels[candidate]! >= 0) receivingContacts++;
          } else if (thin[candidate] === THIN_PENDING) {
            thin[candidate] = CURRENT_BRANCH;
            branch[tail++] = candidate;
          } else if (bodyLabels[candidate]! >= 0) {
            attachedContacts++;
            if (attachedBody === UNVISITED_BODY) attachedBody = bodyLabels[candidate]!;
            else if (attachedBody !== bodyLabels[candidate]) bridgesBodies = true;
          }
        }
      }
      
      
      if (!bridgesBodies && attachedBody >= 0
        && maximumDepth >= Math.max(3, coreDepths[owner]!)
        && receivingContacts >= Math.max(2, attachedContacts * 2)) {
        let frontierHead = 0, frontierTail = 0;
        for (let index = 0; index < tail; index++) {
          const cell = branch[index]!;
          directNeighbors(cell, width, height, wrapX, neighbors);
          let targets = 0;
          targetContacts.fill(0);
          for (const candidate of neighbors) {
            if (candidate < 0 || !membership[candidate] || bodyLabels[candidate]! < 0) continue;
            const target = areaIds[candidate]!;
            if (target === owner) continue;
            let slot = 0;
            while (slot < targets && targetOwners[slot] !== target) slot++;
            if (slot === targets) targetOwners[targets++] = target;
            targetContacts[slot] = targetContacts[slot]! + 1;
          }
          if (!targets) continue;
          let best = 0;
          for (let slot = 1; slot < targets; slot++) {
            if (targetContacts[slot]! > targetContacts[best]!
              || (targetContacts[slot] === targetContacts[best] && targetOwners[slot]! < targetOwners[best]!)) best = slot;
          }
          areaIds[cell] = targetOwners[best]!;
          bodyLabels[cell] = ABSORBED_BRANCH;
          frontier[frontierTail++] = cell;
        }
        
        while (frontierHead < frontierTail) {
          const cell = frontier[frontierHead++]!;
          directNeighbors(cell, width, height, wrapX, neighbors);
          for (const candidate of neighbors) {
            if (candidate < 0 || !membership[candidate]
              || thin[candidate] !== CURRENT_BRANCH || bodyLabels[candidate] !== UNVISITED_BODY) continue;
            areaIds[candidate] = areaIds[cell]!;
            bodyLabels[candidate] = ABSORBED_BRANCH;
            frontier[frontierTail++] = candidate;
          }
        }
        changed += frontierTail;
      }
      for (let index = 0; index < tail; index++) thin[branch[index]!] = THIN_VISITED;
    }
    if (!changed) break;
  }
}
