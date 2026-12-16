# Rolling edit coordinator

This standalone Rust workspace builds the coordinator used by browser and server adapters.
The Web application imports the generated module from the repository, so running the
editor or its JS tests requires no Rust installation. The checked-in WebAssembly bytes
are generated from these Rust sources and the local Cargo.lock.

After changing the Rust code, run the following from the repository root.

```sh
rustup target add wasm32-unknown-unknown
cargo test --locked --manifest-path rust/crates/rolling-core/Cargo.toml
node rust/crates/rolling-core/build.mjs
bun test rust/ad-script/rolling-core.test.ts
```

The binding is synchronous and returns a new checkpoint for each accepted event.
Keep the full previous checkpoint on a rejected operation. Bind events to the actual
request attempt. For adjustments supply both picture projections from the editor,
including source versions, cuts and timeline placement. The coordinator compares
these projections directly. Use the same patch when committing the approved proposal.
A pending write must be reconciled against the operation marker before retrying.
