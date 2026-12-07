[CmdletBinding()]
param(
    [string]$ProductionBranch,
    [string]$CommitMessage
)

$ErrorActionPreference = 'Stop'
$script:RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$previewProcess = $null
$previewStdout = $null
$previewStderr = $null
$exitCode = 0

function Invoke-Git {
    param([Parameter(Mandatory)][string[]]$GitArgs)

    $output = & git -C $script:RepoRoot @GitArgs
    if ($LASTEXITCODE -ne 0) {
        throw 'A Git check failed. No existing files or commits were changed.'
    }
    return $output
}

function Invoke-GitVisible {
    param([Parameter(Mandatory)][string[]]$GitArgs)

    & git -C $script:RepoRoot @GitArgs
    if ($LASTEXITCODE -ne 0) {
        throw 'Git stopped before the publish was confirmed. Any local commit has been left in place.'
    }
}

function Get-StagedFingerprint {
    $raw = @(Invoke-Git -GitArgs @('diff', '--cached', '--raw'))
    $names = @(Invoke-Git -GitArgs @('diff', '--cached', '--name-only'))
    $text = (@($raw) -join "`n") + "`n--FILES--`n" + (@($names) -join "`n")
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
        return [System.BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '')
    }
    finally {
        $sha.Dispose()
    }
}

function Assert-NoUnstagedOrUntrackedFiles {
    $unstaged = @(Invoke-Git -GitArgs @('diff', '--name-only'))
    $untracked = @(Invoke-Git -GitArgs @('ls-files', '--others', '--exclude-standard'))
    if ($unstaged.Count -gt 0 -or $untracked.Count -gt 0) {
        throw 'There are unstaged or untracked files. Review and save them first; this task will not touch them.'
    }
}

