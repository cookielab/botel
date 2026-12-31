#!/bin/sh
set -eu
# Blood requires all host services to be explicit. Only the drop-in C shim
# imports the caller's progress hook. Its build supplies that service beside
# the filesystem service, leaving native and WASM builds free of C imports.
src=$1
dest=$2
mkdir -p "$dest/pkg"
cp -R "$src/pkg/bsqlite" "$dest/pkg/"
cd "$dest"
printf '%s\n' 'Workspace { members: ["pkg/bsqlite", "pkg/bsqlite/cabi"] }' >workspace.blood
cd pkg/bsqlite
find . -name '*.blood' ! -path './cabi/*' ! -path './oracle/*' ! -name '*tests.blood' -exec sed -i.bak 's/needs { std.sys.Fs/needs { ProgressBridge, std.sys.Fs/g;s/needs { std.sys.Clock, std.sys.Fs/needs { ProgressBridge, std.sys.Clock, std.sys.Fs/g' {} +
sed -i.bak '/^    test_deps:/d; /^    caps:/a\
    ffi: Ffi { symbols: ["bsqlite_poll_progress"], common: Link { c_sources: ["compat/progress.c"] } }
' package.blood
sed -i.bak 's/Dep { name: "bsqlite",/Dep { name: "bsqlite", allow_ffi: true,/' cabi/package.blood
sed -i.bak 's/provide { std.sys./provide { bsqlite.ProgressBridge, std.sys./g;s/needs { std.sys.Fs/needs { bsqlite.ProgressBridge, std.sys.Fs/g' cabi/abi.blood
cp compat/progress.blood.in progress.blood
cat >>cabi/abi.blood <<'BLOOD'
@export("bsqlite_progress")
pub fn c_bs_progress(db: u64, ctx: u64) -> i32 { bsqlite.c_bs_progress(db, ctx) }
BLOOD
