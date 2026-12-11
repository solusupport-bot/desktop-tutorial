function Sync-CleanMain([string]$repo, [string]$expectedProject) {
    $remote = & git -C $repo remote get-url origin 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Cannot read origin for $repo" }
    $project = $null
    if ($remote -match '^https?://') {
        $uri = [uri]$remote
        $project = $uri.Host + '/' + $uri.AbsolutePath.Trim('/')
    } elseif ($remote -match '^git@([^:]+):(.+)$') {
        $project = $Matches[1] + '/' + $Matches[2]
    }
    if (($project -replace '\.git$', '') -ne $expectedProject) {
        throw [OperationCanceledException]::new("Unexpected origin in $repo")
    }
    $branch = & git -C $repo symbolic-ref --quiet --short HEAD 2>$null
    if ($LASTEXITCODE -ne 0 -or $branch -ne 'main') {
        throw [OperationCanceledException]::new("Checkout is not on main in $repo")
    }
    $gitDir = & git -C $repo rev-parse --absolute-git-dir 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Cannot inspect Git state in $repo" }
    foreach ($marker in 'rebase-merge','rebase-apply','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','sequencer','BISECT_LOG') {
        if (Test-Path -LiteralPath (Join-Path $gitDir $marker)) {
            throw [OperationCanceledException]::new("Git operation in progress in $repo")
        }
    }
    $changes = & git -C $repo status --porcelain=v1 --untracked-files=all 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Cannot inspect changes in $repo" }
    if ($changes) { throw [OperationCanceledException]::new("Local changes in $repo") }
    & git -C $repo fetch --quiet origin refs/heads/main 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Cannot fetch origin/main for $repo" }
    & git -C $repo merge-base --is-ancestor HEAD FETCH_HEAD 2>$null
    if ($LASTEXITCODE -eq 1) { throw [OperationCanceledException]::new("Local commits ahead of or divergent from origin/main in $repo") }
    if ($LASTEXITCODE -ne 0) { throw "Cannot compare local and remote commits in $repo" }
    & git -C $repo merge --ff-only --quiet FETCH_HEAD 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Cannot fast-forward $repo" }
}

function Assert-RemoteMainCurrent([string]$repo) {
    $head = & git -C $repo rev-parse HEAD 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Cannot read HEAD for $repo" }
    $remote = & git -C $repo ls-remote --exit-code origin refs/heads/main 2>$null
    if ($LASTEXITCODE -ne 0) { throw "Cannot verify latest origin/main for $repo" }
    if (($remote -split '\s+')[0] -ne $head) {
        throw [OperationCanceledException]::new("origin/main changed after build in $repo")
    }
}
