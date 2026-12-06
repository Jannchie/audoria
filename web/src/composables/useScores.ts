import type { Score, ScoreCreate, ScoreInfo, ScoreUpdate } from '../api/types.gen'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed } from 'vue'
import { deleteMusicByIdScoresByScoreId, getMusicByIdScores, getMusicByIdScoresByScoreId, patchMusicByIdScoresByScoreId, postMusicByIdScores } from '../api/sdk.gen'
import { translate } from '../i18n'

// A track's sheet music: the list (without sources) for the player to offer, and one score
// with its source when it is shown or edited.

export function scoresQueryKey(trackId: string | null | undefined) {
  return ['scores', trackId] as const
}

export function scoreQueryKey(scoreId: string | null | undefined) {
  return ['score', scoreId] as const
}

function failure(error: { message?: string } | undefined, status: number): Error {
  return new Error(error?.message ?? translate('errors.updateFailedStatus', { status }))
}

export function useTrackScores(trackId: () => string | null | undefined) {
  return useQuery({
    queryKey: computed(() => scoresQueryKey(trackId())),
    queryFn: async (): Promise<ScoreInfo[]> => {
      const { data, error, response } = await getMusicByIdScores({ path: { id: trackId()! } })
      if (!data) {
        throw failure(error, response.status)
      }
      return data.scores
    },
    enabled: computed(() => Boolean(trackId())),
    staleTime: 60_000,
  })
}

export function useScore(trackId: () => string | null | undefined, scoreId: () => string | null | undefined) {
  return useQuery({
    queryKey: computed(() => scoreQueryKey(scoreId())),
    queryFn: async (): Promise<Score> => {
      const { data, error, response } = await getMusicByIdScoresByScoreId({ path: { id: trackId()!, scoreId: scoreId()! } })
      if (!data) {
        throw failure(error, response.status)
      }
      return data
    },
    enabled: computed(() => Boolean(trackId() && scoreId())),
    staleTime: Infinity,
  })
}

export function useScoreMutations() {
  const queryClient = useQueryClient()
  const saved = (score: Score) => {
    queryClient.setQueryData(scoreQueryKey(score.id), score)
    void queryClient.invalidateQueries({ queryKey: scoresQueryKey(score.trackId) })
  }

  const create = useMutation({
    mutationFn: async ({ trackId, body }: { trackId: string, body: ScoreCreate }): Promise<Score> => {
      const { data, error, response } = await postMusicByIdScores({ path: { id: trackId }, body })
      if (!data) {
        throw failure(error, response.status)
      }
      return data
    },
    onSuccess: saved,
  })

  const update = useMutation({
    mutationFn: async ({ trackId, scoreId, body }: { trackId: string, scoreId: string, body: ScoreUpdate }): Promise<Score> => {
      const { data, error, response } = await patchMusicByIdScoresByScoreId({ path: { id: trackId, scoreId }, body })
      if (!data) {
        throw failure(error, response.status)
      }
      return data
    },
    onSuccess: saved,
  })

  const remove = useMutation({
    mutationFn: async ({ trackId, scoreId }: { trackId: string, scoreId: string }): Promise<void> => {
      const { error, response } = await deleteMusicByIdScoresByScoreId({ path: { id: trackId, scoreId } })
      if (!response.ok) {
        throw failure(error, response.status)
      }
    },
    onSuccess: (_, { trackId, scoreId }) => {
      queryClient.removeQueries({ queryKey: scoreQueryKey(scoreId) })
      void queryClient.invalidateQueries({ queryKey: scoresQueryKey(trackId) })
    },
  })

  return { create, update, remove }
}
