// 纯视图模型（shell.ts）与文案表（i18n.ts）之间的注入点：两者不能互相 import（循环引用），
// 由 i18n.ts 在加载时把双语名称注进来，shell.ts 只读。纯数据，无逻辑。

export interface ShellText {
  status: Record<'zh' | 'en', Record<string, string>>
  open: Record<'zh' | 'en', string>
}

let current: ShellText = { status: { zh: {}, en: {} }, open: { zh: '', en: '' } }

export function provideShellText(text: ShellText): void {
  current = text
}

export function shellText(): ShellText {
  return current
}
