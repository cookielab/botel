import { Clock, Effect, Stream } from "effect"
import { Query, Subscription } from "effect/ui"

export const waitUntilVisible = Effect.flatMap(Query.Visibility, (visibility) =>
	Effect.callback<void>((resume) => {
		if (visibility.get()) return resume(Effect.void)
		const unsubscribe = visibility.subscribe((isVisible) => {
			if (!isVisible) return
			// Effect.callback runs its cleanup only on interruption.
			unsubscribe()
			resume(Effect.void)
		})
		return Effect.sync(unsubscribe)
	}))

export const visibleTime = Effect.andThen(waitUntilVisible, Clock.currentTimeMillis)

export const listClock = <Message>(tick: (fields: { now: number }) => Message) =>
	Subscription.make("clock", Stream.tick("1 second").pipe(
		Stream.mapEffect(() => visibleTime),
		Stream.map((now) => tick({ now })),
	))
