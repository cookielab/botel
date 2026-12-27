import { gzipSync } from "node:zlib"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

const botel = process.env.BOTEL_URL ?? "http://127.0.0.1:27686"

export default defineConfig({
	plugins: [
		tailwindcss(),
		// Every browser that runs the app takes woff2, so nobody loads the other files.
		{ name: "woff2-only", enforce: "pre", transform: (code, id) => (id.endsWith(".css") ? code.replace(/, *url\([^)]*\.woff\) *format\(["']woff["']\)/g, "") : undefined) },
		{
			name: "gzip-assets",
			enforce: "post",
			generateBundle(_, bundle) {
				for (const file of Object.values(bundle)) {
					if (!/\.(js|css)$/.test(file.fileName)) continue
					const bytes = Buffer.from(file.type === "chunk" ? file.code : file.source)
					if (bytes.length < 4 * 1024) continue
					const source = gzipSync(bytes)
					if (source.length < bytes.length) this.emitFile({ type: "asset", fileName: file.fileName + ".gz", source })
				}
			},
		},
	],
	server: { proxy: { "/api": botel, "/openapi.json": botel } },
	// `mise run build:assets` empties the directory, because it puts more than the app there.
	build: {
		outDir: "../build/web",
		emptyOutDir: false,
		assetsInlineLimit: 0,
		reportCompressedSize: false,
		// The server adds the second one to the page if it observes itself.
		rolldownOptions: { input: ["index.html", "src/report.ts"] },
	},
})
