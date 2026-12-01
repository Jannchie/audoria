// A loading list is drawn as rows of two bars, a title over a shorter line.
// The bars differ in length from row to row, like real titles do; every list
// takes its lengths from here so the placeholders look alike across pages.
const TITLE_WIDTHS = [72, 56, 80, 48, 68, 60, 76, 52]
const SUB_WIDTHS = [38, 30, 44, 26, 40, 34, 48, 32]

/** The CSS widths of the two bars of the placeholder row at `index`. */
export function skeletonLineWidths(index: number): { title: string, sub: string } {
  return {
    title: `${TITLE_WIDTHS[index % TITLE_WIDTHS.length]}%`,
    sub: `${SUB_WIDTHS[index % SUB_WIDTHS.length]}%`,
  }
}
