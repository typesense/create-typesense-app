// Generated from scripts/facetOrder.ts by npm run generate.
// Let InstantSearch include selected values in the visible set before sorting.
// Sorting earlier can hide a checked option when another filter reduces its count.
export function facetOrder(items) {
  return [...items].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

// Older imports may contain both "Author" and " Author". Typesense matches
// both with the trimmed filter. Combine their counts without mutating results.
export function authorOrder(items) {
  const grouped = new Map()
  for (const item of items) {
    const name = item.label.trim()
    const previous = grouped.get(name)
    grouped.set(name, {
      ...item,
      label: name,
      value: item.value.trim(),
      highlighted: item.highlighted?.trim(),
      isRefined: item.isRefined || !!previous?.isRefined,
      count: item.count + (previous?.count ?? 0),
    })
  }
  return facetOrder([...grouped.values()])
}
