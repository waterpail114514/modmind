import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { CLOUD_BASE_PERIOD_REQUIRED, CLOUD_DOWNLOAD_STEPS_MAX, cloudBasePeriodRequired, cloudOrderPending, cloudRecord, cloudSpace, cloudUnits, type CloudOrder, type CloudOverview, type CloudPrices, type CloudSpec } from '../shared/cloudStorage'
import { LinkApi, LinkError, linkId, linkKey, linkPage, sha256, writeLinkFile } from './linkApi'

interface LocalState { pending?: { key: string; spec: CloudSpec }; keys?: Record<string, string>; versionKeys?: Record<string, { projectId: string; key: string }> }
const entity = (value: unknown, name: string) => { const item = cloudRecord(value); return cloudRecord(item[name] ?? item) }
const timestamp = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined

export class LinkCloudStorage {
  private lane: Promise<unknown> = Promise.resolve()
  constructor(readonly api: LinkApi, private readonly directory: string, private readonly login?: (open: (url: string) => Promise<void>) => Promise<unknown>) {}

  private async context() {
    await this.api.initialize()
    const identity = this.api.identity
    if (!identity) throw new LinkError('NOT_ENROLLED', '请先连接云空间账号')
    const owner = JSON.stringify([this.api.origin, identity.accountId, identity.deviceId])
    return {
      file: path.join(this.directory, sha256(owner) + '.sealed'),
      assert: () => { if (JSON.stringify([this.api.origin, this.api.identity?.accountId, this.api.identity?.deviceId]) !== owner) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换，请重新打开云空间') }
    }
  }
  private async read(file: string): Promise<LocalState> {
    try { return JSON.parse(this.api.seal.decrypt(await fs.readFile(file))) as LocalState }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error }
  }
  private save(file: string, value: LocalState) { return writeLinkFile(file, this.api.seal.encrypt(JSON.stringify(value))) }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const next = this.lane.then(action); this.lane = next.catch(() => undefined); return next
  }

  async overview(): Promise<CloudOverview> {
    await this.api.initialize()
    if (this.api.enrollment) await this.api.exchangeEnrollment()
    const identity = this.api.identity
    const owner = JSON.stringify(identity)
    const policy = await this.api.policy()
    // The account changed under us; reopening the page re-reads it, so ask for that
    // instead of an unexplainable "refresh".
    if (JSON.stringify(this.api.identity) !== owner) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换，请重新打开云空间')
    const result: CloudOverview = { ...identity, enrollment: this.api.enrollment, enabled: policy.enabled && policy.storage?.enabled === true, managedRecovery: policy.storage?.managedRecovery === true,
      ordersEnabled: policy.enabled && policy.storage?.enabled === true && policy.storage.ordersEnabled === true, pendingOrder: false, errors: [] }
    if (!identity) {
      if (this.api.revoked) result.errors.push('云空间授权已失效，请重新连接账号')
      return result
    }
    const context = await this.context()
    const state = await this.read(context.file)
    result.pendingOrder = !!state.pending
    if (!result.enabled) return result
    const [profile, spaces, migration] = await Promise.allSettled([this.api.request('/account'), this.api.request('/storage/spaces'),
      result.managedRecovery ? this.legacyMigrationEnabled() : false])
    if (migration.status === 'fulfilled') result.legacyMigration = migration.value
    if (this.api.revoked && !this.api.identity) return { enabled: result.enabled, ordersEnabled: result.ordersEnabled, pendingOrder: false, errors: ['云空间授权已失效，请重新连接账号'] }
    context.assert()
    const authFailure = [profile, spaces].some(item => item.status === 'rejected' && item.reason instanceof LinkError &&
      ['DEVICE_REVOKED', 'DEVICE_EXPIRED', 'DEVICE_UNLINKED', 'TOKEN_INVALID', 'HTTP_401', 'WEB_LOGIN_REQUIRED'].includes(item.reason.code))
    if (authFailure) {
      await this.api.logout([profile, spaces].some(item => item.status === 'rejected' && item.reason instanceof LinkError && item.reason.code === 'DEVICE_REVOKED'))
      return { enabled: result.enabled, ordersEnabled: result.ordersEnabled, pendingOrder: false, errors: ['云空间授权已失效，请重新连接账号'] }
    }
    if (profile.status === 'fulfilled') result.balanceCents = cloudUnits(entity(profile.value, 'account').balanceCents)
    else result.errors.push('余额读取失败，请重试')
    if (spaces.status === 'fulfilled') result.spaces = linkPage<unknown>(spaces.value, 'spaces').items.map(cloudSpace)
    else result.errors.push('空间用量读取失败，请重试')
    return result
  }

  async connect(open: (url: string) => Promise<void>): Promise<CloudOverview> {
    await this.api.initialize()
    const policy = await this.api.policy()
    if (!policy.enabled || !policy.storage?.enabled) throw new LinkError('STORAGE_DISABLED', '云空间服务当前暂停')
    if (this.api.identity) return this.overview()
    if (this.login) await this.login(open)
    else await open(await this.api.startEnrollment('ModMind 电脑'))
    return this.overview()
  }

  async prices(): Promise<CloudPrices> {
    const context = await this.context()
    const item = entity(await this.api.request('/storage/prices'), 'prices')
    context.assert()
    const basePeriods = cloudUnits(item.baseCents ?? item.basePriceCents ?? item.basePeriodCents)
    const storageSteps = cloudUnits(item.storageCents ?? item.storageStepCents)
    const downloadSteps = cloudUnits(item.trafficCents ?? item.downloadStepCents)
    if (basePeriods === undefined || storageSteps === undefined || downloadSteps === undefined) throw new LinkError('INVALID_RESPONSE', '云空间单价暂不可用，请重新读取')
    return { basePeriods, storageSteps, downloadSteps }
  }

  private order(value: unknown): CloudOrder {
    const item = entity(value, 'order'), id = item.id ?? item.orderId
    const totalCents = cloudUnits(item.totalCents ?? item.priceCents)
    if (!linkId(id) || totalCents === undefined || !['private', 'backup'].includes(String(item.kind))) throw new LinkError('INVALID_RESPONSE', '报价信息不完整，请重试')
    return { id, kind: item.kind as CloudSpec['kind'], status: String(item.state ?? item.status ?? ''), totalCents,
      storageLimitBytes: cloudUnits(item.storageLimitBytes), downloadLimitBytes: cloudUnits(item.downloadLimitBytes),
      quoteExpiresAt: timestamp(item.quoteExpiresAt), createdAt: timestamp(item.createdAt), paidAt: timestamp(item.paidAt) }
  }

  quote(spec?: CloudSpec): Promise<CloudOrder> {
    return this.serial(async () => {
      const context = await this.context(), state = await this.read(context.file)
      context.assert()
      if (state.pending && state.pending.spec.downloadSteps > CLOUD_DOWNLOAD_STEPS_MAX) {
        delete state.pending
        await this.save(context.file, state); context.assert()
        if (!spec) throw new LinkError('INVALID_INPUT', '上次选择的下载额度超过 10 份，请重新选择。已生成的报价可在购买记录中查看。')
      }
      if (spec) {
        if (!['private', 'backup'].includes(spec.kind) || Object.keys(spec).some(key => !['kind', 'basePeriods', 'storageSteps', 'downloadSteps'].includes(key)) ||
          !([['basePeriods', 2], ['storageSteps', 5], ['downloadSteps', CLOUD_DOWNLOAD_STEPS_MAX]] as const).every(([key, max]) => Number.isInteger(spec[key]) && spec[key] >= 0 && spec[key] <= max) ||
          spec.basePeriods + spec.storageSteps + spec.downloadSteps === 0) throw new LinkError('INVALID_INPUT', '请选择有效的空间规格')
        if (state.pending && (['kind', 'basePeriods', 'storageSteps', 'downloadSteps'] as const).some(key => state.pending!.spec[key] !== spec[key])) throw new LinkError('ORDER_PENDING', '请先找回上次报价')
      }
      const policy = await this.api.policy(); context.assert()
      if (!policy.enabled || !policy.storage?.enabled || !policy.storage.ordersEnabled) throw new LinkError('ORDERS_DISABLED', '云空间购买当前暂停')
      if (!state.pending) {
        if (!spec) throw new LinkError('NO_PENDING_ORDER', '没有待找回的报价')
        if (spec.basePeriods === 0) {
          const reply = await this.api.request('/storage/spaces')
          context.assert()
          const spaces = linkPage<unknown>(reply, 'spaces').items.map(cloudSpace)
          if (cloudBasePeriodRequired(spaces, spec.kind, spec.storageSteps)) throw new LinkError('BASE_PERIOD_REQUIRED', CLOUD_BASE_PERIOD_REQUIRED)
        }
        state.pending = { key: linkKey(), spec: { kind: spec.kind, basePeriods: spec.basePeriods, storageSteps: spec.storageSteps, downloadSteps: spec.downloadSteps } }
        await this.save(context.file, state); context.assert()
      }
      try {
        const response = await this.api.request('/storage/orders', { method: 'POST', key: state.pending.key, body: state.pending.spec })
        context.assert()
        const order = this.order(response)
        if (order.kind !== state.pending.spec.kind) throw new LinkError('INVALID_RESPONSE', '报价空间类型与所选规格不符')
        if (!order.quoteExpiresAt) throw new LinkError('INVALID_RESPONSE', '报价有效期缺失，请找回报价')
        this.confirmPath(entity(response, 'order').confirmPath)
        delete state.pending
        await this.save(context.file, state); context.assert()
        return order
      } catch (error) {
        context.assert()
        if (error instanceof LinkError && !error.retryable && !['INVALID_RESPONSE', 'TOKEN_INVALID', 'DEVICE_CHANGED'].includes(error.code)) {
          delete state.pending; await this.save(context.file, state)
        }
        throw error
      }
    })
  }

  async orders(cursor?: string): Promise<{ items: CloudOrder[]; nextCursor?: string | null }> {
    if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 2048)) throw new LinkError('INVALID_INPUT', '购买记录分页无效')
    const context = await this.context()
    const page = linkPage<unknown>(await this.api.request('/storage/orders?limit=12' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')), 'orders')
    context.assert()
    return { items: page.items.slice(0, 12).map(value => this.order(value)), nextCursor: page.nextCursor }
  }
  async getOrder(id: string): Promise<CloudOrder> {
    if (!linkId(id)) throw new LinkError('INVALID_INPUT', '报价标识无效')
    const context = await this.context()
    const value = this.order(await this.api.request('/storage/orders/' + id)); context.assert()
    if (value.id !== id) throw new LinkError('INVALID_RESPONSE', '报价记录与请求不符')
    return value
  }
  private confirmPath(value: unknown): string {
    if (typeof value !== 'string' || !value) throw new LinkError('INVALID_RESPONSE', '报价缺少官网确认链接')
    const url = new URL(value, this.api.origin)
    if (url.origin !== this.api.origin || url.username || url.password || !(url.pathname === '/auth/storage' || url.pathname.startsWith('/auth/storage/'))) throw new LinkError('INVALID_RESPONSE', '官网确认链接无效')
    return url.href
  }
  async confirmationUrl(id: string): Promise<string> {
    if (!linkId(id)) throw new LinkError('INVALID_INPUT', '报价标识无效')
    const context = await this.context()
    const value = await this.api.request('/storage/orders/' + id); context.assert()
    const order = this.order(value)
    if (order.id !== id) throw new LinkError('INVALID_RESPONSE', '报价记录与请求不符')
    if (!cloudOrderPending(order)) throw new LinkError('QUOTE_EXPIRED', '报价已结束，请重新选择规格')
    return this.confirmPath(entity(value, 'order').confirmPath)
  }
  rememberKey(projectId: string, key: string, versionId?: string): Promise<void> {
    return this.serial(async () => {
      if (!linkId(projectId) || typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key) || Buffer.from(key, 'base64url').toString('base64url') !== key) throw new LinkError('INVALID_INPUT', '恢复密钥需要 32 字节 Base64URL')
      if (versionId !== undefined && !linkId(versionId)) throw new LinkError('INVALID_INPUT', '云端版本标识无效')
      const context = await this.context(), state = await this.read(context.file); context.assert()
      state.keys = { ...state.keys, [projectId]: key }
      if (Object.keys(state.keys).length > 64) throw new LinkError('KEY_LIMIT', '本机保存的恢复密钥已达 64 个项目')
      if (versionId) {
        state.versionKeys = { ...state.versionKeys, [versionId]: { projectId, key } }
        if (Object.keys(state.versionKeys).length > 256) throw new LinkError('KEY_LIMIT', '本机保存的恢复密钥已达 256 个版本')
      }
      await this.save(context.file, state); context.assert()
    })
  }
  async recoveryKey(projectId: string, versionId?: string): Promise<string> {
    const context = await this.context(), state = await this.read(context.file); context.assert()
    const versionKey = versionId ? state.versionKeys?.[versionId] : undefined
    const key = versionKey?.projectId === projectId ? versionKey.key : state.keys?.[projectId]
    if (!key) throw new LinkError('RECOVERY_KEY_REQUIRED', '请先在云空间为当前项目保存恢复密钥')
    return key
  }
  enableLegacyMigration(): Promise<void> {
    return this.serial(async () => {
      const context = await this.context()
      const result = await this.api.request<{ allowed?: boolean }>('/storage/recovery-policy', { method: 'PUT', body: { allowed: true } })
      context.assert()
      if (result.allowed !== true) throw new LinkError('RECOVERY_UNCONFIRMED', '未能确认旧密钥托管授权')
    })
  }

  async legacyMigrationEnabled(): Promise<boolean> {
    const context = await this.context()
    const state = await this.api.request<{ allowed?: boolean }>('/storage/recovery-policy')
    context.assert()
    return state.allowed === true
  }

  async localVersionKeys(): Promise<NonNullable<LocalState['versionKeys']>> {
    const context = await this.context()
    const state = await this.read(context.file)
    context.assert()
    return state.versionKeys ?? {}
  }
}
