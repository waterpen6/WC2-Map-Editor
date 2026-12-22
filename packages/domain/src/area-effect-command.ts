import type { Command, CommandLabel } from "./commands";
import type { AreaEffects, MapDocument } from "./types";

export class AreaEffectValueCommand implements Command {
  readonly label: CommandLabel;
  private readonly ids: number[];
  private readonly before: Float64Array;
  private changedAt = Date.now();

  constructor(
    private readonly map: MapDocument,
    ids: readonly number[],
    private readonly key: keyof AreaEffects,
    private after: number,
    label: CommandLabel,
    private readonly mergeKey: string,
    private readonly mergeWindow = 800
  ) {
    this.ids = ids.filter((id) => Boolean(map.areas[id]));
    this.before = Float64Array.from(this.ids, (id) => map.areas[id]!.effects[key]);
    this.label = label;
  }

  execute(): void {
    this.applyUniformValue(this.after);
    this.changedAt = Date.now();
  }

  undo(): void {
    for (let index = 0; index < this.ids.length; index += 1) {
      this.applyValue(this.ids[index]!, this.before[index]!);
    }
  }

  mergeWith(next: Command): boolean {
    if (!(next instanceof AreaEffectValueCommand) || next.mergeKey !== this.mergeKey) return false;
    if (next.changedAt - this.changedAt > this.mergeWindow) return false;
    this.after = next.after;
    this.changedAt = next.changedAt;
    return true;
  }

  private applyUniformValue(value: number): void {
    for (const id of this.ids) this.applyValue(id, value);
  }

  private applyValue(id: number, value: number): void {
    const area = this.map.areas[id];
    if (!area) return;
    area.effects[this.key] = value;
  }
}

export class AreaEffectsPatchCommand implements Command {
  readonly label: CommandLabel;
  private readonly ids: number[];
  private readonly keys: Array<keyof AreaEffects>;
  private readonly before: Float64Array;

  constructor(
    private readonly map: MapDocument,
    ids: readonly number[],
    private readonly values: Partial<AreaEffects>,
    label: CommandLabel
  ) {
    this.ids = ids.filter((id) => Boolean(map.areas[id]));
    this.keys = Object.keys(values) as Array<keyof AreaEffects>;
    this.before = new Float64Array(this.ids.length * this.keys.length);
    for (let areaIndex = 0; areaIndex < this.ids.length; areaIndex += 1) {
      const effects = map.areas[this.ids[areaIndex]!]!.effects;
      for (let keyIndex = 0; keyIndex < this.keys.length; keyIndex += 1) {
        this.before[areaIndex * this.keys.length + keyIndex] = effects[this.keys[keyIndex]!]!;
      }
    }
    this.label = label;
  }

  execute(): void {
    for (const id of this.ids) {
      const effects = this.map.areas[id]?.effects;
      if (!effects) continue;
      for (const key of this.keys) effects[key] = this.values[key]!;
    }
  }

  undo(): void {
    for (let areaIndex = 0; areaIndex < this.ids.length; areaIndex += 1) {
      const effects = this.map.areas[this.ids[areaIndex]!]?.effects;
      if (!effects) continue;
      for (let keyIndex = 0; keyIndex < this.keys.length; keyIndex += 1) {
        effects[this.keys[keyIndex]!] = this.before[areaIndex * this.keys.length + keyIndex]!;
      }
    }
  }
}
