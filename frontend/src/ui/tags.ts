import type { Server } from '../api/types'

// All tags in use, sorted; servers from older managers may lack the field.
export function allTags(servers: Server[]): string[] {
  return [...new Set(servers.flatMap((s) => s.tags ?? []))].sort()
}
