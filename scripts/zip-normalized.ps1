param(
  [Parameter(Mandatory = $true)]
  [string]$SourceDir,
  [Parameter(Mandatory = $true)]
  [string]$DestinationZip
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$sourceFull = [IO.Path]::GetFullPath($SourceDir)
$zipFull = [IO.Path]::GetFullPath($DestinationZip)

if (-not (Test-Path -LiteralPath $sourceFull -PathType Container)) {
  throw "Source directory not found: $sourceFull"
}

$zipDir = Split-Path -Parent $zipFull
if ($zipDir -and -not (Test-Path -LiteralPath $zipDir)) {
  New-Item -ItemType Directory -Path $zipDir | Out-Null
}

$sourcePrefix = $sourceFull.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
$files = Get-ChildItem -LiteralPath $sourceFull -Recurse -File

$zipStream = [IO.File]::Open($zipFull, [IO.FileMode]::Create)
try {
  $archive = New-Object System.IO.Compression.ZipArchive($zipStream, [System.IO.Compression.ZipArchiveMode]::Create, $false)
  try {
    foreach ($file in $files) {
      $fullPath = $file.FullName
      if (-not $fullPath.StartsWith($sourcePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        continue
      }
      $entryName = $fullPath.Substring($sourcePrefix.Length) -replace '\\', '/'
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $archive,
        $fullPath,
        $entryName,
        [System.IO.Compression.CompressionLevel]::Optimal
      ) | Out-Null
    }
  } finally {
    $archive.Dispose()
  }
} finally {
  $zipStream.Dispose()
}


# Verify the packaged entry points as well as the files on disk.
if ([IO.Path]::GetFileName($sourceFull) -eq 'firefox') {
  $archive = [IO.Compression.ZipFile]::OpenRead($zipFull)
  try {
    foreach ($name in @('js/app.ff.js', 'js/background.ff.js', 'newtab.html', 'manifest.json')) {
      $entry = $archive.GetEntry($name)
      if (!$entry -or $entry.Length -eq 0) { throw "Missing Firefox archive entry: $name" }
      if ($name.EndsWith('.js')) { continue }
      $reader = [IO.StreamReader]::new($entry.Open())
      try { $content = $reader.ReadToEnd() } finally { $reader.Dispose() }
      if ($name -eq 'newtab.html' -and (!$content.Contains('<script src="js/app.ff.js"></script>') -or $content.Contains('src="js/app.js"'))) {
        throw 'Firefox newtab.html does not use the classic bundle'
      }
      if ($name -eq 'manifest.json' -and (ConvertFrom-Json $content).background.scripts -notcontains 'js/background.ff.js') {
        throw 'Incorrect Firefox background script'
      }
    }
  } finally { $archive.Dispose() }
}
