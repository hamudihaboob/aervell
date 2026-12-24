# Registers the identity package (src-tauri/identity/AppxManifest.xml) for the release exe, so glass-spike.exe
# runs with package identity and can read notifications. Dev only: signs with a self-signed "CN=Taskbar Studio Dev"
# cert whose public half goes into the machine's TrustedPeople store (one UAC prompt, first run only).
#   scripts/identity.ps1           pack, sign, register (re-run after changing the manifest)
#   scripts/identity.ps1 -Remove   unregister and delete the dev cert from every store it was put in
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$subject = 'CN=Taskbar Studio Dev'
$name = 'TaskbarStudio.GlassSpike'
$work = Join-Path $env:LOCALAPPDATA 'TaskbarStudio\identity'

Get-AppxPackage -Name $name | Remove-AppxPackage
if ($Remove) {
    Get-ChildItem Cert:\CurrentUser\My, Cert:\CurrentUser\TrustedPeople | Where-Object Subject -eq $subject | Remove-Item
    if (Get-ChildItem Cert:\LocalMachine\TrustedPeople | Where-Object Subject -eq $subject) {
        Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', "Get-ChildItem Cert:\LocalMachine\TrustedPeople | Where-Object Subject -eq '$subject' | Remove-Item"
    }
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
    'removed'; return
}

$sdk = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\makeappx.exe' | Sort-Object FullName | Select-Object -Last 1
$makeappx = $sdk.FullName; $signtool = Join-Path $sdk.DirectoryName 'signtool.exe'

$cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object Subject -eq $subject | Select-Object -First 1
if (-not $cert) {
    $cert = New-SelfSignedCertificate -Type Custom -Subject $subject -KeyUsage DigitalSignature -FriendlyName 'Taskbar Studio dev identity' `
        -CertStoreLocation Cert:\CurrentUser\My -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
}
New-Item -ItemType Directory -Force $work | Out-Null
# Deployment checks the machine store (CurrentUser\TrustedPeople gave 0x800B0109 on build 26300): one UAC prompt.
if (-not (Get-ChildItem Cert:\LocalMachine\TrustedPeople | Where-Object Thumbprint -eq $cert.Thumbprint)) {
    $cer = Join-Path $work 'dev.cer'
    Export-Certificate -Cert $cert -FilePath $cer | Out-Null
    Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', "Import-Certificate -FilePath '$cer' -CertStoreLocation Cert:\LocalMachine\TrustedPeople"
}

$stage = Join-Path $work 'stage'
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force (Join-Path $stage 'Assets') | Out-Null
Copy-Item (Join-Path $root 'src-tauri\identity\AppxManifest.xml') $stage
Copy-Item (Join-Path $root 'src-tauri\icons\StoreLogo.png') (Join-Path $stage 'Assets')
# Not under $work: deployment failed to open it there (0x80070003, "Could not find package name in path"), from %TEMP% it works.
$msix = Join-Path $env:TEMP 'GlassSpike-identity.msix'
& $makeappx pack /o /d $stage /nv /p $msix | Out-Null; if ($LASTEXITCODE) { throw "makeappx failed ($LASTEXITCODE)" }
& $signtool sign /fd SHA256 /sha1 $cert.Thumbprint $msix | Out-Null; if ($LASTEXITCODE) { throw "signtool failed ($LASTEXITCODE)" }

Add-AppxPackage -Path $msix -ExternalLocation (Join-Path $root 'src-tauri\target\release')
(Get-AppxPackage -Name $name).PackageFullName
