// Single byte ranges of the HTTP Range header, which <audio> sends to seek.

/** An inclusive byte range within an object of known size. */
export interface ParsedRange {
  start: number
  end: number
}

export function parseRangeHeader(rangeHeader: string | null, size: number): ParsedRange | null {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) {
    return null
  }
  if (size <= 0) {
    return null
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
  if (!match) {
    return null
  }

  const [
    ,
    startString,
    endString,
  ] = match

  const start = startString ? Number(startString) : Number.NaN
  const end = endString ? Number(endString) : Number.NaN

  if (
    (startString && !Number.isSafeInteger(start))
    || (endString && !Number.isSafeInteger(end))
  ) {
    return null
  }

  if (Number.isNaN(start) && Number.isNaN(end)) {
    return null
  }

  if (Number.isNaN(start)) {
    const suffixLength = end
    if (Number.isNaN(suffixLength) || suffixLength <= 0) {
      return null
    }
    const boundedLength = Math.min(suffixLength, size)
    return {
      start: size - boundedLength,
      end: Math.max(size - 1, 0),
    }
  }

  const rangeStart = start
  const rangeEnd = Number.isNaN(end) ? size - 1 : end

  if (rangeStart < 0 || rangeEnd >= size || rangeStart > rangeEnd) {
    return null
  }

  return { start: rangeStart, end: rangeEnd }
}
