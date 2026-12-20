import { SHELL_STRINGS } from './i18n'
import type { Lang } from './status'
import { nextProject, projectProgress, unlockedProjects, type TownProject } from './town-development'

/**
 * 社区告示浮层（pixel-town-development）：广场社区告示牌打开——显示全镇累计完成任务数、已完成项目（名称与门槛）与下一个
 * 未解锁项目的进度条（原生 progressbar 角色 + 可见「当前累计 / 门槛」文字）；全部解锁显示全完成，项目表为空只显示空态。
 * 只读：不调用任何端点、不写存储，解锁全部由传入的账本累计数推导；只读宿主照常查看。关闭 / Escape / 焦点回焦沿用像素面板既有机制。
 */
export interface TownProjectsPanelProps {
  lang: Lang
  projects: readonly TownProject[]
  totalCompleted: number
  onClose: () => void
}

export function TownProjectsPanel({ lang, projects, totalCompleted, onClose }: TownProjectsPanelProps): preact.JSX.Element {
  const s = SHELL_STRINGS[lang]
  // 焦点进入（打开时聚焦面板首个可聚焦元素）、Escape 关闭与焦点回焦都沿用 Shell 的像素面板通用机制，面板自己不管焦点
  const unlocked = unlockedProjects(projects, totalCompleted)
  const next = nextProject(projects, totalCompleted)
  const progress = next === null ? null : projectProgress(next, totalCompleted)
  const percent = progress === null || progress.threshold === 0 ? 0 : Math.round((progress.current / progress.threshold) * 100)
  return (
    <section class="pixel-panel pixel-projects" role="dialog" aria-label={s.projectsTitle} data-testid="projects-panel">
      <header class="pixel-projects__header">
        <h2>{s.projectsTitle}</h2>
        <button type="button" class="pixel-projects__close" data-testid="projects-close" aria-label={s.projectsClose} onClick={onClose}>
          ×
        </button>
      </header>
      <p class="pixel-projects__total" data-testid="projects-total">
        {s.projectsTotal(totalCompleted)}
      </p>
      <section class="pixel-projects__completed" data-testid="projects-completed" aria-label={s.projectsCompletedHeading}>
        <h3>{s.projectsCompletedHeading}</h3>
        {unlocked.length === 0 ? (
          <p class="pixel-projects__empty" data-testid="projects-empty">
            {s.projectsEmpty}
          </p>
        ) : (
          <ul>
            {unlocked.map((project) => (
              <li key={project.id} data-testid="projects-completed-item" data-project-id={project.id}>
                {(SHELL_STRINGS[lang] as unknown as Record<string, string>)[project.nameKey]} · {s.projectsThreshold(project.threshold)}
              </li>
            ))}
          </ul>
        )}
      </section>
      {next !== null && progress !== null && (
        <section class="pixel-projects__next" data-testid="projects-next" data-project-id={next.id}>
          <h3>{s.projectsNextHeading}</h3>
          <p class="pixel-projects__next-name">{(SHELL_STRINGS[lang] as unknown as Record<string, string>)[next.nameKey]}</p>
          <div
            class="pixel-projects__bar"
            role="progressbar"
            data-testid="projects-progress"
            aria-label={s.projectsProgressAria((SHELL_STRINGS[lang] as unknown as Record<string, string>)[next.nameKey] ?? next.nameKey)}
            aria-valuemin={0}
            aria-valuemax={progress.threshold}
            aria-valuenow={progress.current}
          >
            <div class="pixel-projects__bar-fill" style={`width:${percent}%`} />
          </div>
          <p class="pixel-projects__progress-text" data-testid="projects-progress-text">
            {s.projectsProgressText(progress.current, progress.threshold)}
          </p>
        </section>
      )}
      {projects.length > 0 && next === null && (
        <p class="pixel-projects__all-done" data-testid="projects-all-done">
          {s.projectsAllDone}
        </p>
      )}
      {/* 本机推算说明（pixel-town-friendship）：累计数、项目进度与村民好感度都只来自本机账本 */}
      <p class="pixel-projects__note" data-testid="projects-local-note">
        {s.growthLocalNote}
      </p>
    </section>
  )
}
