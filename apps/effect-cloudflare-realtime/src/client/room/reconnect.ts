import { Subscription } from "@effect/ui"
import { Effect, Stream } from "effect"

// null identifies this tab. Each outage owns a separate subscription, so
// recovery cancels its timer without restarting anyone else's.
export type Notice = string | null

export const pendingNotices = (
  reconnecting: boolean,
  participants: ReadonlyArray<{ id: string; connected: boolean }>
) => [...(reconnecting ? [null] : []), ...participants.filter((p) => !p.connected).map((p) => p.id)]

export const noticeTimers = <A>(pending: readonly Notice[], show: (id: Notice) => A) =>
  pending.map((id) =>
    Subscription.make("reconnectNotice", id === null ? "local" : "remote:" + id, () =>
      Stream.fromEffect(Effect.as(Effect.sleep("3 seconds"), show(id)))
    )
  )

export const retainNotices = (shown: readonly Notice[], pending: readonly Notice[]) => {
  const active = new Set(pending)
  return shown.filter((id) => active.has(id))
}
