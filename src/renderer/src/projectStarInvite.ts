const STORAGE_KEY = 'modmind-project-star-invite:v1'
const REQUIRED_ACTIVE_DAYS = 3

type InviteStorage = Pick<Storage, 'getItem' | 'setItem'>
type InviteState = { activeDays: string[]; offered?: boolean }

export function recordProjectUse(storage?: InviteStorage, now = new Date()): void {
  updateInvite(false, storage, now)
}

export function claimProjectStarInvite(storage?: InviteStorage, now = new Date()): boolean {
  return updateInvite(true, storage, now)
}

function updateInvite(afterSuccess: boolean, storage: InviteStorage | undefined, now: Date): boolean {
  try {
    const store = storage ?? window.localStorage
    const saved = JSON.parse(store.getItem(STORAGE_KEY) ?? 'null') as Partial<InviteState> | null
    if (saved?.offered === true) return false

    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].join('-')
    const activeDays = Array.isArray(saved?.activeDays) ? saved.activeDays : []
    const addDay = activeDays.length < REQUIRED_ACTIVE_DAYS && !activeDays.includes(day)
    const nextDays = addDay ? [...activeDays, day] : activeDays
    const offered = afterSuccess && nextDays.length >= REQUIRED_ACTIVE_DAYS
    if (addDay || offered) store.setItem(STORAGE_KEY, JSON.stringify({ activeDays: nextDays, offered }))
    return offered
  } catch {
    return false
  }
}
