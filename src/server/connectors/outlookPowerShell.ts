import { PROBE_TEAMS } from './teamsPowerShell';

// Fixed PowerShell programs for Outlook Mail & Calendar over Microsoft Graph PowerShell.
// No account name, message body, or route argument ever appears in the command line.
// Sending mail requires an explicit separate device sign-in (`POST_OUTLOOK_SEND`) with MaxRetry 0
// and matching account/tenant verification, mirroring `teamsPowerShell.ts`.

function connectOutlook(sending: boolean): string {
  const authorization = sending
    ? "$sending = $true\n$scopes = @('User.Read', 'Mail.ReadWrite', 'Mail.Send')\n"
    : "$sending = $false\n$scopes = @('User.Read', 'Mail.Read', 'Calendars.ReadWrite')\n";
  return (
    PROBE_TEAMS +
    authorization +
    String.raw`
function Reply($reply) {
  [Console]::WriteLine('RELAY ' + (ConvertTo-Json -Compress -Depth 6 -InputObject $reply))
}
try {
  [Threading.Thread]::CurrentThread.CurrentUICulture = [Globalization.CultureInfo]::GetCultureInfo('en-US')
  $existingHint = $null
  try {
    if ($IsWindows) {
      $path = [IO.Path]::Combine([Environment]::GetFolderPath('UserProfile'), '.mg', 'mg.authrecord.json')
      if ([IO.File]::Exists($path)) {
        $existingHint = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
      }
    }
    Connect-MgGraph -UseDeviceCode -ContextScope Process -TenantId organizations -Environment Global -Scopes $scopes -NoWelcome -ClientTimeout 20 |
      ForEach-Object { [Console]::WriteLine([string]$_) }
  } catch {
    for ($cause = $_.Exception; $null -ne $cause; $cause = $cause.InnerException) {
      if ($cause.Message -match 'Authentication timed out after [0-9]+ seconds due to inactivity\.') { exit 24 }
    }
    throw
  } finally {
    if ($null -ne $existingHint) { $existingHint.Dispose() }
  }
  $context = Get-MgContext
  if ($context.ContextScope -ne 'Process' -or $context.AuthType -ne 'Delegated' -or !$context.Account -or
      ($scopes | Where-Object { $context.Scopes -notcontains $_ })) { exit 23 }
  if (!$context.TenantId) { exit 23 }
  # Both sessions issue non-idempotent POST writes (calendar events on base, mail on send): never auto-retry.
  Set-MgRequestContext -MaxRetry 0 | Out-Null
  if ((Get-MgRequestContext).MaxRetry -ne 0) { exit 23 }
  Reply @{account = $context.Account; tenantId = $context.TenantId}
  while ($null -ne ($line = [Console]::ReadLine())) {
    $request = ConvertFrom-Json -AsHashtable -InputObject $line
    try {
      $method = if ($request.method -eq 'POST') { 'POST' } else { 'GET' }
      $uri = [string]$request.uri
      if ($method -eq 'POST') {
        $now = Get-MgContext
        if ($now.ContextScope -ne 'Process' -or $now.AuthType -ne 'Delegated' -or
            $now.TenantId -ne $context.TenantId -or $now.Account -ne $context.Account -or
            ($scopes | Where-Object { $now.Scopes -notcontains $_ })) { exit 23 }
        # Mail writes (/sendMail, /messages) are strictly forbidden on the read/calendar session.
        if ($uri -match '^https://graph\.microsoft\.com/v1\.0/me/(?:sendMail|messages)$') {
          if (!$sending) { exit 23 }
        } elseif ($uri -ne 'https://graph.microsoft.com/v1.0/me/calendar/events') {
          exit 23
        }
        $body = ConvertTo-Json -Depth 8 -Compress -InputObject $request.body
        $response = Invoke-MgGraphRequest -Method POST -Uri $uri -Body $body -ContentType 'application/json; charset=utf-8' -OutputType Json
      } else {
        $headers = @{}
        if ($request.prefer) { $headers['Prefer'] = [string]$request.prefer }
        $response = Invoke-MgGraphRequest -Method GET -Uri $uri -Headers $headers -OutputType Json
      }
      if ($null -eq $response -or $response -eq '') {
        Reply @{id = $request.id; json = '{}'}
      } else {
        $response | ForEach-Object {
          if ($_ -isnot [string] -or !$_.TrimStart().StartsWith('{')) { exit 23 }
          if ([Text.Encoding]::UTF8.GetByteCount($_) -gt 2097152) { Reply @{id = $request.id; error = 'size'} }
          else { Reply @{id = $request.id; json = $_} }
        }
      }
    } catch {
      $status = [int]$_.Exception.Response.StatusCode
      Reply @{id = $request.id; error = 'graph'; status = $status}
      if ($status -eq 401) { exit 23 }
    }
  }
} catch {
  if ($_.Exception.Message -match 'AADSTS[0-9]{4,9}') { Reply @{authError = $Matches[0]} }
  exit 23
}
`
  );
}

export const CONNECT_OUTLOOK = connectOutlook(false);
export const SEND_OUTLOOK = connectOutlook(true);
