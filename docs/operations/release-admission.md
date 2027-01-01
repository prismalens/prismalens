# Candidate admission and rehearsals

A nightly or release goes public only after `candidate-admission.yml` admits its draft (#1468).

## Admission

`scripts/admission-rows.mjs plan` derives one row per distributed install owner, OS and arch it ships (the native arch's id is `owner/os`, any other `owner/os-arch`) from the `installOwner` registry (`distributed`, `admission`): an owner is required when the draft carries one of its artifacts for that OS, or one of its publish jobs is enabled. Each row runs `scripts/admission-row.mjs` on its OS. It stages the row's assets, checks them against the attested `SHA256SUMS`, installs them the way the owner ships them (the install scripts with the desktop app wherever the row stages one), boots the result, and checks NM-01: a copy of a real 0.5.11 home is refused with the pinned message and keeps every byte. It writes `row.json` only when all three pass.

The verdict recomputes the required rows and reads every `row.json`. Its reason is the first of `first-support-invalid:<owner>/<channel>`, `digest-mismatch:<owner>/<os>` and `missing-row:<owner>/<os>`, lowest id first, else `admitted`. An owner with a predecessor reports `missing-row:update/<owner>` until update mode lands (#1402), and so do Homebrew and Scoop, which have no recipe yet. The verdict joins the draft's notes as `Admission: <reason>, sha256:<digest>, <run>`, and `admission.json` is the run's `candidate-admission` artifact. Every public write job needs `reason == 'admitted'`.

The nightly Homebrew and Scoop push runs only while the repository variable `NIGHTLY_PACKAGE_MANAGERS` is `true`.

## Rehearsals

A rehearsal runs the whole pipeline on a `rehearsal-*` tag from any branch:

```sh
gh workflow run nightly.yml --ref <branch> -f rehearsal=true -f tag=rehearsal-<id> -f version=0.6.0-nightly.<date>.<n> -f rehearsal-fault=none
gh workflow run release.yml --ref <branch> -f rehearsal=true -f tag=rehearsal-<id> -f version=0.6.0-nightly.<yyyymmdd>.<run>
```

`scripts/rehearsal-record.mjs check` refuses malformed inputs before anything is written. Each public write step is replaced by a recorder that uploads `rehearsal-<step>` with what it would have done; the recorder refuses any other tag. `rehearsal-fault=missing-row` drops `portable/linux` from the matrix, and `digest-mismatch` reports the empty file's digest for its first asset, so admission must refuse both.

The `publish` environment still gates the write jobs: the operator adds a deployment-branch policy for the rehearsal branch before a run and deletes it after. Delete each rehearsal with `gh release delete <tag> --yes --cleanup-tag`.
