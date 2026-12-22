export function parseAreaCombatBonus(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const number = typeof value === "string" && /^[+-]?\d+$/.test(value.trim()) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isInteger(number) || number < -99 || number > 99) {
    throw new Error("地块攻防增益须为 -99 到 99 的整数");
  }
  return number;
}
