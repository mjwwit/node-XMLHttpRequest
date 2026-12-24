import { spawnSync, type SpawnSyncOptions } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, cpSync, mkdtempSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

/** `--out <path>` keeps the verified archive, so that a release publishes exactly what was tested. */
const { out } = parseArgs({ options: { out: { type: 'string' } } }).values
const root = join(import.meta.dirname, '..')
const directory = mkdtempSync(join(tmpdir(), 'xhr-package-'))
const archiveName = `xhr-package-${randomUUID()}.tgz`
const archive = join(root, archiveName)
const shell = process.platform === 'win32'

try {
	run('pnpm', ['pack', '--out', archiveName], { cwd: root, shell })
	run('pnpm', ['exec', 'publint', 'run', archive, '--strict'], { cwd: root, shell })
	run('pnpm', ['exec', 'attw', archive, '--profile', 'node16'], { cwd: root, shell })

	installInto(directory)
	run(process.execPath, ['smoke.mts'], { cwd: directory })
	typecheck(['--module', 'NodeNext'], ['smoke.mts', 'consumer.mts', 'consumer.cts'])
	typecheck(['--module', 'Preserve', '--moduleResolution', 'Bundler'], ['consumer.mts'])

	if (out !== undefined) {
		copyFileSync(archive, resolve(out))
	}

	console.log(
		'Packed package lint, type resolution, CJS/ESM constructor identity, export boundaries, sync/async transport, DOM declarations and zero production dependencies verified.',
	)
} finally {
	rmSync(archive, { force: true })
	rmSync(directory, { recursive: true, force: true })
}

function installInto(consumer: string): void {
	run('tar', ['-xf', archive, '-C', consumer])
	mkdirSync(join(consumer, 'node_modules'))
	renameSync(join(consumer, 'package'), join(consumer, 'node_modules', 'xmlhttprequest-ssl'))
	cpSync(new URL('./fixtures/package/', import.meta.url), consumer, { recursive: true })
}

function typecheck(moduleOptions: string[], files: string[]): void {
	run(
		process.execPath,
		[
			join(root, 'node_modules/typescript/bin/tsc'),
			'--strict',
			'--noEmit',
			...moduleOptions,
			'--target',
			'ES2024',
			'--lib',
			'ES2024,DOM,DOM.Iterable',
			'--typeRoots',
			join(root, 'node_modules/@types'),
			'--types',
			'node',
			...files,
		],
		{ cwd: directory },
	)
}

function run(command: string, args: string[], options: SpawnSyncOptions = {}): string {
	const result = spawnSync(command, args, { ...options, encoding: 'utf8' })

	if (result.error) {
		throw result.error
	}

	if (result.status !== 0) {
		throw new Error(`${command} ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`)
	}

	return result.stdout
}
