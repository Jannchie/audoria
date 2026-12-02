// A count that goes up whenever this device's library changes behind the
// pages' back: changes pulled from the server, audio kept or given back. The
// pages watch it (through the sync status) to reload what they show.

let revision = 0

export function bumpLibraryRevision(): void {
  revision += 1
}

export function libraryRevision(): number {
  return revision
}
