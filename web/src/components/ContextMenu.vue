<script setup lang="ts">
import type { ContextMenuItem } from '../composables/useContextMenu'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useContextMenu } from '../composables/useContextMenu'

const { close, trigger, visible } = useContextMenu()

const rootRef = ref<HTMLElement | null>(null)
const submenuRef = ref<HTMLElement | null>(null)
const position = ref({ left: 0, top: 0 })
const hoverPath = ref<number[]>([])
const dynamicSubmenus = shallowRef<Map<string, ContextMenuItem[]>>(new Map())
const submenuLoading = ref<string | null>(null)
const submenuPosition = ref({ left: 0, top: 0 })
// Keyboard focus inside the open submenu (null = focus is on the root menu).
const subActiveIndex = ref<number | null>(null)
let restoreFocusTarget: HTMLElement | null = null

const items = computed<ContextMenuItem[]>(() => trigger.value?.items ?? [])

const hoveredRoot = computed(() => {
  const first = hoverPath.value[0]
  if (first === undefined) {
    return null
  }
  return items.value[first] ?? null
})

const hoveredRootSubmenu = computed<ContextMenuItem[] | null>(() => {
  const item = hoveredRoot.value
  if (!item?.submenu) {
    return null
  }
  if (Array.isArray(item.submenu)) {
    return item.submenu
  }
  return dynamicSubmenus.value.get(item.id) ?? null
})

async function positionMenu(): Promise<void> {
  await nextTick()
  const root = rootRef.value
  if (!root || !trigger.value) {
    return
  }
  const { x, y } = trigger.value
  const rect = root.getBoundingClientRect()
  const viewportW = globalThis.innerWidth
  const viewportH = globalThis.innerHeight
  const padding = 8
  let left = x
  let top = y
  if (left + rect.width + padding > viewportW) {
    left = Math.max(padding, viewportW - rect.width - padding)
  }
  if (top + rect.height + padding > viewportH) {
    top = Math.max(padding, viewportH - rect.height - padding)
  }
  if (left < padding) {
    left = padding
  }
  if (top < padding) {
    top = padding
  }
  position.value = { left, top }
}

async function positionSubmenu(rootItemIndex: number): Promise<void> {
  await nextTick()
  const root = rootRef.value
  const submenu = submenuRef.value
  if (!root || !submenu) {
    return
  }
  const itemEl = root.querySelector<HTMLElement>(`[data-menu-index="${rootItemIndex}"]`)
  if (!itemEl) {
    return
  }
  const itemRect = itemEl.getBoundingClientRect()
  const subRect = submenu.getBoundingClientRect()
  const viewportW = globalThis.innerWidth
  const viewportH = globalThis.innerHeight
  const padding = 8
  let left = itemRect.right + 2
  let top = itemRect.top - 4
  if (left + subRect.width + padding > viewportW) {
    left = Math.max(padding, itemRect.left - subRect.width - 2)
  }
  if (top + subRect.height + padding > viewportH) {
    top = Math.max(padding, viewportH - subRect.height - padding)
  }
  submenuPosition.value = { left, top }
}

async function loadDynamicSubmenu(item: ContextMenuItem): Promise<void> {
  if (!item.submenu || typeof item.submenu !== 'function') {
    return
  }
  if (dynamicSubmenus.value.has(item.id)) {
    return
  }
  submenuLoading.value = item.id
  try {
    const result = await item.submenu()
    const next = new Map(dynamicSubmenus.value)
    next.set(item.id, result)
    dynamicSubmenus.value = next
  }
  finally {
    if (submenuLoading.value === item.id) {
      submenuLoading.value = null
    }
  }
}

function hoverRoot(index: number, item: ContextMenuItem): void {
  subActiveIndex.value = null
  if (item.disabled || item.divider) {
    hoverPath.value = [index]
    return
  }
  hoverPath.value = [index]
  if (item.submenu) {
    if (typeof item.submenu === 'function') {
      void loadDynamicSubmenu(item)
    }
    void positionSubmenu(index)
  }
}

async function invoke(item: ContextMenuItem): Promise<void> {
  if (item.disabled || item.divider || item.submenu) {
    return
  }
  // Close first so follow-up UI (confirm / prompt dialogs) isn't stacked
  // on top of a stale menu.
  close()
  await item.onSelect?.()
}

function isSelectable(item: ContextMenuItem | undefined): boolean {
  return Boolean(item && !item.divider && !item.disabled)
}

function stepIndex(list: ContextMenuItem[], from: number | null | undefined, direction: 1 | -1): number | null {
  if (list.length === 0) {
    return null
  }
  let index = from ?? (direction === 1 ? -1 : list.length)
  for (let step = 0; step < list.length; step++) {
    index = (index + direction + list.length) % list.length
    if (isSelectable(list[index])) {
      return index
    }
  }
  return null
}

async function enterSubmenu(): Promise<void> {
  const rootIndex = hoverPath.value[0]
  const item = rootIndex === undefined ? null : items.value[rootIndex]
  if (!item?.submenu) {
    return
  }
  hoverRoot(rootIndex!, item)
  if (typeof item.submenu === 'function') {
    await loadDynamicSubmenu(item)
  }
  subActiveIndex.value = stepIndex(hoveredRootSubmenu.value ?? [], null, 1)
}

