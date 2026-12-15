import { describe, expect, it } from 'vitest'
import { mergeOfficeManifest, officeArtifactNames } from './office-dist'

describe('office-dist（DSH Office 三平台产物与 latest.json 合并）', () => {
  it('生成规范三平台产物名', () => {
    expect(officeArtifactNames('1.18.0')).toEqual({
      windows: 'dsh-office_1.18.0_windows_amd64_setup.exe',
      macosDmg: 'dsh-office_1.18.0_macos_universal.dmg',
      macosZip: 'dsh-office_1.18.0_macos_universal.zip',
      linuxAppImage: 'dsh-office_1.18.0_linux_amd64.AppImage',
      linuxDeb: 'dsh-office_1.18.0_linux_amd64.deb'
    })
  })

  it('合入 office-* 新键时 Android 与遗留旧键旧字段逐项不变', () => {
    const nativeManifest = {
      android: { version_name: '1.17.0', version_code: 11700, sha256: 'aaa' },
      windows: { version: '1.17.0', file: 'dsh-anywhere_1.17.0_windows_amd64_installer.exe', sha256: 'bbb' },
      macos: { version: '1.17.0', file: 'dsh-anywhere_1.17.0_macos_universal.zip', sha256: 'ccc' }
    }
    const merged = mergeOfficeManifest(nativeManifest, {
      'office-windows': { version: '1.18.0', file: 'dsh-office_1.18.0_windows_amd64_setup.exe', sha256: '111' },
      'office-macos': { version: '1.18.0', file: 'dsh-office_1.18.0_macos_universal.zip', sha256: '222' },
      'office-linux': { version: '1.18.0', file: 'dsh-office_1.18.0_linux_amd64.AppImage', sha256: '333' }
    })
    expect(merged.android).toEqual(nativeManifest.android)
    expect(merged.windows).toEqual(nativeManifest.windows)
    expect(merged.macos).toEqual(nativeManifest.macos)
    expect(merged['office-windows']).toEqual({
      version: '1.18.0',
      file: 'dsh-office_1.18.0_windows_amd64_setup.exe',
      sha256: '111'
    })
    expect(merged['office-macos']).toEqual({
      version: '1.18.0',
      file: 'dsh-office_1.18.0_macos_universal.zip',
      sha256: '222'
    })
    expect(merged['office-linux']).toEqual({
      version: '1.18.0',
      file: 'dsh-office_1.18.0_linux_amd64.AppImage',
      sha256: '333'
    })
  })
})
