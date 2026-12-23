param(
    [string]$KeystorePath = "sgl-release.jks",
    [string]$Alias = "sgl-release",
    [string]$DName = "CN=SGL Smart Broadcast, O=SGL, C=VN",
    [int]$ValidityDays = 10000,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$agentRoot = Split-Path -Parent $scriptDir
$resolvedKeystore = if ([System.IO.Path]::IsPathRooted($KeystorePath)) {
    $KeystorePath
} else {
    Join-Path $agentRoot $KeystorePath
}
$propsPath = Join-Path $agentRoot "keystore.properties"

if ((Test-Path $resolvedKeystore) -and -not $Force) {
    throw "Keystore da ton tai tai: $resolvedKeystore. Dung -Force neu that su muon ghi de."
}
if ((Test-Path $propsPath) -and -not $Force) {
    throw "keystore.properties da ton tai tai: $propsPath. Dung -Force neu that su muon ghi de."
}

$keytoolCmd = Get-Command keytool -ErrorAction SilentlyContinue
if (-not $keytoolCmd) {
    throw "Khong tim thay keytool trong PATH. Hay cai JDK 17+ hoac them %JAVA_HOME%\bin vao PATH."
}

$storePassSecure = Read-Host "Nhap mat khau keystore (>= 6 ky tu)" -AsSecureString
$keyPassSecure = Read-Host "Nhap mat khau key (bo trong de dung chung mat khau keystore)" -AsSecureString

$bstrStore = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($storePassSecure)
$bstrKey = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($keyPassSecure)
try {
    $storePass = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrStore)
    $keyPass = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrKey)
    if ([string]::IsNullOrEmpty($keyPass)) {
        $keyPass = $storePass
    }
    if ($storePass.Length -lt 6) {
        throw "Mat khau keystore phai co it nhat 6 ky tu."
    }

    if ((Test-Path $resolvedKeystore) -and $Force) {
        Remove-Item -LiteralPath $resolvedKeystore -Force
    }

    & $keytoolCmd.Source -genkeypair -v `
        -keystore $resolvedKeystore `
        -keyalg RSA `
        -keysize 4096 `
        -validity $ValidityDays `
        -alias $Alias `
        -dname $DName `
        -storepass $storePass `
        -keypass $keyPass
    if ($LASTEXITCODE -ne 0) {
        throw "keytool that bai (exit $LASTEXITCODE)."
    }

    $escapedStorePath = $KeystorePath.Replace("\", "/")
    $propsLines = @(
        "storeFile=$escapedStorePath",
        "storePassword=$storePass",
        "keyAlias=$Alias",
        "keyPassword=$keyPass"
    )
    [System.IO.File]::WriteAllLines($propsPath, $propsLines, [System.Text.UTF8Encoding]::new($false))
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrStore)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrKey)
}

Write-Host ""
Write-Host "Da tao release keystore: $resolvedKeystore" -ForegroundColor Green
Write-Host "Da ghi cau hinh:        $propsPath" -ForegroundColor Green
Write-Host "QUAN TRONG: Hay sao luu offline file .jks va mat khau o noi an toan." -ForegroundColor Yellow
Write-Host "Khong bao gio commit .jks, .keystore hoac keystore.properties len Git." -ForegroundColor Yellow
Write-Host "Build release co ky: .\gradlew.bat assembleRelease -Psgl.requireReleaseSigning=true"