function handleMenuNavigation(event: KeyboardEvent): boolean {
  const inSubmenu = subActiveIndex.value !== null
  const subItems = hoveredRootSubmenu.value ?? []
  switch (event.key) {
    case 'ArrowDown':
    case 'ArrowUp': {
      const direction = event.key === 'ArrowDown' ? 1 : -1
      if (inSubmenu) {
        subActiveIndex.value = stepIndex(subItems, subActiveIndex.value, direction) ?? subActiveIndex.value
      }
      else {
        const next = stepIndex(items.value, hoverPath.value[0], direction)
        if (next !== null) {
          hoverRoot(next, items.value[next])
        }
      }
      return true
    }
    case 'Home':
    case 'End': {
      const direction = event.key === 'Home' ? 1 : -1
      if (inSubmenu) {
        subActiveIndex.value = stepIndex(subItems, null, direction)
      }
      else {
        const next = stepIndex(items.value, null, direction)
        if (next !== null) {
          hoverRoot(next, items.value[next])
        }
      }
      return true
    }
    case 'ArrowRight': {
      if (!inSubmenu) {
        void enterSubmenu()
      }
      return true
    }
    case 'ArrowLeft': {
      subActiveIndex.value = null
      return true
    }
    case 'Enter':
    case ' ': {
      if (inSubmenu) {
        const sub = subItems[subActiveIndex.value!]
        if (sub) {
          void invoke(sub)
        }
        return true
      }
      const rootIndex = hoverPath.value[0]
      const item = rootIndex === undefined ? undefined : items.value[rootIndex]
      if (item?.submenu) {
        void enterSubmenu()
      }
      else if (item) {
        void invoke(item)
      }
      return true
    }
    case 'Tab': {
      close()
      return false
    }
    default: {
      return false
    }
  }
}

function handleOutsidePointer(event: PointerEvent): void {
  if (!visible.value) {
    return
  }
  const root = rootRef.value
  const submenu = submenuRef.value
  const target = event.target as Node | null
  if (root?.contains(target ?? null)) {
    return
  }
  if (submenu?.contains(target ?? null)) {
    return
  }
  close()
}

function handleKey(event: KeyboardEvent): void {
  if (!visible.value || event.defaultPrevented) {
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    if (subActiveIndex.value !== null) {
      subActiveIndex.value = null
      return
    }
    close()
    return
  }
  if (handleMenuNavigation(event)) {
    event.preventDefault()
  }
}

watch(visible, async (isVisible) => {
  if (!isVisible) {
    hoverPath.value = []
    subActiveIndex.value = null
    dynamicSubmenus.value = new Map()
    submenuLoading.value = null
    const target = restoreFocusTarget
    restoreFocusTarget = null
    const active = document.activeElement
    const focusInMenu = !active || active === document.body || Boolean(rootRef.value?.contains(active))
    if (target?.isConnected && focusInMenu) {
      target.focus({ preventScroll: true })
    }
    return
  }
  restoreFocusTarget = document.activeElement instanceof HTMLElement ? document.activeElement : null
  await positionMenu()
  rootRef.value?.focus({ preventScroll: true })
})

watch(hoveredRootSubmenu, async (submenu) => {
  if (!submenu || hoverPath.value.length === 0) {
    return
  }
  await positionSubmenu(hoverPath.value[0])
})

useEventListener('pointerdown', handleOutsidePointer, { capture: true })
useEventListener('keydown', handleKey)
useEventListener('scroll', close, { capture: true })
useEventListener('resize', close)
</script>

