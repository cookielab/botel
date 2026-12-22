# Toolchain

[mise](https://mise.jdx.dev) installs the Blood compiler from its GitHub releases. It also downloads the SQLite source, which `mise run sqlite` compiles into a static library. `mise.toml` pins the versions and `mise.lock` pins the checksums.

```sh
mise install
mise exec -- blood --version
```

mise doesn't install Blood's system dependencies: Xcode Command Line Tools on macOS, or Clang 16+, LLD and glibc 2.27+ on Linux. Without LLD, Blood falls back to GNU `ld`, which fails to link the SQLite test on amd64.

## Rules

- **Pin an exact version.** Blood has no backward compatibility before 1.0.
- **Don't set `toolchain:` in `package.blood` or `workspace.blood`.** If it differs from the mise version, Blood downloads that version into `~/.blood` and runs it instead.
- **Don't use `blood update`.** It manages `~/.blood`, not the mise install.

## Upgrade

Change the version in `mise.toml`, then run:

```sh
mise lock
mise install
blood="$(mise where github:anomalyco/blood)"
rsync -a --delete --exclude='*.sig' "$blood/share/skill/" "$blood/LICENSE" .agents/skills/blood/
```

The last command refreshes the `blood` agent skill, which ships with the compiler. Commit it with the version change and don't edit it by hand. The `.sig` files are left out because they add 2 MB and `blood map --sig` prints the same signatures.

For SQLite, change the URL too, and compare the archive's SHA3-256 with the one on [sqlite.org](https://sqlite.org/download.html) before you commit the lock. The test in `sqlite/` also names the version.

`mise lock` keeps the platforms already in the lockfile: macOS arm64, Linux x64 and Linux arm64. Don't add others. Blood has no builds for Intel Macs or musl, and for Intel Macs and Windows mise locks `api-sigs.tar.gz`, which isn't the compiler.
