import { execSync } from 'node:child_process'
import type { TestProject } from 'vitest/node'

export default (project: TestProject): void => {
	build()
	project.onTestsRerun(build)
}

const build = (): void => {
	execSync('pnpm build --sourceMap', { stdio: 'inherit' })
}
