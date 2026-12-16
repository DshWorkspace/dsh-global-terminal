# 沿用已加载的 PSReadLine 和用户编辑设置。只在顶层读取完一条命令后更新标题。
if (Test-Path Function:PSConsoleHostReadLine) {
    $global:DgtReadLine = $function:PSConsoleHostReadLine
    function global:PSConsoleHostReadLine {
        [Console]::Write("`e]2;dgt:`a")
        $line = & $global:DgtReadLine
        if ($line) {
            [Console]::Write("`e]2;dgt:" + ($line -replace '\p{Cc}', ' ') + "`a")
        }
        return $line
    }
}
