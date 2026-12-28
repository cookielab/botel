export const formatDuration = (ms: number): string => {
	if (ms < 0.01) return "0ms"
	if (ms < 10) return `${ms.toFixed(2)}ms`
	if (ms < 100) return `${ms.toFixed(1)}ms`
	if (ms < 1000) return `${Math.round(ms)}ms`
	if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`
	const minutes = Math.floor(ms / 60_000)
	const seconds = ((ms % 60_000) / 1000).toFixed(1)
	return `${minutes}m ${seconds}s`
}

const time = new Intl.DateTimeFormat("en-US", {
	hourCycle: "h23",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	fractionalSecondDigits: 3,
})
export const formatTimestamp = (date: Date): string => time.format(date)

const clock = new Intl.DateTimeFormat("en-US", { hourCycle: "h23", hour: "2-digit", minute: "2-digit" })
/** The time without seconds. */
export const formatClock = (date: Date): string => clock.format(date)

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" })
export const formatDay = (date: Date): string => day.format(date)

export const formatRelativeTime = (date: Date, now: number): string => {
	const ago = now - date.getTime()
	if (ago < 1000) return "just now"
	if (ago < 60_000) return `${Math.floor(ago / 1000)}s ago`
	if (ago < 3_600_000) return `${Math.floor(ago / 60_000)}m ago`
	if (ago < 86_400_000) return `${Math.floor(ago / 3_600_000)}h ago`
	return `${Math.floor(ago / 86_400_000)}d ago`
}

export const formatCount: (count: number) => string = new Intl.NumberFormat("en-US").format

export const plural = (count: number, noun: string) => `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`
