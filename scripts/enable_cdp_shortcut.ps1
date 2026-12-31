param(
  [switch]$Undo,
  [switch]$StatusOnly,
  [switch]$Json
)

$ErrorActionPreference = 'Stop'
$Flag = '--remote-debugging-port=0'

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
      if ($file.BaseName -notmatch 'Antigravity' -and $target -notmatch 'Antigravity\.exe$') {
        continue
      }
      $origArgs = [string]$sc.Arguments
      $hasFlag = $origArgs -match '--remote-debugging-port=\d+'
      $changed = $false
      $errorMsg = ''

      if (-not $StatusOnly) {
        try {
          if ($Undo -and $hasFlag) {
            $newArgs = (($origArgs -replace '--remote-debugging-port=\S+', '') -replace '\s+', ' ').Trim()
            $sc.Arguments = $newArgs
            $sc.Save()
            $origArgs = $newArgs
            $hasFlag = $false
            $changed = $true
          } elseif (-not $Undo -and -not $hasFlag) {
            $newArgs = if ($origArgs.Trim()) { "$($origArgs.Trim()) $Flag" } else { $Flag }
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

$PortFile = Join-Path $env:APPDATA 'Antigravity\DevToolsActivePort'
$ActivePort = $null
if (Test-Path $PortFile) {
  $firstLine = (Get-Content -Path $PortFile -Encoding UTF8 -ErrorAction SilentlyContinue | Select-Object -First 1)
  if ($firstLine -and $firstLine.Trim() -match '^\d+$') {
    $ActivePort = [int]$firstLine.Trim()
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
    Write-Output 'No Antigravity.lnk shortcuts found.'
  } else {
    foreach ($r in $Results) {
      $statusTag = if ($r.enabled) { '[ENABLED]' } else { '[DISABLED]' }
      $changeTag = if ($r.changed) { ' (updated)' } elseif ($r.error) { " (error: $($r.error))" } else { '' }
      Write-Output "$statusTag $($r.path) -> args: '$($r.arguments)'$changeTag"
    }
  }
}
