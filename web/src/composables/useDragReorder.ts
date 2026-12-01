import type { MaybeRefOrGetter } from 'vue'
import { computed, ref, toValue } from 'vue'
import { translate } from '../i18n'
import { useToast } from './useToast'

export type DropEdge = 'before' | 'after'

/**
 * Reordering a list by dragging one row onto another, for rows that take the
 * native drag events (<TrackRow> does). The page keeps the list and saves the
 * order; this keeps what is being dragged, where it would land, and the order
 * to show while the save is on its way.
 *
 * `ids` is the whole list in its saved order, and a drop rearranges exactly
 * that: when the page shows only some of the rows (a search), the dragged row
 * still moves to the target's place in the whole list. The page shows its
 * items through `withPendingOrder`, so a second drop builds on the first even
 * before that one is saved.
 */
export function useDragReorder(
  ids: MaybeRefOrGetter<string[]>,
  /** Saves the new order. Until it settles the list shows that order already. */
  commit: (orderedIds: string[]) => Promise<unknown>,
  options: {
    /** Dragging only means something while the list is in its hand-made order. */
    enabled?: MaybeRefOrGetter<boolean>
  } = {},
) {
  const toast = useToast()
  const draggingId = ref<string | null>(null)
  const overId = ref<string | null>(null)
  const pendingOrder = ref<string[] | null>(null)

  // The order on screen: what a drop has asked for while it is being saved,
  // what the page holds otherwise.
  const order = computed(() => withPendingOrder(toValue(ids).map(id => ({ id }))).map(item => item.id))

  function onDragStart(id: string, event: DragEvent): void {
    // The event also bubbles up from a cover image or a link inside the row;
    // with reordering off there is nothing here for it to drag.
    if (!(toValue(options.enabled) ?? true)) {
      event.preventDefault()
      return
    }
    if (!event.dataTransfer) {
      return
    }
    draggingId.value = id
    event.dataTransfer.effectAllowed = 'move'
    // Firefox does not start a drag that carries no data.
    event.dataTransfer.setData('text/plain', id)
  }

  function onDragOver(targetId: string, event: DragEvent): void {
    if (!draggingId.value || draggingId.value === targetId) {
      return
    }
    // Cancelling is what makes the row a place to drop.
    event.preventDefault()
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move'
    }
    overId.value = targetId
  }

  async function onDrop(targetId: string, event: DragEvent): Promise<void> {
    event.preventDefault()
    const sourceId = draggingId.value
    onDragEnd()
    if (!sourceId || sourceId === targetId) {
      return
    }
    const nextOrder = [...order.value]
    const fromIndex = nextOrder.indexOf(sourceId)
    const toIndex = nextOrder.indexOf(targetId)
    if (fromIndex === -1 || toIndex === -1) {
      return
    }
    nextOrder.splice(fromIndex, 1)
    nextOrder.splice(toIndex, 0, sourceId)
    pendingOrder.value = nextOrder
    try {
      await commit(nextOrder)
    }
    catch {
      // The drop handler has no caller to hand the error to; say it here
      // rather than leave an unhandled rejection.
      toast.show({ message: translate('feedback.failed'), icon: 'i-jannchie-alert-circle', tone: 'danger' })
    }
    finally {
      // Saved or not, the list goes back to what the page holds: the new order
      // on success, the old one when the save failed.
      pendingOrder.value = null
    }
  }

  function onDragEnd(): void {
    draggingId.value = null
    overId.value = null
  }

  // Which edge of the hovered row the dragged one will land on: dropping moves
  // it past the target when dragging down, in front of it when dragging up.
  const dropEdge = computed<DropEdge | null>(() => {
    const sourceId = draggingId.value
    const targetId = overId.value
    if (!sourceId || !targetId || sourceId === targetId) {
      return null
    }
    return order.value.indexOf(sourceId) < order.value.indexOf(targetId) ? 'after' : 'before'
  })

  function dropPosition(id: string): DropEdge | null {
    return overId.value === id ? dropEdge.value : null
  }

  /**
   * The items in the order a drop has just asked for, while it is being saved;
   * as they are otherwise. Items the order does not name keep their place at
   * the end.
   */
  function withPendingOrder<T extends { id: string }>(items: T[]): T[] {
    const pending = pendingOrder.value
    if (!pending) {
      return items
    }
    const byId = new Map(items.map(item => [item.id, item]))
    const ordered = pending.map(id => byId.get(id)).filter(item => item !== undefined)
    const named = new Set(pending)
    return [...ordered, ...items.filter(item => !named.has(item.id))]
  }

  return {
    /** The row being dragged. */
    draggingId,
    dropPosition,
    withPendingOrder,
    onDragStart,
    onDragOver,
    onDrop,
    onDragEnd,
  }
}
