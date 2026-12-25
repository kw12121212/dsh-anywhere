import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import { readHomeRoots } from './scripts/home-roots.mts'
import { readPackageVersion } from './scripts/package-version.mts'

export default defineConfig({
  main: {
    define: {
      // 版本号构建期注入（packaging/package-version-single-source）：唯一登记处是
      // package.json 的 version，define 与 electron-builder 元数据读取同一文件。
      __APP_VERSION__: JSON.stringify(readPackageVersion(resolve(__dirname, 'package.json'))),
      // 家里根证书构建期注入，与 Android 用同一个文件；没有时绑定功能不可用
      __HOME_ROOTS__: JSON.stringify(readHomeRoots())
    },
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') }
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        // pixel 为像素办公室开发期入口的专用 preload（pixel-renderer-preload-separate）。
        input: { index: resolve(__dirname, 'src/preload/index.ts'), pixel: resolve(__dirname, 'src/preload/pixel.ts') }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: {
        // pixel.html 只由开发期门控加载（pixel-dev-entry-gated），打包产物的主窗口不会打开它。
        input: { index: resolve(__dirname, 'src/renderer/index.html'), pixel: resolve(__dirname, 'src/renderer/pixel.html') }
      }
    }
  }
})
