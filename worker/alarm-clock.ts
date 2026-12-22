/**
 * The single alarm of a Durable Object. Every move of an alarm is a billed write, so it only ever
 * moves to an earlier time. An alarm that turns out to be early finds nothing due and is set again.
 */
export class AlarmClock {
  private scheduledAt: number | null = null

  constructor(private readonly ctx: DurableObjectState) {
    void ctx.blockConcurrencyWhile(async () => {
      this.scheduledAt = await ctx.storage.getAlarm()
    })
  }

  get isSet(): boolean {
    return this.scheduledAt !== null
  }

  /** Makes sure that the alarm goes off at the given time or earlier. */
  schedule(at: number): void {
    if (this.scheduledAt !== null && this.scheduledAt <= at) return
    void this.ctx.storage.setAlarm(at)
    this.scheduledAt = at
  }

  /** To be called when the alarm went off or was deleted together with the storage. */
  clear(): void {
    this.scheduledAt = null
  }
}
