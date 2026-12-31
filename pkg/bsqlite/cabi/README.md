# bsqlite.cabi

Exported C and WebAssembly ABI entry points (`bsqlite_*` functions and `BSQLITE_*` constants)
over pure `pkg/bsqlite`.

Separating these `@export` cdylib roots from `pkg/bsqlite` lets pure-Blood packages import
`bsqlite` and `sql.sqlite` without FFI authority, callback allowlists, or non-entry
`provide { std.sys.SystemFs }` blocks.

```sh
blood check cabi/
blood test cabi/
blood build bsqlite.cabi --cdylib --release --emit-header blood_sqlite.h -o libbsqlite.so
```

Native `bsqlite_open`, `bsqlite_open_image`, and `bsqlite_open_v2` seed each connection from
`std.sys.Random.Live` automatically (closing the handle and returning `BSQLITE_IO` or
`BSQLITE_LIMIT` on failure). On freestanding `wasm32`, those calls stay import-free and leave
the connection unseeded until the host calls `bsqlite_set_random_seed(db, seed_ptr, 32)` with a
non-null 32-byte buffer; passing a length other than 32 returns `BSQLITE_MISUSE`, and passing a
null pointer with a non-zero length traps in the `@export` slice wrapper (returning `BSQLITE_TRAP`
(`0`) on native and raising a Wasm trap on `wasm32`).
