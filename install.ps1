# Installs Flightdeck on Windows from its newest GitHub release, prereleases included:
#   irm https://raw.githubusercontent.com/LeanAndMean/flightdeck/master/install.ps1 | iex
# FLIGHTDECK_INSTALL_DIR names the directory (default %LOCALAPPDATA%\Programs\flightdeck);
# FLIGHTDECK_VERSION a release (0.103.3) instead of the newest. The archive is checked against the
# release's SHA256SUMS, and the program must run and say the release's version before it replaces
# anything.
# The directory is put first on your user Path unless FLIGHTDECK_NO_MODIFY_PATH is set.
# In a scope of its own, so that `iex` leaves the caller's session as it was: its
# preferences, variables and functions.
& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $repo = 'LeanAndMean/flightdeck'
    $dir = if ($env:FLIGHTDECK_INSTALL_DIR) { $env:FLIGHTDECK_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\flightdeck' }

    function Fail($message) {
        throw "install.ps1: $message"
    }

    $machine = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE', 'Machine')
    if ($machine -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64' -and $machine -ne 'ARM64') {
        Fail "no release for $machine Windows"
    }
    # On ARM64 Windows the x86_64 build runs under its emulation.

    if ($env:FLIGHTDECK_VERSION) {
        $version = $env:FLIGHTDECK_VERSION -replace '^v', ''
    } else {
        $listed = Invoke-RestMethod -UseBasicParsing "https://api.github.com/repos/$repo/releases?per_page=1"
        $tag = @($listed.tag_name)[0]
        if (-not $tag) { Fail "$repo has no release" }
        $version = $tag -replace '^v', ''
    }

    $name = "flightdeck-$version-x86_64-windows.tar.gz"
    $base = "https://github.com/$repo/releases/download/v$version"
    $work = Join-Path ([IO.Path]::GetTempPath()) ("flightdeck-install-" + [Guid]::NewGuid())
    New-Item -ItemType Directory $work | Out-Null
    try {
        Write-Host "Downloading $name"
        try {
            Invoke-WebRequest -UseBasicParsing "$base/$name" -OutFile (Join-Path $work $name)
            Invoke-WebRequest -UseBasicParsing "$base/SHA256SUMS" -OutFile (Join-Path $work 'SHA256SUMS')
        } catch {
            $response = $_.Exception.Response
            if ($response -and [int]$response.StatusCode -eq 404) {
                Fail "v$version has no release with $name`: not every version in the changelog is released, and the releases and their archives are listed at https://github.com/$repo/releases"
            }
            Fail "could not download from ${base}: $($_.Exception.Message)"
        }

        $expected = $null
        foreach ($line in Get-Content (Join-Path $work 'SHA256SUMS')) {
            $hash, $file = $line -split '\s+', 2
            if ($file -and $file.TrimStart('*') -eq $name) { $expected = $hash.ToLower() }
        }
        if (-not $expected) { Fail "SHA256SUMS does not list $name" }
        $actual = (Get-FileHash -Algorithm SHA256 (Join-Path $work $name)).Hash.ToLower()
        if ($actual -ne $expected) { Fail "$name does not match its checksum in SHA256SUMS; nothing was installed" }

        & "$env:SystemRoot\System32\tar.exe" -xzf (Join-Path $work $name) -C $work flightdeck.exe
        if ($LASTEXITCODE -ne 0) { Fail "could not unpack $name" }
        $new = Join-Path $work 'flightdeck.exe'
        try { $said = (& $new --version | Out-String).Trim() } catch { Fail "the downloaded program does not run here: $($_.Exception.Message)" }
        if ($LASTEXITCODE -ne 0) { Fail "the downloaded program does not run here (exit code $LASTEXITCODE)" }
        if ($said -ne "flightdeck $version") { Fail "the downloaded program says '$said' rather than flightdeck $version; nothing was installed" }
        $said = $version

        New-Item -ItemType Directory -Force $dir | Out-Null
        $target = Join-Path $dir 'flightdeck.exe'
        $before = ''
        if (Test-Path $target) {
            try { $before = (& $target --version 2>$null | Out-String).Trim() -replace '^flightdeck ', '' } catch { $before = '' }
            # A running flightdeck.exe cannot be overwritten or deleted, but it can be renamed out
            # of the way: to a free .old name, as `flightdeck update` does; earlier ones go when free.
            Get-ChildItem $dir -Filter 'flightdeck.exe.old*' | Remove-Item -Force -ErrorAction SilentlyContinue
            $old = "$target.old"
            for ($n = 1; Test-Path $old; $n++) { $old = "$target.old-$n" }
            Move-Item $target $old
        }
        Move-Item $new $target
        Write-Host "Installed Flightdeck $said as $target"
    } finally {
        Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
    }

    # The user Path with $dir first, or $null when it is first already.
    function First-On-Path([string]$userPath, [string]$dir) {
        $same = { [Environment]::ExpandEnvironmentVariables($args[0]).TrimEnd('\') -eq $dir.TrimEnd('\') }
        $entries = @($userPath -split ';' | Where-Object { $_ })
        if ($entries.Count -gt 0 -and (& $same $entries[0])) { return $null }
        $rest = @($entries | Where-Object { -not (& $same $_) })
        return (@($dir) + $rest) -join ';'
    }

    $userPath = (Get-Item 'HKCU:\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    $value = First-On-Path $userPath $dir
    if ($null -eq $value) {
        # Already first.
    } elseif ($env:FLIGHTDECK_NO_MODIFY_PATH) {
        Write-Host "$dir is not first on your user Path; put it in front to run this flightdeck."
    } else {
        # Written raw, so entries such as %USERPROFILE%\bin keep their variables.
        Set-ItemProperty 'HKCU:\Environment' -Name Path -Value $value -Type ExpandString
        # Setting a variable through .NET tells running programs that the environment changed.
        [Environment]::SetEnvironmentVariable('FLIGHTDECK_INSTALL_NOTIFY', '1', 'User')
        [Environment]::SetEnvironmentVariable('FLIGHTDECK_INSTALL_NOTIFY', $null, 'User')
        Write-Host "Put $dir first on your user Path; open a new terminal to use it."
    }
    $env:Path = "$dir;$env:Path"

    $others = @(Get-Command flightdeck -All -ErrorAction SilentlyContinue | Where-Object { $_.Source -and $_.Source -ne $target })
    foreach ($other in $others) {
        Write-Host "$($other.Source) is also on your Path; the system Path comes before the user's."
    }
    if ($before -and $before -ne $said) {
        $given = if ($env:FLIGHTDECK_INSTALL_DIR) { "`$env:FLIGHTDECK_INSTALL_DIR='$dir'; " } else { '' }
        Write-Host "To go back to ${before}:"
        Write-Host "  $given`$env:FLIGHTDECK_VERSION='$before'; irm https://raw.githubusercontent.com/$repo/master/install.ps1 | iex"
    }
    if (-not (Get-Command scramjet -ErrorAction SilentlyContinue)) {
        Write-Host 'Flightdeck runs Scramjet, which is not on your Path: install it first, from https://github.com/LeanAndMean/scramjet'
    }
    Write-Host "Then, in a project's directory: flightdeck -- --ask"
    Write-Host 'Later releases: flightdeck update'
}
