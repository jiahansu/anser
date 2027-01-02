# Installs anser-launcher for this account and lets it in on a hub. No administrator, nothing outside the folder of the account.
#   & ([scriptblock]::Create((irm https://github.com/jiahansu/anser/releases/latest/download/anser-launcher-install.ps1))) https://<hub>
# Remove it: anser-launcher uninstall
param([string]$Hub = '')

# Only .NET and what is in PowerShell itself: started from PowerShell 7, Windows' own finds the modules of that one, and not its own commands.
$ErrorActionPreference = 'Stop'
$Files = 'https://github.com/jiahansu/anser/releases/latest/download'

function Get-ReleaseFile([string]$Name, [string]$To) {
    # ANSER_LAUNCHER_FILES: a folder with the files of a release, to try one.
    if ($env:ANSER_LAUNCHER_FILES) { [IO.File]::Copy([IO.Path]::Combine($env:ANSER_LAUNCHER_FILES, $Name), $To) }
    else { [Net.WebClient]::new().DownloadFile("$Files/$Name", $To) }
}

function Install-Launcher([string]$Hub) {
    $how = 'Node.js 24 or newer is needed: winget install OpenJS.NodeJS.LTS, or https://nodejs.org. Then open a new terminal and run this again.'
    $node = @(Get-Command node -CommandType Application -ErrorAction SilentlyContinue)[0]
    if (-not $node) { throw $how }
    $major = [int](& $node.Source -p 'process.versions.node.split(String.fromCharCode(46))[0]')
    if ($major -lt 24) { throw "This is Node.js $major. $how" }

    $work = [IO.Path]::Combine([IO.Path]::GetTempPath(), "anser-launcher-$([Guid]::NewGuid())")
    $null = [IO.Directory]::CreateDirectory($work)
    try {
        $archive = [IO.Path]::Combine($work, 'anser-launcher.tar.gz')
        $sums = [IO.Path]::Combine($work, 'sums')
        Get-ReleaseFile 'anser-launcher.tar.gz' $archive
        Get-ReleaseFile 'anser-launcher.sha256' $sums
        $sum = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($archive))).Replace('-', '').ToLowerInvariant()
        if (-not ([IO.File]::ReadAllLines($sums) -match "^$sum [ *]anser-launcher\.tar\.gz$")) {
            throw 'anser-launcher.tar.gz is not the file that anser-launcher.sha256 names. Nothing was installed.'
        }
        & ([IO.Path]::Combine($env:SystemRoot, 'System32\tar.exe')) -xzf $archive -C $work
        if ($LASTEXITCODE) { throw 'The archive could not be unpacked.' }
        & $node.Source ([IO.Path]::Combine($work, 'anser-launcher\anser-launcher.mjs')) install
        if ($LASTEXITCODE) { throw 'It could not be put into its place.' }
    }
    finally {
        # A scanner may still read in it.
        foreach ($round in 1..25) {
            try { [IO.Directory]::Delete($work, $true); break }
            catch { if ($round -eq 25) { [Console]::Error.WriteLine("Not taken away: $work") } else { [Threading.Thread]::Sleep(200) } }
        }
    }

    $root = if ($env:ANSER_LAUNCHER_HOME) { $env:ANSER_LAUNCHER_HOME } else { [IO.Path]::Combine($env:LOCALAPPDATA, 'anser-launcher') }
    # For this terminal; the program has put it down for the next ones.
    $bin = [IO.Path]::Combine($root, 'bin')
    if (($env:Path -split ';') -notcontains $bin) { $env:Path = "$env:Path;$bin" }

    $app = [IO.Path]::Combine($root, 'app\anser-launcher.mjs')
    # An agent has no terminal to be asked at, and hands the last line to its user.
    if ($Hub -and -not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected) { & $node.Source $app setup $Hub }
    elseif ($Hub) { & $node.Source $app next $Hub }
    else { & $node.Source $app next }
}

Install-Launcher $Hub
