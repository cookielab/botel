import { AsyncResult } from "effect/reactivity"
import type { Html } from "effect/ui/html"
import { clip } from "./shared.ts"

/** The services beside a list. Each is a link to the same page with only its entries. */
export const ServiceNav = <M, E>(
	h: Html.H<M>,
	options: { readonly services: AsyncResult.AsyncResult<{ readonly data: ReadonlyArray<string> }, E>; readonly selected: string | undefined; readonly hrefOf: (service: string | undefined) => string },
) => {
	const { selected } = options
	const listed = AsyncResult.getOrElse(options.services, () => ({ data: [] as ReadonlyArray<string> })).data
	const services = selected === undefined || listed.includes(selected) ? listed : [selected, ...listed]
	return h.nav.attr("aria-label", "Services").class("shrink-0 border-b border-line md:w-52 md:border-r md:border-b-0").children(
		h.ul.class("flex gap-0.5 overflow-x-auto p-2 md:sticky md:top-0 md:max-h-dvh md:flex-col md:overflow-y-auto").children(
			[undefined, ...services].map((name) =>
				h.li.key(name ?? "").class("shrink-0").children(
					h.a.attr("href", options.hrefOf(name))
						.attr("aria-current", name === selected ? "true" : undefined)
						.class("block max-w-56 truncate rounded px-2 py-1.5", name === selected ? "bg-raised font-medium text-ink" : "text-ink-2 hover:bg-raised/50 hover:text-ink")
						.children(clip(name ?? "All services")),
				)
			),
		),
	)
}
