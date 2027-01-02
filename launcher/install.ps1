# Installs anser-launcher for this account and lets it in on a hub. No administrator, nothing outside the folder of the account.
#   & ([scriptblock]::Create((irm https://<hub>/launcher/install.ps1))) https://<hub>
# The program comes from that hub. With -FromGitHub behind the address it comes from the latest release there, now and at each update.
# Remove it: anser-launcher uninstall
param([string]$Hub = '', [switch]$FromGitHub)

# Only .NET and what is in PowerShell itself: started from PowerShell 7, Windows' own finds the modules of that one, and not its own commands.
$ErrorActionPreference = 'Stop'
$GitHub = 'https://github.com/jiahansu/anser/releases/latest/download'

function Get-ReleaseFile([string]$From, [string]$Name, [string]$To) {
    $request = [Net.WebRequest]::Create("$From/$Name")
    $request.UserAgent = 'anser-launcher'
    # A hub gives them itself, GitHub sends on to where they lie.
    $request.AllowAutoRedirect = $From -eq $GitHub
    $response = $request.GetResponse()
    try {
        $file = [IO.File]::Create($To)
        try { $response.GetResponseStream().CopyTo($file) } finally { $file.Dispose() }
    }
    finally { $response.Close() }
}

function Install-Launcher([string]$Hub, [bool]$FromGitHub) {
    $Hub = $Hub.TrimEnd('/')
    $uri = $null
    if (-not $Hub) { throw 'Which hub? Put its address behind the command: https://<your hub>' }
    # https, but for a hub on this very computer.
    $right = [Uri]::TryCreate($Hub, [UriKind]::Absolute, [ref]$uri) -and -not ($uri.UserInfo + $uri.Query + $uri.Fragment) -and
        ($uri.Scheme -eq 'https' -or ($uri.Scheme -eq 'http' -and @('localhost', '127.0.0.1', '[::1]') -contains $uri.Host))
    if (-not $right) { throw "The address of a hub begins with https://, and nothing stands behind it: $Hub" }
    $site = if ($FromGitHub) { 'GitHub' } else { $Hub }
    $files = if ($FromGitHub) { $GitHub } else { "$Hub/launcher" }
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
        try { Get-ReleaseFile $files 'anser-launcher.sha256' $sums }
        catch { throw "$site cannot be reached, or has no launcher to give. Nothing was installed. $($_.Exception.Message)" }
        # An older hub answers with its page, whatever it is asked for.
        $named = @([IO.File]::ReadAllLines($sums) -match '^[0-9a-f]{64} [ *]anser-launcher\.tar\.gz$')
        if (-not $named) { throw "$site has no launcher to give yet: it is of an older version. Nothing was installed." }
        Get-ReleaseFile $files 'anser-launcher.tar.gz' $archive
        $sum = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($archive))).Replace('-', '').ToLowerInvariant()
        if ($named[0].Substring(0, 64) -ne $sum) { throw 'anser-launcher.tar.gz is not the file that anser-launcher.sha256 names. Nothing was installed.' }
        # By its bare name: tar knows only the letters of the system's code page.
        $tar = [Diagnostics.ProcessStartInfo]::new([IO.Path]::Combine($env:SystemRoot, 'System32\tar.exe'), '-xzf anser-launcher.tar.gz')
        $tar.WorkingDirectory = $work
        $tar.UseShellExecute = $false
        $ran = [Diagnostics.Process]::Start($tar)
        $ran.WaitForExit()
        if ($ran.ExitCode) { throw 'The archive could not be unpacked.' }
        $more = if ($FromGitHub) { @('--from-github') } else { @() }
        & $node.Source ([IO.Path]::Combine($work, 'anser-launcher\anser-launcher.mjs')) install @more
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
    if (-not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected) { & $node.Source $app setup $Hub }
    else { & $node.Source $app next $Hub }
}

Install-Launcher $Hub $FromGitHub
