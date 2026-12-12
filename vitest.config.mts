import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'scripts/**/*.test.mts'],
    coverage: {
      provider: 'v8',
      // .tsx 与 .ts 同样计入行覆盖率门槛（frontend-dependencies/renderer-ui-framework-preact）。
      include: ['src/**/*.ts', 'src/**/*.tsx', 'scripts/**/*.mts'],
      // 入口文件只做装配，按 Go 版排除 main.go 的惯例排除。
      exclude: ['src/main/index.ts', 'scripts/flip-fuses.mts', '**/*.test.ts', '**/*.test.tsx', '**/*.test.mts'],
      reporter: ['text'],
      thresholds: { lines: 80 }
    }
  }
})
