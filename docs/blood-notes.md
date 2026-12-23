# Writing Blood here

Blood is new; do not guess its syntax. Read `skills/blood/SKILL.md` in the Blood repository first, or run `blood guide`, `blood guide language|ownership|traps|perf|ffi|std`.

- Exports: `@export("name") pub fn name(a: u32, b: f64) -> f64 { .. }`, with the symbol listed in `package.blood` (`ffi: Ffi { symbols: ["rt_*"] }`). A cdylib keeps only what its root function calls, so the root must reference every export (see `root` in `engine/rt/rt.blood`).
- Raw memory: `std.ffi.Ptr.from_raw<f64>(addr.to_u64()).read()`, `std.ffi.MutPtr.from_raw<f64>(addr.to_u64()).write(v)`; both need `needs { std.Unsafe }`, provided in the export with `provide { std.Unsafe } { .. }`.
- `+ - *` trap on overflow; use `@overflow(wrap)` on a function that needs wrapping. A trap kills the project, so prefer explicit checks.
- There are no global variables: keep state in raw memory.
- `let` is mutable. No `as`: `x.to_u32()`. No `%` surprises: f64 floor is `x.floor()`.
