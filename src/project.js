export function mainSession(ctx) {
  const { ids, byId } = ctx.sessions.list.getSnapshot()
  return ids.find(id => byId[id]?.retainedBy?.mainView > 0)
}

/** 导航同步交接时新旧会话可同时持有 mainView。只报告最终 ID，忽略标题、进度等刷新。 */
export function watchSession(ctx, changed) {
  let previous = mainSession(ctx)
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
      if (id === previous) return
      previous = id
      // DSH 可能晚于终端完成页面恢复。第一个主视图只能恢复已有记录。
      changed(id, initial)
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
  const workspace = ctx.workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(id))
  // 主目录变更会先到达环境列表。与 DSH 新建会话一致，环境尚未到达或旧宿主没有该列表时用工作区路径。
  const environment = workspace && ctx.workspaces.environments?.getSnapshot()
    .find(item => item.environmentId === workspace.defaultEnvironmentId)
  return environment?.resources[0]?.path ?? workspace?.path ?? ctx.sessions.list.getSnapshot().byId[id]?.cwd
}
