<#
.SYNOPSIS
    Archives a completed round of conduct-deep-reviewing-loop into the external trace vault.
.DESCRIPTION
    Zero-parse, atomic round archival:
    - Moves reports/, host/trace/, and sandbox/ to /tmp/deep-review-trace-<short_title>/round-<NN>/.
    - Copies host/State.md and host/Analyzation.md to vault, then purges Analyzation.md from workspace.
    - Snapshots target DAs (file or directory) to da-snapshot/ and copies *.bak.md to da-pre-mutation/.
    - Automatically purges *.bak.md from workspace unless -Pause is specified.
.PARAMETER ReviewDir
    Path to the review workspace directory (e.g. .scratch/deep-review-08-react-migration).
.PARAMETER Target
    Path to the target Directive Artifact file or directory (e.g. docs/specs/08-react-migration or docs/plan.md).
.PARAMETER Round
    Integer round number being archived (e.g. 1, 53).
.PARAMETER PreTarget
    Optional repeatable pre-mutation target path(s) (may already be deleted on disk) for archiving orphaned *.bak.md after decompositions, renames, or MERGE_PRDS.
.PARAMETER VaultDir
    Optional override for the trace vault directory path.
.PARAMETER Pause
    Switch to preserve *.bak.md, Context.bak.md, and host/Created_DAs.txt on disk (when !PA / !WA is active).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ReviewDir,

    [Parameter(Mandatory = $true)]
    [string]$Target,

    [Parameter(Mandatory = $true)]
    [int]$Round,

    [string[]]$PreTarget = @(),

    [string]$VaultDir,

    [switch]$Pause
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -Path $ReviewDir -PathType Container)) {
    throw "Review directory does not exist: $ReviewDir"
}
$resolvedReviewDir = (Resolve-Path -Path $ReviewDir).Path

if (-not (Test-Path -Path $Target)) {
    throw "Target DA does not exist: $Target"
}
$resolvedTarget = (Resolve-Path -Path $Target).Path

# 1. Determine Vault Base
$leaf = Split-Path $resolvedReviewDir -Leaf
$vaultName = $leaf -replace '^deep-review-', 'deep-review-trace-'
if ([string]::IsNullOrWhiteSpace($VaultDir)) {
    $VaultDir = "/tmp/$vaultName"
}
$resolvedVaultDir = [System.IO.Path]::GetFullPath($VaultDir)

# Guard against empty path or filesystem root (e.g. D:\ or /)
$vaultRoot = [System.IO.Path]::GetPathRoot($resolvedVaultDir)
if ($resolvedVaultDir -eq $vaultRoot -or [string]::IsNullOrWhiteSpace($resolvedVaultDir)) {
    throw "Vault directory cannot be empty or a filesystem root: $resolvedVaultDir"
}

$roundStr = if ($Round -lt 10) { "round-0$Round" } else { "round-$Round" }
$base = Join-Path $resolvedVaultDir $roundStr

$baseRoot = [System.IO.Path]::GetPathRoot($base)
if ($base -eq $baseRoot -or [string]::IsNullOrWhiteSpace($base)) {
    throw "Target archival base cannot be empty or a filesystem root: $base"
}

# 2. Create vault subdirectories
$reportsFinalDir = Join-Path $base "reports-final"
$negotiationTraceDir = Join-Path $base "negotiation-trace"
$sandboxDir = Join-Path $base "sandbox"
$daSnapshotDir = Join-Path $base "da-snapshot"
$daPreMutationDir = Join-Path $base "da-pre-mutation"

New-Item -ItemType Directory -Force -Path $base | Out-Null
New-Item -ItemType Directory -Force -Path $reportsFinalDir | Out-Null
New-Item -ItemType Directory -Force -Path $negotiationTraceDir | Out-Null
New-Item -ItemType Directory -Force -Path $sandboxDir | Out-Null
New-Item -ItemType Directory -Force -Path $daSnapshotDir | Out-Null
New-Item -ItemType Directory -Force -Path $daPreMutationDir | Out-Null

# 3. Rationale copy (every round + Round 1 initial context)
$rationaleSrc = Join-Path $resolvedReviewDir "host\Reviewer_Choice_Rationale.md"
if (Test-Path $rationaleSrc) {
    Copy-Item -Path $rationaleSrc -Destination (Join-Path $base "Reviewer_Choice_Rationale.md") -Force
    if ($Round -eq 1) {
        $initialContextDir = Join-Path $resolvedVaultDir "00-initial-context"
        New-Item -ItemType Directory -Force -Path $initialContextDir | Out-Null
        Copy-Item -Path $rationaleSrc -Destination (Join-Path $initialContextDir "Reviewer_Choice_Rationale.md") -Force
    }
}

