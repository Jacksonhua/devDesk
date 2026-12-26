[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Tag,
  [Parameter(Mandatory = $true)][string]$AssetsDir,
  [Parameter(Mandatory = $true)][ValidateSet('true', 'false')][string]$Prerelease
)

$ErrorActionPreference = 'Stop'

if ($Tag -notmatch '^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$') {
  throw "Release tag '$Tag' is not a valid v<semver> tag"
}
if (-not (Test-Path -LiteralPath $AssetsDir -PathType Container)) {
  throw "Release assets directory not found: $AssetsDir"
}

$assets = @(Get-ChildItem -LiteralPath $AssetsDir -File | Sort-Object Name | ForEach-Object { $_.FullName })
$hasChecksum = @($assets | Where-Object { [System.IO.Path]::GetFileName($_) -eq 'SHA256SUMS.txt' }).Count -eq 1
$hasInstaller = @($assets | Where-Object { $_.EndsWith('-setup.exe', [System.StringComparison]::OrdinalIgnoreCase) }).Count -eq 1
if ($assets.Count -ne 2 -or -not $hasChecksum -or -not $hasInstaller) {
  throw 'Release assets must be exactly one *-setup.exe installer and SHA256SUMS.txt'
}

$isPrerelease = $Prerelease -eq 'true'

$releasesRaw = & gh release list --limit 1000 --json tagName,isDraft,isPrerelease
if ($LASTEXITCODE -ne 0) {
  throw "gh release list failed with exit code $LASTEXITCODE"
}
$releases = @()
$releasesJson = ($releasesRaw -join "`n").Trim()
if ($releasesJson) {
  $releases = @($releasesJson | ConvertFrom-Json)
}
$matching = @($releases | Where-Object { $_.tagName -eq $Tag })
if ($matching.Count -gt 1) {
  throw "Multiple GitHub Releases exist for tag $Tag; resolve them manually before retrying"
}

if ($matching.Count -eq 0) {
  $createArgs = @(
    'release', 'create', $Tag,
    '--verify-tag',
    '--generate-notes',
    '--title', "DevDesk $Tag"
  )
  if ($isPrerelease) { $createArgs += '--prerelease' }
  $createArgs += $assets

  & gh @createArgs
  if ($LASTEXITCODE -ne 0) {
    throw "gh release create failed with exit code $LASTEXITCODE"
  }
  Write-Host "Published GitHub Release $Tag"
  return
}

$existing = $matching[0]
if ([bool]$existing.isPrerelease -ne $isPrerelease) {
  throw "Existing release $Tag has prerelease=$($existing.isPrerelease), expected $isPrerelease; resolve it manually"
}

# Re-runs refresh the two assets in place. Upload first so a retry of a draft
# release cannot publish it before its installer and checksum are both present.
& gh release upload $Tag @assets --clobber
if ($LASTEXITCODE -ne 0) {
  throw "gh release upload failed with exit code $LASTEXITCODE"
}

if ([bool]$existing.isDraft) {
  $editArgs = @('release', 'edit', $Tag, '--draft=false')
  if ($isPrerelease) { $editArgs += '--prerelease' }
  & gh @editArgs
  if ($LASTEXITCODE -ne 0) {
    throw "gh release edit failed with exit code $LASTEXITCODE"
  }
}
Write-Host "Updated GitHub Release $Tag"
