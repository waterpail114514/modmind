import { isLinkError, LinkError, linkId, linkKey } from '../../../../src/main/linkApi'
import type { CollaborationRecord } from '../../../../src/shared/collaboration'

export const groupLinkPrefix = 'modmind-collab://join/#'
export const groupCapacity = 20
const groupType = 'application/vnd.modmind.collaboration.invite-group.v1+json'
type Request = <T>(route: string, body?: object, method?: 'GET' | 'POST' | 'PUT', signal?: AbortSignal) => Promise<T>
export type ProjectInvitation = { invitationId: string; token?: string; expiresAt: string; state: string; role: string }
const available = (item: ProjectInvitation) => ['pending', 'active'].includes(item.state) && Date.parse(item.expiresAt) > Date.now()

export async function makeGroup(request: Request, base: string, role: string, count: number, signal: AbortSignal) {
  if (!Number.isInteger(count) || count < 2 || count > groupCapacity) throw new LinkError('INVALID_INPUT', '群邀请人数须在 2 到 20 之间')
  const id = 'invite-group-' + linkKey(), seats: ProjectInvitation[] = []
  try {
    for (let i = 0; i < count; i++) {
      const result = await request<ProjectInvitation & { invitation?: ProjectInvitation }>(base + '/invitations', { role, expiresIn: 86400 }, 'POST', signal)
      const invite = result.invitation ?? result
      if (!linkId(invite.invitationId) || typeof invite.token !== 'string' || !invite.token || invite.token.length > 512 || !Number.isFinite(Date.parse(invite.expiresAt))) throw new LinkError('INVALID_RESPONSE', '云端返回的邀请不完整')
      seats.push(invite)
    }
    const expiresAt = seats[0].expiresAt
    await request(base + '/records/' + id, { scope: 'shared', contentType: groupType, expectedVersion: 0, state: { seats: JSON.stringify(seats.map(i => i.invitationId)), role, expiresAt }, objectIds: [] }, 'PUT', signal)
    return { id, expiresAt, tokens: seats.map(i => i.token!) }
  } catch (error) {
    // No link has been delivered. Orphaned seats are still individually revocable in the server's invitation list.
    await Promise.allSettled(seats.map(i => request(base + '/invitations/' + i.invitationId + '/revoke', {}, 'POST', AbortSignal.timeout(5000))))
    throw error
  }
}

function seatsOf(record: CollaborationRecord): string[] {
  if (record.contentType !== groupType || !record.recordId.startsWith('invite-group-')) return []
  try {
    const ids: unknown = JSON.parse(String(record.state.seats))
    return Array.isArray(ids) && ids.length <= groupCapacity && ids.every(linkId) ? ids : []
  } catch { return [] }
}

export function groupedInvitations(invites: ProjectInvitation[], records: CollaborationRecord[]) {
  const byId = new Map(invites.map(i => [i.invitationId, i]))
  const grouped = new Set<string>()
  const groups = records.flatMap(record => {
    const seats = seatsOf(record).flatMap(id => byId.get(id) ?? [])
    if (!seats.length) return []
    for (const seat of seats) grouped.add(seat.invitationId)
    const remaining = seats.filter(available).length
    return [{ invitationId: record.recordId, role: String(record.state.role), expiresAt: String(record.state.expiresAt),
      state: remaining ? 'active' : seats.some(i => i.state === 'revoked') ? 'revoked' : seats.some(i => Date.parse(i.expiresAt) <= Date.now()) ? 'expired' : 'used',
      capacity: seats.length, remaining }]
  })
  return [...groups, ...invites.filter(i => !grouped.has(i.invitationId)).map(({ invitationId, role, state, expiresAt }) => ({ invitationId, role, state, expiresAt }))]
}

export async function revokeGroup(request: Request, base: string, record: CollaborationRecord, invites: ProjectInvitation[], signal: AbortSignal) {
  const ids = new Set(seatsOf(record))
  if (!ids.size) throw new LinkError('INVALID_INPUT', '找不到群邀请')
  for (const item of invites.filter(i => ids.has(i.invitationId) && available(i))) {
    try { await request(base + '/invitations/' + item.invitationId + '/revoke', {}, 'POST', signal) }
    catch (error) { if (!isLinkError(error) || !['INVITATION_USED', 'INVITATION_EXPIRED', 'INVITATION_REVOKED'].includes(error.code)) throw error }
  }
  return { revoked: true }
}
