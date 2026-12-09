#requires -Version 7.0
param(
    [Parameter(Mandatory)] [string] $Cli,
    [Parameter(Mandatory)] [string] $OutputPath,
    [string] $Instance
)

$ErrorActionPreference = 'Stop'
function Invoke-GspCommand([string[]] $Arguments, [string] $Json) {
    $encoding = [Text.UTF8Encoding]::new($false, $true)
    $start = [Diagnostics.ProcessStartInfo]::new($Cli)
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardInputEncoding = $encoding
    $start.StandardOutputEncoding = $encoding
    $start.StandardErrorEncoding = $encoding
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::Start($start)
    try {
        $answer = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        if ($Json) { $process.StandardInput.Write($Json) }
        $process.StandardInput.Close()
        $process.WaitForExit()
        $result = $answer.GetAwaiter().GetResult() | ConvertFrom-Json
        if ($process.ExitCode -eq 2 -and $result.result.state) { return $result.result }
        if (!$result.ok) { throw ($result.error | ConvertTo-Json -Depth 6 -Compress) }
        if ($process.ExitCode -ne 0) { throw $errors.GetAwaiter().GetResult() }
        return $result.result
    } finally { $process.Dispose() }
}

function Invoke-GspAgent([string] $Method, [hashtable] $Parameters) {
    $json = ConvertTo-Json -InputObject $Parameters -Depth 12 -Compress
    return Invoke-GspCommand @('call', $Instance, $Method, '-') $json
}

if (!$Instance) {
    $discovery = Invoke-GspCommand @('instances')
    if ($discovery.items.Count -ne 1) { throw '请启动新版，或用 -Instance 指定要连接的实例。' }
    $Instance = $discovery.items[0].instance
}

$target = Invoke-GspAgent new @{}
$edit = Invoke-GspAgent acquire @{ document = $target.document }
$file = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
try {
    $result = Invoke-GspAgent execute @{
        document = $target.document; lease = $edit.lease; id = [guid]::NewGuid().ToString()
        exports = @('O', '圆')
        groups = @(
            @{
                label = '绘制三角形'; steps = @(
                    @{ tool = 'point'; as = 'A'; args = @{ x = 190; y = 110 } }
                    @{ tool = 'point'; as = 'B'; args = @{ x = 380; y = 270 } }
                    @{ tool = 'point'; as = 'C'; args = @{ x = 100; y = 310 } }
                    @{ tool = 'seg'; as = 'AB'; args = @{ a = '$A'; b = '$B' } }
                    @{ tool = 'seg'; as = 'AC'; args = @{ a = '$A'; b = '$C' } }
                    @{ tool = 'seg'; args = @{ a = '$B'; b = '$C' } }
                )
            }
            @{
                label = '构造外接圆'; steps = @(
                    @{ tool = 'midpoint'; as = 'M'; args = @{ segment = '$AB' } }
                    @{ tool = 'midpoint'; as = 'N'; args = @{ segment = '$AC' } }
                    @{ tool = 'perp'; as = 'p'; args = @{ point = '$M'; line = '$AB' } }
                    @{ tool = 'perp'; as = 'q'; args = @{ point = '$N'; line = '$AC' } }
                    @{ tool = 'intersection'; as = 'O'; args = @{ a = '$p'; b = '$q' } }
                    @{ tool = 'circle'; as = '圆'; args = @{ center = '$O'; point = '$A' } }
                    @{ tool = 'label'; args = @{ object = '$O'; label = 'O' } }
                    @{ tool = 'hide'; args = @{ objects = @('$p', '$q', '$M', '$N'); hidden = $true } }
                )
            }
            @{ label = '另存课件'; steps = @(@{ tool = 'save'; args = @{ path = $file } }) }
        )
    }
    $result | ConvertTo-Json -Depth 8
    if ($result.state -ne 'succeeded') { exit 1 }
} finally {
    Invoke-GspAgent release @{ document = $target.document; lease = $edit.lease } | Out-Null
}
