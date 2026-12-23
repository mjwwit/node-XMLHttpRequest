import { defineConfig } from 'vitest/config'

const performanceTests = 'src/performance.test.mts'

export default defineConfig({
	test: {
		globalSetup: ['src/test-support/build.mts'],
		server: { deps: { external: [/\/dist\//] } },
		testTimeout: 30_000,
		hookTimeout: 30_000,
		execArgv: ['--expose-gc'],
		coverage: {
			provider: 'v8',
			include: ['dist/**/*.{js,mjs}'],
			thresholds: { statements: 90, branches: 84, functions: 88, lines: 90 },
		},
		projects: [
			{
				extends: true,
				test: {
					name: 'unit',
					include: ['src/**/*.test.{ts,mts}'],
					exclude: [performanceTests],
				},
			},
			{
				extends: true,
				test: {
					name: 'performance',
					include: [performanceTests],
					sequence: { groupOrder: 1 },
				},
			},
		],
	},
})
