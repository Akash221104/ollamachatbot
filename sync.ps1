# sync.ps1
# Automates syncing all project source files to the server using tar (preserving directory structure).

Write-Host "Creating clean update.tar.gz archive (excluding target, node_modules, and venv)..." -ForegroundColor Cyan

# 1. Compress workspace directories, preserving folders and excluding build outputs/dependencies/active databases
tar --exclude="springboot-app/data" --exclude="node_modules" --exclude=".next" --exclude="target" --exclude="maven" --exclude="venv" --exclude=".git" -czf update.tar.gz src scripts springboot-app springboot-proxy package.json package-lock.json next.config.mjs tsconfig.json jsconfig.json eslint.config.mjs

if (-not (Test-Path "update.tar.gz")) {
    Write-Host "Failed to create update.tar.gz!" -ForegroundColor Red
    exit 1
}

# 2. SCP the tarball to the server home directory
Write-Host "Uploading update.tar.gz to server..." -ForegroundColor Cyan
scp -P 5025 update.tar.gz akash@10.210.8.100:~/

# 3. Clean up local tarball
Remove-Item update.tar.gz

# 4. Extract tarball remotely via SSH
Write-Host "Extracting files on remote server..." -ForegroundColor Cyan
ssh -p 5025 akash@10.210.8.100 "mv ~/update.tar.gz ~/ollama-chatbot/ && cd ~/ollama-chatbot/ && tar -xzf update.tar.gz && rm update.tar.gz"

Write-Host "`nSync completed successfully!" -ForegroundColor Green
