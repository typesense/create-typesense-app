// Normalize book records before sampling and indexing, including file upserts.
// Keep all other strings (especially document IDs) as supplied.
export function trimBookAuthors(book: Record<string, unknown>) {
  if (typeof book.title === 'string' && Array.isArray(book.authors)) {
    book.authors = book.authors.map((name: unknown) =>
      typeof name === 'string' ? name.trim() : name,
    )
  }
  return book
}
