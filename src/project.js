/** 仅在展开或新建时读取当前项目，浏览历史或切换工作区不会影响既有 shell。 */
export function currentProject(ctx) {
  const { ids, byId } = ctx.sessions.list.getSnapshot()
  const id = ids.find(id => byId[id]?.retainedBy?.mainView > 0)
  if (id === undefined) return
  const workspace = ctx.workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(id))
  // 主目录变更会先到达环境列表。与 DSH 新建会话一致，环境尚未到达或旧宿主没有该列表时用工作区路径。
  const environment = workspace && ctx.workspaces.environments?.getSnapshot()
    .find(item => item.environmentId === workspace.defaultEnvironmentId)
  return environment?.resources[0]?.path ?? workspace?.path ?? byId[id]?.cwd
}
