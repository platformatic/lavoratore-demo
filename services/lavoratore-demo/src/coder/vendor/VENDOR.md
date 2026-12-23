# Vendored Codex harness

Copied from [cloudflare/agents](https://github.com/cloudflare/agents), `examples/next/harnesses/codex`, at commit
`7c1ba9b967c8939749520642b5cd81ec31f6673b` (2026-12-22, `agents` 0.38.1). The example is MIT licensed (`LICENSE`);
its wasm kernel is derived from [openai/codex](https://github.com/openai/codex) under Apache-2.0
(`LICENSE-CODEX-APACHE-2.0`, `THIRD_PARTY_NOTICES.md`).

Files:

- `codex-harness.ts`, `language-model-v4.ts`, `transport.ts`, `kernel-runtime.ts`, `kernel-types.ts`, `protocol.ts`:
  the example's `src/`, run as they are by Node.js type stripping.
- `codex_worker_kernel.wasm`: the kernel, built from `wasm-kernel/` with Rust 1.95.0 and the `wasm32-unknown-unknown`
  target (`rustup run 1.95.0 cargo build --manifest-path wasm-kernel/Cargo.toml --target wasm32-unknown-unknown --release`).
  184,488 bytes, no imports, exports `memory`, `alloc`, `dealloc` and `transition`.

Changes from upstream, each marked `lavoratore-demo` in the source:

- Relative imports carry their `.ts` extension, and the kernel is imported from `./codex_worker_kernel.wasm`, since
  Node.js resolves the imports as written.
- `CodexHarnessOptions.tools`: host tools offered to the model next to the kernel's `workspace_write` and
  `workspace_read`, and run by the host. The demo adds `increment_counter`.
- `CodexHarnessOptions.afterEffect`: a hook called after an effect settled, i.e. its `Tasks` step is journaled, and
  before the kernel transition which consumes it. The demo injects failures there for its recovery tests.
- `harness.tools` lists the kernel's and the host's tools, and the session snapshot uses it.
- `completeCodexModel()` takes the host tools and appends them to the tools of the model request.
- `ToolOutcome` is exported.
- `workspace_write` and `workspace_read` answer a relative path with a tool error, which the model can correct: the
  Workspace throws on one, and that failed the operation.
