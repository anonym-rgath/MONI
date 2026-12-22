export const toggle = (set: Set<number>, id: number) => {
  const next = new Set(set)
  if (!next.delete(id)) next.add(id)
  return next
}
