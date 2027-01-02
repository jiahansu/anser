# Installs anser-launcher for this account and lets it in on a hub. No administrator, nothing outside the folder of the account.
#   & ([scriptblock]::Create((irm https://github.com/jiahansu/anser/releases/latest/download/anser-launcher-install.ps1))) https://<hub>
# Remove it: anser-launcher uninstall
param([string]$Hub = '')

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Files = 'https://github.com/jiahansu/anser/releases/latest/download'

function Get-ReleaseFile([string]$Name, [string]$To) {
    # ANSER_LAUNCHER_FILES: a folder with the files of a release, to try one.
    if ($env:ANSER_LAUNCHER_FILES) { Copy-Item (Join-Path $env:ANSER_LAUNCHER_FILES $Name) $To }
    else { Invoke-WebRequest -UseBasicParsing -OutFile $To "$Files/$Name" }
}

function Install-Launcher([string]$Hub) {
    $how = 'Node.js 24 or newer is needed: winget install OpenJS.NodeJS.LTS, or https://nodejs.org. Then open a new terminal and run this again.'
    $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $node) { throw $how }
    $major = [int](& $node.Source -p 'process.versions.node.split(String.fromCharCode(46))[0]')
    if ($major -lt 24) { throw "This is Node.js $major. $how" }

    $work = Join-Path ([IO.Path]::GetTempPath()) "anser-launcher-$([Guid]::NewGuid())"
    $null = New-Item -ItemType Directory $work
    try {
        $archive = Join-Path $work 'anser-launcher.tar.gz'
        $sums = Join-Path $work 'sums'
        Get-ReleaseFile 'anser-launcher.tar.gz' $archive
        Get-ReleaseFile 'anser-launcher.sha256' $sums
        $sum = (Get-FileHash -Algorithm SHA256 $archive).Hash.ToLowerInvariant()
        if (-not (Get-Content $sums | Where-Object { $_ -match "^$sum [ *]anser-launcher\.tar\.gz$" })) {
            throw 'anser-launcher.tar.gz is not the file that anser-launcher.sha256 names. Nothing was installed.'
        }
        & (Join-Path $env:SystemRoot 'System32\tar.exe') -xzf $archive -C $work
        if ($LASTEXITCODE) { throw 'The archive could not be unpacked.' }
        & $node.Source (Join-Path $work 'anser-launcher\anser-launcher.mjs') install
        if ($LASTEXITCODE) { throw 'It could not be put into its place.' }
    }
    finally { Remove-Item -Recurse -Force $work }

    $bin = Join-Path $env:LOCALAPPDATA 'anser-launcher\bin'
    $path = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($path -split ';') -notcontains $bin) { [Environment]::SetEnvironmentVariable('Path', "$($path.TrimEnd(';'));$bin", 'User') }
    if (($env:Path -split ';') -notcontains $bin) { $env:Path = "$env:Path;$bin" }

    $app = Join-Path $env:LOCALAPPDATA 'anser-launcher\app\anser-launcher.mjs'
    # An agent has no terminal to be asked at, and hands the last line to its user.
    if ($Hub -and -not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected) { & $node.Source $app setup $Hub }
    elseif ($Hub) { & $node.Source $app next $Hub }
    else { & $node.Source $app next }
}

Install-Launcher $Hub
