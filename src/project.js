import { listedWorkingDirectory } from '@deepseek-ai/dsh-util-workspace-path'

export function mainSession(ctx) {
  const { ids, byId } = ctx.sessions.list.getSnapshot()
  return ids.find(id => byId[id]?.retainedBy?.mainView > 0)
}

/** DSH 原生会话通过投影更新工作目录，其他来源也可以直接更新列表中的 cwd。 */
export function sessionCwd(ctx, id) {
  if (id !== undefined) return listedWorkingDirectory(ctx.sessions.list.getSnapshot(), id)
}

/** 导航时新旧会话可同时持有 mainView。合并同步通知，只跟随最终会话及其工作目录。 */
export function watchSession(ctx, changed) {
  let previous = mainSession(ctx)
  let directory = sessionCwd(ctx, previous)
  let initial = previous === undefined
  let scheduled = false
  let disposed = false
  const unsubscribe = ctx.sessions.list.subscribe(() => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (disposed) return
      const id = mainSession(ctx)
      const cwd = sessionCwd(ctx, id)
      // 移动会话保留 ID。仅调整归属或首次补齐目录时，保留原绑定。
      const moved = id === previous && directory && cwd && directory !== cwd
      if (id === previous && !moved) {
        directory ??= cwd
        return
      }
      previous = id
      directory = cwd
      // DSH 可能晚于终端完成页面恢复。第一个主视图只能恢复已有记录。
      changed(id, initial, moved ? cwd : undefined)
      initial = false
    })
  })
  return () => {
    disposed = true
    unsubscribe()
  }
}

/** 只在需要匹配或新建时查目录，项目设置变化不触发跟随。 */
export function currentProject(ctx, id = mainSession(ctx)) {
  if (id === undefined) return
  const list = ctx.sessions.list.getSnapshot()
  const cwd = listedWorkingDirectory(list, id)
  // 后台移动或收起后再展开时没有切换事件可用。会话已离开创建目录时，不能再匹配原工作区。
  if (cwd !== list.byId[id]?.cwd) return cwd
  const workspace = ctx.workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(id))
  // 主目录变更会先到达环境列表。与 DSH 新建会话一致，环境尚未到达或旧宿主没有该列表时用工作区路径。
  const environment = workspace && ctx.workspaces.environments?.getSnapshot()
    .find(item => item.environmentId === workspace.defaultEnvironmentId)
  return environment?.resources[0]?.path ?? workspace?.path ?? cwd
}
