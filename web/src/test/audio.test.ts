import { describe, expect, it } from 'vitest'
import { formatTotalDuration } from '../utils/audio'

describe('total duration of a playlist', () => {
  it('shows minutes alone under an hour', () => {
    expect(formatTotalDuration(0)).toBe('0m')
    expect(formatTotalDuration(59)).toBe('0m')
    expect(formatTotalDuration(60)).toBe('1m')
    expect(formatTotalDuration(3599)).toBe('59m')
  })

  it('shows hours and the minutes left over', () => {
    expect(formatTotalDuration(3600)).toBe('1h 0m')
    expect(formatTotalDuration(3600 + 5 * 60 + 30)).toBe('1h 5m')
    expect(formatTotalDuration(25 * 3600 + 59 * 60)).toBe('25h 59m')
  })
})
