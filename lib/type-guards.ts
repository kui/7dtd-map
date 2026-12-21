export function isOneOf<T extends string>(
  values: readonly T[],
  value: string,
): value is T {
  const strings: readonly string[] = values;
  return strings.includes(value);
}

export function isTriple<T>(values: readonly T[]): values is [T, T, T] {
  return values.length === 3;
}
