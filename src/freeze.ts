export function deepFreeze<T>(value: T): T {
  const seen = new WeakSet<object>()
  const pending: unknown[] = [value]
  while (pending.length > 0) {
    const item = pending.pop()
    if (item === null || typeof item !== 'object' || item instanceof AbortSignal || seen.has(item)) continue
    seen.add(item)
    Object.freeze(item)
    for (const nested of Object.values(item)) pending.push(nested)
  }
  return value
}