try {
    if ([string]::IsNullOrWhiteSpace($ProductionBranch)) {
        throw 'Enter the Production branch shown in Cloudflare Pages settings. The local branch name does not prove which branch Cloudflare deploys.'
    }
    if ([string]::IsNullOrWhiteSpace($CommitMessage) -or $CommitMessage.Length -gt 100 -or $CommitMessage.Contains("`n") -or $CommitMessage.Contains("`r")) {
        throw 'Enter a one-line commit summary of 1 to 100 characters.'
    }

    $null = Invoke-Git -GitArgs @('check-ref-format', '--branch', $ProductionBranch)
    $repoRootFromGit = [string](Invoke-Git -GitArgs @('rev-parse', '--show-toplevel') | Select-Object -First 1)
    if (-not [string]::Equals($repoRootFromGit.TrimEnd('\'), $script:RepoRoot.TrimEnd('\'), [System.StringComparison]::OrdinalIgnoreCase)) {
        throw 'The task did not start from this repository root.'
    }

    $originUrl = [string](Invoke-Git -GitArgs @('remote', 'get-url', 'origin') | Select-Object -First 1)
    if ($originUrl -notmatch '^(?:https://(?:[^/@]+@)?github\.com/|ssh://git@github\.com/|git@github\.com:)') {
        throw 'The origin remote is not a GitHub URL. No push was attempted.'
    }

    $currentBranch = [string](Invoke-Git -GitArgs @('branch', '--show-current') | Select-Object -First 1)
    if ($currentBranch -ne $ProductionBranch) {
        throw "You entered '$ProductionBranch', but this checkout is on '$currentBranch'. Switch branches in VS Code only after confirming Cloudflare's Production branch."
    }

    $stagedFiles = @(Invoke-Git -GitArgs @('diff', '--cached', '--name-only'))
    if ($stagedFiles.Count -eq 0) {
        throw 'No files are staged. In VS Code Source Control, stage only the completed changes you have reviewed.'
    }
    Assert-NoUnstagedOrUntrackedFiles

    $blockedPathPattern = '(?i)(^|/)\.env(?:$|\.)|(^|/)(?:credentials(?:\.[^/]+)?|secrets?(?:\.[^/]+)?|id_(?:rsa|dsa|ecdsa|ed25519)|service-account[^/]*\.json|[^/]+\.(?:pem|key|p12|pfx|p8|keystore|tfstate|kubeconfig))$|(^|/)(?:dist|node_modules)/|(^|/)\.npmrc$'
    $blockedFiles = @($stagedFiles | Where-Object { $_ -match $blockedPathPattern })
    if ($blockedFiles.Count -gt 0) {
        throw 'A staged path looks like an environment, credential, private-key, dependency, or generated-build file. It was not committed.'
    }

    $numstat = @(Invoke-Git -GitArgs @('diff', '--cached', '--numstat'))
    if (@($numstat | Where-Object { $_ -match '^-\s+-\s+' }).Count -gt 0) {
        throw 'A staged binary file cannot be checked for secrets. Remove it from this update and review it separately.'
    }

    $patchLines = @(Invoke-Git -GitArgs @('diff', '--cached', '--no-ext-diff', '--unified=0'))
    $addedLines = @($patchLines | Where-Object { $_.StartsWith('+') -and -not $_.StartsWith('+++') } | ForEach-Object { $_.Substring(1) })
    $tokenPatterns = @(
        '-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----',
        '\bAKIA[0-9A-Z]{16}\b',
        '\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b',
        '\bgithub_pat_[A-Za-z0-9_]{30,}\b',
        '\bsb_secret_[A-Za-z0-9_-]{20,}\b',
        '\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b',
        '\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b',
        '\bAIza[0-9A-Za-z_-]{30,}\b',
        '\bxox[baprs]-[A-Za-z0-9-]{20,}\b'
    )
    foreach ($line in $addedLines) {
        foreach ($pattern in $tokenPatterns) {
            if ($line -match $pattern) {
                throw 'A common secret or private-key pattern was found in the staged diff. Its contents are hidden; remove it before continuing.'
            }
        }

        $assignment = [System.Text.RegularExpressions.Regex]::Match(
            $line,
            '(?i)\b(?:password|passwd|secret|client[_-]?secret|api[_-]?key|service[_-]?role[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)\b["'']?\s*[:=]\s*(.+)$'
        )
        if ($assignment.Success) {
            $value = $assignment.Groups[1].Value.Trim().Trim([char[]]@([char]34, [char]39, [char]96))
            if ($value.Length -ge 12 -and $value -notmatch '^(?i)(?:\$\{|\{|process\.env\b|import\.meta\.env\b|formData\.|request\.|req\.|credentials\.|your[-_ ]|example\b|placeholder\b|replace\b|change[-_ ]me\b|redacted\b)') {
                throw 'A credential-like assignment was found in the staged diff. Its contents are hidden; remove it or replace it with an environment-variable reference.'
            }
        }
    }

    $checkOutput = & git -C $script:RepoRoot diff --cached --check 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw 'The staged diff has whitespace errors. Fix them and review the diff again.'
    }
    $stagedFingerprint = Get-StagedFingerprint
    $approvedTree = [string](Invoke-Git -GitArgs @('write-tree') | Select-Object -First 1)

    Write-Host "Checking origin/$ProductionBranch..."
    $null = Invoke-Git -GitArgs @('fetch', '--no-tags', 'origin', $ProductionBranch)
    $remoteRef = "refs/remotes/origin/$ProductionBranch"
    & git -C $script:RepoRoot show-ref --quiet --verify $remoteRef
    if ($LASTEXITCODE -ne 0) {
        throw "origin/$ProductionBranch was not found. No commit or push was attempted."
    }
    $countsLine = [string](Invoke-Git -GitArgs @('rev-list', '--left-right', '--count', "origin/$ProductionBranch...HEAD") | Select-Object -First 1)
    $counts = @($countsLine.Trim() -split '\s+')
    if ($counts.Count -lt 2 -or [int]$counts[0] -ne 0 -or [int]$counts[1] -ne 0) {
        throw "This branch is ahead of or behind origin/$ProductionBranch. Sync it in VS Code first; the task will not merge, reset, or overwrite anything."
    }

    Write-Host ''
    Write-Host 'Running ESLint...'
    & npm.cmd run lint
    if ($LASTEXITCODE -ne 0) {
        throw 'Lint did not pass. No commit or push was made.'
    }

    Write-Host ''
    Write-Host 'Building the production site...'
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) {
        throw 'The production build did not pass. No commit or push was made.'
    }

    Assert-NoUnstagedOrUntrackedFiles
    if ((Get-StagedFingerprint) -ne $stagedFingerprint -or [string](Invoke-Git -GitArgs @('write-tree') | Select-Object -First 1) -ne $approvedTree) {
        throw 'The staged changes changed while checks were running. Review and run the task again.'
    }
    $currentNode = Get-Command node.exe -ErrorAction SilentlyContinue
    $viteCli = Join-Path $script:RepoRoot 'node_modules\vite\bin\vite.js'
    if (-not $currentNode -or -not (Test-Path -LiteralPath $viteCli)) {
        throw 'The local preview could not be started because Node.js or Vite is missing.'
    }

    $busyListener = Get-NetTCPConnection -LocalPort 4173 -State Listen -ErrorAction SilentlyContinue
    if ($busyListener) {
        throw 'Port 4173 is already in use. Close the existing preview before running this task; no process was stopped.'
    }

    $taskTag = "modular-preview-$PID"
    $previewStdout = Join-Path ([System.IO.Path]::GetTempPath()) "$taskTag.out.log"
    $previewStderr = Join-Path ([System.IO.Path]::GetTempPath()) "$taskTag.err.log"
    $viteArguments = '"{0}" preview --host 127.0.0.1 --port 4173 --strictPort' -f $viteCli
    $previewProcess = Start-Process -FilePath $currentNode.Source -ArgumentList $viteArguments -WorkingDirectory $script:RepoRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $previewStdout -RedirectStandardError $previewStderr
    $previewUrl = 'http://127.0.0.1:4173/'
    $previewReady = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if ($previewProcess.HasExited) {
            break
        }
        try {
            $response = Invoke-WebRequest -Uri $previewUrl -UseBasicParsing -TimeoutSec 2
            if ([int]$response.StatusCode -eq 200) {
                $previewReady = $true
                break
            }
        }
        catch {
            Start-Sleep -Milliseconds 500
        }
    }
    if (-not $previewReady) {
        throw 'The production preview did not start. No commit or push was made.'
    }
    Start-Process -FilePath $previewUrl | Out-Null

    $statLines = @(Invoke-Git -GitArgs @('diff', '--cached', '--stat'))
    $statText = if ($statLines.Count -gt 0) { $statLines -join "`n" } else { '(no diff summary)' }
    $fileText = ($stagedFiles | ForEach-Object { "  - $_" }) -join "`n"
    $approvalText = @(
        "Production branch: $ProductionBranch (the branch you entered from Cloudflare Pages settings)",
        "Commit message: $CommitMessage",
        '',
        'Staged changes:',
        $fileText,
        '',
        'Change summary:',
        $statText,
        '',
        'Lint and production build passed. The local production preview is open at http://127.0.0.1:4173/.',
        'Review the full staged diff in VS Code Source Control and test the preview. Click Yes only when you approve these exact files for commit and push.'
    ) -join "`n"

    Add-Type -AssemblyName System.Windows.Forms
    $approval = [System.Windows.Forms.MessageBox]::Show(
        $approvalText,
        'Approve Modular commit and push?',
        [System.Windows.Forms.MessageBoxButtons]::YesNo,
        [System.Windows.Forms.MessageBoxIcon]::Question
    )
    if ($approval -ne [System.Windows.Forms.DialogResult]::Yes) {
        Write-Host 'Cancelled. No commit or push was made.' -ForegroundColor Yellow
        return
    }

    Assert-NoUnstagedOrUntrackedFiles
    $currentBranchAfterApproval = [string](Invoke-Git -GitArgs @('branch', '--show-current') | Select-Object -First 1)
    if ($currentBranchAfterApproval -ne $ProductionBranch) {
        throw 'The current branch changed while the approval window was open. Review the branch and run the task again.'
    }
    if ((Get-StagedFingerprint) -ne $stagedFingerprint) {
        throw 'The staged changes changed while the approval window was open. Review and run the task again.'
    }
    $null = Invoke-Git -GitArgs @('fetch', '--no-tags', 'origin', $ProductionBranch)
    $countsAfterApprovalLine = [string](Invoke-Git -GitArgs @('rev-list', '--left-right', '--count', "origin/$ProductionBranch...HEAD") | Select-Object -First 1)
    $countsAfterApproval = @($countsAfterApprovalLine.Trim() -split '\s+')
    if ($countsAfterApproval.Count -lt 2 -or [int]$countsAfterApproval[0] -ne 0 -or [int]$countsAfterApproval[1] -ne 0) {
        throw "origin/$ProductionBranch changed while you reviewed the preview. Sync it in VS Code and run the task again."
    }

    Write-Host ''
    Write-Host 'Creating the approved commit...'
    Invoke-GitVisible -GitArgs @('commit', '-m', $CommitMessage)
    $committedTree = [string](Invoke-Git -GitArgs @('rev-parse', 'HEAD^{tree}') | Select-Object -First 1)
    if ($committedTree -ne $approvedTree) {
        throw 'A commit hook changed the approved snapshot. The local commit was left for review and was not pushed.'
    }
    $postCommitStatus = @(Invoke-Git -GitArgs @('status', '--porcelain', '--untracked-files=all'))
    if ($postCommitStatus.Count -gt 0) {
        throw 'A local commit was created, but new working changes appeared. They were left untouched and were not pushed.'
    }

    Write-Host ''
    Write-Host "Pushing to origin/$ProductionBranch (normal fast-forward push)..."
    Invoke-GitVisible -GitArgs @('push', '--porcelain', 'origin', "HEAD:refs/heads/$ProductionBranch")

    Write-Host 'Confirming the commit is present on GitHub...'
    $null = Invoke-Git -GitArgs @('fetch', '--no-tags', 'origin', $ProductionBranch)
    & git -C $script:RepoRoot merge-base --is-ancestor HEAD $remoteRef
    if ($LASTEXITCODE -ne 0) {
        throw 'The push command returned success, but Git could not confirm this commit is in the remote branch.'
    }
    $shortCommit = [string](Invoke-Git -GitArgs @('rev-parse', '--short', 'HEAD') | Select-Object -First 1)
    Write-Host "Push confirmed: $shortCommit is on origin/$ProductionBranch." -ForegroundColor Green
    Write-Host 'Cloudflare Pages will deploy automatically if this matches its Production branch.'
}
catch {
    $exitCode = 1
    Write-Host ''
    Write-Host "Stopped safely: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
    if ($previewProcess -and -not $previewProcess.HasExited) {
        Stop-Process -Id $previewProcess.Id -Force -ErrorAction SilentlyContinue
    }
    foreach ($logPath in @($previewStdout, $previewStderr)) {
        if ($logPath -and (Test-Path -LiteralPath $logPath)) {
            Remove-Item -LiteralPath $logPath -ErrorAction SilentlyContinue
        }
    }
}

exit $exitCode
