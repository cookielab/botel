# Toolchain

[mise](https://mise.jdx.dev) installs the Blood compiler from its GitHub releases. It also installs Node LTS and pnpm for `ui/`. `mise.toml` pins the versions and `mise.lock` pins the checksums.

```sh
mise install
mise exec -- blood --version
```

mise has to be 2026.12.17 or newer, because older versions don't know the name `blood`.

mise doesn't install Blood's system dependencies: Xcode Command Line Tools on macOS, or Clang 16+, LLD and glibc 2.27+ on Linux. Without LLD, Blood falls back to GNU `ld`. With 0.0.19 that failed to link the SQLite test on amd64. 0.0.20 has a fix for it, which we haven't tried there.

## Rules

- **Pin an exact version.** Blood has no backward compatibility before 1.0.
- **Don't set `toolchain:` in `package.blood` or `workspace.blood`.** If it differs from the mise version, Blood downloads that version into `~/.blood` and runs it instead.
- **Don't use `blood update`.** It manages `~/.blood`, not the mise install.
- **Run `blood check` before `blood test`.** With a use after move in a function that many tests reach, `blood test` of 0.0.23 said nothing for 110 s, and then we stopped it. `blood check` named the line after 20 s.

## Build cache

Blood keeps what it has built in `~/.cache/blood`, or in the folder that `BLOOD_CACHE_DIR` names. A clean `mise run ci` puts 740 MB there: 560 MB in `v1/ws/`, which has a store for every checkout, and 150 MB in `objs/`, which all of them share.

- Blood keeps all of it below 10 GiB, or as many as `BLOOD_CACHE_MAX_GB` says. Since 0.0.25 that includes `v1/ws/`, so a build above the limit deletes the stores of other checkouts that nobody uses at that moment. They come back with the next build there.
- `blood cache prune --max-gb 0` empties it, also for all other checkouts, and deletes the downloaded packages. `mise run deps:blood` brings those back.
- Below the limit, the store of a checkout that is gone stays. This names the checkout of each: `grep -oH '"physical_path":"[^"]*"' ~/.cache/blood/v1/ws/*/origin`.
- If others may write to `~/.cache/blood`, Blood says so and uses `/tmp` instead, which can be in memory. Versions before 0.0.23 could create it like that. `chmod go-w ~/.cache/blood` corrects it.
- Those versions kept their stores in `.blood/` in the checkout. Blood no longer reads them, so they can go.

## AddressSanitizer

Run it after a change to the FFI in `pkg/sqlite/`. On Ubuntu the runtime is in `libclang-rt-21-dev`, matching the Clang version. Blood instruments SQLite too:

```sh
blood test pkg/sqlite --asan
```

For SQLite's own checks as well, add `-DSQLITE_DEBUG`, `-DSQLITE_ENABLE_API_ARMOR` and `-DSQLITE_OMIT_LOOKASIDE` to `c_flags` in a copy of the repository. The last one makes SQLite allocate every small object by itself, so that AddressSanitizer sees it.

Other packages need more:

- `src/server` fails until `build/web` exists. `mise run build:assets` makes it.
- `src/store` needs SQLite without `-DSQLITE_DEBUG` on a slow machine. With it, "live rows survive when only entries of deleted rows exceed the size limit" fails on the arm64 machine with `sql.Error.Timeout`, because a statement takes longer than its deadline of 8 s. It passes on the faster amd64 one, and here with a longer `deadline` in `pkg/sqlite/pool.blood`.
- `src/store` needs 4.2 GB of memory.
- `src/store` always exits with 2, because two property tests run only in the VM. Nothing failed if the last line says `failed=0` and `refused=2`.

## Archive

`mise run release:archive` packs `build/botel-<version>-linux-<arch>.tar.gz` for the architecture that it runs on. A program needs the glibc that it was linked with, or a newer one, so on a newer system than Debian 13 the task refuses. CI builds the one for amd64 and keeps it for 7 days. This builds one from the last commit, in the same image:

```sh
mkdir -p build
git archive HEAD | docker run -i --rm -v "$(command -v mise)":/usr/local/bin/mise:ro -v "$PWD/build":/out \
  node:26-trixie@sha256:7cac8c49096be811e6fd4b965ace0998580f863837b09ad882cc236c461ac48a bash -ec '
    mkdir /botel && cd /botel && tar -x
    apt-get update && apt-get install -y --no-install-recommends clang lld
    mise trust && mise run release:archive && cp build/botel-*.tar.gz /out/'
```

`tests/archive.sh` uses an archive in an empty container:

```sh
docker run --rm -v "$PWD":/botel:ro debian:trixie-slim bash -c '/botel/tests/archive.sh /botel/build/botel-*.tar.gz'
```

## Release

1. Wait until CI has passed on `main`. CI skips commits that change only docs, so if the last one does, start it with `gh workflow run ci.yaml`.
2. Read what `mise run release:notes <version>` prints.
3. Run the workflow [Release](https://github.com/cookielab/botel/actions/workflows/release.yaml) on `main`, there or with `gh workflow run release.yaml`.

If `VERSION` in `src/server/server.blood` is released already, the workflow raises its last number and pushes that commit to `main`. For another version, such as 0.1.0, raise it by hand first.

The workflow then builds and uses the archive and the image on both architectures, pushes the image to Docker Hub, Amazon ECR Public and GitHub, and then creates the tag and the release. If it fails, re-run the failed jobs, or start it again when CI has passed for the new commit. [The spec](specs/5.1-releases.md) says more. The names of the secrets are `DOCKERHUB_USERNAME`, `DOCKERHUB_PASSWORD` and `AWS_ROLE_ARN`.

`tests/image.sh` uses an image that `docker build -f Containerfile -t botel .` has made from the archive in `build/`:

```sh
tests/image.sh botel
```

## Upgrade

Change the version in `mise.toml`, then run:

```sh
mise lock
mise install
mise exec -- blood pkg lock
blood="$(mise where blood)"
rsync -a --delete --exclude='*.sig' "$blood/share/skill/" "$blood/LICENSE" .agents/skills/blood/
perl -pi -e '$_ .= "metadata:\n  source: https://github.com/anomalyco/blood/blob/dev/skills/blood/SKILL.md\n" if /^description:/' .agents/skills/blood/SKILL.md
```

`blood rewrite --to <version> --from <old version> --allow-dirty` then lists what the release renamed or removed, and with `--apply` it makes the simple changes. Run it in `pkg/bsqlite` too, which has a lockfile of its own.

`mise lock` pins the compiler and `blood pkg lock` the first-party packages, which must have its version. Compare the checksums in `mise.lock` with the ones in the release notes.

The last two commands refresh the `blood` agent skill, which ships with the compiler, and add the two lines that name its source. Commit it with the version change and don't edit it by hand. The `.sig` files are left out because they add 2 MB and `blood map --sig` prints the same signatures.

The guide for Blood apps names the version of Blood too, and its test builds the app there with the new one.

For SQLite, download the amalgamation from [sqlite.org](https://sqlite.org/download.html), compare the archive's SHA3-256 with the one there, and replace `pkg/sqlite/vendor/sqlite3.c` with the file from it. Don't change it by hand. The test in `pkg/sqlite/` and [the architecture](architecture.md) name the version.

`mise lock` keeps the platforms already in the lockfile: macOS arm64, Linux x64 and Linux arm64. Don't add others. Blood has no builds for Intel Macs or musl, and for Intel Macs mise locks `api-sigs.tar.gz`, which isn't the compiler. The builds for Windows are experimental.
