import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, effectScope, nextTick, ref } from 'vue'
import { useWaveform } from '../composables/useWaveform'
import { decodeLevels, MAX_WAVEFORM_LEVELS, placeholderLevels, resampleLevels, WAVEFORM_VERSION } from '../utils/waveform'

describe('placeholderlevels', () => {
  it('gives a track the same shape every time', () => {
    expect([...placeholderLevels('track-a')]).toEqual([...placeholderLevels('track-a')])
  })

  it('gives different tracks different shapes', () => {
    expect([...placeholderLevels('track-a')]).not.toEqual([...placeholderLevels('track-b')])
  })

  it('stays between a visible floor and full height', () => {
    const levels = placeholderLevels('track-a', 300)
    expect(levels).toHaveLength(300)
    expect(Math.min(...levels)).toBeGreaterThan(0)
    expect(Math.max(...levels)).toBeLessThanOrEqual(1)
  })
})

describe('resamplelevels', () => {
  it('averages the levels each bar covers', () => {
    expect(resampleLevels([0, 1, 0.5, 0.5], 2)).toEqual([0.5, 0.5])
    expect(resampleLevels([0.2, 0.4, 0.6, 0.8], 4)).toEqual([0.2, 0.4, 0.6, 0.8])
  })

  it('repeats levels when there are more bars than levels', () => {
    expect(resampleLevels([0.2, 0.8], 4)).toEqual([0.2, 0.2, 0.8, 0.8])
  })

  it('draws nothing without bars or levels', () => {
    expect(resampleLevels([0.5], 0)).toEqual([])
    expect(resampleLevels([], 4)).toEqual([])
  })
})

describe('decodelevels', () => {
  it('reads each byte as a level from silent to full height', () => {
    expect([...decodeLevels(Uint8Array.of(0, 51, 255))]).toEqual([0, Math.fround(0.2), 1])
  })
})

const getMusicByIdWaveform = vi.hoisted(() => vi.fn())
vi.mock('../api/sdk.gen', () => ({ getMusicByIdWaveform }))

function answer(status: number, body?: Uint8Array) {
  return { data: body?.buffer, response: { status, ok: status >= 200 && status < 300 } }
}

/** The composable as a component would run it, on a query client of its own. */
function mount(initialId: string | null) {
  const queryClient = new QueryClient()
  const app = createApp({ render: () => null }).use(VueQueryPlugin, { queryClient })
  const trackId = ref(initialId)
  const scope = effectScope()
  const { levels } = app.runWithContext(() => scope.run(() => useWaveform(trackId))!)
  return { trackId, levels, stop: () => scope.stop() }
}

describe('usewaveform', () => {
  const measured = Uint8Array.of(0, 51, 255, 102)

  beforeEach(() => {
    getMusicByIdWaveform.mockReset()
  })

  it('shows the track\'s placeholder until its measured levels arrive, then those', async () => {
    getMusicByIdWaveform.mockResolvedValue(answer(200, measured))
    const { levels, stop } = mount('track-a')

    expect([...levels.value]).toEqual([...placeholderLevels('track-a')])
    await vi.waitFor(() => expect([...levels.value]).toEqual([...decodeLevels(measured)]))
    expect(getMusicByIdWaveform).toHaveBeenCalledWith({ path: { id: 'track-a' }, query: { v: WAVEFORM_VERSION }, parseAs: 'arrayBuffer' })
    stop()
  })

  it('takes as many levels as the api sends', async () => {
    const longer = Uint8Array.from({ length: 1024 }, (_, index) => index % 256)
    getMusicByIdWaveform.mockResolvedValue(answer(200, longer))
    const { levels, stop } = mount('track-a')

    await vi.waitFor(() => expect(levels.value).toHaveLength(1024))
    stop()
  })

  it('asks for a track once, and has its levels at hand when it comes round again', async () => {
    getMusicByIdWaveform.mockImplementation(async ({ path }: { path: { id: string } }) =>
      path.id === 'track-a' ? answer(200, measured) : answer(200, Uint8Array.of(255, 255)))
    const { trackId, levels, stop } = mount('track-a')
    await vi.waitFor(() => expect(levels.value).toHaveLength(4))

    trackId.value = 'track-b'
    await nextTick()
    expect([...levels.value]).toEqual([...placeholderLevels('track-b')])
    await vi.waitFor(() => expect([...levels.value]).toEqual([1, 1]))

    trackId.value = 'track-a'
    await nextTick()
    expect([...levels.value]).toEqual([...decodeLevels(measured)])
    expect(getMusicByIdWaveform).toHaveBeenCalledTimes(2)
    stop()
  })

  it('keeps the placeholder for a track without a waveform, and does not ask again', async () => {
    getMusicByIdWaveform.mockResolvedValue(answer(404))
    const { trackId, levels, stop } = mount('track-a')
    await vi.waitFor(() => expect(getMusicByIdWaveform).toHaveBeenCalledTimes(1))

    trackId.value = null
    await nextTick()
    trackId.value = 'track-a'
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect([...levels.value]).toEqual([...placeholderLevels('track-a')])
    expect(getMusicByIdWaveform).toHaveBeenCalledTimes(1)
    stop()
  })

  it('keeps the placeholder when the request fails or the body is not a waveform', async () => {
    for (const failure of [answer(500), { data: undefined, response: undefined }, answer(200, new Uint8Array(0)), answer(200, new Uint8Array(MAX_WAVEFORM_LEVELS + 1))]) {
      getMusicByIdWaveform.mockReset()
      getMusicByIdWaveform.mockResolvedValue(failure)
      const { levels, stop } = mount('track-a')
      await vi.waitFor(() => expect(getMusicByIdWaveform).toHaveBeenCalledTimes(1))
      await new Promise(resolve => setTimeout(resolve, 20))

      expect([...levels.value]).toEqual([...placeholderLevels('track-a')])
      // Not retried on its own.
      expect(getMusicByIdWaveform).toHaveBeenCalledTimes(1)
      stop()
    }
  })

  it('asks for nothing without a track', async () => {
    const { levels, stop } = mount(null)
    await nextTick()

    expect([...levels.value]).toEqual([...placeholderLevels('')])
    expect(getMusicByIdWaveform).not.toHaveBeenCalled()
    stop()
  })
})
