// npm test: TypeScript testlerini esbuild ile paketleyip node --test ile çalıştırır
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'

await build({ entryPoints: ['tests/excel.test.ts', 'tests/editableQuery.test.ts', 'tests/importKeys.test.ts', 'tests/plan.test.ts', 'tests/safety.test.ts', 'tests/grid.test.ts', 'tests/i18n.test.ts', 'tests/where.test.ts', 'tests/binary.test.ts', 'tests/palette.test.ts', 'tests/performance.test.ts', 'tests/redisValue.test.ts'], bundle: true, platform: 'node', format: 'esm', outdir: 'tests/.out', outExtension: { '.js': '.mjs' },
  banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" } })
process.exit(spawnSync(process.execPath, ['--test', 'tests/.out/excel.test.mjs', 'tests/.out/editableQuery.test.mjs', 'tests/.out/importKeys.test.mjs', 'tests/.out/plan.test.mjs', 'tests/.out/safety.test.mjs', 'tests/.out/grid.test.mjs', 'tests/.out/i18n.test.mjs', 'tests/.out/where.test.mjs', 'tests/.out/binary.test.mjs', 'tests/.out/palette.test.mjs', 'tests/.out/performance.test.mjs', 'tests/.out/redisValue.test.mjs'], { stdio: 'inherit' }).status ?? 1)
