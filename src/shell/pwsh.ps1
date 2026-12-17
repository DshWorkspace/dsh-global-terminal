# 沿用已加载的 PSReadLine 和用户编辑设置。只在顶层读取完一条命令后更新标题。
if (Test-Path Function:PSConsoleHostReadLine) {
    $global:DgtReadLine = $function:PSConsoleHostReadLine
    function global:PSConsoleHostReadLine {
        # ProviderPath 保留 WSL 共享路径，去掉 PowerShell 的 FileSystem:: 前缀。
        $directory = if ($PWD.Provider.Name -eq 'FileSystem') { $PWD.ProviderPath } else { '' }
        [Console]::Write("`e]2;dgt:idle:" + ($directory -replace '\p{Cc}', ' ') + "`a")
        $line = & $global:DgtReadLine
        if ($line) {
            [Console]::Write("`e]2;dgt:busy:" + ($line -replace '\p{Cc}', ' ') + "`a")
        }
        return $line
    }
}
