import { PEER_RETRY_DELAY_MS } from '@shared/gomoku/limits'

/** Keeps any mistake about a deadline from becoming a busy loop that burns the daily quota. */
export const MIN_ALARM_DELAY_MS = 1_000

/**
 * The single alarm of a Durable Object. Every move of an alarm is a billed write, so it only ever
 * moves to an earlier time. An alarm that turns out to be early finds nothing due and is set again.
 */
export class AlarmClock {
  /** The alarm in storage. Null also when setting it failed, so that the next check sets it again. */
  private scheduledAt: number | null = null
  private isHandling = false

  /** `nextDeadline` tells from the stored state when there is something to do, or null for never. */
  constructor(
    private readonly ctx: DurableObjectState,
    private readonly nextDeadline: () => number | null,
    private readonly onFailure: (error: unknown) => void
  ) {
    void ctx.blockConcurrencyWhile(async () => {
      this.scheduledAt = await ctx.storage.getAlarm()
    })
  }

  /**
   * Makes sure that the alarm goes off at the given time or earlier. Must not be called within a
   * transaction, because a rollback would take the alarm along.
   */
  schedule(at: number): void {
    // Whatever comes up while the alarm is being handled is part of the next deadline afterwards.
    if (this.isHandling) return
    const time = notTooSoon(at)
    if (this.scheduledAt !== null && this.scheduledAt <= time) return
    this.set(time).catch(this.onFailure)
  }

  /** Makes sure that the alarm is there and not too late for the next deadline. */
  check(): void {
    if (this.isHandling) return
    const deadline = this.nextDeadline()
    if (deadline !== null) this.schedule(deadline)
  }

  /** Handles the alarm that went off, and then sets the next one, if there is any need for it. */
  async handle(run: () => Promise<void>): Promise<void> {
    let hasFailed = false
    this.isHandling = true
    try {
      await run()
    } catch (error) {
      hasFailed = true
      this.onFailure(error)
    } finally {
      this.isHandling = false
      this.scheduledAt = null
    }
    const deadline = this.nextDeadline()
    if (deadline === null) return
    try {
      await this.set(notTooSoon(hasFailed ? Date.now() + PEER_RETRY_DELAY_MS : deadline))
    } catch (error) {
      // Nothing else would wake this object. After a failure, the runtime repeats the whole alarm.
      this.onFailure(error)
      throw error
    }
  }

  /** To be called when the alarm is about to be deleted together with the storage. */
  clear(): void {
    this.scheduledAt = null
  }

  private async set(at: number): Promise<void> {
    this.scheduledAt = at
    try {
      await this.ctx.storage.setAlarm(at)
    } catch (error) {
      if (this.scheduledAt === at) this.scheduledAt = null
      throw error
    }
  }
}

function notTooSoon(at: number): number {
  return Math.max(at, Date.now() + MIN_ALARM_DELAY_MS)
}