<template>
  <Teleport to="body">
    <Transition name="ctx-menu-fade">
      <div
        v-if="visible"
        class="ctx-menu-layer"
        @contextmenu.prevent
      >
        <ul
          ref="rootRef"
          class="ctx-menu popover"
          role="menu"
          tabindex="-1"
          :aria-activedescendant="hoverPath[0] !== undefined && subActiveIndex === null ? `ctx-menu-item-${hoverPath[0]}` : undefined"
          :style="{ left: `${position.left}px`, top: `${position.top}px` }"
        >
          <template
            v-for="(item, index) in items"
            :key="item.id"
          >
            <li
              v-if="item.divider"
              class="ctx-menu-divider"
              role="separator"
            />
            <li
              v-else
              :id="`ctx-menu-item-${index}`"
              class="ctx-menu-item"
              :class="{
                'ctx-menu-item--disabled': item.disabled,
                'ctx-menu-item--danger': item.danger,
                'ctx-menu-item--has-sub': !!item.submenu,
                'ctx-menu-item--active': hoverPath[0] === index,
                'ctx-menu-item--parent': hoverPath[0] === index && subActiveIndex !== null,
              }"
              :data-menu-index="index"
              role="menuitem"
              :aria-disabled="item.disabled"
              :aria-haspopup="item.submenu ? 'menu' : undefined"
              @mouseenter="hoverRoot(index, item)"
              @click="invoke(item)"
            >
              <span
                class="ctx-menu-icon"
                :class="item.icon"
                aria-hidden="true"
              />
              <span class="ctx-menu-label">{{ item.label }}</span>
              <span
                v-if="item.shortcut"
                class="ctx-menu-shortcut"
              >{{ item.shortcut }}</span>
              <span
                v-if="item.submenu"
                class="ctx-menu-caret i-jannchie-chevron-right"
                aria-hidden="true"
              />
            </li>
          </template>
        </ul>

        <ul
          v-if="hoveredRoot?.submenu"
          ref="submenuRef"
          class="ctx-menu ctx-menu--submenu popover"
          role="menu"
          :style="{ left: `${submenuPosition.left}px`, top: `${submenuPosition.top}px` }"
        >
          <li
            v-if="submenuLoading === hoveredRoot.id"
            class="ctx-menu-item ctx-menu-item--disabled"
          >
            <span
              class="ctx-menu-icon i-jannchie-loading-spinner"
              aria-hidden="true"
            />
            <span class="ctx-menu-label">Loading...</span>
          </li>
          <template v-else-if="hoveredRootSubmenu && hoveredRootSubmenu.length > 0">
            <template
              v-for="(sub, subIndex) in hoveredRootSubmenu"
              :key="sub.id"
            >
              <li
                v-if="sub.divider"
                class="ctx-menu-divider"
                role="separator"
              />
              <li
                v-else
                class="ctx-menu-item"
                :class="{
                  'ctx-menu-item--disabled': sub.disabled,
                  'ctx-menu-item--danger': sub.danger,
                  'ctx-menu-item--active': subActiveIndex === subIndex,
                }"
                role="menuitem"
                :aria-disabled="sub.disabled"
                @click.stop="invoke(sub)"
              >
                <span
                  class="ctx-menu-icon"
                  :class="sub.icon"
                  aria-hidden="true"
                />
                <span class="ctx-menu-label">{{ sub.label }}</span>
                <span
                  v-if="sub.shortcut"
                  class="ctx-menu-shortcut"
                >{{ sub.shortcut }}</span>
              </li>
            </template>
          </template>
          <li
            v-else
            class="ctx-menu-item ctx-menu-item--disabled"
          >
            <span class="ctx-menu-label">No items</span>
          </li>
        </ul>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.ctx-menu-layer {
  position: fixed;
  inset: 0;
  z-index: 120;
  pointer-events: none;
}

/* The box itself (fill, border, radius) and the roles its items read are
   .popover's: the element carries both classes. */
.ctx-menu {
  pointer-events: auto;
  position: fixed;
  margin: 0;
  padding: 0.25rem;
  list-style: none;
  min-width: 12rem;
  max-width: 20rem;
  max-height: calc(100dvh - 1rem);
  overflow-y: auto;
  font-size: 0.875rem;
  color: var(--text);
}

.ctx-menu:focus,
.ctx-menu:focus-visible {
  outline: none;
}

.ctx-menu-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2rem;
  padding: 0.25rem 0.5rem;
  border-radius: var(--radius-sm);
  cursor: pointer;
  user-select: none;
  color: var(--text);
}

/* The item under the pointer (or the arrow keys) takes the popover's resting
   fill: its first step above the layer, as a hovered .cover-card does. */
.ctx-menu-item:hover,
.ctx-menu-item--active {
  background: var(--fill);
}

/* The parent of an open submenu stays marked, but quieter than the item under the pointer. */
.ctx-menu-item--parent {
  background: color-mix(in srgb, var(--fill) 60%, transparent);
}

.ctx-menu-item--disabled {
  color: var(--text-disabled);
  cursor: default;
  pointer-events: none;
}

.ctx-menu-item--danger {
  color: var(--danger);
}

.ctx-menu-item--danger:hover,
.ctx-menu-item--danger.ctx-menu-item--active {
  background: var(--danger-soft);
}

.ctx-menu-icon {
  display: inline-flex;
  flex-shrink: 0;
  width: 1rem;
  height: 1rem;
  font-size: 1rem;
  color: var(--text-2);
}

.ctx-menu-item--disabled .ctx-menu-icon,
.ctx-menu-item--danger .ctx-menu-icon {
  color: currentColor;
}

.ctx-menu-label {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ctx-menu-shortcut {
  padding-left: 0.75rem;
  font-size: 0.75rem;
  color: var(--text-3);
}

.ctx-menu-caret {
  flex-shrink: 0;
  margin-right: -0.125rem;
  font-size: 0.875rem;
  color: var(--text-3);
}

.ctx-menu-divider {
  height: 1px;
  margin: 0.25rem 0.5rem;
  background: var(--line-2);
}

@media (pointer: coarse) {
  .ctx-menu-item {
    min-height: 2.75rem;
  }
}

.ctx-menu-fade-enter-active,
.ctx-menu-fade-leave-active {
  transition: opacity var(--duration-fast) var(--ease);
}

.ctx-menu-fade-enter-from,
.ctx-menu-fade-leave-to {
  opacity: 0;
}
</style>
