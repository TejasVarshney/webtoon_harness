import { useEffect, useRef, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type MouseEvent } from 'react'
import { isTallAspect } from '@shared/draw-aspect'
import { cutStyle, type PanelSlant } from '@shared/panel-cuts'
import type { Panel } from '@shared/types'
import { useAppStore } from '../../stores/app-store'
import { AddToChatButton } from '../chat/AddToChatButton'
import { PanelArt } from './PanelArt'
import { PanelCheckBadge } from './PanelCheckBadge'
import { aspectRatio } from '@shared/strip-layout'

export interface PanelCardProps {
  panel: Panel
  selected: boolean
  /** Which way a slanted panel leans, from the strip's layout. */
  slant?: PanelSlant
  /** Its share of the row's width (see `rowShares`), which scales the lettering. A lone panel has the whole row. */
  share?: number
  /** Where it sits on the strip canvas, in strip px (see `resolveStrip`). Without it the card flows in its row. */
  place?: { x: number; y: number; width: number; height: number }
  /** `export` draws only the picture and lettering: no toolbar, handlers, focus or selection. Default `edit`. */
  mode?: 'edit' | 'export'
  /** Export mode: whether the dialogue is drawn. Default true. */
  lettering?: boolean
  /** The panel's 1-based place in the whole episode: the number badge on the strip, and in the export the name it has when its image fails to load. */
  position?: number
  /** Handlers that move the card on the strip (see `useStripDrag`). Presses on its tools and their popovers are left to them. */
  bind?: HTMLAttributes<HTMLElement>
  /** Handlers of the corner handle that resizes the card. Without them there is no handle. */
  bindResize?: HTMLAttributes<HTMLElement>
}

/**
 * One panel of the strip: its current image with the dialogue drawn over it, a status when the newest attempt is
 * pending or failed (a failed regeneration keeps showing the image that was good, until the user reverts), and a badge when
 * that image failed its consistency check or was not checked. On the strip its dialogue is not drawn here: the strip's
 * bubble layer (`StripBubbles`) letters it over the cards, with the panel's tools while it is the only panel selected.
 * Clicking the card selects the panel (shift adds it to the selection) and double-clicking opens it in focus mode.
 * Its frame, slant and place in the strip are data attributes, for the stylesheet: a tall panel fades instead of a
 * frame, whatever its own frame says.
 */
export function PanelCard({ panel, selected, slant, share = 1, place, mode = 'edit', lettering = true, position, bind, bindResize }: PanelCardProps) {
  const cardRef = useRef<HTMLElement>(null)

  // Selecting from elsewhere (a chat thumbnail) must bring the card into view. (jsdom has no scrollIntoView.)
  useEffect(() => {
    if (selected) cardRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [selected])

  // Its aspect ratio sizes it in the row (flex-grow), so the panels of a row are one height. On the canvas it has a
  // box of its own, as tall as the layout says (the frame is inside it, and the art fills what is left).
  const shape = {
    '--ar': String(aspectRatio(panel.aspect)),
    '--share': String(share),
    ...(slant === undefined ? {} : cutStyle(slant)),
    ...(place === undefined ? {} : { position: 'absolute', left: `${place.x}px`, top: `${place.y}px`, width: `${place.width}px`, height: `${place.height}px` })
  } as CSSProperties

  function onClick(e: MouseEvent<HTMLElement>): void {
    // The click that clears the selection on empty strip is not for a card.
    e.stopPropagation()
    if (e.shiftKey) useAppStore.getState().togglePanelSelection(panel.id)
    else useAppStore.getState().selectPanel(panel.id)
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>): void {
    bind?.onKeyDown?.(e)
    // Only the card itself: Enter on a tool's button is that button's.
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter') {
      e.preventDefault()
      useAppStore.getState().focusPanel(panel.id)
    } else if (e.key === ' ') {
      e.preventDefault()
      useAppStore.getState().selectPanel(panel.id)
    }
  }

  if (mode === 'export') {
    return (
      <article
        className="panel-card panel-shape"
        data-testid="panel-card"
        data-panel-id={panel.id}
        data-position={position}
        data-frame={isTallAspect(panel.aspect) ? 'fade' : panel.frame}
        data-beside={String(panel.beside)}
        data-gutter={panel.gutter}
        data-gap={panel.gapAfter}
        data-slant={slant}
        style={shape}
      >
        <PanelArt panel={panel} mode="export" lettering={lettering} />
      </article>
    )
  }

  return (
    <article
      ref={cardRef}
      className="panel-card panel-shape"
      data-testid="panel-card"
      data-panel-id={panel.id}
      data-selected={String(selected)}
      data-frame={isTallAspect(panel.aspect) ? 'fade' : panel.frame}
      data-beside={String(panel.beside)}
      data-gap={panel.gapAfter}
      data-slant={slant}
      style={shape}
      aria-current={selected ? 'true' : undefined}
      tabIndex={0}
      {...bind}
      onClick={onClick}
      onDoubleClick={() => useAppStore.getState().focusPanel(panel.id)}
      onKeyDown={onKeyDown}
    >
      <PanelArt panel={panel} lettering={false} />
      {/* Outside PanelArt, whose export drawing must never show it. */}
      <PanelCheckBadge panel={panel} problemsOnly />
      {position !== undefined && (
        <span className="panel-number" data-testid="panel-number" title={`Panel ${position}`}>
          {position}
        </span>
      )}
      {/* Shown on hover, under the number. Its clicks stop here, so they neither select the panel nor open it; the strip's drag leaves buttons alone. */}
      <span className="panel-chat-add" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        <AddToChatButton chatRef={{ kind: 'panel', id: panel.id, lookId: null, label: position === undefined ? 'Panel' : `Panel ${position}` }} iconOnly />
      </span>
      {bindResize !== undefined && <div className="panel-resize" data-testid="panel-resize" aria-hidden="true" {...bindResize} />}
    </article>
  )
}
