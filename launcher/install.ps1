# Installs anser-launcher for this account and lets it in on a hub. No administrator, nothing outside the folder of the account.
#   & ([scriptblock]::Create((irm https://<hub>/launcher/install.ps1))) https://<hub>
# The program comes from that hub. With -FromGitHub behind the address it comes from the latest release there, now and at each update.
# Its language is that of the system; -Language zh-TW | zh-CN | en names another.
# Remove it: anser-launcher uninstall
param([string]$Hub = '', [switch]$FromGitHub, [string]$Language = '')

# Only .NET and what is in PowerShell itself: started from PowerShell 7, Windows' own finds the modules of that one, and not its own commands.
$ErrorActionPreference = 'Stop'
$GitHub = 'https://github.com/jiahansu/anser/releases/latest/download'

# Chinese stands here as \uXXXX only: PowerShell 5.1 may read what it downloads in other letters.
function Select-Text([string]$Language, [string]$English, [string]$Traditional, [string]$Simplified) {
    $(switch ($Language) { 'zh-TW' { [regex]::Unescape($Traditional) } 'zh-CN' { [regex]::Unescape($Simplified) } default { $English } }) -f $args
}

# As lib/language.mjs finds it.
function Get-Language {
    if ([Console]::IsOutputRedirected) { return 'en' }
    switch -Regex ([Globalization.CultureInfo]::CurrentCulture.Name) {
        '^zh\b.*-Hans' { return 'zh-CN' }
        '^zh-(.*-)?(Hant|TW|HK|MO)' { return 'zh-TW' }
        '^zh\b' { return 'zh-CN' }
    }
    'en'
}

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

