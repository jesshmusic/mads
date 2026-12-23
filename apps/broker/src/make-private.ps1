# The MADS folder and everything in it belong to this Windows account only (plus SYSTEM and Administrators): one rule,
# run by the installer before it copies any file (apps/desktop/build/installer.nsh) and by the app on every start
# (apps/broker/src/home.cjs). Windows PowerShell 5.1 and .NET's own access-list API: every entry is read as a whole
# (its type, account ID, rights and flags), never parsed from text.
#
# Private means:
#   - the MADS folder: a protected list of exactly three entries, full control for this account (by the process token's
#     ID), SYSTEM and Administrators, set on the folder and inherited by everything below;
#   - everything below its app, data, backups and temp folders: not protected and exactly the three full-control entries
#     inherited from it (a folder passes them on, a file does not). Links inside are checked but not followed; the MADS
#     folder and its four folders may not be links themselves (the installer writes through them).
#   - every item is owned by this account, SYSTEM or Administrators: any other owner could change the list again.
# Any entry of another kind (object, callback, audit), any other account, or any folder or file that cannot be listed or
# read fails the check. Repair sets the MADS folder's list in one write (never a wider intermediate list), then gives
# each wrong item below back to inheritance; then everything is checked again. Repeating it is safe, so an interrupted
# repair is finished by the next run. Exit 0: private. Exit 1: not private (the reason on stderr).
param([Parameter(Mandatory = $true)][string]$Root, [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$allowed = @($me.Value, 'S-1-5-18', 'S-1-5-32-544')
$full = [int][Security.AccessControl.FileSystemRights]::FullControl
$inherit = [Security.AccessControl.AceFlags]'ObjectInherit, ContainerInherit'
$subfolders = @('app', 'data', 'backups', 'temp')

function Get-Dacl([string]$path) {
  $item = Get-Item -LiteralPath $path -Force
  $sddl = $item.GetAccessControl([Security.AccessControl.AccessControlSections]'Access, Owner').GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]'Access, Owner')
  $sd = New-Object Security.AccessControl.RawSecurityDescriptor $sddl
  return @{ Owner = $(if ($sd.Owner) { $sd.Owner.Value } else { '' }); Protected = (($sd.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected) -ne 0); Aces = @(if ($null -eq $sd.DiscretionaryAcl) { $null } else { for ($i = 0; $i -lt $sd.DiscretionaryAcl.Count; $i++) { $sd.DiscretionaryAcl[$i] } }) }
}

# The MADS folder: exactly the three full-control entries, set here (not inherited) and inheritable.
function Test-Root([string]$path) {
  $d = Get-Dacl $path
  if ($allowed -notcontains $d.Owner -or -not $d.Protected -or $d.Aces.Count -ne 3) { return $false }
  $seen = @{}
  foreach ($a in $d.Aces) {
    if ($a -isnot [Security.AccessControl.CommonAce] -or $a.AceType -ne 'AccessAllowed' -or $a.AceFlags -ne $inherit -or $a.AccessMask -ne $full) { return $false }
    $sid = $a.SecurityIdentifier.Value
    if ($allowed -notcontains $sid -or $seen.ContainsKey($sid)) { return $false }
    $seen[$sid] = $true
  }
  return $true
}

# Anything below: exactly the three full-control entries, inherited from the MADS folder (passed on by a folder only).
$inheritedDir = [Security.AccessControl.AceFlags]'ObjectInherit, ContainerInherit, Inherited'
$inheritedFile = [Security.AccessControl.AceFlags]::Inherited
function Test-Below([string]$path) {
  $d = Get-Dacl $path
  if ($allowed -notcontains $d.Owner -or $d.Protected -or $d.Aces.Count -ne 3) { return $false }
  $flags = if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::Directory) { $inheritedDir } else { $inheritedFile }
  $seen = @{}
  foreach ($a in $d.Aces) {
    if ($a -isnot [Security.AccessControl.CommonAce] -or $a.AceType -ne 'AccessAllowed' -or $a.AceFlags -ne $flags -or $a.AccessMask -ne $full) { return $false }
    $sid = $a.SecurityIdentifier.Value
    if ($allowed -notcontains $sid -or $seen.ContainsKey($sid)) { return $false }
    $seen[$sid] = $true
  }
  return $true
}

# An item owned by another account goes to this one (full control over it includes the right to take it).
function Set-Owner([string]$path) {
  $item = Get-Item -LiteralPath $path -Force
  $s = if ($item.PSIsContainer) { New-Object Security.AccessControl.DirectorySecurity } else { New-Object Security.AccessControl.FileSecurity }
  $s.SetOwner($me)
  $item.SetAccessControl($s)
}
function Test-Link([string]$path) { (Test-Path -LiteralPath $path) -and ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) }

# Every item under the subfolders, parents before children. Links (reparse points) are listed but not entered. A folder
# that cannot be listed throws, which fails the check.
function Get-Tree {
  $queue = New-Object Collections.Generic.Queue[string]
  foreach ($n in $subfolders) { $p = Join-Path $Root $n; if (Test-Path -LiteralPath $p) { $queue.Enqueue($p) } }
  while ($queue.Count) {
    $p = $queue.Dequeue()
    $p
    $attr = [IO.File]::GetAttributes($p)
    if (($attr -band [IO.FileAttributes]::Directory) -and -not ($attr -band [IO.FileAttributes]::ReparsePoint)) {
      foreach ($c in [IO.Directory]::GetFileSystemEntries($p)) { $queue.Enqueue($c) }
    }
  }
}

function Get-Wrong { @(Get-Tree | Where-Object { -not (Test-Below $_) }) }

function Set-Root {
  $s = New-Object Security.AccessControl.DirectorySecurity
  $s.SetAccessRuleProtection($true, $false)
  foreach ($sid in $allowed) {
    $s.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $sid),
      'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')))
  }
  (Get-Item -LiteralPath $Root -Force).SetAccessControl($s)   # the access list only, in one write
  if ($allowed -notcontains (Get-Dacl $Root).Owner) { Set-Owner $Root }   # then nobody else may change it again
}

# Back to inheritance: no entries of its own, not protected; the inherited entries come from the private parent.
function Reset-Item([string]$path) {
  $item = Get-Item -LiteralPath $path -Force
  $s = if ($item.PSIsContainer) { New-Object Security.AccessControl.DirectorySecurity } else { New-Object Security.AccessControl.FileSecurity }
  $s.SetAccessRuleProtection($false, $false)
  $item.SetAccessControl($s)
  if ($allowed -notcontains (Get-Dacl $path).Owner) { Set-Owner $path }
}

try {
  if (-not (Test-Path -LiteralPath $Root -PathType Container)) { throw "no folder at $Root" }
  foreach ($p in @($Root) + @($subfolders | ForEach-Object { Join-Path $Root $_ })) {
    if (Test-Link $p) { throw "this folder is a link to another place, which MADS does not use: $p" }
  }
  if (-not (Test-Root $Root)) {
    if ($CheckOnly) { throw "the MADS folder allows other accounts: $Root" }
    Set-Root
    if (-not (Test-Root $Root)) { throw "the MADS folder still allows other accounts: $Root" }
  }
  $wrong = @(Get-Wrong)
  if ($wrong.Count) {
    if ($CheckOnly) { throw "this item allows other accounts: $($wrong[0])" }
    foreach ($p in $wrong) { Reset-Item $p }
    $wrong = @(Get-Wrong)
    if ($wrong.Count) { throw "this item still allows other accounts: $($wrong[0])" }
  }
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message + " (make-private.ps1 line " + $_.InvocationInfo.ScriptLineNumber + ")")
  exit 1
}
