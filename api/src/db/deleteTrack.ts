import { deleteTrackScores } from '../scores/store.js'
import { deleteTrackRecord, removeTrackFromAllPlaylists } from './index.js'
import { deletePlayEventsForTrack } from './playStats.js'

/**
 * Removes a track's row and everything kept under it (playlist entries, plays, scores), each
 * recorded for sync. Its stored files are left to the caller.
 */
export async function deleteTrackWithDependents(id: string): Promise<void> {
  await removeTrackFromAllPlaylists(id)
  await deletePlayEventsForTrack(id)
  await deleteTrackScores(id)
  await deleteTrackRecord(id)
}