# 4. Copy State.md and Analyzation.md
$stateSrc = Join-Path $resolvedReviewDir "host\State.md"
if (Test-Path $stateSrc) {
    Copy-Item -Path $stateSrc -Destination $base -Force
}
$analyzationSrc = Join-Path $resolvedReviewDir "host\Analyzation.md"
if (Test-Path $analyzationSrc) {
    Copy-Item -Path $analyzationSrc -Destination $base -Force
}

# 5. Move reports, trace, sandbox
$reportsSrc = Join-Path $resolvedReviewDir "reports"
if (Test-Path $reportsSrc) {
    Get-ChildItem -Path $reportsSrc | Move-Item -Destination $reportsFinalDir -Force
}
$traceSrc = Join-Path $resolvedReviewDir "host\trace"
if (Test-Path $traceSrc) {
    Get-ChildItem -Path $traceSrc | Move-Item -Destination $negotiationTraceDir -Force
}
$sandboxSrc = Join-Path $resolvedReviewDir "sandbox"
if (Test-Path $sandboxSrc) {
    Get-ChildItem -Path $sandboxSrc | Move-Item -Destination $sandboxDir -Force
}

# 6. Snapshot Target DAs and handle .bak.md
$allBakFiles = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
function Track-BakFile([string]$BakPath) {
    $full = [System.IO.Path]::GetFullPath($BakPath)
    if ($allBakFiles.Add($full)) {
        Copy-Item -Path $full -Destination $daPreMutationDir -Force
    }
}
function Collect-SiblingBaks([string]$FilePath) {
    $parentDir = Split-Path $FilePath -Parent
    if ([string]::IsNullOrWhiteSpace($parentDir) -or -not (Test-Path $parentDir -PathType Container)) { return }
    $stem = [System.IO.Path]::GetFileNameWithoutExtension($FilePath)
    Get-ChildItem -Path $parentDir -Filter "$stem*.bak.md" -File -ErrorAction SilentlyContinue | ForEach-Object {
        Track-BakFile $_.FullName
    }
}

# Context.bak.md if Context.md mutated
$contextBak = Join-Path $resolvedReviewDir "Context.bak.md"
$contextFile = Join-Path $resolvedReviewDir "Context.md"
if (Test-Path $contextBak) {
    if (Test-Path $contextFile) {
        Copy-Item -Path $contextFile -Destination $daSnapshotDir -Force
    }
    Track-BakFile $contextBak
}

if (Test-Path $resolvedTarget -PathType Container) {
    # Directory target: copy all *.md except *.bak.md
    Get-ChildItem -Path $resolvedTarget -Filter "*.md" -Exclude "*.bak.md" -Recurse | ForEach-Object {
        $relPath = $_.FullName.Substring($resolvedTarget.Length).TrimStart('\', '/')
        $destPath = Join-Path $daSnapshotDir $relPath
        $destDir = Split-Path $destPath -Parent
        if (-not (Test-Path $destDir)) { New-Item -ItemType Directory -Force -Path $destDir | Out-Null }
        Copy-Item -Path $_.FullName -Destination $destPath -Force
    }
    # Collect and copy all *.bak.md
    Get-ChildItem -Path $resolvedTarget -Filter "*.bak.md" -Recurse | ForEach-Object {
        Track-BakFile $_.FullName
    }
} else {
    # Single file target
    Copy-Item -Path $resolvedTarget -Destination $daSnapshotDir -Force
    Collect-SiblingBaks $resolvedTarget
}

# Deleted-safe pre-target backup collection (for decompositions, renames, and MERGE_PRDS)
foreach ($rawPre in $PreTarget) {
    if ([string]::IsNullOrWhiteSpace($rawPre)) { continue }
    $fullPre = [System.IO.Path]::GetFullPath($rawPre)
    if (Test-Path $fullPre -PathType Container) {
        Get-ChildItem -Path $fullPre -Filter "*.bak.md" -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {
            Track-BakFile $_.FullName
        }
    } else {
        Collect-SiblingBaks $fullPre
    }
}

# 7. Cleanup *.bak.md and host/Created_DAs.txt unless -Pause is set
$createdManifest = Join-Path $resolvedReviewDir "host\Created_DAs.txt"
if (-not $Pause) {
    foreach ($bak in $allBakFiles) {
        if (Test-Path $bak) {
            Remove-Item -Path $bak -Force
        }
    }
    if (Test-Path $createdManifest) {
        Remove-Item -Path $createdManifest -Force
    }
}

# 8. Purge host/Analyzation.md
if (Test-Path $analyzationSrc) {
    Remove-Item -Path $analyzationSrc -Force
}

Write-Host "[OK] Archived Round $Round to $base" -ForegroundColor Green
