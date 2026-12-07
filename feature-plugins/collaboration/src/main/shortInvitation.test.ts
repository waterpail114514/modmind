import { expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { encodeAccessBundle } from './accessBundle'
import { redeemInvitation, sealInvitation, sharedInvitationSecret } from './shortInvitation'

it('carries a fixed-size invitation in the fragment and binds its contents to the project and site', async () => {
  const site = 'https://ether-studio.top'
  const projectId = randomBytes(16).toString('hex')
  const keys = { initial: randomBytes(32).toString('base64url') }
  const bundle = encodeAccessBundle(site, { projectId, keys, epoch: 'initial' })
  const link = sealInvitation(site, projectId, bundle)
  const secret = sharedInvitationSecret('我邀请你一起制作《森林》！\n点击加入协作：' + link.url, site)!
  expect(secret).toHaveLength(22)
  expect(sharedInvitationSecret(link.url.replace('/i/', '/i'), site)).toBe(secret)
  expect(sharedInvitationSecret(link.url, 'https://example.org')).toBeUndefined()
  expect(link.lookup).not.toContain(secret)
  const redeem = async (lookup: string) => { expect(lookup).toBe(link.lookup); return { projectId, sealed: link.sealed } }
  expect(await redeemInvitation(secret, site, redeem)).toMatchObject({ projectId, keys })
  await expect(redeemInvitation(secret, 'https://example.org', redeem)).rejects.toMatchObject({code: 'INVALID_INVITATION'})
  await expect(redeemInvitation(secret, site, async () => ({projectId: '0'.repeat(32), sealed: link.sealed}))).rejects.toThrow()
})
