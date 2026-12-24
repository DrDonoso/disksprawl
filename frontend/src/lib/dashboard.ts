import type { CapacityOut, DashboardOut, DirectorySummaryOut } from '../api/schema.gen'
import { comparable } from './blocks'

const CHANGE_LIMIT = 5

export interface VolumeSummary {
  id: number
  members: DirectorySummaryOut[]
  capacity: CapacityOut
  sourceId: number
}

/** The lowest member ID identifies the group even when its order or freshest source changes. */
export function volumeSummary(items: DirectorySummaryOut[]): VolumeSummary[] {
  const volumes = new Map<number, VolumeSummary>()
  for (const item of items) {
    const { directory, capacity } = item
    if (!capacity) continue
    const id = Math.min(directory.id, ...capacity.shared_with.map(other => other.id))
    const volume = volumes.get(id)
    if (!volume) {
      volumes.set(id, { id, members: [item], capacity, sourceId: directory.id })
      continue
    }
    volume.members.push(item)
    if (Date.parse(volume.capacity.measured_at) < Date.parse(capacity.measured_at)) {
      volume.capacity = capacity
      volume.sourceId = directory.id
    }
  }
  return [...volumes.values()].sort((a, b) => b.capacity.percent - a.capacity.percent)
}

/** Each configured root stands on its own: nested paths must never be added together. */
export function directoryChanges(items: DirectorySummaryOut[], previous: DashboardOut['previous']) {
  const pairs = items.flatMap(({ directory, last_scan: after, last_attempt: attempt }) => {
    if (!after?.finished_at || after.total_bytes === null) return []
    const before = previous[after.id]
    if (!before || !comparable(before, after)) return []
    return [{ directory, before, after, attempt, delta: after.total_bytes - before.total_bytes }]
  })
  pairs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.directory.id - b.directory.id)
  return {
    comparable: pairs.length,
    increases: pairs.filter(pair => pair.delta > 0).slice(0, CHANGE_LIMIT),
    decreases: pairs.filter(pair => pair.delta < 0).slice(0, CHANGE_LIMIT),
  }
}
