# Check if Java is installed
try {
    $javaVersion = java -version 2>&1
    Write-Host "Detected Java:" -ForegroundColor Green
    Write-Host $javaVersion
} catch {
    Write-Error "Java 17+ is required but java command was not found. Please install Java 17+ first."
    exit 1
}

# Find local Maven configuration (check if we can reuse the maven from springboot-proxy)
$siblingMavenBin = "..\springboot-proxy\maven\apache-maven-3.9.16\bin\mvn.cmd"
$localMavenDir = Join-Path $PSScriptRoot "maven"
$mavenBinPath = Join-Path $localMavenDir "apache-maven-3.9.16\bin\mvn.cmd"

if (Test-Path $siblingMavenBin) {
    Write-Host "Reusing local Maven binaries from sibling folder springboot-proxy..." -ForegroundColor Green
    $mavenBinPath = $siblingMavenBin
} elseif (-not (Test-Path $mavenBinPath)) {
    Write-Host "Maven not found locally. Downloading Apache Maven 3.9.16..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Force -Path $localMavenDir | Out-Null
    
    $zipPath = Join-Path $PSScriptRoot "maven.zip"
    $url = "https://archive.apache.org/dist/maven/maven-3/3.9.16/binaries/apache-maven-3.9.16-bin.zip"
    Invoke-WebRequest -Uri $url -OutFile $zipPath
    
    Write-Host "Extracting Maven..." -ForegroundColor Cyan
    Expand-Archive -Path $zipPath -DestinationPath $localMavenDir -Force
    Remove-Item -Path $zipPath -Force
    Write-Host "Maven installed successfully at: $localMavenDir" -ForegroundColor Green
}

# Run the Spring Boot application on port 8081 using local Maven
Write-Host "Starting Spring Boot Secure Client Application on port 8081..." -ForegroundColor Cyan
& $mavenBinPath spring-boot:run
