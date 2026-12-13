#requires -Version 7.3
param([Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9一-龥][A-Za-z0-9一-龥_-]*$')][string]$Batch)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

function Assert-Success([string]$step) {
    if ($LASTEXITCODE -ne 0) { throw "$step 失败（$LASTEXITCODE）" }
}
function Get-SourceHash {
    $inputs = @('package.json','package-lock.json','index.html','vite.config.ts','tsconfig.json',
        'src-tauri/Cargo.toml','src-tauri/Cargo.lock','src-tauri/tauri.conf.json','src-tauri/build.rs',
        'src-tauri/installer-hooks.nsh','tools/version.mjs','tools/release-windows.ps1',
        'docs/使用说明.md','docs/Agent控制接口.md','tools/release/desktop-save-smoke.ts',
        'tools/release/desktop-agent-smoke.ts','tools/release/agent-built-in-fixture.ts')
    $paths = Get-ChildItem -LiteralPath @('src','src-tauri/src','src-tauri/icons','src-tauri/capabilities') -Recurse -File
    $inputs += $paths | ForEach-Object { [IO.Path]::GetRelativePath($root, $_.FullName) }
    $rows = $inputs | Sort-Object | ForEach-Object { "$_ $((Get-FileHash -LiteralPath $_).Hash)" }
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($rows -join [char]10)))
}

node tools/version.mjs
Assert-Success '版本校验'
$version = (Get-Content -Raw -Encoding utf8 package.json | ConvertFrom-Json).version
$output = Join-Path (Split-Path -Parent $root) '交付' $version $Batch
if (Test-Path -LiteralPath $output) { throw "批次已存在，请换一个批次名。$output" }
$target = if ($env:CARGO_TARGET_DIR) { [IO.Path]::GetFullPath($env:CARGO_TARGET_DIR, $root) } else { Join-Path $root 'src-tauri/target' }
$setup = "新版_{0}_x64-setup.exe" -f $version
$installer = Join-Path $target 'release/bundle/nsis' $setup
$programs = @('new-gsp.exe','new-gsp-agent.exe')
$zip = (Get-Command 7z.exe -CommandType Application).Source
$source = Get-SourceHash
npm.cmd run tauri -- build --bundles nsis
Assert-Success '构建'
& $zip t $installer
Assert-Success '安装包校验'
$listing = & $zip l -slt -ba $installer
Assert-Success '读取安装包'
$entries = $listing | Where-Object { $_ -match '^Path = ' } | ForEach-Object { $_.Substring(7) }
$plugins = 'System.dll','modern-wizard.bmp','nsDialogs.dll','nsis_tauri_utils.dll','StartMenu.dll','NSISdl.dll'
$allowed = $programs + 'uninstall.exe' + @($plugins | ForEach-Object { '$PLUGINSDIR\' + $_ })
if (Compare-Object $allowed $entries) { throw "安装包文件清单异常，请核对。$entries" }

# 从安装包提取并验收。保留本次产物，全部通过才复制到交付目录。
$stage = Join-Path $target 'release/verified' "$version-$Batch-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $stage | Out-Null
& $zip e $installer "-o$stage" @programs
Assert-Success '提取程序'
foreach ($name in $programs) {
    $item = Get-Item -LiteralPath (Join-Path $stage $name)
    if ($item.VersionInfo.ProductVersion -ne $version) { throw "$name 版本不一致" }
}
$exe = Join-Path $stage $programs[0]
node --import tsx tools/release/desktop-save-smoke.ts $exe
Assert-Success '桌面保存'
node --import tsx tools/release/desktop-agent-smoke.ts $exe
Assert-Success 'Agent 接口'
if ($source -ne (Get-SourceHash)) { throw '构建期间源文件变更，请重试' }
Copy-Item -LiteralPath $installer -Destination $stage
foreach ($name in '使用说明.md','Agent控制接口.md') {
    # 离线说明中将指向开发仓库的链接改为文字，保留公开网址。
    $doc = Get-Content -LiteralPath "docs/$name" -Raw -Encoding utf8
    $doc -replace '\[([^\]]+)\]\((?!https?://)([^)]+)\)', '$1（开发仓库 $2）' |
        Set-Content -NoNewline -Encoding utf8 -LiteralPath (Join-Path $stage $name)
}
$files = foreach ($name in @($setup) + $programs + '使用说明.md' + 'Agent控制接口.md') {
    $file = Get-Item -LiteralPath (Join-Path $stage $name)
    [ordered]@{ name=$name; bytes=$file.Length; sha256=(Get-FileHash -LiteralPath $file.FullName).Hash }
}
$manifest = [ordered]@{
    date=(Get-Date -Format 'yyyy-MM-dd'); version=$version; batch=$Batch; platform='Windows x64'
    sourceSha256=$source; files=$files; nsisEntries=$entries
    passed=@('NSIS 完整性及包内文件清单','主程序和 Agent 产品版本','包内程序桌面保存','包内程序 Agent CLI 和 MCP')
    untested=@('安装、升级与卸载','系统文件关联','原版互读')
}
$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $stage '构建清单.json') -Encoding utf8
New-Item -ItemType Directory -Path $output | Out-Null
foreach ($name in $files.name + '构建清单.json') {
    [IO.File]::Copy((Join-Path $stage $name), (Join-Path $output $name))
}
Write-Host "交付批次 $output"
