# Produce a standard Deflate ZIP whose top-level directory is the supplied build.
param(
    [Parameter(Mandatory)] [string] $Source,
    [Parameter(Mandatory)] [string] $Destination
)
$ErrorActionPreference = 'Stop'
$directory = Get-Item -LiteralPath $Source
if (-not $directory.PSIsContainer) { throw "Expected a build directory: $Source" }
$archive = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
$temporary = Join-Path (Split-Path -Parent $archive) ('.maw-' + [guid]::NewGuid() + '.zip')
$sevenZip = Join-Path $env:ProgramFiles '7-Zip/7z.exe'
try {
    if (Test-Path -LiteralPath $sevenZip -PathType Leaf) {
        Push-Location -LiteralPath $directory.Parent.FullName
        try {
            & $sevenZip a -tzip -mm=Deflate -mcu=on -mx=9 -mmt=2 -bd -bso0 -bsp0 $temporary -- $directory.Name
            if ($LASTEXITCODE -ne 0) { throw "7-Zip exited with code $LASTEXITCODE" }
        }
        finally { Pop-Location }
    }
    else {
        Compress-Archive -LiteralPath $directory.FullName -DestinationPath $temporary
    }
    [IO.File]::Move($temporary, $archive, $true)
}
finally {
    [IO.File]::Delete($temporary)
}
