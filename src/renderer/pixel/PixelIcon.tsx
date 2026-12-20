// 8×8 像素图标（electron-office-hud-skin，design 决策 icon-buttons-pixel-svg）：
// 内联 SVG 像素块，shape-rendering=crispEdges 保持像素风，fill=currentColor 随主题着色，不引入新资产或依赖。
// 图标对读屏与焦点隐藏：可读名称由所在按钮的 aria-label 给出，图标本身不承载语义。

export type PixelIconName =
  | 'search'
  | 'needsyou'
  | 'bots'
  | 'agents'
  | 'memory'
  | 'browser'
  | 'settings'
  | 'offline'
  | 'sound'
  | 'dialog'
  | 'house'
  | 'question'
  | 'approval'
  | 'secret'
  | 'connector'
  | 'learning'
  | 'heart'

/** 8 行 × 8 列的像素图案：# 为填充，. 为空。 */
const PATTERNS: Record<PixelIconName, readonly string[]> = {
  // 放大镜
  search: ['.####...', '#....#..', '#....#..', '#....#..', '#....#..', '.####...', '.....##.', '......##'],
  // 铃铛（需要你）
  needsyou: ['...##...', '..####..', '.######.', '.######.', '.######.', '########', '...##...', '..####..'],
  // 机器人头
  bots: ['........', '.######.', '#......#', '#.#..#.#', '#......#', '.######.', '...##...', '..#..#..'],
  // 人形（Agent）
  agents: ['...##...', '...##...', '..####..', '.#.##.#.', '...##...', '..#..#..', '..#..#..', '..#..#..'],
  // 抽屉柜（记忆）
  memory: ['.######.', '#......#', '#.####.#', '#......#', '#.####.#', '#......#', '.######.', '........'],
  // 地球（浏览器）
  browser: ['.######.', '#.#..#.#', '#......#', '#..##..#', '#......#', '#.#..#.#', '#..##..#', '.######.'],
  // 齿轮（设置）
  settings: ['.#.##.#.', '..####..', '.######.', '###..###', '###..###', '.######.', '..####..', '.#.##.#.'],
  // 下载到托盘（离线与缓存）
  offline: ['...##...', '..####..', '.######.', '...##...', '...##...', '.#.##.#.', '.######.', '........'],
  // 喇叭（声音）
  sound: ['...#....', '..##....', '.###....', '#####...', '#####...', '.###....', '..##....', '...#....'],
  // 对话气泡（聊天对话框，electron-office-fullscreen-scene）
  dialog: ['.######.', '#......#', '#......#', '#......#', '.######.', '..##....', '.#......', '........'],
  // 房顶与墙（建筑招牌，electron-office-fullscreen-scene）
  house: ['...##...', '..####..', '.######.', '########', '.##..##.', '.##..##.', '.##..##.', '........'],
  // 问号（待处理种类：提问，pixel-town-bulletin-board）
  question: ['.####...', '##..##..', '....##..', '...##...', '..##....', '..##....', '........', '..##....'],
  // 方框里的对勾（待处理种类：工具审批）
  approval: ['########', '#......#', '#....#.#', '#...#..#', '#..#...#', '##.....#', '########', '........'],
  // 钥匙（待处理种类：密钥请求）
  secret: ['.###....', '#...#...', '#...#...', '.###....', '..#.##..', '..#.##..', '..####..', '........'],
  // 双脚插头与线（待处理种类：连接器请求）
  connector: ['#...#...', '#...#...', '.###....', '.###....', '..#.....', '..#.....', '..#.....', '........'],
  // 摊开的书（待处理种类：学习审批）
  learning: ['........', '.##..##.', '#..##..#', '#..##..#', '#..##..#', '#.####.#', '########', '........'],
  // 像素心（pixel-town-friendship：村民好感度心数）
  heart: ['.##..##.', '########', '########', '########', '.######.', '..####..', '...##...', '........']
}

export const PIXEL_ICON_NAMES: readonly PixelIconName[] = [
  'search',
  'needsyou',
  'bots',
  'agents',
  'memory',
  'browser',
  'settings',
  'offline',
  'sound',
  'dialog',
  'house',
  'question',
  'approval',
  'secret',
  'connector',
  'learning',
  'heart'
]

export interface PixelIconProps {
  name: PixelIconName
}

/** 渲染一个 8×8 像素图标；未知名渲染空图（不抛错），可读名称由外层按钮提供。 */
export function PixelIcon({ name }: PixelIconProps): preact.JSX.Element {
  const rows = PATTERNS[name] ?? []
  const rects: preact.JSX.Element[] = []
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === '#') rects.push(<rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} />)
    }
  })
  return (
    <svg class="pixel-icon" viewBox="0 0 8 8" width="16" height="16" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true" focusable="false">
      {rects}
    </svg>
  )
}
