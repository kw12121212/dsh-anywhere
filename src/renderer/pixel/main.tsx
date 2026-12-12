import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { ConnectionSnapshot } from '../../main/dsbot/connection'
import { StatusPanel } from './StatusPanel'
import { langFrom } from './status'
import type { Action } from './status'

const INITIAL: ConnectionSnapshot = {
  status: 'connecting',
  capabilityMode: 'legacy',
  versionHint: null,
  counts: { bots: null, rooms: null, sections: null, agents: null },
  revision: null,
  lastEventAt: null
}

export function App() {
  const [snapshot, setSnapshot] = useState<ConnectionSnapshot>(INITIAL)
  const lang = langFrom(navigator.language)
  useEffect(() => {
    window.dshPixel.onSnapshot(setSnapshot)
    void window.dshPixel.getSnapshot().then(setSnapshot)
  }, [])
  const onAction = (action: Action): void => {
    void (action === 'retry' ? window.dshPixel.retry() : window.dshPixel.openSettings())
  }
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'
  return <StatusPanel snapshot={snapshot} lang={lang} onAction={onAction} />
}

const root = document.getElementById('pixel-root')
if (root !== null) {
  render(<App />, root)
}
