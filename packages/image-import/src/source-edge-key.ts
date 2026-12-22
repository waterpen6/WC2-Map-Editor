 
export function sourceEdgeKey(a: number, b: number): number | string {
  const left = Math.min(a, b), right = Math.max(a, b);
  return right < 67108864 ? left * 67108864 + right : `${left}:${right}`;
}