function Install-Launcher([string]$Hub, [bool]$FromGitHub, [string]$Language) {
    # -contains takes zh-tw as well, the program does not.
    foreach ($one in 'auto', 'zh-TW', 'zh-CN', 'en') { if ($one -eq $Language) { $Language = $one } }
    $Speaks = if (@('zh-TW', 'zh-CN', 'en') -contains $Language) { $Language } else { Get-Language }
    if (@('', 'auto', 'zh-TW', 'zh-CN', 'en') -notcontains $Language) { throw (Select-Text $Speaks '-Language takes one of these: auto, zh-TW, zh-CN, en' '-Language \u5f8c\u9762\u8981\u52a0\u5176\u4e2d\u4e00\u500b\uff1aauto\u3001zh-TW\u3001zh-CN\u3001en' '-Language \u540e\u9762\u8981\u52a0\u5176\u4e2d\u4e00\u4e2a\uff1aauto\u3001zh-TW\u3001zh-CN\u3001en') }
    $Hub = $Hub.TrimEnd('/')
    $uri = $null
    if (-not $Hub) { throw (Select-Text $Speaks 'Which hub? Put its address behind the command: https://<your hub>' '\u8981\u9023\u4e0a\u54ea\u500b\u96c1\u66f8\uff1f\u8acb\u628a\u7db2\u5740\u52a0\u5728\u6307\u4ee4\u5f8c\u9762\uff1ahttps://<\u4f60\u7684\u96c1\u66f8>' '\u8981\u8fde\u4e0a\u54ea\u4e2a\u96c1\u4e66\uff1f\u8bf7\u628a\u7f51\u5740\u52a0\u5728\u547d\u4ee4\u540e\u9762\uff1ahttps://<\u4f60\u7684\u96c1\u4e66>') }
    # https, but for a hub on this very computer.
    $right = [Uri]::TryCreate($Hub, [UriKind]::Absolute, [ref]$uri) -and -not ($uri.UserInfo + $uri.Query + $uri.Fragment) -and
        ($uri.Scheme -eq 'https' -or ($uri.Scheme -eq 'http' -and @('localhost', '127.0.0.1', '[::1]') -contains $uri.Host))
    if (-not $right) { throw (Select-Text $Speaks 'The address of a hub begins with https://, and nothing stands behind it: {0}' '\u96c1\u66f8\u7684\u7db2\u5740\u8981\u7528 https:// \u958b\u982d\uff0c\u5f8c\u9762\u4e0d\u8981\u52a0\u5225\u7684\uff1a{0}' '\u96c1\u4e66\u7684\u7f51\u5740\u8981\u4ee5 https:// \u5f00\u5934\uff0c\u540e\u9762\u4e0d\u8981\u52a0\u5176\u4ed6\u5185\u5bb9\uff1a{0}' $Hub) }
    $site = if ($FromGitHub) { 'GitHub' } else { $Hub }
    $files = if ($FromGitHub) { $GitHub } else { "$Hub/launcher" }
    $how = (Select-Text $Speaks 'Node.js 24 or newer is needed: {0}. Then open a new terminal and run this again.' '\u9700\u8981 Node.js 24 \u4ee5\u4e0a\u7684\u7248\u672c\uff1a{0}\u3002\u5b89\u88dd\u5f8c\u8acb\u6253\u958b\u65b0\u7684\u7d42\u7aef\u6a5f\uff0c\u518d\u57f7\u884c\u4e00\u6b21\u3002' '\u9700\u8981 Node.js 24 \u6216\u66f4\u9ad8\u7248\u672c\uff1a{0}\u3002\u5b89\u88c5\u540e\u8bf7\u6253\u5f00\u65b0\u7684\u7ec8\u7aef\uff0c\u518d\u8fd0\u884c\u4e00\u6b21\u3002' 'winget install OpenJS.NodeJS.LTS (https://nodejs.org)')
    $node = @(Get-Command node -CommandType Application -ErrorAction SilentlyContinue)[0]
    if (-not $node) { throw $how }
    $major = [int](& $node.Source -p 'process.versions.node.split(String.fromCharCode(46))[0]')
    if ($major -lt 24) { throw (Select-Text $Speaks 'This is Node.js {0}. {1}' '\u9019\u88e1\u662f Node.js {0}\u3002{1}' '\u8fd9\u91cc\u662f Node.js {0}\u3002{1}' $major $how) }

    $work = [IO.Path]::Combine([IO.Path]::GetTempPath(), "anser-launcher-$([Guid]::NewGuid())")
    $null = [IO.Directory]::CreateDirectory($work)
    try {
        $archive = [IO.Path]::Combine($work, 'anser-launcher.tar.gz')
        $sums = [IO.Path]::Combine($work, 'sums')
        try { Get-ReleaseFile $files 'anser-launcher.sha256' $sums }
        catch { throw (Select-Text $Speaks '{0} cannot be reached, or has no launcher to give. Nothing was installed. {1}' '\u9023\u4e0d\u5230 {0}\uff0c\u6216\u5b83\u6c92\u6709\u555f\u52d5\u5668\u53ef\u4ee5\u4e0b\u8f09\u3002\u6c92\u6709\u5b89\u88dd\u4efb\u4f55\u6771\u897f\u3002{1}' '\u65e0\u6cd5\u8fde\u63a5 {0}\uff0c\u6216\u5b83\u6ca1\u6709\u542f\u52a8\u5668\u53ef\u4ee5\u4e0b\u8f7d\u3002\u6ca1\u6709\u5b89\u88c5\u4efb\u4f55\u5185\u5bb9\u3002{1}' $site $_.Exception.Message) }
        # An older hub answers with its page, whatever it is asked for.
        $named = @([IO.File]::ReadAllLines($sums) -match '^[0-9a-f]{64} [ *]anser-launcher\.tar\.gz$')
        if (-not $named) { throw (Select-Text $Speaks '{0} has no launcher to give yet: it is of an older version. Nothing was installed.' '{0} \u7684\u7248\u672c\u6bd4\u8f03\u820a\uff0c\u9084\u6c92\u6709\u555f\u52d5\u5668\u53ef\u4ee5\u4e0b\u8f09\u3002\u6c92\u6709\u5b89\u88dd\u4efb\u4f55\u6771\u897f\u3002' '{0} \u7684\u7248\u672c\u8f83\u65e7\uff0c\u8fd8\u6ca1\u6709\u542f\u52a8\u5668\u53ef\u4ee5\u4e0b\u8f7d\u3002\u6ca1\u6709\u5b89\u88c5\u4efb\u4f55\u5185\u5bb9\u3002' $site) }
        try { Get-ReleaseFile $files 'anser-launcher.tar.gz' $archive }
        catch { throw (Select-Text $Speaks '{0} does not give anser-launcher.tar.gz. Nothing was installed. {1}' '\u5f9e {0} \u4e0b\u8f09 anser-launcher.tar.gz \u5931\u6557\u3002\u6c92\u6709\u5b89\u88dd\u4efb\u4f55\u6771\u897f\u3002{1}' '\u4ece {0} \u4e0b\u8f7d anser-launcher.tar.gz \u5931\u8d25\u3002\u6ca1\u6709\u5b89\u88c5\u4efb\u4f55\u5185\u5bb9\u3002{1}' $site $_.Exception.Message) }
        $sum = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($archive))).Replace('-', '').ToLowerInvariant()
        if ($named[0].Substring(0, 64) -ne $sum) { throw (Select-Text $Speaks 'anser-launcher.tar.gz is not the file that anser-launcher.sha256 names. Nothing was installed.' '\u4e0b\u8f09\u7684 anser-launcher.tar.gz \u548c anser-launcher.sha256 \u8a18\u8f09\u7684\u4e0d\u4e00\u6a23\u3002\u6c92\u6709\u5b89\u88dd\u4efb\u4f55\u6771\u897f\u3002' '\u4e0b\u8f7d\u7684 anser-launcher.tar.gz \u4e0e anser-launcher.sha256 \u4e2d\u8bb0\u5f55\u7684\u4e0d\u4e00\u81f4\u3002\u6ca1\u6709\u5b89\u88c5\u4efb\u4f55\u5185\u5bb9\u3002') }
        # By its bare name: tar knows only the letters of the system's code page.
        $tar = [Diagnostics.ProcessStartInfo]::new([IO.Path]::Combine($env:SystemRoot, 'System32\tar.exe'), '-xzf anser-launcher.tar.gz')
        $tar.WorkingDirectory = $work
        $tar.UseShellExecute = $false
        $ran = [Diagnostics.Process]::Start($tar)
        $ran.WaitForExit()
        if ($ran.ExitCode) { throw (Select-Text $Speaks 'The archive could not be unpacked.' '\u4e0b\u8f09\u7684\u6a94\u6848\u7121\u6cd5\u89e3\u958b\u3002' '\u4e0b\u8f7d\u7684\u6587\u4ef6\u65e0\u6cd5\u89e3\u538b\u3002') }
        $more = @(if ($FromGitHub) { '--from-github' }) + @(if ($Language) { '--language', $Language })
        & $node.Source ([IO.Path]::Combine($work, 'anser-launcher\anser-launcher.mjs')) install @more
        if ($LASTEXITCODE) { throw (Select-Text $Speaks 'It could not be put into its place.' '\u7121\u6cd5\u653e\u5230\u5b89\u88dd\u7684\u4f4d\u7f6e\u3002' '\u65e0\u6cd5\u653e\u5230\u5b89\u88c5\u4f4d\u7f6e\u3002') }
    }
    finally {
        # A scanner may still read in it.
        foreach ($round in 1..25) {
            try { [IO.Directory]::Delete($work, $true); break }
            catch { if ($round -eq 25) { [Console]::Error.WriteLine((Select-Text $Speaks 'Not taken away: {0}' '\u6c92\u6709\u522a\u9664\uff1a{0}' '\u6ca1\u6709\u5220\u9664\uff1a{0}' $work)) } else { [Threading.Thread]::Sleep(200) } }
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

Install-Launcher $Hub $FromGitHub $Language
