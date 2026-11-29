import { assetUrl } from '@shared/asset-url'
import type { Location } from '@shared/types'
import { AddToChatButton } from '../chat/AddToChatButton'

// The twin of ItemCard.

export interface LocationCardProps {
  location: Location
  projectId: string
  onOpen(): void
}

export function LocationCard({ location, projectId, onOpen }: LocationCardProps) {
  const base = location.states.find((s) => s.kind === 'base')
  const states = location.states.length
  return (
    // The + sits beside the card, not in it: a button cannot hold another. It shows on hover and on keyboard focus.
    <div className="card-with-chat">
      <button type="button" className="character-card" data-testid="location-card" data-archived={location.archived ? 'true' : undefined} onClick={onOpen}>
        <span className="character-thumb is-landscape">
          {base?.imagePath ? (
            <img src={assetUrl(projectId, base.imagePath)} alt={`${location.name} base picture`} />
          ) : (
            <span className="character-thumb-empty">{base?.status === 'pending' ? 'Generating…' : 'No picture'}</span>
          )}
        </span>
        <span className="character-name">{location.name}</span>
        <span className="character-role">{states === 1 ? '1 state' : `${states} states`}</span>
        {location.archived && <span className="badge">Archived</span>}
      </button>
      <AddToChatButton chatRef={{ kind: 'location', id: location.id, lookId: null, label: location.name }} iconOnly />
    </div>
  )
}
