# Adds --load-extension for this folder to Brave's shortcuts, so Brave loads
# Sticker Grabber every time it starts from them. Run with -Remove to undo.
param([switch]$Remove)

$ext = Split-Path -Parent $PSScriptRoot
$flag = "--load-extension=`"$ext`""
$shell = New-Object -ComObject WScript.Shell
$shortcuts = @(
  "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Brave.lnk",
  "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Brave.lnk",
  "$env:PUBLIC\Desktop\Brave.lnk"
)
foreach ($path in $shortcuts) {
  if (-not (Test-Path $path)) { "missing   $path"; continue }
  try {
    $link = $shell.CreateShortcut($path)
    # Remove only our own flag: another unpacked extension on the same shortcut stays.
    $clean = ($link.Arguments -replace ('\s*' + [regex]::Escape($flag)), '').Trim()
    $wanted = if ($Remove) { $clean } else { ("$clean $flag").Trim() }
    if ($link.Arguments -eq $wanted) { "unchanged $path"; continue }
    $link.Arguments = $wanted
    $link.Save()
    "updated   $path"
  } catch {
    "skipped   $path ($($_.Exception.Message.Trim()))"
  }
}
