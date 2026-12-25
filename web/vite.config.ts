import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

const botel = process.env.BOTEL_URL ?? "http://127.0.0.1:27686"

export default defineConfig({
	plugins: [tailwindcss()],
	server: { proxy: { "/api": botel, "/openapi.json": botel } },
	// `mise run assets` empties the directory, because it puts more than the app there.
	build: {
		outDir: "../build/web",
		emptyOutDir: false,
		assetsInlineLimit: 0,
		// The server adds the second one to the page if it observes itself.
		rolldownOptions: { input: ["index.html", "src/report.ts"] },
	},
})
