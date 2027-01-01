param(
  [switch]$Undo,
  [switch]$StatusOnly,
  [switch]$Json
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = $utf8NoBom
try { [Console]::OutputEncoding = $utf8NoBom } catch {}

$Flag = '--remote-debugging-port=0'
$AnyPortRe = '(?i)(?:^|\s)--remote-debugging-port(?:=|\s+)\d+(?=\s|$)'
$ZeroPortTokenRe = '(?i)(?:^|\s)--remote-debugging-port(?:=|\s+)0(?=\s|$)'

$SearchDirs = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('CommonDesktopDirectory'),
  [Environment]::GetFolderPath('Programs'),
  [Environment]::GetFolderPath('CommonPrograms'),
  (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique

$WshShell = New-Object -ComObject WScript.Shell
$Results = @()

foreach ($dir in $SearchDirs) {
  $links = Get-ChildItem -Path $dir -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue
  foreach ($file in $links) {
    try {
      $sc = $WshShell.CreateShortcut($file.FullName)
      $target = [string]$sc.TargetPath
      if ($target -notmatch '(?i)(?:^|[\\/])Antigravity\.exe$') {
        continue
      }
      $origArgs = [string]$sc.Arguments
      $hasFlag = [bool]($origArgs -match $AnyPortRe)
      $hasZeroFlag = [bool]($origArgs -match $ZeroPortTokenRe)
      $changed = $false
      $errorMsg = ''

      if (-not $StatusOnly) {
        try {
          if ($Undo) {
            if ($hasZeroFlag) {
              $newArgs = ([regex]::Replace($origArgs, $ZeroPortTokenRe, '')).Trim()
              $sc.Arguments = $newArgs
              $sc.Save()
              $origArgs = $newArgs
              $hasFlag = [bool]($origArgs -match $AnyPortRe)
              $changed = $true
            }
          } elseif (-not $hasFlag) {
            $trimmed = $origArgs.Trim()
            $newArgs = if ($trimmed) { "$trimmed $Flag" } else { $Flag }
            $sc.Arguments = $newArgs
            $sc.Save()
            $origArgs = $newArgs
            $hasFlag = $true
            $changed = $true
          }
        } catch {
          $errorMsg = $_.Exception.Message
        }
      }

      $Results += [pscustomobject]@{
        path      = $file.FullName
        target    = $target
        arguments = $origArgs
        enabled   = [bool]$hasFlag
        changed   = [bool]$changed
        error     = $errorMsg
      }
    } catch {
      # Skip unreadable shortcuts
    }
  }
}

$ActivePort = $null
$PortCandidates = @(
  (Join-Path $env:APPDATA 'Antigravity\DevToolsActivePort'),
  (Join-Path $env:APPDATA 'Antigravity IDE\DevToolsActivePort')
)
foreach ($PortFile in $PortCandidates) {
  if (Test-Path $PortFile) {
    $firstLine = (Get-Content -Path $PortFile -Encoding UTF8 -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($firstLine -and $firstLine.Trim() -match '^\d+$') {
      $ActivePort = [int]$firstLine.Trim()
      break
    }
  }
}

$Payload = [pscustomobject]@{
  activePort    = $ActivePort
  portFileFound = [bool]($null -ne $ActivePort)
  shortcuts     = $Results
}

if ($Json) {
  $Payload | ConvertTo-Json -Depth 4 -Compress
} else {
  Write-Output "DevToolsActivePort: $(if ($ActivePort) { $ActivePort } else { 'Not active' })"
  if ($Results.Count -eq 0) {
    Write-Output 'No Antigravity.exe shortcuts found.'
  } else {
    foreach ($r in $Results) {
      $statusTag = if ($r.enabled) { '[ENABLED]' } else { '[DISABLED]' }
      $changeTag = if ($r.changed) { ' (updated)' } elseif ($r.error) { " (error: $($r.error))" } else { '' }
      Write-Output "$statusTag $($r.path) -> args: '$($r.arguments)'$changeTag"
    }
  }
}
