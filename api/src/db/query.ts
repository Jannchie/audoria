// Thin wrappers that let one query read the same on both drivers:
// better-sqlite3 answers synchronously, D1 with promises.

export async function queryAll<T>(query: { all: () => T | Promise<T> }): Promise<T> {
  return await query.all()
}

export async function queryGet<T>(query: { get: () => T | Promise<T> }): Promise<T> {
  return await query.get()
}

export async function queryRun<T>(query: { run: () => T | Promise<T> }): Promise<T> {
  return await query.run()
}

/** Rows a write changed: better-sqlite3 reports `changes` at the top level, D1 nests it under `meta`. */
export function getChangedRows(result: unknown): number {
  const value = result as { changes?: number, meta?: { changes?: number } } | null | undefined
  return Number(value?.changes ?? value?.meta?.changes ?? 0)
}
