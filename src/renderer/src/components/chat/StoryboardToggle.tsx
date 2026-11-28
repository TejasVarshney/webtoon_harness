import { PencilRuler } from 'lucide-react'
import { useState } from 'react'
import { useAppStore } from '../../stores/app-store'

/** Whether the open project's panels are first drawn as a pencil storyboard (kept as their sketch) and then from it. */
export function StoryboardToggle() {
  const meta = useAppStore((s) => s.projects.find((p) => p.id === s.projectId))
  const [saving, setSaving] = useState(false)
  if (meta === undefined) return null
  const on = meta.storyboard
  return (
    <button
      type="button"
      className="storyboard-toggle"
      aria-pressed={on}
      data-testid="storyboard-toggle"
      title="On: each panel is first drawn as a rough pencil storyboard, kept as its sketch, and the picture is drawn from it. A sketch of your own is never replaced."
      disabled={saving}
      onClick={() => {
        setSaving(true)
        void useAppStore
          .getState()
          .setStoryboard(!on)
          .finally(() => setSaving(false))
      }}
    >
      <PencilRuler size={15} aria-hidden="true" />
      Storyboard
    </button>
  )
}
