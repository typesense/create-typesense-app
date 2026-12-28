// The sample selects a schema. Later rows must still fit that schema, including array items.
export function fits(value: unknown, type?: string): boolean {
  if (value === null) return true
  if (type === 'geopoint')
    return (
      Array.isArray(value) &&
      value.length === 2 &&
      value.every(
        (v, i) =>
          typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= (i === 0 ? 90 : 180),
      )
    )
  if (type && type.endsWith('[]') !== Array.isArray(value)) return false
  if (Array.isArray(value))
    return value.every((item) => typeof item !== 'object' && fits(item, type?.replace('[]', '')))
  if (typeof value === 'object') return false
  if (
    typeof value === 'number' &&
    (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
  )
    return false
  if (type === 'float' && typeof value === 'number' && Number.isInteger(value))
    return Math.fround(value) === value
  if (type === 'int32' || type === 'int64')
    return (
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      (type === 'int64' || (value >= -2147483648 && value <= 2147483647))
    )
  return true
}
